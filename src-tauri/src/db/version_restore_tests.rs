use super::version_restore::restore_database_version_blocking;
use super::*;
use crate::infra::path_authority::{ensure_app_owned_default_dir, AppDataDir, AppOwnedDefaultRoot};
use crate::version_history::store::{practice_writer, VersionReason, VersionStore};
use tauri::Manager;

fn insert_game(state: &AppState, handle: &DatabaseHandle, white: &str) {
    let pgn = format!("[White \"{white}\"]\n[Black \"B\"]\n[Result \"*\"]\n\n1. e4 *\n");
    insert_db_game_from_reader(
        &state.pgn_path_authority,
        &state.database_repository,
        &state.search_cache,
        handle.clone(),
        pgn.as_bytes(),
        &CancellationToken::new(),
    )
    .unwrap();
}

fn game_count(state: &AppState, database: &std::path::Path) -> i64 {
    let mut db = state
        .database_repository
        .connection(&test_target(database), None)
        .unwrap();
    games::table.count().get_result::<i64>(&mut *db).unwrap()
}

fn data_revision(state: &AppState, database: &std::path::Path) -> u64 {
    let mut db = state
        .database_repository
        .connection(&test_target(database), None)
        .unwrap();
    repository::read_data_revision(&mut db).unwrap()
}

#[test]
fn database_history_is_opt_in_and_restore_is_undoable() {
    let (dir, app, handle, database) = blocking_database_case();
    let state = app.state::<AppState>();
    let store = Arc::new(VersionStore::open(
        ensure_app_owned_default_dir(
            &AppDataDir::for_test(dir.path()),
            AppOwnedDefaultRoot::VersionHistory,
        )
        .unwrap(),
    ));
    state
        .database_repository
        .initialize_version_history(Arc::clone(&store));
    let key = state
        .pgn_path_authority
        .with_mut(|authority| authority.practice_storage_key(handle.path_ref()))
        .unwrap()
        .unwrap();

    insert_game(&state, &handle, "First");
    assert!(
        store.list(&key).unwrap().is_empty(),
        "history is off by default"
    );

    store.set_database_enabled(&key, true).unwrap();
    insert_game(&state, &handle, "Second");
    let versions = store.list(&key).unwrap();
    assert_eq!(versions.len(), 1);
    assert_eq!(versions[0].game_count, 1);
    assert_eq!(game_count(&state, &database), 2);
    let revision_before = data_revision(&state, &database);
    // A validation failure and a cached search result describe the content being replaced.
    // Keyed by the canonical path the restore sees (macOS /private/var, Windows \\?\).
    let canonical = state
        .pgn_path_authority
        .with_mut(|authority| authority.database_file_target(&handle, PathOperation::DatabaseRead))
        .unwrap()
        .unwrap()
        .path()
        .to_path_buf();
    content_validation::seed_failure_for_test(
        &state.database_repository,
        canonical,
        (0, 0),
        repository::DatabaseIdentity {
            data_revision: revision_before,
            object: (0, 0),
            length: 0,
            modified: std::time::UNIX_EPOCH,
        },
    );
    std::fs::write(get_index_path(&database), b"cached index identity").unwrap();
    let cache_key = crate::SearchResultKey::new(
        GameQuery::new(),
        crate::SearchIndexIdentity::for_test_database(
            &database,
            crate::db::search_index::IndexSource::from_database(&database, 0).unwrap(),
        )
        .unwrap(),
    );
    state
        .search_cache
        .insert_result(cache_key.clone(), (vec![], vec![]));

    restore_database_version_blocking(
        &store,
        &state.database_repository,
        &state.search_cache,
        &state.pgn_path_authority,
        &handle,
        &key,
        &versions[0].id,
        false,
        &CancellationToken::new(),
    )
    .unwrap();
    assert_eq!(game_count(&state, &database), 1);
    assert!(data_revision(&state, &database) > revision_before);
    assert_eq!(
        content_validation::failure_count_for_test(&state.database_repository),
        0,
        "the replaced content's validation failure is forgotten"
    );
    assert!(
        state.search_cache.get_result(&cache_key).is_none(),
        "cached search results of the replaced content are dropped"
    );

    let versions = store.list(&key).unwrap();
    let safety = versions
        .iter()
        .find(|version| version.reason == VersionReason::BeforeRestore)
        .expect("the restore saved the state it replaced");
    assert_eq!(safety.game_count, 2);
    restore_database_version_blocking(
        &store,
        &state.database_repository,
        &state.search_cache,
        &state.pgn_path_authority,
        &handle,
        &key,
        &safety.id,
        true,
        &CancellationToken::new(),
    )
    .unwrap();
    assert_eq!(game_count(&state, &database), 2);
    // Edits keep working on the restored file.
    insert_game(&state, &handle, "Third");
    assert_eq!(game_count(&state, &database), 3);
}

fn store_for(dir: &std::path::Path, state: &AppState) -> Arc<VersionStore> {
    let store = Arc::new(VersionStore::open(
        ensure_app_owned_default_dir(
            &AppDataDir::for_test(dir),
            AppOwnedDefaultRoot::VersionHistory,
        )
        .unwrap(),
    ));
    state
        .database_repository
        .initialize_version_history(Arc::clone(&store));
    store
}

fn key_of(state: &AppState, handle: &DatabaseHandle) -> String {
    state
        .pgn_path_authority
        .with_mut(|authority| authority.practice_storage_key(handle.path_ref()))
        .unwrap()
        .unwrap()
}

