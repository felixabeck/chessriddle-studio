//! Stored game patterns: schema, triggers, the fill of written games and the backfill.

use super::*;
use crate::db::game_patterns::{
    backfill_game_patterns_batch, current_stored_presets, encode_stored_value,
    fill_dirty_game_patterns, pending_game_patterns, GamePatternPreset, FILL_BATCH,
    PATTERN_CATALOGUE_VERSION,
};
use diesel::sql_types::{BigInt, Integer, Nullable};
use tauri::Manager;

#[derive(QueryableByName, Debug, PartialEq)]
struct StoredRow {
    #[diesel(sql_type = Integer, column_name = ID)]
    id: i32,
    #[diesel(sql_type = Nullable<BigInt>, column_name = Patterns)]
    patterns: Option<i64>,
}

#[derive(QueryableByName)]
struct DirtyRow {
    #[diesel(sql_type = Integer, column_name = GameID)]
    game_id: i32,
}

fn stored(db: &mut SqliteConnection) -> Vec<StoredRow> {
    sql_query("SELECT ID, Patterns FROM Games ORDER BY ID")
        .load(db)
        .unwrap()
}

fn dirty(db: &mut SqliteConnection) -> Vec<i32> {
    sql_query("SELECT GameID FROM PatternDirty ORDER BY GameID")
        .load::<DirtyRow>(db)
        .unwrap()
        .into_iter()
        .map(|row| row.game_id)
        .collect()
}

/// A fresh current-schema database on disk.
fn fresh() -> (tempfile::TempDir, SqliteConnection) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("patterns.db3");
    let mut db = SqliteConnection::establish(path.to_str().unwrap()).unwrap();
    migrations::prepare_database(&mut db, "Patterns", "").unwrap();
    (dir, db)
}

/// Fool's mate: checkmate, and neither side castled.
fn fools_mate_bytes() -> Vec<u8> {
    let mut position = shakmaty::Chess::default();
    let mut bytes = Vec::new();
    for san in ["f3", "e5", "g4", "Qh4#"] {
        let played = shakmaty::san::SanPlus::from_ascii(san.as_bytes())
            .unwrap()
            .san
            .to_move(&position)
            .unwrap();
        bytes.push(crate::db::encoding::encode_move(&played, &position).unwrap());
        position.play_unchecked(&played);
    }
    bytes
}

fn insert_game(db: &mut SqliteConnection, id: i32, moves: &[u8]) {
    sql_query(
        "INSERT INTO Games (ID, WhiteMaterial, BlackMaterial, Moves, PawnHome) VALUES (?, 39, 39, ?, 0)",
    )
    .bind::<Integer, _>(id)
    .bind::<diesel::sql_types::Binary, _>(moves.to_vec())
    .execute(db)
    .unwrap();
}

fn checkmate_value() -> i64 {
    let bits = GamePatternPreset::Checkmate.bit()
        | GamePatternPreset::WhiteNeverCastled.bit()
        | GamePatternPreset::BlackNeverCastled.bit();
    encode_stored_value(bits)
}

#[test]
fn a_fresh_database_is_current_with_the_pattern_schema() {
    let (_dir, mut db) = fresh();
    assert!(!migrations::needs_upgrade(&mut db).unwrap());
    insert_game(&mut db, 1, &fools_mate_bytes());
    assert_eq!(dirty(&mut db), vec![1]);
    assert_eq!(
        stored(&mut db),
        vec![StoredRow {
            id: 1,
            patterns: None
        }]
    );
}

