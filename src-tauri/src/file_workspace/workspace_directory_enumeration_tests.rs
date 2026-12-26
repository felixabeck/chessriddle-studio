use super::*;
use crate::infra::path_authority::{
    set_capability_child_pre_open_hook, set_capability_directory_post_entries_hook,
    set_workspace_metadata_post_open_hook, set_workspace_metadata_pre_open_hook, PathAuthority,
    SystemClock,
};
use std::os::unix::fs::FileExt;
use std::os::unix::fs::MetadataExt;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tempfile::TempDir;

fn workspace_fixture() -> (TempDir, SharedPathAuthority, FileWorkspaceHandle, PathBuf) {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("workspace");
    fs::create_dir(&root).unwrap();
    let mut authority = PathAuthority::open_with_clock(
        directory.path().join("registry.json"),
        vec![],
        Arc::new(SystemClock),
        2,
    )
    .unwrap();
    let id = authority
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
        SharedPathAuthority::installed(authority),
        FileWorkspaceHandle::new(id),
        root,
    )
}

#[test]
fn listing_child_named_stat_permission_uses_enumerated_kind_and_retains_snapshot_ids() {
    for (directory_child, unknown_kind) in [(false, false), (true, false), (true, true)] {
        let (_directory, authority, workspace, root) = workspace_fixture();
        let child = root.join("blocked.pgn");
        if directory_child {
            fs::create_dir(&child).unwrap();
            fs::write(child.join("inner.pgn"), b"*").unwrap();
        } else {
            fs::write(&child, b"*").unwrap();
        }
        fs::write(root.join("healthy.pgn"), b"*").unwrap();
        let (before, _) =
            collect_tree_for_test(&authority, &workspace, &CancellationToken::new()).unwrap();
        let healthy = before
            .entries
            .iter()
            .find(|entry| entry.name == "healthy")
            .unwrap()
            .handle
            .clone();
        let blocked = before
            .entries
            .iter()
            .find(|entry| {
                entry.name
                    == if directory_child {
                        "blocked.pgn"
                    } else {
                        "blocked"
                    }
            })
            .unwrap();
        let mut retained = vec![blocked.handle.clone()];
        retained.extend(blocked.children.iter().map(|entry| entry.handle.clone()));
        crate::infra::fs::set_listing_child_stat_hook(Some(Box::new(move |name, kind| {
            (name == OsStr::new("blocked.pgn")).then(|| {
                (
                    if unknown_kind { None } else { kind },
                    std::io::ErrorKind::PermissionDenied.into(),
                )
            })
        })));
        let result = collect_tree_for_test(&authority, &workspace, &CancellationToken::new());
        crate::infra::fs::set_listing_child_stat_hook(None);
        let (listing, missing) = result.unwrap();
        assert_eq!(listing.entries.len(), 1);
        assert_eq!(listing.entries[0].handle, healthy);
        assert_eq!(missing, vec![healthy]);
        assert_eq!(listing.unread.len(), 1);
        let unread = &listing.unread[0];
        assert_eq!(unread.name, "blocked.pgn");
        assert_eq!(unread.category, ErrorCategory::Permission);
        assert_eq!(
            unread.kind,
            if unknown_kind {
                None
            } else {
                Some(if directory_child {
                    WorkspaceEntryKind::Directory
                } else {
                    WorkspaceEntryKind::File
                })
            }
        );
        let payload = serde_json::to_value(&listing).unwrap();
        assert!(payload["unread"][0].get("handle").is_none());
        assert!(payload["unread"][0].get("path").is_none());
        authority
            .with_mut(|authority| {
                for handle in retained {
                    authority
                        .resolve(handle.path_ref(), PathOperation::ReadPgn, &[])
                        .unwrap();
                }
            })
            .unwrap();
    }
}

#[test]
fn listing_child_named_stat_regular_file_retains_only_the_named_snapshot_id() {
    let (directory, authority, workspace, root) = workspace_fixture();
    let child = root.join("blocked.pgn");
    fs::create_dir(&child).unwrap();
    fs::write(child.join("inner.pgn"), b"*").unwrap();
    fs::write(root.join("healthy.pgn"), b"*").unwrap();
    collect_tree_for_test(&authority, &workspace, &CancellationToken::new()).unwrap();
    let before = authority
        .raw_for_test()
        .lock()
        .unwrap()
        .as_ref()
        .unwrap()
        .persistent_snapshot_for_test();
    let blocked = before
        .iter()
        .find(|(name, _, _)| name == "blocked.pgn")
        .unwrap()
        .clone();
    fs::rename(&child, directory.path().join("old-directory")).unwrap();
    fs::write(&child, b"*").unwrap();
    crate::infra::fs::set_listing_child_stat_hook(Some(Box::new(|name, kind| {
        (name == OsStr::new("blocked.pgn")).then(|| {
            assert_eq!(kind, Some(DirectoryEntryKind::RegularFile));
            (kind, std::io::ErrorKind::PermissionDenied.into())
        })
    })));
    let result = collect_tree_for_test(&authority, &workspace, &CancellationToken::new());
    crate::infra::fs::set_listing_child_stat_hook(None);
    let (listing, _) = result.unwrap();
    assert_eq!(listing.entries.len(), 1);
    assert_eq!(listing.unread.len(), 1);
    assert_eq!(listing.unread[0].kind, Some(WorkspaceEntryKind::File));
    let after = authority
        .raw_for_test()
        .lock()
        .unwrap()
        .as_ref()
        .unwrap()
        .persistent_snapshot_for_test();
    assert!(after.contains(&blocked));
    assert!(!after.iter().any(|(name, _, _)| name == "inner"));
}