fn copy_context(state: &AppState) -> crate::version_history::commands::CopyContext {
    crate::version_history::commands::CopyContext {
        authority: state.pgn_path_authority.clone(),
        workspace_mutation: Arc::clone(&state.workspace_mutation),
        pgn_repository: state.pgn_repository.clone(),
        database_repository: Arc::clone(&state.database_repository),
        search_cache: Arc::clone(&state.search_cache),
    }
}

fn database_root(
    state: &AppState,
    dir: &std::path::Path,
) -> (
    std::path::PathBuf,
    crate::infra::path_authority::DatabaseRootHandle,
) {
    let root_path = dir.join("databases");
    std::fs::create_dir(&root_path).unwrap();
    let root = state
        .pgn_path_authority
        .with_mut(|authority| authority.get_or_create_database_root(&root_path, "Databases", None))
        .unwrap()
        .unwrap();
    (root_path, root)
}

fn database_copy(
    root: &crate::infra::path_authority::DatabaseRootHandle,
    filename: &str,
) -> crate::version_history::commands::CopyDestination {
    crate::version_history::commands::CopyDestination::Database {
        root: root.clone(),
        target: crate::infra::path_authority::DatabaseCreateTarget::Root,
        filename: filename.into(),
        title: "Tournament games (version)".into(),
    }
}

#[test]
fn a_damaged_database_is_restored_only_with_consent() {
    let (dir, app, handle, database) = blocking_database_case();
    let state = app.state::<AppState>();
    let store = store_for(dir.path(), &state);
    let key = key_of(&state, &handle);
    insert_game(&state, &handle, "First");
    store.set_database_enabled(&key, true).unwrap();
    insert_game(&state, &handle, "Second");
    let version = store.list(&key).unwrap().remove(0);

    // Every pool connection closes before the bytes are overwritten.
    state
        .database_repository
        .move_exclusive_cancellable(&test_target(&database), &CancellationToken::new(), || {
            let mut bytes = std::fs::read(&database).unwrap();
            bytes[..100].fill(0xA5);
            std::fs::write(&database, &bytes).unwrap();
            Ok(())
        })
        .unwrap();
    let damaged = std::fs::read(&database).unwrap();

    let refused = restore_database_version_blocking(
        &store,
        &state.database_repository,
        &state.search_cache,
        &state.pgn_path_authority,
        &handle,
        &key,
        &version.id,
        false,
        &CancellationToken::new(),
    );
    assert!(matches!(
        refused,
        Err(super::version_restore::DatabaseRestoreError::SafetyVersionFailed)
    ));
    assert_eq!(
        std::fs::read(&database).unwrap(),
        damaged,
        "nothing changed"
    );

    restore_database_version_blocking(
        &store,
        &state.database_repository,
        &state.search_cache,
        &state.pgn_path_authority,
        &handle,
        &key,
        &version.id,
        true,
        &CancellationToken::new(),
    )
    .unwrap_or_else(|error| panic!("restore anyway replaces the damaged file: {error:?}"));
    assert_eq!(game_count(&state, &database), 1);
    insert_game(&state, &handle, "After");
    assert_eq!(game_count(&state, &database), 2);
}

#[test]
fn a_database_version_is_copied_with_its_title_and_a_failed_copy_is_removed() {
    let (dir, app, handle, _database) = blocking_database_case();
    let state = app.state::<AppState>();
    let store = store_for(dir.path(), &state);
    let key = key_of(&state, &handle);
    insert_game(&state, &handle, "First");
    store.set_database_enabled(&key, true).unwrap();
    insert_game(&state, &handle, "Second");
    let version = store.list(&key).unwrap().remove(0);
    assert_eq!(version.game_count, 1);
    let (root_path, root) = database_root(&state, dir.path());
    let context = copy_context(&state);
    let source = crate::version_history::commands::VersionSource::Database {
        file: handle.clone(),
    };

    let cancelled = CancellationToken::new();
    cancelled.cancel();
    assert!(
        crate::version_history::commands::restore_version_as_copy_blocking(
            &store,
            &context,
            &source,
            &version.id,
            database_copy(&root, "cancelled.db3"),
            &cancelled,
        )
        .is_err()
    );
    assert!(
        !root_path.join("cancelled.db3").exists(),
        "an incomplete copy is deleted again"
    );

    let copy = crate::version_history::commands::restore_version_as_copy_blocking(
        &store,
        &context,
        &source,
        &version.id,
        database_copy(&root, "copy.db3"),
        &CancellationToken::new(),
    )
    .unwrap();
    let crate::version_history::commands::RestoredCopy::Database { file } = copy else {
        panic!("a database version is copied into a database");
    };
    assert_eq!(game_count(&state, &root_path.join("copy.db3")), 1);
    let info =
        get_db_info_blocking(&state.pgn_path_authority, &state.database_repository, file).unwrap();
    assert_eq!(info.title, "Tournament games (version)");

    // Settings copies a removed database's version by its bucket id.
    let removed_copy = crate::version_history::commands::restore_version_as_copy_blocking(
        &store,
        &context,
        &crate::version_history::commands::VersionSource::Removed {
            bucket: crate::version_history::store::bucket_leaf(&key),
        },
        &version.id,
        database_copy(&root, "removed.db3"),
        &CancellationToken::new(),
    );
    assert!(removed_copy.is_ok());
    assert_eq!(game_count(&state, &root_path.join("removed.db3")), 1);
}