#[test]
fn the_upgrade_from_2_5_0_adds_the_column_table_index_and_triggers_without_values() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("old.db3");
    let mut db = SqliteConnection::establish(path.to_str().unwrap()).unwrap();
    db.batch_execute(&migrations::pre_pattern_schema()).unwrap();
    db.batch_execute(&format!(
        "INSERT INTO Info (Name, Value) VALUES ('Version', '{}');",
        migrations::PRE_PATTERN_DATABASE_VERSION
    ))
    .unwrap();
    sql_query(
        "INSERT INTO Games (ID, WhiteMaterial, BlackMaterial, Moves, PawnHome) VALUES (1, 39, 39, ?, 0)",
    )
    .bind::<diesel::sql_types::Binary, _>(fools_mate_bytes())
    .execute(&mut db)
    .unwrap();
    assert!(migrations::needs_upgrade(&mut db).unwrap());
    migrations::validate_existing_database(&mut db).unwrap();
    assert!(!migrations::needs_upgrade(&mut db).unwrap());
    // The old game has no value and is not dirty: it waits for the backfill.
    assert_eq!(
        stored(&mut db),
        vec![StoredRow {
            id: 1,
            patterns: None
        }]
    );
    assert!(dirty(&mut db).is_empty());
    assert_eq!(pending_game_patterns(&mut db).unwrap(), 1);
    // New writes are tracked.
    insert_game(&mut db, 2, &[]);
    assert_eq!(dirty(&mut db), vec![2]);
}

#[test]
fn a_moves_or_fen_change_marks_the_game_dirty_and_clears_its_value() {
    let (_dir, mut db) = fresh();
    insert_game(&mut db, 1, &fools_mate_bytes());
    fill_dirty_game_patterns(&mut db, &CancellationToken::new()).unwrap();
    assert!(dirty(&mut db).is_empty());
    assert_eq!(stored(&mut db)[0].patterns, Some(checkmate_value()));

    // Header edits keep the value.
    db.batch_execute("UPDATE Games SET Date = '2025.01.01', Result = '0-1' WHERE ID = 1")
        .unwrap();
    assert!(dirty(&mut db).is_empty());
    assert_eq!(stored(&mut db)[0].patterns, Some(checkmate_value()));

    db.batch_execute("UPDATE Games SET Moves = X'' WHERE ID = 1")
        .unwrap();
    assert_eq!(dirty(&mut db), vec![1]);
    assert_eq!(stored(&mut db)[0].patterns, None);
    fill_dirty_game_patterns(&mut db, &CancellationToken::new()).unwrap();
    let empty_game = encode_stored_value(
        GamePatternPreset::WhiteNeverCastled.bit() | GamePatternPreset::BlackNeverCastled.bit(),
    );
    assert_eq!(stored(&mut db)[0].patterns, Some(empty_game));

    db.batch_execute("UPDATE Games SET FEN = '8/8/8/8/8/8/8/K1k5 w - - 0 1' WHERE ID = 1")
        .unwrap();
    assert_eq!(dirty(&mut db), vec![1]);
    assert_eq!(stored(&mut db)[0].patterns, None);
}

#[test]
fn the_dirty_fill_covers_more_than_one_batch_and_forgets_deleted_games() {
    let (_dir, mut db) = fresh();
    let count = i32::try_from(FILL_BATCH).unwrap() + 3;
    db.transaction::<_, Error, _>(|db| {
        for id in 1..=count {
            insert_game(db, id, &[]);
        }
        Ok(())
    })
    .unwrap();
    db.batch_execute("DELETE FROM Games WHERE ID = 2").unwrap();
    // Inside one transaction, as every writer fills: outside, each of the 2,002 updates waits for
    // the disk, which timed out on a slow CI runner.
    db.transaction::<_, Error, _>(|db| fill_dirty_game_patterns(db, &CancellationToken::new()))
        .unwrap();
    assert!(dirty(&mut db).is_empty());
    let rows = stored(&mut db);
    assert_eq!(rows.len(), usize::try_from(count - 1).unwrap());
    assert!(rows
        .iter()
        .all(|row| current_stored_presets(row.patterns).is_some()));
}

#[test]
fn a_cancelled_dirty_fill_rolls_back_the_write_it_belongs_to() {
    let (_dir, mut db) = fresh();
    insert_game(&mut db, 1, &fools_mate_bytes());
    let cancelled = CancellationToken::new();
    cancelled.cancel();
    // Every writer fills inside its own transaction; a cancelled fill undoes the whole write.
    let written = db.transaction::<_, Error, _>(|db| {
        insert_game(db, 2, &fools_mate_bytes());
        fill_dirty_game_patterns(db, &cancelled)
    });
    assert!(matches!(written, Err(Error::Cancellation)));
    let rows = stored(&mut db);
    assert_eq!(rows.len(), 1, "the cancelled write's game is gone");
    assert_eq!(rows[0].patterns, None);
    assert_eq!(dirty(&mut db), vec![1]);
}