#[tokio::test]
async fn listing_child_permission_retains_file_and_directory_descendants_without_handles() {
    use std::os::unix::fs::PermissionsExt;
    for directory_child in [false, true] {
        let (_directory, authority, workspace, root) = workspace_fixture();
        let child = root.join(if directory_child {
            "blocked"
        } else {
            "blocked.pgn"
        });
        if directory_child {
            fs::create_dir(&child).unwrap();
            fs::write(child.join("inner.pgn"), b"*").unwrap();
        } else {
            fs::write(&child, b"*").unwrap();
        }
        fs::write(root.join("healthy.pgn"), b"*").unwrap();
        let (before, _) =
            collect_tree_for_test(&authority, &workspace, &CancellationToken::new()).unwrap();
        let healthy = before
            .entries
            .iter()
            .find(|entry| entry.name == "healthy")
            .unwrap()
            .handle
            .clone();
        let blocked = before
            .entries
            .iter()
            .find(|entry| entry.name == "blocked")
            .unwrap();
        let mut retained = vec![blocked.handle.clone()];
        retained.extend(blocked.children.iter().map(|entry| entry.handle.clone()));
        fs::set_permissions(&child, fs::Permissions::from_mode(0o000)).unwrap();
        let listing = list_file_workspace_core(
            &workspace,
            &authority,
            &Arc::default(),
            &pgn::PgnRepository::default(),
            &CancellationToken::new(),
        )
        .await;
        fs::set_permissions(
            &child,
            fs::Permissions::from_mode(if directory_child { 0o700 } else { 0o600 }),
        )
        .unwrap();
        let listing = listing.unwrap();
        assert_eq!(
            listing
                .entries
                .iter()
                .find(|entry| entry.name == "healthy")
                .unwrap()
                .handle,
            healthy
        );
        if directory_child {
            assert_eq!(listing.unread.len(), 1);
            assert_eq!(listing.unread[0].category, ErrorCategory::Permission);
            assert_eq!(listing.unread[0].parent, None);
        } else {
            let blocked = listing
                .entries
                .iter()
                .find(|entry| entry.name == "blocked")
                .unwrap();
            assert_eq!(blocked.read_error, Some(ErrorCategory::Permission));
            assert_eq!(blocked.game_count, None);
            assert_eq!(blocked.handle, retained[0]);
        }
        let payload = serde_json::to_value(&listing).unwrap();
        assert!(payload["unread"][0].get("handle").is_none());
        assert!(payload["unread"][0].get("path").is_none());
        assert!(!payload.to_string().contains(root.to_str().unwrap()));
        authority
            .with_mut(|authority| {
                for handle in retained {
                    authority
                        .resolve(handle.path_ref(), PathOperation::ReadPgn, &[])
                        .unwrap();
                }
            })
            .unwrap();
    }
}

#[cfg(not(target_os = "macos"))]
#[tokio::test]
async fn listing_child_file_lossy_names_keep_two_read_error_rows() {
    use std::os::unix::{ffi::OsStringExt, fs::PermissionsExt};
    let (_directory, authority, workspace, root) = workspace_fixture();
    let names = [
        std::ffi::OsString::from_vec(vec![0x80, b'.', b'p', b'g', b'n']),
        std::ffi::OsString::from_vec(vec![0x81, b'.', b'p', b'g', b'n']),
    ];
    for name in &names {
        fs::write(root.join(name), b"*").unwrap();
        fs::set_permissions(root.join(name), fs::Permissions::from_mode(0o000)).unwrap();
    }
    let result = list_file_workspace_core(
        &workspace,
        &authority,
        &Arc::default(),
        &pgn::PgnRepository::default(),
        &CancellationToken::new(),
    )
    .await;
    for name in &names {
        fs::set_permissions(root.join(name), fs::Permissions::from_mode(0o600)).unwrap();
    }
    let listing = result.unwrap();
    assert_eq!(listing.entries.len(), 2);
    assert_eq!(listing.entries[0].name, listing.entries[1].name);
    assert_ne!(listing.entries[0].handle, listing.entries[1].handle);
    assert!(listing
        .entries
        .iter()
        .all(|entry| entry.read_error == Some(ErrorCategory::Permission)
            && entry.game_count.is_none()));
    assert!(!serde_json::to_string(&listing)
        .unwrap()
        .contains(root.to_str().unwrap()));
}

#[tokio::test]
async fn listing_child_sidecar_errors_keep_default_metadata_and_openable_games() {
    for (bytes, category) in [
        (b"not JSON".to_vec(), ErrorCategory::InvalidInput),
        (
            vec![b'x'; MAX_WORKSPACE_METADATA_BYTES + 1],
            ErrorCategory::ResourceLimit,
        ),
    ] {
        let (_directory, authority, workspace, root) = workspace_fixture();
        fs::write(root.join("a.pgn"), b"[Event \"A\"]\n\n*\n").unwrap();
        fs::write(root.join("a.info"), bytes).unwrap();
        let token = CancellationToken::new();
        let repository = pgn::PgnRepository::default();
        let listing =
            list_file_workspace_core(&workspace, &authority, &Arc::default(), &repository, &token)
                .await
                .unwrap();
        assert!(listing.unread.is_empty());
        let file = &listing.entries[0];
        assert_eq!(file.read_error, Some(category));
        assert_eq!(file.metadata, Some(WorkspaceMetadata::default()));
        assert_eq!(file.game_count, Some(1));
        let resolved = authority
            .with_mut(|authority| {
                authority.resolve(file.handle.path_ref(), PathOperation::ReadPgn, &[])
            })
            .unwrap()
            .unwrap();
        assert_eq!(
            pgn::read_games_core(resolved, 0, 0, &token, &repository)
                .await
                .unwrap()
                .len(),
            1
        );
    }
}

#[tokio::test]
async fn listing_child_sidecar_permission_still_confirms_and_counts_the_pgn() {
    use std::os::unix::fs::PermissionsExt;
    let (_directory, authority, workspace, root) = workspace_fixture();
    fs::write(root.join("a.pgn"), b"*").unwrap();
    let sidecar = root.join("a.info");
    fs::write(&sidecar, b"unread").unwrap();
    fs::set_permissions(&sidecar, fs::Permissions::from_mode(0o000)).unwrap();
    let result = list_file_workspace_core(
        &workspace,
        &authority,
        &Arc::default(),
        &pgn::PgnRepository::default(),
        &CancellationToken::new(),
    )
    .await;
    fs::set_permissions(&sidecar, fs::Permissions::from_mode(0o600)).unwrap();
    let listing = result.unwrap();
    assert!(listing.unread.is_empty());
    assert_eq!(listing.entries[0].game_count, Some(1));
    assert_eq!(
        listing.entries[0].metadata,
        Some(WorkspaceMetadata::default())
    );
    assert_eq!(
        listing.entries[0].read_error,
        Some(ErrorCategory::Permission)
    );
}

#[tokio::test]
async fn listing_child_invalid_scanner_data_keeps_handle_and_counts_siblings() {
    let (_directory, authority, workspace, root) = workspace_fixture();
    fs::write(root.join("bad.pgn"), b"[Event \"A\"]\n\n{ open\n").unwrap();
    fs::write(root.join("healthy.pgn"), b"*").unwrap();
    let listing = list_file_workspace_core(
        &workspace,
        &authority,
        &Arc::default(),
        &pgn::PgnRepository::default(),
        &CancellationToken::new(),
    )
    .await
    .unwrap();
    assert!(listing.unread.is_empty());
    let bad = listing
        .entries
        .iter()
        .find(|entry| entry.name == "bad")
        .unwrap();
    assert_eq!(bad.game_count, None);
    assert_eq!(bad.read_error, Some(ErrorCategory::Io));
    assert_eq!(
        listing
            .entries
            .iter()
            .find(|entry| entry.name == "healthy")
            .unwrap()
            .game_count,
        Some(1)
    );
    authority
        .with_mut(|authority| authority.resolve(bad.handle.path_ref(), PathOperation::ReadPgn, &[]))
        .unwrap()
        .unwrap();
}