#[test]
fn a_restore_in_place_keeps_the_current_online_history_mark_and_a_copy_has_none() {
    let (dir, app, handle, database) = blocking_database_case();
    let state = app.state::<AppState>();
    let store = store_for(dir.path(), &state);
    let key = key_of(&state, &handle);
    let mark = || {
        online_history::mark_own_history_blocking(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            &handle,
            &CancellationToken::new(),
        )
        .unwrap();
    };
    let restore = |id: &str| {
        restore_database_version_blocking(
            &store,
            &state.database_repository,
            &state.search_cache,
            &state.pgn_path_authority,
            &handle,
            &key,
            id,
            false,
            &CancellationToken::new(),
        )
        .unwrap();
    };
    insert_game(&state, &handle, "First");
    store.set_database_enabled(&key, true).unwrap();
    // The version taken before the mark holds an unmarked database.
    mark();
    let unmarked = store.list(&key).unwrap().remove(0);
    let revision = data_revision(&state, &database);
    mark();
    assert_eq!(
        data_revision(&state, &database),
        revision,
        "a marked database is not written again"
    );

    restore(&unmarked.id);
    assert_eq!(
        online_history::stored_for_test(&database).as_deref(),
        Some("own")
    );

    // The restore saved the marked state it replaced.
    let marked = store
        .list(&key)
        .unwrap()
        .into_iter()
        .find(|version| version.reason == VersionReason::BeforeRestore)
        .unwrap();
    let (root_path, root) = database_root(&state, dir.path());
    crate::version_history::commands::restore_version_as_copy_blocking(
        &store,
        &copy_context(&state),
        &crate::version_history::commands::VersionSource::Database {
            file: handle.clone(),
        },
        &marked.id,
        database_copy(&root, "copy.db3"),
        &CancellationToken::new(),
    )
    .unwrap();
    assert_eq!(
        online_history::stored_for_test(&root_path.join("copy.db3")),
        None
    );

    rusqlite::Connection::open(&database)
        .unwrap()
        .execute("DELETE FROM Info WHERE Name = 'OnlineHistory'", [])
        .unwrap();
    restore(&marked.id);
    assert_eq!(
        online_history::stored_for_test(&database),
        None,
        "a database that is no download does not become one"
    );
}

#[test]
fn the_overview_lists_only_versions_whose_file_is_gone() {
    let (dir, app, handle, _database) = blocking_database_case();
    let state = app.state::<AppState>();
    let store = store_for(dir.path(), &state);
    let key = key_of(&state, &handle);
    store.set_database_enabled(&key, true).unwrap();
    insert_game(&state, &handle, "First");
    insert_game(&state, &handle, "Second");
    let (pgn, deck) = (b"[Event \"x\"]", b"its practice deck");
    store
        .capture(
            "no-entry-carries-this-key",
            crate::version_history::store::VersionKind::Pgn,
            "Old Sicilian.pgn",
            crate::version_history::store::CaptureMode::Forced,
            VersionReason::Edit,
            None,
            practice_writer(pgn, 1, deck),
        )
        .unwrap();

    let overview =
        crate::version_history::commands::overview_blocking(&store, &state.pgn_path_authority)
            .unwrap();
    assert!(overview.database_bytes > 0.0);
    let stored = (pgn.len() + deck.len()) as f64;
    assert_eq!(overview.pgn_bytes, stored);
    assert_eq!(
        overview.removed.len(),
        1,
        "the live database is not listed as removed"
    );
    assert_eq!(overview.removed[0].display_name, "Old Sicilian.pgn");
    assert_eq!(
        overview.removed[0].metadata,
        Some(crate::file_workspace::WorkspaceMetadata {
            file_type: crate::file_workspace::WorkspaceFileType::Repertoire,
            tags: vec![],
        }),
        "without a stored type, practice progress means a repertoire"
    );
    assert_eq!(overview.removed[0].bytes, stored);
    assert_eq!(overview.removed[0].versions.len(), 1);
    assert_eq!(
        overview.removed[0].versions[0].size, stored,
        "a listed version shows its practice copy too"
    );
}