#[test]
fn the_backfill_stores_missing_and_stale_values_and_keeps_current_ones() {
    let (_dir, mut db) = fresh();
    for id in 1..=3 {
        insert_game(&mut db, id, &fools_mate_bytes());
    }
    let stale = (PATTERN_CATALOGUE_VERSION + 1) << 56;
    sql_query("UPDATE Games SET Patterns = ? WHERE ID = 2")
        .bind::<BigInt, _>(stale)
        .execute(&mut db)
        .unwrap();
    // A current value the backfill must leave alone, even if it would compute another.
    let kept = encode_stored_value(GamePatternPreset::Stalemate.bit());
    sql_query("UPDATE Games SET Patterns = ? WHERE ID = 3")
        .bind::<BigInt, _>(kept)
        .execute(&mut db)
        .unwrap();
    assert_eq!(pending_game_patterns(&mut db).unwrap(), 2);

    let token = CancellationToken::new();
    assert_eq!(backfill_game_patterns_batch(&mut db, &token).unwrap(), 2);
    assert_eq!(
        stored(&mut db),
        vec![
            StoredRow {
                id: 1,
                patterns: Some(checkmate_value())
            },
            StoredRow {
                id: 2,
                patterns: Some(checkmate_value())
            },
            StoredRow {
                id: 3,
                patterns: Some(kept)
            },
        ]
    );
    // The backfilled games' dirty entries are gone; the kept game's stays for its own fill.
    assert_eq!(dirty(&mut db), vec![3]);
    assert_eq!(pending_game_patterns(&mut db).unwrap(), 0);
    assert_eq!(backfill_game_patterns_batch(&mut db, &token).unwrap(), 0);
}

#[test]
fn a_cancelled_backfill_batch_leaves_only_current_or_pending_rows_and_a_rerun_completes() {
    let (_dir, mut db) = fresh();
    for id in 1..=5 {
        insert_game(&mut db, id, &fools_mate_bytes());
    }
    let cancelled = CancellationToken::new();
    cancelled.cancel();
    assert!(matches!(
        backfill_game_patterns_batch(&mut db, &cancelled),
        Err(Error::Cancellation)
    ));
    assert!(stored(&mut db).iter().all(|row| row.patterns.is_none()));
    let token = CancellationToken::new();
    while backfill_game_patterns_batch(&mut db, &token).unwrap() > 0 {}
    assert!(stored(&mut db)
        .iter()
        .all(|row| row.patterns == Some(checkmate_value())));
}

#[test]
fn the_backfill_changes_no_exported_pgn() {
    let (_dir, mut db) = fresh();
    insert_game(&mut db, 1, &fools_mate_bytes());
    insert_game(&mut db, 2, &[]);
    db.batch_execute("DELETE FROM PatternDirty").unwrap();
    let token = CancellationToken::new();
    let export = |db: &mut SqliteConnection| match sync_export::export_connection_pgn_bounded(
        db,
        100,
        1 << 20,
        &token,
    )
    .unwrap()
    {
        sync_export::BoundedDatabaseExport::Exported { sha256, .. } => sha256,
        _ => panic!("the small export fits its bounds"),
    };
    let before = export(&mut db);
    while backfill_game_patterns_batch(&mut db, &token).unwrap() > 0 {}
    assert_eq!(export(&mut db), before);
}

#[test]
fn a_validated_mutation_stores_the_patterns_of_the_game_it_writes() {
    let (_dir, app, handle, path) = blocking_database_case();
    let state = app.state::<AppState>();
    let pgn = "[Event \"?\"]\n[Result \"0-1\"]\n\n1. f3 e5 2. g4 Qh4# 0-1\n";
    let inserted = insert_db_game_from_reader(
        &state.pgn_path_authority,
        &state.database_repository,
        &state.search_cache,
        handle,
        pgn.as_bytes(),
        &CancellationToken::new(),
    )
    .unwrap();
    let mut db = state
        .database_repository
        .connection(&test_target(&path), None)
        .unwrap();
    assert!(dirty(&mut db).is_empty());
    let row = stored(&mut db)
        .into_iter()
        .find(|row| row.id == inserted.id)
        .unwrap();
    assert_eq!(row.patterns, Some(checkmate_value()));
}