#[test]
fn listing_child_listing_count_error_aborts_transient_and_unclassified_failures() {
    for error in [
        Error::Cancellation,
        Error::Conflict("replacement".into()),
        Error::from(std::io::Error::from(std::io::ErrorKind::NotFound)),
        Error::from(std::io::Error::from(std::io::ErrorKind::Other)),
        Error::ResourceLimit("directory bound".into())
            .with_root_failure(crate::error::RootFailure::TooLarge),
    ] {
        assert!(listing_count_error(error).is_err());
    }
    assert_eq!(
        listing_count_error(Error::ResourceLimit(pgn::COUNT_LIMIT_MESSAGE.into())).unwrap(),
        ErrorCategory::ResourceLimit
    );
}

#[test]
fn collect_tree_entries_matches_the_workspace_shape() {
    use std::os::unix::fs::symlink;
    #[cfg(not(target_os = "macos"))]
    use std::{
        ffi::OsString,
        os::unix::ffi::{OsStrExt, OsStringExt},
    };

    let (directory, authority, workspace, root) = workspace_fixture();
    fs::write(root.join("a.pgn"), b"*").unwrap();
    fs::write(
        root.join("a.info"),
        br#"{"type":"game","tags":["trusted"]}"#,
    )
    .unwrap();
    fs::write(root.join("B.PGN"), b"*").unwrap();
    // APFS cannot store non-UTF-8 file names
    #[cfg(not(target_os = "macos"))]
    let raw_first = OsString::from_vec(b"\x81.pgn".to_vec());
    // APFS cannot store non-UTF-8 file names
    #[cfg(not(target_os = "macos"))]
    let raw_second = OsString::from_vec(b"\x80_.pgn".to_vec());
    // APFS cannot store non-UTF-8 file names
    #[cfg(not(target_os = "macos"))]
    {
        fs::write(root.join(&raw_first), b"*").unwrap();
        fs::write(root.join(&raw_second), b"*").unwrap();
        let raw_order = [&raw_first, &raw_second];
        let lossy_order = raw_order
            .iter()
            .map(|name| name.to_string_lossy().into_owned())
            .collect::<Vec<_>>();
        let raw_cmp = raw_order[0].as_bytes().cmp(raw_order[1].as_bytes());
        let lossy_cmp = lossy_order[0].cmp(&lossy_order[1]);
        assert_ne!(raw_cmp, lossy_cmp);
    }
    fs::write(root.join("notes.txt"), b"notes").unwrap();
    let nested = root.join("nested");
    fs::create_dir(&nested).unwrap();
    fs::write(nested.join("inner.pgn"), b"*").unwrap();
    fs::create_dir(root.join(TRASH_DIRECTORY)).unwrap();
    fs::create_dir(nested.join(TRASH_DIRECTORY)).unwrap();
    let outside = directory.path().join("outside");
    fs::create_dir(&outside).unwrap();
    symlink(root.join("a.pgn"), root.join("linked.pgn")).unwrap();
    symlink(&outside, root.join("linked-dir")).unwrap();
    let fifo = root.join("f.pgn");
    let status = std::process::Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap();
    assert!(status.success());

    let (entries, missing) =
        collect_tree_for_test(&authority, &workspace, &CancellationToken::new()).unwrap();
    let top_names = entries
        .entries
        .iter()
        .map(|entry| entry.name.as_str())
        .collect::<Vec<_>>();
    // APFS cannot store non-UTF-8 file names
    #[cfg(not(target_os = "macos"))]
    let expected_top_names = ["B.PGN", "a", "nested", "�_", "�"];
    // APFS cannot store non-UTF-8 file names
    #[cfg(target_os = "macos")]
    let expected_top_names = ["B.PGN", "a", "nested"];
    assert_eq!(top_names, expected_top_names);
    let a_entry = entries
        .entries
        .iter()
        .find(|entry| entry.name == "a")
        .unwrap();
    assert_eq!(a_entry.kind, WorkspaceEntryKind::File);
    assert_eq!(a_entry.metadata.as_ref().unwrap().tags, ["trusted"]);
    let nested_entry = entries
        .entries
        .iter()
        .find(|entry| entry.name == "nested")
        .unwrap();
    assert_eq!(nested_entry.kind, WorkspaceEntryKind::Directory);
    assert_eq!(nested_entry.children.len(), 1);
    assert_eq!(nested_entry.children[0].name, "inner");
    assert_eq!(nested_entry.children[0].kind, WorkspaceEntryKind::File);

    fn flatten<'a>(entries: &'a [WorkspaceEntry], out: &mut Vec<&'a WorkspaceEntry>) {
        for entry in entries {
            out.push(entry);
            flatten(&entry.children, out);
        }
    }
    let mut listed = Vec::new();
    flatten(&entries.entries, &mut listed);
    // APFS cannot store non-UTF-8 file names
    #[cfg(not(target_os = "macos"))]
    let expected_missing = 5;
    // APFS cannot store non-UTF-8 file names
    #[cfg(target_os = "macos")]
    let expected_missing = 3;
    assert_eq!(missing.len(), expected_missing);
    let listed_files = listed
        .iter()
        .filter(|entry| entry.kind == WorkspaceEntryKind::File)
        .collect::<Vec<_>>();
    assert_eq!(listed_files.len(), missing.len());
    assert!(listed_files
        .iter()
        .all(|entry| missing.iter().any(|handle| handle == &entry.handle)));
    assert!(missing
        .iter()
        .all(|handle| { missing.iter().filter(|other| *other == handle).count() == 1 }));
    let mut guard = authority.raw_for_test().lock().unwrap();
    let authority = guard.as_mut().unwrap();
    let snapshot = authority.persistent_snapshot_for_test();
    // APFS cannot store non-UTF-8 file names
    #[cfg(not(target_os = "macos"))]
    let expected_paths = [
        root.join("a.pgn"),
        root.join("B.PGN"),
        root.join(&raw_first),
        root.join(&raw_second),
        nested.join("inner.pgn"),
    ];
    // APFS cannot store non-UTF-8 file names
    #[cfg(target_os = "macos")]
    let expected_paths = [
        root.join("a.pgn"),
        root.join("B.PGN"),
        nested.join("inner.pgn"),
    ];
    // APFS cannot store non-UTF-8 file names
    #[cfg(not(target_os = "macos"))]
    let expected_entries = [
        (root.join("a.pgn"), "a".to_string()),
        (root.join("B.PGN"), "B.PGN".to_string()),
        (root.join(&raw_first), "�".to_string()),
        (root.join(&raw_second), "�_".to_string()),
        (nested.clone(), "nested".to_string()),
        (nested.join("inner.pgn"), "inner".to_string()),
    ];
    // APFS cannot store non-UTF-8 file names
    #[cfg(target_os = "macos")]
    let expected_entries = [
        (root.join("a.pgn"), "a".to_string()),
        (root.join("B.PGN"), "B.PGN".to_string()),
        (nested.clone(), "nested".to_string()),
        (nested.join("inner.pgn"), "inner".to_string()),
    ];
    for entry in &listed {
        let (path, _) = expected_entries
            .iter()
            .find(|(_, display)| display == &entry.name)
            .unwrap();
        assert_eq!(entry.last_modified, mtime_seconds(path));
    }
    for entry in &listed_files {
        let resolved = authority
            .resolve(entry.handle.path_ref(), PathOperation::ReadPgn, &[])
            .unwrap();
        let path = expected_paths
            .iter()
            .find(|path| {
                let filename = path.file_name().unwrap().to_string_lossy();
                let display = if filename.ends_with(".pgn") {
                    filename.trim_end_matches(".pgn").to_string()
                } else {
                    filename.into_owned()
                };
                display == entry.name
            })
            .unwrap();
        use std::os::unix::fs::MetadataExt;
        let metadata = fs::symlink_metadata(path).unwrap();
        let identity = (metadata.dev(), metadata.ino());
        assert!(snapshot
            .iter()
            .any(|(_, observed, is_dir)| { !*is_dir && *observed == identity }));
        assert_eq!(entry.last_modified, mtime_seconds(path));
        let _ = resolved;
    }
    assert!(missing
        .iter()
        .all(|handle| { listed_files.iter().any(|entry| entry.handle == *handle) }));
}