/// Reopens the path registry from disk and runs the real startup reconciliation with every file
/// owner trusted and nothing retained, as after a restart with no tab or recent file naming it.
async fn restart_without_owners(state: &AppState, registry: &std::path::Path) {
    use crate::infra::path_authority::{PathAuthority, PathOwnerFamily, StartupPathOwners};
    {
        let mut authority = state.pgn_path_authority.raw_for_test().lock().unwrap();
        *authority = None;
        *authority = Some(PathAuthority::open(registry.to_owned(), vec![]).unwrap());
    }
    crate::startup_owners::reconcile_startup_path_owners_core(
        StartupPathOwners {
            retained_ids: vec![],
            trusted_families: vec![
                PathOwnerFamily::RecentFiles,
                PathOwnerFamily::ReferenceDatabase,
                PathOwnerFamily::SessionWorkspace,
                PathOwnerFamily::DatabaseView,
            ],
        },
        state,
    )
    .await
    .unwrap();
    state
        .pgn_path_authority
        .with_mut(|authority| authority.drop_all_held_entries_for_test())
        .unwrap()
        .unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn versions_and_the_switch_survive_a_restart_without_owners() {
    let (dir, app, _handle, database) = blocking_database_case();
    let state = app.state::<AppState>();
    let store = store_for(dir.path(), &state);
    state
        .pgn_repository
        .initialize_version_history(Arc::clone(&store))
        .unwrap();
    let list = || {
        state
            .pgn_path_authority
            .with_mut(|authority| {
                let root = authority.get_or_create_database_root(dir.path(), "Databases", None)?;
                authority.list_database_children_cancellable(&root, &CancellationToken::new())
            })
            .unwrap()
            .unwrap()
            .entries
            .iter()
            .map(|entry| entry.handle.clone())
            .next()
            .unwrap()
    };
    let removed = || {
        crate::version_history::commands::overview_blocking(&store, &state.pgn_path_authority)
            .unwrap()
            .removed
    };
    let registry = dir.path().join("registry.json");
    let handle = list();
    let key = key_of(&state, &handle);

    // The switch alone keeps the file's key: no version exists yet.
    store.set_database_enabled(&key, true).unwrap();
    restart_without_owners(&state, &registry).await;
    let handle = {
        let relisted = list();
        assert_eq!(key_of(&state, &relisted), key);
        relisted
    };
    insert_game(&state, &handle, "First");
    assert_eq!(store.list(&key).unwrap().len(), 1);

    // Renamed outside Studio, the file has a new id and inherits the key: the key decides.
    let move_file = |from: &std::path::Path, to: &std::path::Path| {
        // Windows cannot rename a file held open by an SQLite connection.
        state
            .database_repository
            .close_and_invalidate(&test_target(from))
            .unwrap();
        std::fs::rename(from, to).unwrap();
    };
    let renamed = dir.path().join("renamed.db3");
    move_file(&database, &renamed);
    let handle = list();
    assert_ne!(handle.path_ref().id, key);
    assert_eq!(key_of(&state, &handle), key);

    // Versions alone keep it too.
    store.set_database_enabled(&key, false).unwrap();
    restart_without_owners(&state, &registry).await;
    assert_eq!(removed().len(), 0, "the file still exists");
    assert_eq!(key_of(&state, &list()), key);

    // Deleted outside Studio: the retained entry does not hide its versions, and the file coming
    // back takes them back.
    restart_without_owners(&state, &registry).await;
    let aside = dir.path().join("aside");
    std::fs::rename(&renamed, &aside).unwrap();
    let listed = removed();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].metadata, None, "a database has no file type");
    std::fs::rename(&aside, &renamed).unwrap();
    assert_eq!(removed().len(), 0);

    // An unreadable store keeps the entry even though no data is left under its key.
    store.delete_all().unwrap();
    let settings = ensure_app_owned_default_dir(
        &AppDataDir::for_test(dir.path()),
        AppOwnedDefaultRoot::VersionHistory,
    )
    .unwrap()
    .path()
    .join("settings.json");
    std::fs::write(&settings, b"{ damaged").unwrap();
    restart_without_owners(&state, &registry).await;
    assert_eq!(key_of(&state, &list()), key);

    // Without any data the entry goes as before.
    std::fs::remove_file(&settings).unwrap();
    restart_without_owners(&state, &registry).await;
    assert_ne!(key_of(&state, &list()), key);
}

#[test]
fn an_unreadable_index_or_settings_never_loses_a_tracked_key() {
    let (dir, app, _handle, _database) = blocking_database_case();
    let state = app.state::<AppState>();
    let store = store_for(dir.path(), &state);
    store.set_database_enabled("switched-on", true).unwrap();
    let root = ensure_app_owned_default_dir(
        &AppDataDir::for_test(dir.path()),
        AppOwnedDefaultRoot::VersionHistory,
    )
    .unwrap();
    let bucket = root
        .path()
        .join(crate::version_history::store::bucket_leaf("versioned"));
    std::fs::create_dir(&bucket).unwrap();
    std::fs::write(bucket.join("index.json"), b"{ damaged").unwrap();
    let tracked = store.tracked_keys().unwrap();
    assert!(tracked.contains("versioned"));
    assert!(tracked.contains("switched-on"));
    assert!(!tracked.contains("untouched"));
    std::fs::write(root.path().join("settings.json"), b"{ damaged").unwrap();
    assert!(store.tracked_keys().is_err());
}

#[test]
fn an_import_saves_the_database_before_it() {
    let (dir, app, handle, database) = blocking_database_case();
    tauri_specta::Builder::<tauri::test::MockRuntime>::new()
        .events(tauri_specta::collect_events!(ConvertProgress))
        .mount_events(&app);
    let state = app.state::<AppState>();
    let store = store_for(dir.path(), &state);
    let key = key_of(&state, &handle);
    insert_game(&state, &handle, "Existing");
    store.set_database_enabled(&key, true).unwrap();

    let pgn_path = dir.path().join("import.pgn");
    std::fs::write(
        &pgn_path,
        "[White \"A\"]\n[Black \"B\"]\n[Result \"*\"]\n\n1. d4 *\n\n[White \"C\"]\n[Black \"D\"]\n[Result \"*\"]\n\n1. c4 *\n",
    )
    .unwrap();
    let pgn = state
        .pgn_path_authority
        .with_mut(|authority| {
            FileWorkspaceHandle::new(
                authority
                    .grant_persistent_file_for_test(
                        &pgn_path,
                        "import.pgn",
                        vec![PathOperation::ReadPgn],
                    )
                    .id,
            )
        })
        .unwrap();
    convert_pgn_blocking(
        &state.pgn_path_authority,
        &state.database_repository,
        &state.search_cache,
        vec![pgn],
        handle.clone(),
        None,
        app.clone(),
        "games".into(),
        None,
        "import-versioned".into(),
        &CancellationToken::new(),
    )
    .unwrap();
    assert_eq!(game_count(&state, &database), 3);
    let versions = store.list(&key).unwrap();
    assert_eq!(versions.len(), 1);
    assert_eq!(
        versions[0].game_count, 1,
        "the version holds the database before the import"
    );
}