#[test]
fn an_import_stores_the_patterns_of_every_imported_game() {
    let (dir, app, handle, path) = blocking_database_case();
    tauri_specta::Builder::<tauri::test::MockRuntime>::new()
        .events(tauri_specta::collect_events!(ConvertProgress))
        .mount_events(&app);
    let pgn = dir.path().join("mates.pgn");
    let game = "[Event \"?\"]\n[Result \"0-1\"]\n\n1. f3 e5 2. g4 Qh4# 0-1\n\n";
    std::fs::write(&pgn, game.repeat(3)).unwrap();
    let state = app.state::<AppState>();
    let commit = state
        .pgn_path_authority
        .raw_for_test()
        .lock()
        .unwrap()
        .as_mut()
        .unwrap()
        .grant_persistent_file_for_test(&pgn, "mates.pgn", vec![PathOperation::ReadPgn]);
    convert_pgn_blocking(
        &state.pgn_path_authority,
        &state.database_repository,
        &state.search_cache,
        vec![FileWorkspaceHandle::new(commit.id)],
        handle,
        None,
        app.clone(),
        "imported".into(),
        None,
        "import".into(),
        &CancellationToken::new(),
    )
    .unwrap();
    let mut db = state
        .database_repository
        .connection(&test_target(&path), None)
        .unwrap();
    assert!(dirty(&mut db).is_empty());
    let rows = stored(&mut db);
    assert_eq!(rows.len(), 3);
    assert!(rows
        .iter()
        .all(|row| row.patterns == Some(checkmate_value())));
}

#[test]
fn a_library_download_stores_the_patterns_of_its_games() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("scratch.db3");
    let repository = DatabaseRepository::default();
    let game = "[Event \"?\"]\n[Result \"0-1\"]\n\n1. f3 e5 2. g4 Qh4# 0-1\n\n";
    crate::db::import::import_download_into_scratch(
        &repository,
        &test_target(&path),
        "Scratch",
        game.repeat(2).as_bytes(),
        10,
        1 << 20,
        &CancellationToken::new(),
    )
    .unwrap();
    let mut db = repository.connection(&test_target(&path), None).unwrap();
    assert!(dirty(&mut db).is_empty());
    let rows = stored(&mut db);
    assert_eq!(rows.len(), 2);
    assert!(rows
        .iter()
        .all(|row| row.patterns == Some(checkmate_value())));
}

mod command {
    use super::*;
    use crate::db::game_patterns::{
        index_game_patterns_blocking, PatternIndexOutcome, PatternIndexStatus,
    };
    use crate::progress::ProgressState;

    fn run(
        app: &tauri::AppHandle<tauri::test::MockRuntime>,
        handle: &DatabaseHandle,
        progress_id: &str,
    ) -> Result<PatternIndexOutcome, Error> {
        run_with(app, handle, progress_id, &CancellationToken::new())
    }

    fn run_with(
        app: &tauri::AppHandle<tauri::test::MockRuntime>,
        handle: &DatabaseHandle,
        progress_id: &str,
        cancellation: &CancellationToken,
    ) -> Result<PatternIndexOutcome, Error> {
        let state = app.state::<AppState>();
        index_game_patterns_blocking(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            handle.clone(),
            app.clone(),
            progress_id.to_owned(),
            cancellation,
        )
    }

    fn seed(app: &tauri::AppHandle<tauri::test::MockRuntime>, path: &std::path::Path, games: i32) {
        let state = app.state::<AppState>();
        let mut db = state
            .database_repository
            .connection(&test_target(path), None)
            .unwrap();
        db.transaction::<_, Error, _>(|db| {
            for id in 1..=games {
                insert_game(db, id, &fools_mate_bytes());
            }
            // A position search counts games by their result.
            db.batch_execute("UPDATE Games SET Result = '0-1'")?;
            Ok(())
        })
        .unwrap();
        // Games written outside a validated mutation: no value, no dirty entry.
        db.batch_execute("DELETE FROM PatternDirty").unwrap();
    }

    fn mount_progress(app: &tauri::AppHandle<tauri::test::MockRuntime>) {
        tauri_specta::Builder::<tauri::test::MockRuntime>::new()
            .events(tauri_specta::collect_events!(
                crate::progress::ProgressEvent
            ))
            .mount_events(app);
    }