#[test]
fn directory_listing_bound_workspace_counts_dropped_names_without_registry_writes(
) -> Result<(), Error> {
    let (_directory, registry, workspace, root) = workspace_fixture();
    let before = registry
        .raw_for_test()
        .lock()
        .unwrap()
        .as_ref()
        .ok_or_else(|| Error::Conflict("test authority missing".into()))?
        .persistent_snapshot_for_test();
    for index in 0..MAX_DIRECTORY_LISTING_ENTRIES {
        fs::write(root.join(format!("{index}.txt")), b"")?;
    }
    assert!(
        collect_tree_for_test(&registry, &workspace, &CancellationToken::new())?
            .0
            .entries
            .is_empty()
    );
    fs::write(root.join("overflow.pgn"), b"*")?;
    assert!(matches!(
        collect_tree_for_test(&registry, &workspace, &CancellationToken::new()),
        Err(ref error) if matches!(error.unlabelled(), Error::ResourceLimit(_))
    ));
    assert_eq!(
        registry
            .raw_for_test()
            .lock()
            .unwrap()
            .as_ref()
            .ok_or_else(|| Error::Conflict("test authority missing".into()))?
            .persistent_snapshot_for_test(),
        before
    );
    Ok(())
}

#[test]
fn directory_listing_bound_workspace_listing_child_staged_nodes_are_bounded_across_directories(
) -> Result<(), Error> {
    let (_directory, registry, workspace, root) = workspace_fixture();
    let before = registry
        .raw_for_test()
        .lock()
        .unwrap()
        .as_ref()
        .ok_or_else(|| Error::Conflict("test authority missing".into()))?
        .persistent_snapshot_for_test();
    for name in ["a", "b"] {
        let sub = root.join(name);
        fs::create_dir(&sub)?;
        for index in 0..MAX_DIRECTORY_LISTING_ENTRIES / 2 {
            fs::write(sub.join(format!("{index}.pgn")), b"*")?;
        }
    }
    assert!(matches!(
        collect_tree_for_test(&registry, &workspace, &CancellationToken::new()),
        Err(ref error) if matches!(error.unlabelled(), Error::ResourceLimit(_))
    ));
    assert_eq!(
        registry
            .raw_for_test()
            .lock()
            .unwrap()
            .as_ref()
            .ok_or_else(|| Error::Conflict("test authority missing".into()))?
            .persistent_snapshot_for_test(),
        before
    );
    Ok(())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn directory_listing_bound_workspace_listing_child_count_failure_and_late_cancellation_keep_snapshot(
) -> Result<(), Box<dyn std::error::Error>> {
    for cancel_count in [false, true] {
        let (_directory, registry, workspace, root) = workspace_fixture();
        let registry = Arc::new(registry);
        fs::write(root.join("old.pgn"), b"*")?;
        collect_tree_for_test(&registry, &workspace, &CancellationToken::new())?;
        fs::remove_file(root.join("old.pgn"))?;
        fs::write(root.join("new.pgn"), b"*")?;
        let repository = pgn::PgnRepository::default();
        let (hook, entered, release) = pgn::BoundedHook::new();
        repository.set_count_hook(Some(hook))?;
        let token = CancellationToken::new();
        let task = tokio::spawn({
            let registry = registry.clone();
            let workspace = workspace.clone();
            let repository = repository.clone();
            let token = token.clone();
            async move {
                list_file_workspace_core(
                    &workspace,
                    &registry,
                    &Arc::default(),
                    &repository,
                    &token,
                )
                .await
            }
        });
        tokio::time::timeout(Duration::from_secs(5), entered).await??;
        let snapshot = registry
            .raw_for_test()
            .lock()
            .unwrap()
            .as_ref()
            .ok_or_else(|| Error::Conflict("test authority missing".into()))?
            .persistent_snapshot_for_test();
        assert!(snapshot.iter().any(|(name, _, _)| name == "new"));
        assert!(!snapshot.iter().any(|(name, _, _)| name == "old"));
        if cancel_count {
            token.cancel();
        } else {
            fs::write(root.join("new.pgn"), b"[Event \"A\"]\n\n1. e4 {\n")?;
        }
        release.send(())?;
        let result = task.await?;
        if cancel_count {
            assert!(matches!(result, Err(Error::Cancellation)), "{result:?}");
        } else {
            let listing = result?;
            assert_eq!(listing.entries[0].game_count, None);
            assert_eq!(listing.entries[0].read_error, Some(ErrorCategory::Io));
        }
        assert_eq!(
            registry
                .raw_for_test()
                .lock()
                .unwrap()
                .as_ref()
                .ok_or_else(|| Error::Conflict("test authority missing".into()))?
                .persistent_snapshot_for_test(),
            snapshot
        );
    }
    Ok(())
}

#[test]
fn directory_listing_bound_workspace_snapshot_retires_missing_preserves_trash_and_concurrent_create(
) -> Result<(), Error> {
    let (_directory, registry, workspace, root) = workspace_fixture();
    let registry = Arc::new(registry);
    fs::write(root.join("removed.pgn"), b"*")?;
    collect_tree_for_test(&registry, &workspace, &CancellationToken::new())?;
    fs::remove_file(root.join("removed.pgn"))?;
    fs::create_dir(root.join(TRASH_DIRECTORY))?;
    let trash_file = root.join(TRASH_DIRECTORY).join("hidden.pgn");
    fs::write(&trash_file, b"*")?;
    let file_stat = fs::metadata(&trash_file)?;
    let parent_stat = fs::metadata(root.join(TRASH_DIRECTORY))?;
    let trash_handle = registry
        .raw_for_test()
        .lock()
        .unwrap()
        .as_mut()
        .ok_or_else(|| Error::Conflict("test authority missing".into()))?
        .register_workspace_child_observed_with_parent(
            &workspace,
            &[TRASH_DIRECTORY.into(), "hidden.pgn".into()],
            "hidden",
            IdentityBinding::from_pairs(
                (file_stat.dev(), file_stat.ino()),
                (parent_stat.dev(), parent_stat.ino()),
            ),
            false,
            PathOperation::ReadPgn,
        )?;
    let registry_for_hook = registry.clone();
    let workspace_for_hook = workspace.clone();
    let root_for_hook = root.clone();
    set_capability_directory_post_entries_hook(Some(Box::new(move || {
        let created = (|| -> Result<(), Error> {
            fs::write(root_for_hook.join("late.pgn"), b"*")?;
            let stat = fs::metadata(root_for_hook.join("late.pgn"))?;
            let parent = fs::metadata(&root_for_hook)?;
            registry_for_hook
                .raw_for_test()
                .lock()
                .unwrap()
                .as_mut()
                .ok_or_else(|| Error::Conflict("test authority missing".into()))?
                .register_workspace_child_observed_with_parent(
                    &workspace_for_hook,
                    &["late.pgn".into()],
                    "late",
                    IdentityBinding::from_pairs(
                        (stat.dev(), stat.ino()),
                        (parent.dev(), parent.ino()),
                    ),
                    false,
                    PathOperation::ReadPgn,
                )?;
            Ok(())
        })();
        assert!(created.is_ok(), "{created:?}");
    })));
    let result = collect_tree_for_test(&registry, &workspace, &CancellationToken::new());
    set_capability_directory_post_entries_hook(None);
    assert!(result?.0.entries.is_empty());
    let mut lock = registry.raw_for_test().lock().unwrap();
    let authority = lock
        .as_mut()
        .ok_or_else(|| Error::Conflict("test authority missing".into()))?;
    let snapshot = authority.persistent_snapshot_for_test();
    assert!(!snapshot.iter().any(|(name, _, _)| name == "removed"));
    assert!(snapshot.iter().any(|(name, _, _)| name == "late"));
    assert!(authority
        .resolve(trash_handle.path_ref(), PathOperation::ReadPgn, &[])
        .is_ok());
    Ok(())
}

fn mtime_seconds(path: &Path) -> i64 {
    use std::os::unix::fs::MetadataExt;
    fs::symlink_metadata(path).unwrap().mtime()
}

#[test]
fn collect_tree_entries_lists_a_workspace_under_a_symlinked_ancestor() {
    use std::os::unix::fs::symlink;
    let directory = tempfile::tempdir().unwrap();
    let real = directory.path().join("real");
    let link = directory.path().join("link");
    let root = real.join("workspace");
    fs::create_dir_all(&root).unwrap();
    symlink(&real, &link).unwrap();
    fs::write(root.join("a.pgn"), b"*").unwrap();
    let mut authority = PathAuthority::open_with_clock(
        directory.path().join("registry.json"),
        vec![],
        Arc::new(SystemClock),
        2,
    )
    .unwrap();
    let id = authority
        .migrate_legacy_os_path(
            link.join("workspace").into_os_string(),
            "workspace",
            PathClass::PersistentCustomRoot,
            vec![PathOperation::ReadPgn],
        )
        .unwrap()
        .id;
    let workspace = FileWorkspaceHandle::new(id);
    let authority = SharedPathAuthority::installed(authority);
    let (entries, _) =
        collect_tree_for_test(&authority, &workspace, &CancellationToken::new()).unwrap();
    assert_eq!(entries.entries[0].name, "a");
}

#[test]
fn collect_tree_entries_refuses_a_directory_swapped_mid_walk() {
    use std::os::unix::fs::symlink;
    let (_directory, authority, workspace, root) = workspace_fixture();
    let sub = root.join("sub");
    let outside = root.join("outside");
    fs::create_dir(&sub).unwrap();
    fs::create_dir(&outside).unwrap();
    fs::write(outside.join("leak.pgn"), b"*").unwrap();
    let old = root.join("sub-old");
    let sub_for_hook = sub.clone();
    let outside_for_hook = outside.clone();
    set_capability_child_pre_open_hook(Some(Box::new(move || {
        fs::rename(&sub_for_hook, &old).unwrap();
        symlink(&outside_for_hook, &sub_for_hook).unwrap();
    })));
    let result = collect_tree_for_test(&authority, &workspace, &CancellationToken::new());
    set_capability_child_pre_open_hook(None);
    assert!(matches!(result, Err(Error::Conflict(_))), "{result:?}");
    use std::os::unix::fs::MetadataExt;
    let outside_identity = (
        fs::symlink_metadata(&outside).unwrap().dev(),
        fs::symlink_metadata(&outside).unwrap().ino(),
    );
    let leak_identity = (
        fs::symlink_metadata(outside.join("leak.pgn"))
            .unwrap()
            .dev(),
        fs::symlink_metadata(outside.join("leak.pgn"))
            .unwrap()
            .ino(),
    );
    let snapshot = authority
        .raw_for_test()
        .lock()
        .unwrap()
        .as_ref()
        .unwrap()
        .persistent_snapshot_for_test();
    assert!(!snapshot
        .iter()
        .any(|(_, identity, _)| { *identity == outside_identity || *identity == leak_identity }));
}

#[test]
fn collect_tree_entries_never_returns_metadata_from_a_replaced_parent() {
    let (directory, authority, workspace, root) = workspace_fixture();
    let sub = root.join("sub");
    fs::create_dir(&sub).unwrap();
    let pgn = sub.join("a.pgn");
    fs::write(&pgn, b"*").unwrap();
    let trusted_sidecar = br#"{"type":"game","tags":["trusted"]}"#.to_vec();
    fs::write(sub.join("a.info"), &trusted_sidecar).unwrap();
    let opened_sidecar = Arc::new(Mutex::new(None::<Vec<u8>>));
    let opened_sidecar_for_hook = Arc::clone(&opened_sidecar);
    set_workspace_metadata_post_open_hook(Some(Box::new(move |file| {
        let length = file.metadata().unwrap().len() as usize;
        let mut bytes = vec![0; length];
        let mut offset = 0;
        while offset < bytes.len() {
            let read = file.read_at(&mut bytes[offset..], offset as u64).unwrap();
            if read == 0 {
                bytes.truncate(offset);
                break;
            }
            offset += read;
        }
        *opened_sidecar_for_hook.lock().unwrap() = Some(bytes);
    })));
    let replacement_ran = Arc::new(AtomicBool::new(false));
    let replacement_ran_for_hook = Arc::clone(&replacement_ran);
    let sub_for_hook = sub.clone();
    let moved = directory.path().join("sub-old");
    set_workspace_metadata_pre_open_hook(Some(Box::new(move || {
        replacement_ran_for_hook.store(true, Ordering::SeqCst);
        fs::rename(&sub_for_hook, &moved).unwrap();
        fs::create_dir(&sub_for_hook).unwrap();
        fs::hard_link(moved.join("a.pgn"), sub_for_hook.join("a.pgn")).unwrap();
        fs::write(
            sub_for_hook.join("a.info"),
            br#"{"type":"game","tags":["attacker"]}"#,
        )
        .unwrap();
    })));
    let result = collect_tree_for_test(&authority, &workspace, &CancellationToken::new());
    set_workspace_metadata_pre_open_hook(None);
    set_workspace_metadata_post_open_hook(None);
    assert!(replacement_ran.load(Ordering::SeqCst));
    let recorded_sidecar = opened_sidecar.lock().unwrap().clone();
    assert!(
        recorded_sidecar.is_some(),
        "metadata sidecar post-open hook did not fire"
    );
    assert_eq!(
        recorded_sidecar.as_deref(),
        Some(trusted_sidecar.as_slice())
    );
    match result {
        Ok((entries, _)) => {
            let metadata = entries
                .entries
                .iter()
                .find(|entry| entry.name == "sub")
                .and_then(|entry| entry.children.iter().find(|child| child.name == "a"))
                .and_then(|entry| entry.metadata.as_ref())
                .unwrap();
            assert_eq!(metadata.tags, ["trusted"]);
        }
        Err(Error::Conflict(_)) => {}
        Err(error) => panic!("unexpected error: {error:?}"),
    }
}

#[test]
fn collect_tree_entries_refuses_a_pgn_replaced_after_enumeration() {
    let (_directory, authority, workspace, root) = workspace_fixture();
    let pgn = root.join("a.pgn");
    fs::write(&pgn, b"*").unwrap();
    let pgn_for_hook = pgn.clone();
    set_capability_directory_post_entries_hook(Some(Box::new(move || {
        let replacement = pgn_for_hook.with_extension("replacement");
        fs::write(&replacement, b"replacement").unwrap();
        fs::rename(&replacement, &pgn_for_hook).unwrap();
    })));
    let result = collect_tree_for_test(&authority, &workspace, &CancellationToken::new());
    set_capability_directory_post_entries_hook(None);
    assert!(matches!(result, Err(Error::Conflict(_))), "{result:?}");
    assert!(!authority
        .raw_for_test()
        .lock()
        .unwrap()
        .as_ref()
        .unwrap()
        .persistent_snapshot_for_test()
        .iter()
        .any(|(name, _, _)| name == "a"));
}

#[test]
fn collect_tree_entries_refuses_an_entry_replaced_before_registration() {
    let (_directory, authority, workspace, root) = workspace_fixture();
    let pgn = root.join("a.pgn");
    fs::write(&pgn, b"*").unwrap();
    let before = authority
        .raw_for_test()
        .lock()
        .unwrap()
        .as_ref()
        .unwrap()
        .persistent_snapshot_for_test();
    let replacement = root.join("a.replacement");
    let pgn_for_hook = pgn.clone();
    set_workspace_listing_pre_confirm_hook(Some(Box::new(move |_| {
        fs::rename(&pgn_for_hook, &replacement).unwrap();
        fs::write(&pgn_for_hook, b"replacement").unwrap();
    })));
    let result = collect_tree_for_test(&authority, &workspace, &CancellationToken::new());
    set_workspace_listing_pre_confirm_hook(None);
    assert!(matches!(result, Err(Error::Conflict(_))));
    assert_eq!(
        authority
            .raw_for_test()
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .persistent_snapshot_for_test(),
        before
    );

    let (_directory, authority, workspace, root) = workspace_fixture();
    let sub = root.join("sub");
    fs::create_dir(&sub).unwrap();
    fs::write(sub.join("inner.pgn"), b"*").unwrap();
    let before = authority
        .raw_for_test()
        .lock()
        .unwrap()
        .as_ref()
        .unwrap()
        .persistent_snapshot_for_test();
    let sub_for_hook = sub.clone();
    set_workspace_listing_pre_confirm_hook(Some(Box::new(move |entry| {
        if entry.name == "sub" {
            fs::rename(&sub_for_hook, root.join("sub-old")).unwrap();
            fs::create_dir(&sub_for_hook).unwrap();
        }
    })));
    let result = collect_tree_for_test(&authority, &workspace, &CancellationToken::new());
    set_workspace_listing_pre_confirm_hook(None);
    assert!(matches!(result, Err(Error::Conflict(_))));
    let after = authority
        .raw_for_test()
        .lock()
        .unwrap()
        .as_ref()
        .unwrap()
        .persistent_snapshot_for_test();
    assert_eq!(after, before);
    assert!(!after
        .iter()
        .any(|(name, _, is_dir)| name == "inner" && !*is_dir));
}

#[test]
fn collect_tree_entries_listing_child_omits_vanished_names_and_retires_ids() {
    for nested in [false, true] {
        let (_directory, authority, workspace, root) = workspace_fixture();
        let parent = if nested {
            root.join("sub")
        } else {
            root.clone()
        };
        if nested {
            fs::create_dir(&parent).unwrap();
        }
        let pgn = parent.join("a.pgn");
        fs::write(&pgn, b"*").unwrap();
        fs::write(parent.join("sibling.pgn"), b"*").unwrap();
        collect_tree_for_test(&authority, &workspace, &CancellationToken::new()).unwrap();
        let pgn_for_hook = pgn.clone();
        crate::infra::fs::set_read_directory_pre_stat_hook(Some(Box::new(move |name| {
            if name == OsStr::new("a.pgn") {
                fs::remove_file(&pgn_for_hook).unwrap();
            }
        })));
        let result = collect_tree_for_test(&authority, &workspace, &CancellationToken::new());
        crate::infra::fs::set_read_directory_pre_stat_hook(None);
        let (listing, _) = result.unwrap();
        assert!(listing.unread.is_empty());
        let children = if nested {
            &listing.entries[0].children
        } else {
            &listing.entries
        };
        assert_eq!(children.len(), 1);
        assert_eq!(children[0].name, "sibling");
        let after = authority
            .raw_for_test()
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .persistent_snapshot_for_test();
        assert!(!after.iter().any(|(name, _, _)| name == "a"));
        assert!(after.iter().any(|(name, _, _)| name == "sibling"));
        assert_eq!(after.iter().any(|(name, _, _)| name == "sub"), nested);
    }
}
#[test]
fn collect_tree_entries_cancels_after_an_empty_snapshot() {
    let (_directory, authority, workspace, root) = workspace_fixture();
    fs::create_dir(root.join(TRASH_DIRECTORY)).unwrap();
    let token = CancellationToken::new();
    let cancel = token.clone();
    set_capability_directory_post_entries_hook(Some(Box::new(move || cancel.cancel())));
    let result = collect_tree_for_test(&authority, &workspace, &token);
    set_capability_directory_post_entries_hook(None);
    assert!(matches!(result, Err(Error::Cancellation)));
}

#[test]
fn collect_tree_entries_cancels_between_directories() {
    let (_directory, authority, workspace, root) = workspace_fixture();
    fs::create_dir(root.join("sub")).unwrap();
    let before = authority
        .raw_for_test()
        .lock()
        .unwrap()
        .as_ref()
        .unwrap()
        .persistent_snapshot_for_test();
    let token = CancellationToken::new();
    let cancel = token.clone();
    set_capability_directory_post_entries_hook(Some(Box::new(move || cancel.cancel())));
    let result = collect_tree_for_test(&authority, &workspace, &token);
    set_capability_directory_post_entries_hook(None);
    assert!(matches!(result, Err(Error::Cancellation)));
    assert_eq!(
        authority
            .raw_for_test()
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .persistent_snapshot_for_test(),
        before
    );
}

#[test]
fn collect_tree_entries_lists_a_pre_epoch_entry_with_its_negative_timestamp() {
    // F2. `listed_mtime` used to reject a negative `modified_seconds`, which failed the whole
    // workspace listing over one old file. Both platforms legitimately produce one: unix
    // `st_mtime` is signed, and the Windows `LastWriteTime` FILETIME converts below the epoch
    // through `filetime_to_unix_seconds`. The renderer reads `lastModified` as a plain number
    // of Unix seconds, so a negative value is renderable and must be listed, not refused.
    let old = std::time::SystemTime::UNIX_EPOCH - Duration::from_secs(1);

    let (_directory, authority, workspace, root) = workspace_fixture();
    let pgn = root.join("old.pgn");
    fs::write(&pgn, b"*").unwrap();
    fs::OpenOptions::new()
        .write(true)
        .open(&pgn)
        .unwrap()
        .set_modified(old)
        .unwrap();
    let (entries, _) = collect_tree_for_test(&authority, &workspace, &CancellationToken::new())
        .expect("a pre-1970 PGN must be listed, not refused");
    let listed = entries
        .entries
        .iter()
        .find(|entry| entry.name == "old")
        .expect("the pre-1970 PGN must appear in the tree");
    assert_eq!(listed.kind, WorkspaceEntryKind::File);
    assert_eq!(listed.last_modified, -1);

    let (_directory, authority, workspace, root) = workspace_fixture();
    let sub = root.join("sub");
    fs::create_dir(&sub).unwrap();
    fs::write(sub.join("a.pgn"), b"*").unwrap();
    fs::File::open(&sub).unwrap().set_modified(old).unwrap();
    let (entries, _) = collect_tree_for_test(&authority, &workspace, &CancellationToken::new())
        .expect("a pre-1970 directory must be listed, not refused");
    let listed = entries
        .entries
        .iter()
        .find(|entry| entry.name == "sub")
        .expect("the pre-1970 directory must appear in the tree");
    assert_eq!(listed.kind, WorkspaceEntryKind::Directory);
    assert_eq!(listed.last_modified, -1);
    assert_eq!(listed.children.len(), 1);
    assert_eq!(listed.children[0].name, "a");
    let after = authority
        .raw_for_test()
        .lock()
        .unwrap()
        .as_ref()
        .unwrap()
        .persistent_snapshot_for_test();
    assert!(after
        .iter()
        .any(|(name, _, _)| name == "sub" || name == "a"));

    // A non-PGN entry stays skipped regardless of its timestamp.
    let (_directory, authority, workspace, root) = workspace_fixture();
    let notes = root.join("notes.txt");
    fs::write(&notes, b"notes").unwrap();
    fs::OpenOptions::new()
        .write(true)
        .open(&notes)
        .unwrap()
        .set_modified(old)
        .unwrap();
    let (entries, _) = collect_tree_for_test(&authority, &workspace, &CancellationToken::new())
        .expect("a non-PGN entry is skipped, not refused");
    assert!(entries.entries.is_empty(), "{entries:?}");
}

#[test]
fn directory_listing_bound_workspace_listing_child_depth_still_wins() {
    let (_directory, authority, workspace, root) = workspace_fixture();
    let mut current = root;
    for index in 0..MAX_WORKSPACE_LISTING_DEPTH {
        current = current.join(format!("d{index}"));
        fs::create_dir(&current).unwrap();
    }
    let result = collect_tree_for_test(&authority, &workspace, &CancellationToken::new());
    let (entries, _) = result.unwrap();
    let mut cursor = &entries.entries[0];
    for index in 1..MAX_WORKSPACE_LISTING_DEPTH {
        cursor = &cursor.children[0];
        assert_eq!(cursor.name, format!("d{index}"));
    }
    assert_eq!(cursor.name, format!("d{}", MAX_WORKSPACE_LISTING_DEPTH - 1));
    let (_directory, authority, workspace, root) = workspace_fixture();
    let mut current = root;
    for index in 0..=MAX_WORKSPACE_LISTING_DEPTH {
        current = current.join(format!("d{index}"));
        fs::create_dir(&current).unwrap();
    }
    let before = authority
        .raw_for_test()
        .lock()
        .unwrap()
        .as_ref()
        .unwrap()
        .persistent_snapshot_for_test();
    assert!(matches!(
        collect_tree_for_test(&authority, &workspace, &CancellationToken::new()),
        Err(ref error) if matches!(error.unlabelled(), Error::ResourceLimit(_))
    ));
    assert_eq!(
        authority
            .raw_for_test()
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .persistent_snapshot_for_test(),
        before
    );
}

#[test]
fn collect_tree_entries_returns_refusing_handles_for_entries_replaced_after_confirmation() {
    use std::os::unix::fs::symlink;
    let (directory, authority, workspace, root) = workspace_fixture();
    let a = root.join("a.pgn");
    let b = root.join("b.pgn");
    let c = root.join("c.pgn");
    let deep = root.join("deep");
    let sub = root.join("sub");
    fs::write(&a, b"a").unwrap();
    fs::write(&b, b"b").unwrap();
    fs::write(&c, b"c").unwrap();
    fs::create_dir(&deep).unwrap();
    fs::write(deep.join("d.pgn"), b"d").unwrap();
    fs::create_dir(&sub).unwrap();
    fs::write(sub.join("inner.pgn"), b"inner").unwrap();
    let outside = directory.path().join("outside");
    fs::create_dir(&outside).unwrap();
    let counter = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let counter_for_hook = Arc::clone(&counter);
    set_workspace_listing_pre_register_hook(Some(Box::new(move || {
        match counter_for_hook.fetch_add(1, std::sync::atomic::Ordering::SeqCst) {
            0 => {
                fs::rename(&a, root.join("a-old.pgn")).unwrap();
                fs::write(&a, b"replacement").unwrap();
            }
            1 => {
                fs::rename(&b, root.join("b-old.pgn")).unwrap();
                fs::create_dir(&b).unwrap();
            }
            2 => {
                fs::remove_file(&c).unwrap();
            }
            3 => {
                fs::rename(&deep, root.join("deep-old")).unwrap();
                fs::hard_link(root.join("deep-old/d.pgn"), outside.join("d.pgn")).unwrap();
                symlink(&outside, &deep).unwrap();
            }
            5 => {
                fs::rename(&sub, root.join("sub-old")).unwrap();
                fs::create_dir(&sub).unwrap();
            }
            _ => {}
        }
    })));
    let result = collect_tree_for_test(&authority, &workspace, &CancellationToken::new());
    set_workspace_listing_pre_register_hook(None);
    let (entries, _) = result.unwrap();
    assert_eq!(entries.entries.len(), 5);
    assert_eq!(
        entries
            .entries
            .iter()
            .map(|entry| entry.name.as_str())
            .collect::<Vec<_>>(),
        ["a", "b", "c", "deep", "sub"]
    );
    for name in ["a", "b", "c"] {
        let entry = entries
            .entries
            .iter()
            .find(|entry| entry.name == name)
            .unwrap();
        assert_eq!(entry.kind, WorkspaceEntryKind::File);
        assert!(entry.children.is_empty());
    }
    let deep_entry = entries
        .entries
        .iter()
        .find(|entry| entry.name == "deep")
        .unwrap();
    assert_eq!(deep_entry.kind, WorkspaceEntryKind::Directory);
    assert_eq!(
        deep_entry
            .children
            .iter()
            .map(|entry| entry.name.as_str())
            .collect::<Vec<_>>(),
        ["d"]
    );
    let sub_entry = entries
        .entries
        .iter()
        .find(|entry| entry.name == "sub")
        .unwrap();
    assert_eq!(sub_entry.kind, WorkspaceEntryKind::Directory);
    assert_eq!(
        sub_entry
            .children
            .iter()
            .map(|entry| entry.name.as_str())
            .collect::<Vec<_>>(),
        ["inner"]
    );
    let mut authority = authority.raw_for_test().lock().unwrap();
    fn assert_refusing(authority: &mut PathAuthority, entries: &[WorkspaceEntry]) {
        for entry in entries {
            assert!(
                authority
                    .resolve(entry.handle.path_ref(), PathOperation::ReadPgn, &[])
                    .is_err(),
                "{} should refuse after replacement",
                entry.name
            );
            assert_refusing(authority, &entry.children);
        }
    }
    assert_refusing(authority.as_mut().unwrap(), &entries.entries);
}

#[test]
fn directory_listing_bound_workspace_cancellation_does_not_publish_a_prefix() {
    let (_directory, authority, workspace, root) = workspace_fixture();
    fs::write(root.join("a.pgn"), b"*").unwrap();
    fs::write(root.join("b.pgn"), b"*").unwrap();
    let token = CancellationToken::new();
    let cancel = token.clone();
    let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let calls_for_hook = Arc::clone(&calls);
    set_workspace_listing_pre_register_hook(Some(Box::new(move || {
        if calls_for_hook.fetch_add(1, std::sync::atomic::Ordering::SeqCst) == 0 {
            cancel.cancel();
        }
    })));
    let result = collect_tree_for_test(&authority, &workspace, &token);
    set_workspace_listing_pre_register_hook(None);
    assert!(matches!(result, Err(Error::Cancellation)));
    let snapshot = authority
        .raw_for_test()
        .lock()
        .unwrap()
        .as_ref()
        .unwrap()
        .persistent_snapshot_for_test();
    assert!(!snapshot
        .iter()
        .any(|(name, _, is_dir)| name == "a" && !*is_dir));
    assert!(!snapshot
        .iter()
        .any(|(name, _, is_dir)| name == "b" && !*is_dir));

    let (_directory, authority, workspace, root) = workspace_fixture();
    let sub = root.join("sub");
    fs::create_dir(&sub).unwrap();
    fs::write(sub.join("inner.pgn"), b"*").unwrap();
    fs::write(sub.join("other.pgn"), b"*").unwrap();
    let token = CancellationToken::new();
    let cancel = token.clone();
    let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let calls_for_hook = Arc::clone(&calls);
    set_workspace_listing_pre_register_hook(Some(Box::new(move || {
        if calls_for_hook.fetch_add(1, std::sync::atomic::Ordering::SeqCst) == 1 {
            cancel.cancel();
        }
    })));
    let result = collect_tree_for_test(&authority, &workspace, &token);
    set_workspace_listing_pre_register_hook(None);
    assert!(matches!(result, Err(Error::Cancellation)));
    let snapshot = authority
        .raw_for_test()
        .lock()
        .unwrap()
        .as_ref()
        .unwrap()
        .persistent_snapshot_for_test();
    assert!(!snapshot
        .iter()
        .any(|(name, _, is_dir)| name == "inner" && !*is_dir));
    assert!(!snapshot
        .iter()
        .any(|(name, _, is_dir)| name == "other" && !*is_dir));
}

#[test]
fn directory_listing_bound_workspace_snapshot_is_one_commit() -> Result<(), Error> {
    use crate::infra::fs::{
        set_test_atomic_file_injector, AtomicFileFaultPoint, AtomicWriterInjector,
    };
    struct SnapshotFault {
        uncertain: bool,
        writes: std::sync::atomic::AtomicUsize,
    }
    impl AtomicWriterInjector for SnapshotFault {
        fn inject(&self, point: AtomicFileFaultPoint) -> std::io::Result<()> {
            if point == AtomicFileFaultPoint::Write {
                self.writes.fetch_add(1, Ordering::SeqCst);
            }
            if point
                == if self.uncertain {
                    AtomicFileFaultPoint::ParentSync
                } else {
                    AtomicFileFaultPoint::Write
                }
            {
                return Err(std::io::Error::other("snapshot persistence fault"));
            }
            Ok(())
        }
    }
    for uncertain in [false, true] {
        let (_directory, registry, workspace, root) = workspace_fixture();
        for name in ["a.pgn", "b.pgn", "c.pgn"] {
            fs::write(root.join(name), b"*")?;
        }
        let injector = Arc::new(SnapshotFault {
            uncertain,
            writes: std::sync::atomic::AtomicUsize::new(0),
        });
        set_test_atomic_file_injector(Some(injector.clone()));
        let result = collect_tree_for_test(&registry, &workspace, &CancellationToken::new());
        set_test_atomic_file_injector(None);
        let snapshot = registry
            .raw_for_test()
            .lock()
            .unwrap()
            .as_ref()
            .ok_or_else(|| Error::Conflict("test authority missing".into()))?
            .persistent_snapshot_for_test();
        if uncertain {
            assert!(
                matches!(result, Err(Error::CommittedDurabilityUncertain(_))),
                "{result:?}"
            );
            for name in ["a", "b", "c"] {
                assert!(snapshot.iter().any(|(display, _, _)| display == name));
            }
            assert_eq!(injector.writes.load(Ordering::SeqCst), 1);
        } else {
            assert!(matches!(result, Err(Error::Io(_))), "{result:?}");
            for name in ["a", "b", "c"] {
                assert!(!snapshot.iter().any(|(display, _, _)| display == name));
            }
        }
    }
    Ok(())
}