#[tokio::test]
async fn exporting_over_a_library_file_saves_it_and_a_dialog_destination_still_exports() {
    let (dir, app, handle, _database) = blocking_database_case();
    let state = app.state::<AppState>();
    let store = store_for(dir.path(), &state);
    state
        .pgn_repository
        .initialize_version_history(Arc::clone(&store))
        .unwrap();
    insert_game(&state, &handle, "Exported");

    let library_path = dir.path().join("library.pgn");
    let previous = "[Event \"Before\"]\n\n1. e4 *\n";
    std::fs::write(&library_path, previous).unwrap();
    let library = grant_pgn_file(
        &app,
        &library_path,
        "library.pgn",
        vec![PathOperation::ReadPgn, PathOperation::WritePgn],
    );
    assert!(state
        .pgn_path_authority
        .with_mut(|authority| authority.is_versionable_pgn(library.path_ref()))
        .unwrap());
    export_to_pgn(
        handle.clone(),
        library.clone(),
        None,
        app.state::<AppState>(),
    )
    .await
    .unwrap();
    assert!(std::fs::read_to_string(&library_path)
        .unwrap()
        .contains("Exported"));
    let key = state
        .pgn_path_authority
        .with_mut(|authority| authority.practice_storage_key(library.path_ref()))
        .unwrap()
        .unwrap();
    let versions = store.list(&key).unwrap();
    assert_eq!(versions.len(), 1, "the replaced content is saved first");
    let saved = store
        .with_version(&key, &versions[0].id, |access| {
            let mut text = String::new();
            std::io::Read::read_to_string(&mut access.open_payload()?, &mut text)?;
            Ok(text)
        })
        .unwrap();
    assert_eq!(saved, previous);
    // The capability follows the replaced file: the Library still reads it.
    state
        .pgn_path_authority
        .with_mut(|authority| authority.resolve(library.path_ref(), PathOperation::ReadPgn, &[]))
        .unwrap()
        .expect("the exported Library file stays readable");

    // A write-only destination (a Save dialog grant) is exported exactly as before.
    let dialog_path = dir.path().join("dialog.pgn");
    std::fs::write(&dialog_path, b"old").unwrap();
    let dialog = grant_pgn_file(
        &app,
        &dialog_path,
        "dialog.pgn",
        vec![PathOperation::WritePgn],
    );
    export_to_pgn(handle.clone(), dialog, None, app.state::<AppState>())
        .await
        .unwrap();
    assert!(std::fs::read_to_string(&dialog_path)
        .unwrap()
        .contains("Exported"));
}

#[tokio::test]
async fn exporting_a_library_file_copies_its_bytes_and_versions_a_library_destination() {
    let (dir, app, _handle, _database) = blocking_database_case();
    let state = app.state::<AppState>();
    let store = store_for(dir.path(), &state);
    state
        .pgn_repository
        .initialize_version_history(Arc::clone(&store))
        .unwrap();
    let operations = vec![PathOperation::ReadPgn, PathOperation::WritePgn];
    let source_path = dir.path().join("repertoire.pgn");
    let content = "\u{feff}[Event \"Rep\"]\r\n\r\n1. e4 (1. d4 d5) e5 { note } *";
    std::fs::write(&source_path, content).unwrap();
    let source = grant_pgn_file(&app, &source_path, "repertoire.pgn", operations.clone());
    let library_path = dir.path().join("library.pgn");
    let previous = "[Event \"Before\"]\n\n1. c4 *\n";
    std::fs::write(&library_path, previous).unwrap();
    let library = grant_pgn_file(&app, &library_path, "library.pgn", operations);

    crate::pgn::export_pgn_file(source.clone(), library.clone(), app.state::<AppState>())
        .await
        .unwrap();
    assert_eq!(std::fs::read(&library_path).unwrap(), content.as_bytes());
    let key = state
        .pgn_path_authority
        .with_mut(|authority| authority.practice_storage_key(library.path_ref()))
        .unwrap()
        .unwrap();
    let versions = store.list(&key).unwrap();
    assert_eq!(versions.len(), 1, "the replaced content is saved first");

    // The capability follows the replaced file: exporting to it again works.
    std::fs::write(&source_path, "1. d4 *\n").unwrap();
    crate::pgn::export_pgn_file(source, library, app.state::<AppState>())
        .await
        .unwrap();
    assert_eq!(std::fs::read(&library_path).unwrap(), b"1. d4 *\n");
}

#[test]
fn a_pgn_version_is_copied_into_the_library_and_kinds_do_not_mix() {
    use crate::file_workspace::{WorkspaceFileType, WorkspaceMetadata};
    let (dir, app, _handle, _database) = blocking_database_case();
    let state = app.state::<AppState>();
    let store = store_for(dir.path(), &state);
    let (workspace, source, root_path, key) = library_repertoire(&state, dir.path());
    let metadata = WorkspaceMetadata {
        file_type: WorkspaceFileType::Repertoire,
        tags: vec![],
    };
    let saved = "[Event \"Then\"]\n\n1. e4 *\n";
    let version = store
        .capture(
            &key,
            crate::version_history::store::VersionKind::Pgn,
            "Najdorf.pgn",
            crate::version_history::store::CaptureMode::Forced,
            VersionReason::Edit,
            None,
            practice_writer(saved, 1, b"a practice deck the copy leaves out"),
        )
        .unwrap()
        .unwrap();
    let context = copy_context(&state);
    let from = crate::version_history::commands::VersionSource::File {
        file: source.clone(),
    };

    let copy = crate::version_history::commands::restore_version_as_copy_blocking(
        &store,
        &context,
        &from,
        &version.id,
        crate::version_history::commands::CopyDestination::File {
            workspace: workspace.clone(),
            parent: workspace.clone(),
            name: "Najdorf (version)".into(),
            metadata,
        },
        &CancellationToken::new(),
    )
    .unwrap();
    let crate::version_history::commands::RestoredCopy::File { entry, .. } = copy else {
        panic!("a PGN version is copied into a PGN file");
    };
    assert_eq!(entry.name, "Najdorf (version)");
    assert_eq!(
        entry.metadata.map(|metadata| metadata.file_type),
        Some(WorkspaceFileType::Repertoire),
        "the copy keeps the file type"
    );
    assert_eq!(
        std::fs::read_to_string(root_path.join("Najdorf (version).pgn")).unwrap(),
        saved
    );
    assert!(std::fs::read_to_string(root_path.join("Najdorf.pgn"))
        .unwrap()
        .contains("1. e4 c5"));

    let (_databases, database_root) = database_root(&state, dir.path());
    let refused = crate::version_history::commands::restore_version_as_copy_blocking(
        &store,
        &context,
        &from,
        &version.id,
        database_copy(&database_root, "pgn.db3"),
        &CancellationToken::new(),
    );
    assert!(matches!(refused, Err(Error::InvalidInput(_))));
    assert!(!dir.path().join("databases").join("pgn.db3").exists());
}