    fn progress_state(
        app: &tauri::AppHandle<tauri::test::MockRuntime>,
        id: &str,
    ) -> Option<ProgressState> {
        app.state::<AppState>()
            .progress_state
            .get(id)
            .unwrap()
            .map(|item| item.state)
    }

    #[test]
    fn the_backfill_stores_every_pending_game_and_reports_progress() {
        let (_dir, app, handle, path) = blocking_database_case();
        mount_progress(&app);
        seed(&app, &path, 3);
        let outcome = run(&app, &handle, "patterns-1").unwrap();
        assert_eq!(
            outcome,
            PatternIndexOutcome {
                indexed: 3,
                status: PatternIndexStatus::Done
            }
        );
        assert_eq!(
            progress_state(&app, "patterns-1"),
            Some(ProgressState::Succeeded)
        );
        let state = app.state::<AppState>();
        let mut db = state
            .database_repository
            .connection(&test_target(&path), None)
            .unwrap();
        assert!(stored(&mut db)
            .iter()
            .all(|row| row.patterns == Some(checkmate_value())));
        drop(db);
        // A second run finds nothing and starts no progress.
        let again = run(&app, &handle, "patterns-2").unwrap();
        assert_eq!(again.status, PatternIndexStatus::Nothing);
        assert_eq!(progress_state(&app, "patterns-2"), None);
    }

    #[test]
    fn a_read_only_grant_is_not_writable_and_a_missing_database_is_an_error() {
        let (_dir, app, handle, path) =
            schema_database_case("games", vec![PathOperation::DatabaseRead]);
        seed(&app, &path, 1);
        assert_eq!(
            run(&app, &handle, "patterns-ro").unwrap(),
            not_writable_outcome()
        );
        assert_eq!(progress_state(&app, "patterns-ro"), None);

        let (_dir, app, handle, path) = blocking_database_case();
        std::fs::remove_file(&path).unwrap();
        assert!(run(&app, &handle, "patterns-missing").is_err());
    }

    fn not_writable_outcome() -> PatternIndexOutcome {
        PatternIndexOutcome {
            indexed: 0,
            status: PatternIndexStatus::NotWritable,
        }
    }

    #[test]
    fn a_second_backfill_of_the_same_database_reports_already_running() {
        let (_dir, app, handle, path) = blocking_database_case();
        mount_progress(&app);
        seed(&app, &path, 2);
        let state = app.state::<AppState>();
        let target = resolve_database(
            &state.pgn_path_authority,
            &handle,
            PathOperation::DatabaseMutate,
        )
        .unwrap();
        let running = crate::db::game_patterns::claim_backfill_for_test(target.path()).unwrap();
        assert_eq!(
            run(&app, &handle, "patterns-busy").unwrap(),
            PatternIndexOutcome {
                indexed: 0,
                status: PatternIndexStatus::AlreadyRunning
            }
        );
        drop(running);
        // The entry is gone once its owner ends, and a finished run leaves none behind.
        assert_eq!(
            run(&app, &handle, "patterns-free").unwrap().status,
            PatternIndexStatus::Done
        );
        assert!(crate::db::game_patterns::claim_backfill_for_test(target.path()).is_some());
    }

    #[test]
    fn the_backfill_runs_batch_after_batch_and_saves_no_version() {
        let (dir, app, handle, path) = blocking_database_case();
        mount_progress(&app);
        let state = app.state::<AppState>();
        let store = std::sync::Arc::new(crate::version_history::store::VersionStore::open(
            crate::infra::path_authority::ensure_app_owned_default_dir(
                &crate::infra::path_authority::AppDataDir::for_test(dir.path()),
                crate::infra::path_authority::AppOwnedDefaultRoot::VersionHistory,
            )
            .unwrap(),
        ));
        state
            .database_repository
            .initialize_version_history(std::sync::Arc::clone(&store));
        let key = state
            .pgn_path_authority
            .with_mut(|authority| authority.practice_storage_key(handle.path_ref()))
            .unwrap()
            .unwrap();
        store.set_database_enabled(&key, true).unwrap();
        let games = i32::try_from(FILL_BATCH).unwrap() + 1;
        seed(&app, &path, games);

        let outcome = run(&app, &handle, "patterns-batches").unwrap();

        assert_eq!(
            outcome,
            PatternIndexOutcome {
                indexed: u32::try_from(games).unwrap(),
                status: PatternIndexStatus::Done
            }
        );
        // Derived values only: the backfill is no edit worth a version.
        assert!(store.list(&key).unwrap().is_empty());
    }