/// A Library folder with the repertoire "Najdorf" (tag "black"): the folder's and the file's
/// handles, the folder's path, and the file's storage key.
fn library_repertoire(
    state: &AppState,
    dir: &std::path::Path,
) -> (
    FileWorkspaceHandle,
    FileWorkspaceHandle,
    std::path::PathBuf,
    String,
) {
    use crate::file_workspace::{
        create_workspace_file_blocking, WorkspaceFileContent, WorkspaceFileType, WorkspaceMetadata,
    };
    let root = dir.join("library");
    std::fs::create_dir(&root).unwrap();
    let workspace = state
        .pgn_path_authority
        .with_mut(|authority| {
            authority.migrate_legacy_os_path(
                root.clone().into_os_string(),
                "library",
                crate::infra::path_authority::PathClass::PersistentCustomRoot,
                vec![PathOperation::ReadPgn, PathOperation::WritePgn],
            )
        })
        .unwrap()
        .map(|commit| FileWorkspaceHandle::new(commit.id))
        .unwrap();
    let file = create_workspace_file_blocking(
        workspace.clone(),
        workspace.clone(),
        "Najdorf".into(),
        WorkspaceMetadata {
            file_type: WorkspaceFileType::Repertoire,
            tags: vec!["black".into()],
        },
        WorkspaceFileContent::Text {
            pgn: "[Event \"A\"]\n\n1. e4 c5 *\n".into(),
        },
        &state.pgn_path_authority,
        &state.workspace_mutation,
        &state.pgn_repository,
        &CancellationToken::new(),
    )
    .unwrap()
    .handle;
    let key = state
        .pgn_path_authority
        .with_mut(|authority| authority.practice_storage_key(file.path_ref()))
        .unwrap()
        .unwrap();
    (workspace, file, root, key)
}

/// Adds a game through the real edit path, which takes a version first when one is due.
async fn append_game(state: &AppState, file: &FileWorkspaceHandle) {
    crate::pgn::write_game_with_state(
        state,
        file.clone(),
        1,
        "[Event \"B\"]\n\n1. e4 c5 2. Nf3 *\n".into(),
        crate::pgn::WriteExpectation::Append,
    )
    .await
    .unwrap();
}

fn removed_metadata(
    state: &AppState,
    store: &VersionStore,
) -> Vec<Option<crate::file_workspace::WorkspaceMetadata>> {
    crate::version_history::commands::overview_blocking(store, &state.pgn_path_authority)
        .unwrap()
        .removed
        .into_iter()
        .map(|entry| entry.metadata)
        .collect()
}

fn remove_file_and_metadata(root: &std::path::Path, stem: &str) {
    for extension in ["pgn", "info"] {
        std::fs::remove_file(root.join(format!("{stem}.{extension}"))).unwrap();
    }
}

#[tokio::test]
async fn a_removed_repertoire_is_copied_back_with_its_type_and_tags() {
    use crate::file_workspace::{WorkspaceFileType, WorkspaceMetadata};
    let (dir, app, _handle, _database) = blocking_database_case();
    let state = app.state::<AppState>();
    let (workspace, file, root, key) = library_repertoire(&state, dir.path());
    let store = state.pgn_repository.open_test_version_history(dir.path());
    append_game(&state, &file).await;
    remove_file_and_metadata(&root, "Najdorf");

    let expected = WorkspaceMetadata {
        file_type: WorkspaceFileType::Repertoire,
        tags: vec!["black".into()],
    };
    assert_eq!(
        removed_metadata(&state, &store),
        [Some(expected.clone())],
        "the version names the file's type and tags"
    );
    let version = store.list(&key).unwrap().remove(0);
    let copy = crate::version_history::commands::restore_version_as_copy_blocking(
        &store,
        &copy_context(&state),
        &crate::version_history::commands::VersionSource::Removed {
            bucket: crate::version_history::store::bucket_leaf(&key),
        },
        &version.id,
        crate::version_history::commands::CopyDestination::File {
            workspace: workspace.clone(),
            parent: workspace,
            name: "Najdorf (version)".into(),
            metadata: removed_metadata(&state, &store).remove(0).unwrap(),
        },
        &CancellationToken::new(),
    )
    .unwrap();
    let crate::version_history::commands::RestoredCopy::File { entry, .. } = copy else {
        panic!("a PGN version is copied into a PGN file");
    };
    assert_eq!(entry.metadata, Some(expected));

    // An older Studio wrote no type into the index.
    let index = dir
        .path()
        .join("version-history")
        .join(crate::version_history::store::bucket_leaf(&key))
        .join("index.json");
    let mut stored: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&index).unwrap()).unwrap();
    assert!(stored.as_object_mut().unwrap().remove("metadata").is_some());
    std::fs::write(&index, serde_json::to_vec(&stored).unwrap()).unwrap();
    assert_eq!(
        removed_metadata(&state, &store),
        [Some(WorkspaceMetadata {
            file_type: WorkspaceFileType::Game,
            tags: vec![],
        })],
        "without a type and without practice progress it is a file of games"
    );
}

#[tokio::test]
async fn an_unreadable_metadata_file_does_not_stop_the_version() {
    let (dir, app, _handle, _database) = blocking_database_case();
    let state = app.state::<AppState>();
    let (_workspace, file, root, key) = library_repertoire(&state, dir.path());
    let store = state.pgn_repository.open_test_version_history(dir.path());
    std::fs::write(root.join("Najdorf.info"), b"not json").unwrap();
    append_game(&state, &file).await;
    assert_eq!(store.list(&key).unwrap().len(), 1);

    // A type recorded before stays when a later version cannot read it.
    let recorded = crate::file_workspace::WorkspaceMetadata {
        file_type: crate::file_workspace::WorkspaceFileType::Repertoire,
        tags: vec!["black".into()],
    };
    store
        .record_metadata(&key, || Ok(recorded.clone()))
        .unwrap();
    let version = store.list(&key).unwrap().remove(0);
    crate::pgn::restore_pgn_version_core(
        crate::pgn::resolve_pgn(&state, &file, PathOperation::WritePgn).unwrap(),
        state.pgn_repository.clone(),
        crate::pgn::PgnCapabilityRebind::new(state.pgn_path_authority.clone(), &file),
        version.id,
        CancellationToken::new(),
    )
    .await
    .unwrap();
    assert_eq!(store.list(&key).unwrap().len(), 2);
    assert_eq!(
        store.summaries().unwrap().remove(0).metadata,
        Some(recorded)
    );
    assert!(!std::fs::read_to_string(root.join("Najdorf.pgn"))
        .unwrap()
        .contains("2. Nf3"));
}

#[tokio::test]
async fn a_changed_type_reaches_the_versions_without_a_new_one() {
    use crate::file_workspace::{
        rename_workspace_file, write_workspace_file_metadata, WorkspaceFileType, WorkspaceMetadata,
    };
    let (dir, app, _handle, _database) = blocking_database_case();
    let state = app.state::<AppState>();
    let (workspace, file, root, key) = library_repertoire(&state, dir.path());
    let store = state.pgn_repository.open_test_version_history(dir.path());
    let metadata = |file_type, tag: &str| WorkspaceMetadata {
        file_type,
        tags: vec![tag.into()],
    };
    write_workspace_file_metadata(
        workspace.clone(),
        file.clone(),
        metadata(WorkspaceFileType::Repertoire, "before"),
        app.state::<AppState>(),
    )
    .await
    .unwrap();
    assert!(
        store.list(&key).unwrap().is_empty(),
        "a type alone starts no history"
    );
    append_game(&state, &file).await;

    let edited = metadata(WorkspaceFileType::Tournament, "edited");
    write_workspace_file_metadata(
        workspace.clone(),
        file.clone(),
        edited.clone(),
        app.state::<AppState>(),
    )
    .await
    .unwrap();
    let summary = |store: &VersionStore| {
        let mut summaries = store.summaries().unwrap();
        assert_eq!(summaries.len(), 1);
        summaries.remove(0).metadata
    };
    assert_eq!(summary(&store), Some(edited));

    let renamed = metadata(WorkspaceFileType::Puzzle, "renamed");
    rename_workspace_file(
        workspace,
        file,
        "Sicilian".into(),
        renamed.clone(),
        app.state::<AppState>(),
    )
    .await
    .unwrap();
    assert_eq!(summary(&store), Some(renamed.clone()));
    assert_eq!(store.list(&key).unwrap().len(), 1);

    remove_file_and_metadata(&root, "Sicilian");
    assert_eq!(removed_metadata(&state, &store), [Some(renamed)]);
}

/// Restores version `id` of `source` as the repertoire `name`: whether its practice progress is
/// missing, and the copy's storage key.
fn restore_repertoire(
    state: &AppState,
    store: &VersionStore,
    workspace: &FileWorkspaceHandle,
    source: &crate::version_history::commands::VersionSource,
    id: &str,
    name: &str,
) -> (bool, String) {
    let copy = crate::version_history::commands::restore_version_as_copy_blocking(
        store,
        &copy_context(state),
        source,
        id,
        crate::version_history::commands::CopyDestination::File {
            workspace: workspace.clone(),
            parent: workspace.clone(),
            name: name.into(),
            metadata: crate::file_workspace::WorkspaceMetadata {
                file_type: crate::file_workspace::WorkspaceFileType::Repertoire,
                tags: vec![],
            },
        },
        &CancellationToken::new(),
    )
    .unwrap();
    let crate::version_history::commands::RestoredCopy::File {
        entry,
        practice_missing,
    } = copy
    else {
        panic!("a PGN version is copied into a PGN file");
    };
    let copy_key = state
        .pgn_path_authority
        .with_mut(|authority| authority.practice_storage_key(entry.handle.path_ref()))
        .unwrap()
        .unwrap();
    (practice_missing, copy_key)
}