    #[test]
    fn a_cancelled_backfill_is_an_error_and_frees_its_database() {
        let (_dir, app, handle, path) = blocking_database_case();
        mount_progress(&app);
        seed(&app, &path, 2);
        let cancelled = CancellationToken::new();
        cancelled.cancel();
        assert!(matches!(
            run_with(&app, &handle, "patterns-cancelled", &cancelled),
            Err(Error::Cancellation)
        ));
        let state = app.state::<AppState>();
        let target = resolve_database(
            &state.pgn_path_authority,
            &handle,
            PathOperation::DatabaseMutate,
        )
        .unwrap();
        assert!(crate::db::game_patterns::claim_backfill_for_test(target.path()).is_some());
    }

    const START: &str = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

    /// How many games `START` occurs in, from a search on its own thread (another tab).
    fn games_found(
        app: &tauri::AppHandle<tauri::test::MockRuntime>,
        handle: &DatabaseHandle,
        build: search::IndexBuild,
    ) -> Result<i32, Error> {
        std::thread::scope(|scope| {
            scope
                .spawn(|| {
                    let token = CancellationToken::new();
                    let fens = [START.to_owned()];
                    search::imported_search_tests::run_batch_built(
                        app, handle, &fens, None, build, &token,
                    )
                })
                .join()
                .unwrap()
        })
        .map(|found| {
            found[0]
                .openings
                .iter()
                .map(|stats| stats.white + stats.draw + stats.black)
                .sum()
        })
    }

    /// The index file itself was brought up to date: it is valid without anything this process
    /// remembers, also after the last connection closed.
    fn assert_index_survives_a_restart(
        app: &tauri::AppHandle<tauri::test::MockRuntime>,
        handle: &DatabaseHandle,
        path: &std::path::Path,
        games: i32,
    ) {
        let state = app.state::<AppState>();
        let carried = &state.search_cache.carried_identities;
        assert!(!carried.is_carrying(test_target(path).identity()));
        state.search_cache.clear();
        state.database_repository.retire_idle_entries_for_test();
        assert_eq!(
            games_found(app, handle, search::IndexBuild::Refused).unwrap(),
            games
        );
    }

    /// Seeds a database that needs three batches, builds its index, and runs the backfill with
    /// `between` called after each stored batch with that batch's number.
    fn run_between_batches(
        app: &tauri::AppHandle<tauri::test::MockRuntime>,
        handle: &DatabaseHandle,
        path: &std::path::Path,
        token: &CancellationToken,
        mut between: impl FnMut(u32) + 'static,
    ) -> (i32, Result<PatternIndexOutcome, Error>) {
        mount_progress(app);
        let games = i32::try_from(FILL_BATCH).unwrap() * 2 + 1;
        seed(app, path, games);
        assert_eq!(
            games_found(app, handle, search::IndexBuild::Allowed).unwrap(),
            games
        );
        let mut batch = 0;
        crate::progress::set_running_progress_override(Some(
            move |_: &crate::progress::RunningProgressUpdate| {
                batch += 1;
                between(batch);
                None
            },
        ));
        let outcome = run_with(app, handle, "patterns-search", token);
        crate::progress::clear_running_progress_override();
        (games, outcome)
    }

    /// f-20261222-47: a search between the batches, and the first one after a restart, are
    /// answered from the index that existed before (a refused build proves that none ran).
    #[test]
    fn the_search_index_stays_valid_during_and_after_a_backfill() {
        let (_dir, app, handle, path) = blocking_database_case();
        let found = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let (search_app, search_handle, seen) =
            (app.clone(), handle.clone(), std::sync::Arc::clone(&found));
        let (games, outcome) =
            run_between_batches(&app, &handle, &path, &CancellationToken::new(), move |_| {
                search_app.state::<AppState>().search_cache.clear();
                seen.lock().unwrap().push(
                    games_found(&search_app, &search_handle, search::IndexBuild::Refused).unwrap(),
                );
            });
        assert_eq!(outcome.unwrap().status, PatternIndexStatus::Done);
        assert_eq!(*found.lock().unwrap(), vec![games; 3]);
        assert_index_survives_a_restart(&app, &handle, &path, games);
    }