/// ext4 often gives a new file the inode of the one deleted just before it. With another inode
/// the old entry stays, since the old file may live on under a new name.
#[tokio::test]
async fn a_restored_file_with_the_inode_of_the_removed_one_is_still_a_new_file() {
    for same_inode in [true, false] {
        let (dir, app, _handle, _database) = blocking_database_case();
        let state = app.state::<AppState>();
        let practice = || {
            ensure_app_owned_default_dir(
                &AppDataDir::for_test(dir.path()),
                AppOwnedDefaultRoot::Practice,
            )
            .unwrap()
        };
        state
            .pgn_repository
            .initialize_practice(practice())
            .unwrap();
        let (workspace, file, root, key) = library_repertoire(&state, dir.path());
        let store = state.pgn_repository.open_test_version_history(dir.path());
        let deck = r#"{"positions":[{"due":"2027-01-05","fen":"trained"}]}"#;
        crate::practice::create_practice_file_deck_in(&practice(), &key, None, &[], deck).unwrap();
        append_game(&state, &file).await;
        let version = store.list(&key).unwrap().remove(0);
        remove_file_and_metadata(&root, "Najdorf");

        let authority = state.pgn_path_authority.clone();
        let old_entry = file.path_ref().id.clone();
        crate::file_workspace::on_next_created_file(move |(volume, inode)| {
            let old = (volume, if same_inode { inode } else { !inode });
            authority
                .with_mut(|authority| authority.set_identity_for_test(&old_entry, old))
                .unwrap();
        });
        let removed = crate::version_history::commands::VersionSource::Removed {
            bucket: crate::version_history::store::bucket_leaf(&key),
        };
        let (missing, restored) =
            restore_repertoire(&state, &store, &workspace, &removed, &version.id, "Najdorf");

        assert!(!missing);
        assert_ne!(restored, key);
        let cards = crate::practice::load_file_deck_in(&practice(), &restored)
            .unwrap()
            .deck
            .map(|deck| deck.positions_document);
        assert_eq!(cards.as_deref(), Some(deck));
        let old_paths = state
            .pgn_path_authority
            .with_mut(|authority| authority.storage_key_paths(&key))
            .unwrap()
            .unwrap();
        assert_eq!(old_paths.len(), usize::from(!same_inode));
    }
}

#[tokio::test]
async fn a_removed_repertoire_is_copied_back_with_its_practice_progress() {
    let (dir, app, _handle, _database) = blocking_database_case();
    let state = app.state::<AppState>();
    let practice = || {
        ensure_app_owned_default_dir(
            &AppDataDir::for_test(dir.path()),
            AppOwnedDefaultRoot::Practice,
        )
        .unwrap()
    };
    state
        .pgn_repository
        .initialize_practice(practice())
        .unwrap();
    let directory = practice();
    let cards = |file: &str| {
        crate::practice::load_file_deck_in(&directory, file)
            .unwrap()
            .deck
            .map(|deck| deck.positions_document)
    };
    let (workspace, file, root, key) = library_repertoire(&state, dir.path());
    let store = state.pgn_repository.open_test_version_history(dir.path());
    let deck = r#"{"positions":[{"due":"2027-01-05","fen":"trained"}]}"#;
    crate::practice::create_practice_file_deck_in(&directory, &key, None, &[], deck).unwrap();
    append_game(&state, &file).await;
    let version = store.list(&key).unwrap().remove(0);

    let removed = crate::version_history::commands::VersionSource::Removed {
        bucket: crate::version_history::store::bucket_leaf(&key),
    };
    let existing = crate::version_history::commands::VersionSource::File { file };
    let restore =
        |source, name| restore_repertoire(&state, &store, &workspace, source, &version.id, name);

    // While the original is there, a copy has no progress, also when Settings listed the file as
    // removed before it came back.
    for (source, name) in [(&existing, "Beside"), (&removed, "Came back")] {
        let (missing, copy) = restore(source, name);
        assert!(!missing);
        assert_eq!(cards(&copy), None);
    }

    // Under its old name too, which the registry still holds for the removed file.
    remove_file_and_metadata(&root, "Najdorf");
    let (missing, restored) = restore(&removed, "Najdorf");
    assert!(!missing);
    assert_ne!(restored, key);
    assert_eq!(cards(&restored).as_deref(), Some(deck));
    std::fs::remove_file(root.join("Najdorf.pgn")).unwrap();

    let decks = |folder: &std::path::Path| -> Vec<std::path::PathBuf> {
        std::fs::read_dir(folder)
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .filter(|path| path.to_string_lossy().ends_with("-positions.json"))
            .collect()
    };
    let version_copy = dir
        .path()
        .join("version-history")
        .join(crate::version_history::store::bucket_leaf(&key))
        .join(format!("{}-practice", version.id));

    // A version's copy that cannot be opened does not hide the progress in the practice store.
    let aside = dir.path().join("aside");
    std::fs::rename(&version_copy, &aside).unwrap();
    std::fs::write(&version_copy, b"no folder").unwrap();
    let (missing, stored) = restore(&removed, "From the store");
    assert!(!missing);
    assert_eq!(cards(&stored).as_deref(), Some(deck));

    // With no progress left in the store the version's copy decides.
    for path in decks(directory.path()) {
        std::fs::remove_file(path).unwrap();
    }
    let (missing, _) = restore(&removed, "From neither");
    assert!(missing);
    std::fs::remove_file(&version_copy).unwrap();
    std::fs::rename(&aside, &version_copy).unwrap();
    let (missing, versioned) = restore(&removed, "From the version");
    assert!(!missing);
    assert_eq!(cards(&versioned).as_deref(), Some(deck));

    // Progress that cannot be read leaves the file and is reported.
    for path in decks(directory.path())
        .into_iter()
        .chain(decks(&version_copy))
    {
        std::fs::write(path, b"{").unwrap();
    }
    let (missing, _) = restore(&removed, "Without");
    assert!(missing);
    assert!(root.join("Without.pgn").exists());
}