    #[test]
    fn a_cancelled_backfill_keeps_the_search_index() {
        let (_dir, app, handle, path) = blocking_database_case();
        let token = CancellationToken::new();
        let cancel = token.clone();
        let (games, outcome) =
            run_between_batches(&app, &handle, &path, &token, move |_| cancel.cancel());
        assert!(matches!(outcome, Err(Error::Cancellation)));
        let state = app.state::<AppState>();
        let mut db = state
            .database_repository
            .connection(&test_target(&path), None)
            .unwrap();
        assert_eq!(
            pending_game_patterns(&mut db).unwrap(),
            i64::from(games) - FILL_BATCH
        );
        drop(db);
        assert_index_survives_a_restart(&app, &handle, &path, games);
    }

    /// A game added between two batches makes the index stale for good; the index built for it
    /// then stays valid through the batches that follow.
    #[test]
    fn a_game_added_during_a_backfill_still_invalidates_the_search_index() {
        let (_dir, app, handle, path) = blocking_database_case();
        let answers = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let (edit_app, edit_handle, seen) =
            (app.clone(), handle.clone(), std::sync::Arc::clone(&answers));
        let (games, outcome) = run_between_batches(
            &app,
            &handle,
            &path,
            &CancellationToken::new(),
            move |batch| {
                let refused = search::IndexBuild::Refused;
                let mut seen = seen.lock().unwrap();
                if batch == 1 {
                    let state = edit_app.state::<AppState>();
                    insert_db_game_from_reader(
                        &state.pgn_path_authority,
                        &state.database_repository,
                        &state.search_cache,
                        edit_handle.clone(),
                        "[Event \"?\"]\n[Result \"0-1\"]\n\n1. f3 e5 2. g4 Qh4# 0-1\n".as_bytes(),
                        &CancellationToken::new(),
                    )
                    .unwrap();
                    // Before and after the next batch: neither carries the old index over the edit.
                    seen.push(games_found(&edit_app, &edit_handle, refused).ok());
                } else if batch == 2 {
                    seen.push(games_found(&edit_app, &edit_handle, refused).ok());
                    let build = search::IndexBuild::Allowed;
                    seen.push(games_found(&edit_app, &edit_handle, build).ok());
                } else {
                    seen.push(games_found(&edit_app, &edit_handle, refused).ok());
                }
            },
        );
        assert_eq!(outcome.unwrap().status, PatternIndexStatus::Done);
        let with_edit = Some(games + 1);
        assert_eq!(
            *answers.lock().unwrap(),
            vec![None, None, with_edit, with_edit],
            "refused after the edit, rebuilt, then valid after the last batch"
        );
        assert_eq!(
            games_found(&app, &handle, search::IndexBuild::Refused).ok(),
            with_edit
        );
    }

    /// Seeds one game, builds the index for a file dated an hour ago, so that any later write
    /// changes the file's time on every file system, and returns the resolved target.
    fn indexed_an_hour_ago(
        app: &tauri::AppHandle<tauri::test::MockRuntime>,
        handle: &DatabaseHandle,
        path: &std::path::Path,
    ) -> crate::infra::path_authority::DatabaseFileTarget {
        mount_progress(app);
        seed(app, path, 1);
        let state = app.state::<AppState>();
        let target = test_target(path);
        let mut db = state.database_repository.connection(&target, None).unwrap();
        settle_wal(&mut db, target.leaf());
        std::fs::OpenOptions::new()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(SystemTime::now() - std::time::Duration::from_secs(3_600))
            .unwrap();
        assert_eq!(
            games_found(app, handle, search::IndexBuild::Allowed).unwrap(),
            1
        );
        target
    }

    /// What a process that dies during a backfill leaves: batches whose end was never recorded.
    #[test]
    fn a_backfill_that_never_finished_costs_one_index_build() {
        let (_dir, app, handle, path) = blocking_database_case();
        let target = indexed_an_hour_ago(&app, &handle, &path);
        let state = app.state::<AppState>();
        let token = CancellationToken::new();
        let mut db = state.database_repository.connection(&target, None).unwrap();
        crate::db::derived_writes::store_batch(
            &state.database_repository,
            &state.search_cache,
            &target,
            &mut db,
            &token,
            |db| backfill_game_patterns_batch(db, &token),
        )
        .unwrap();
        drop(db);
        assert!(games_found(&app, &handle, search::IndexBuild::Refused).is_ok());
        state.search_cache.carried_identities.forget_for_test();
        assert!(matches!(
            games_found(&app, &handle, search::IndexBuild::Refused),
            Err(Error::NotIndexed)
        ));
        assert!(games_found(&app, &handle, search::IndexBuild::Allowed).is_ok());
        assert!(games_found(&app, &handle, search::IndexBuild::Refused).is_ok());
    }

    /// The game list's count begins before the values are stored and can outlast the run. It keeps
    /// the batches out of the database file, which changes only once the count has ended.
    #[test]
    fn a_reader_that_outlasts_the_backfill_does_not_cost_the_search_index() {
        let (_dir, app, handle, path) = blocking_database_case();
        let target = indexed_an_hour_ago(&app, &handle, &path);
        let state = app.state::<AppState>();
        let mut reader = state.database_repository.connection(&target, None).unwrap();
        reader
            .batch_execute("BEGIN; SELECT COUNT(*) FROM Games;")
            .unwrap();
        let written = || std::fs::metadata(&path).unwrap().modified().unwrap();
        let before = written();

        let outcome = run(&app, &handle, "patterns-reader").unwrap();

        assert_eq!(outcome.status, PatternIndexStatus::Done);
        assert_eq!(written(), before, "the reader keeps the batch in the WAL");
        assert!(games_found(&app, &handle, search::IndexBuild::Refused).is_ok());
        reader.batch_execute("COMMIT;").unwrap();
        drop(reader);
        let deadline = std::time::Instant::now() + TEST_STALL_BOUND;
        while state
            .search_cache
            .carried_identities
            .is_carrying(target.identity())
        {
            assert!(
                std::time::Instant::now() < deadline,
                "the last step never ran"
            );
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        assert_ne!(written(), before);
        assert_index_survives_a_restart(&app, &handle, &path, 1);
    }

    /// A search that begins while a batch commits waits for it instead of finding a file that
    /// matches no index.
    #[cfg(unix)]
    #[test]
    fn a_search_during_a_batch_waits_for_it_and_finds_the_index() {
        let (_dir, app, handle, path) = blocking_database_case();
        let target = indexed_an_hour_ago(&app, &handle, &path);
        let state = app.state::<AppState>();
        let token = CancellationToken::new();
        let mut db = state.database_repository.connection(&target, None).unwrap();
        let found = std::thread::scope(|scope| {
            crate::db::derived_writes::store_batch(
                &state.database_repository,
                &state.search_cache,
                &target,
                &mut db,
                &token,
                |db| {
                    let waits = state
                        .search_cache
                        .carried_identities
                        .observe_wait(target.identity());
                    let search =
                        scope.spawn(|| games_found(&app, &handle, search::IndexBuild::Refused));
                    waits.recv_timeout(TEST_STALL_BOUND).unwrap();
                    backfill_game_patterns_batch(db, &token)?;
                    Ok(search)
                },
            )
            .unwrap()
            .join()
            .unwrap()
        });
        assert_eq!(found.unwrap(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn a_read_only_file_is_not_writable() {
        use std::os::unix::fs::PermissionsExt;
        let (dir, app, handle, path) = blocking_database_case();
        mount_progress(&app);
        seed(&app, &path, 1);
        let state = app.state::<AppState>();
        state.database_repository.retire_idle_entries_for_test();
        for read_only in [&path, &dir.path().to_path_buf()] {
            std::fs::set_permissions(read_only, std::fs::Permissions::from_mode(0o555)).unwrap();
        }
        let outcome = run(&app, &handle, "patterns-read-only-file");
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(outcome.unwrap(), not_writable_outcome());
    }
}
