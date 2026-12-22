use super::*;
use diesel::connection::SimpleConnection;
use std::path::{Path, PathBuf};

#[test]
fn temp_game_import_keeps_years_and_summaries_separate() {
    let mut db = SqliteConnection::establish(":memory:").unwrap();
    db.batch_execute(CREATE_TABLES_SQL).unwrap();
    db.transaction::<_, Error, _>(|db| {
        for (date, white, elo) in [
            ("2023.01.01", "Earlier", 1600),
            ("2024.??.??", "Later", 2400),
        ] {
            TempGame {
                event_name: Some("Annual".into()),
                date: Some(date.into()),
                white_name: Some(white.into()),
                white_elo: Some(elo),
                ..Default::default()
            }
            .insert_to_db(db)?;
        }
        refresh_derived_database_data(db)
    })
    .unwrap();
    let editions = events::table
        .filter(events::name.eq("Annual"))
        .order(events::year)
        .load::<Event>(&mut db)
        .unwrap();
    assert_eq!(
        editions
            .iter()
            .map(|event| (
                event.year,
                event.game_count,
                event.player_count,
                event.avg_elo
            ))
            .collect::<Vec<_>>(),
        vec![(2023, 1, 1, Some(1600)), (2024, 1, 1, Some(2400))]
    );
    event_summary_tests::assert_event_summaries(&mut db);
}

#[test]
fn production_date_edit_moves_edition_and_removes_emptied_edition() {
    let (_dir, app, handle, path) = blocking_database_case();
    let state = app.state::<AppState>();
    let token = CancellationToken::new();
    let pgn =
        "[Event \"Annual\"]\n[Date \"2023.01.01\"]\n[White \"One\"]\n[Black \"Two\"]\n\n1. e4 *";
    let first = insert_db_game_from_reader(
        &state.pgn_path_authority,
        &state.database_repository,
        &state.search_cache,
        handle.clone(),
        pgn.as_bytes(),
        &token,
    )
    .unwrap();
    // The 2024 edition the edited game joins; a game alone on its row would keep it.
    insert_db_game_from_reader(
        &state.pgn_path_authority,
        &state.database_repository,
        &state.search_cache,
        handle.clone(),
        pgn.replace("2023.01.01", "2024.06.01").as_bytes(),
        &token,
    )
    .unwrap();
    let mut db = SqliteConnection::establish(path.to_str().unwrap()).unwrap();
    let old_id = games::table
        .find(first.id)
        .select(games::event_id)
        .first::<i32>(&mut db)
        .unwrap();
    write_db_game_blocking(
        &state.pgn_path_authority,
        &state.database_repository,
        &state.search_cache,
        handle,
        first.id,
        pgn.replace("2023.01.01", "2024.??.??"),
        first.stamp,
        &token,
    )
    .unwrap();
    assert!(events::table
        .find(old_id)
        .first::<Event>(&mut db)
        .optional()
        .unwrap()
        .is_none());
    let edition = events::table
        .filter(events::name.eq("Annual"))
        .first::<Event>(&mut db)
        .unwrap();
    assert_eq!((edition.year, edition.game_count), (2024, 2));
    assert_eq!(
        games::table
            .find(first.id)
            .select(games::event_id)
            .first::<i32>(&mut db)
            .unwrap(),
        edition.id
    );
    event_summary_tests::assert_event_summaries(&mut db);
}

#[test]
fn production_name_sort_orders_editions_newest_first_in_both_directions() {
    let (_dir, app, handle, path) = blocking_database_case();
    let mut db = SqliteConnection::establish(path.to_str().unwrap()).unwrap();
    db.batch_execute(
        "INSERT INTO Events(ID,Name,Year) VALUES
        (1,'Annual',2023),(2,'Annual',2025),(3,'Annual',0),(4,'Before',2024),(5,'After',2024);",
    )
    .unwrap();
    let state = app.state::<AppState>();
    for (direction, expected) in [
        (SortDirection::Asc, vec![5, 2, 1, 3, 4]),
        (SortDirection::Desc, vec![4, 2, 1, 3, 5]),
    ] {
        let mut ids = Vec::new();
        for page in 1..=3 {
            let result = get_tournaments_blocking(
                &state.pgn_path_authority,
                &state.database_repository,
                handle.clone(),
                TournamentQuery {
                    options: QueryOptions {
                        sort: TournamentSort::Name,
                        direction: direction.clone(),
                        page: Some(page),
                        page_size: Some(2),
                        skip_count: false,
                    },
                    name: None,
                    id: None,
                },
                &CancellationToken::new(),
            )
            .unwrap();
            assert_eq!(result.count, Some(5));
            ids.extend(result.data.into_iter().map(|event| event.id));
        }
        assert_eq!(ids, expected, "{direction:?}");
    }
}

#[test]
fn production_id_filter_returns_one_edition_with_its_year() {
    let (_dir, app, handle, path) = blocking_database_case();
    let mut db = SqliteConnection::establish(path.to_str().unwrap()).unwrap();
    db.batch_execute(
        "INSERT INTO Events(ID,Name,Year) VALUES (1,'Annual',2023),(2,'Annual',2025),(3,'Annual',0);",
    )
    .unwrap();
    let state = app.state::<AppState>();
    for (id, expected) in [(2, vec![(2, 2025)]), (3, vec![(3, 0)]), (99, vec![])] {
        let result = get_tournaments_blocking(
            &state.pgn_path_authority,
            &state.database_repository,
            handle.clone(),
            TournamentQuery {
                options: QueryOptions {
                    sort: TournamentSort::Name,
                    direction: SortDirection::Asc,
                    page: Some(1),
                    page_size: Some(1),
                    skip_count: false,
                },
                name: None,
                id: Some(id),
            },
            &CancellationToken::new(),
        )
        .unwrap();
        assert_eq!(result.count, i32::try_from(expected.len()).ok(), "id {id}");
        assert_eq!(
            result
                .data
                .iter()
                .map(|event| (event.id, event.year))
                .collect::<Vec<_>>(),
            expected
        );
    }
}

#[test]
fn production_games_tournament_filter_keeps_one_edition() {
    let (_dir, app, handle, path) = blocking_database_case();
    let state = app.state::<AppState>();
    let token = CancellationToken::new();
    for (date, white) in [("2023.01.01", "Earlier"), ("2024.01.01", "Later")] {
        let pgn = format!(
            "[Event \"Annual\"]\n[Date \"{date}\"]\n[White \"{white}\"]\n[Black \"Two\"]\n\n1. e4 *"
        );
        insert_db_game_from_reader(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            handle.clone(),
            pgn.as_bytes(),
            &token,
        )
        .unwrap();
    }
    let mut db = SqliteConnection::establish(path.to_str().unwrap()).unwrap();
    let later = events::table
        .filter(events::name.eq("Annual"))
        .filter(events::year.eq(2024))
        .select(events::id)
        .first::<i32>(&mut db)
        .unwrap();
    let games = get_games_blocking(
        &state.pgn_path_authority,
        &state.database_repository,
        handle,
        GameQuery {
            tournament_id: Some(later),
            ..GameQuery::new()
        },
        &token,
    )
    .unwrap();
    assert_eq!(games.count, Some(1));
    assert_eq!(
        games
            .data
            .iter()
            .map(|game| (game.white.as_str(), game.event_id))
            .collect::<Vec<_>>(),
        vec![("Later", later)]
    );
}

fn upgrade_case() -> (
    tempfile::TempDir,
    tauri::AppHandle<tauri::test::MockRuntime>,
    DatabaseHandle,
    PathBuf,
) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("upgrade.db3");
    let mut db = SqliteConnection::establish(path.to_str().unwrap()).unwrap();
    db.batch_execute("PRAGMA foreign_keys=ON;").unwrap();
    db.batch_execute(&migrations::pre_event_edition_schema())
        .unwrap();
    db.batch_execute(
        "INSERT INTO Info(Name,Value) VALUES('Version','2.3.0');
        INSERT INTO Events(ID,Name) VALUES(7,'Annual');
        INSERT INTO Games(EventID,Date) VALUES(7,'2023.01.01'),(7,'2024.01.01');
        CREATE TRIGGER require_upgrade_foreign_keys BEFORE UPDATE OF EventID ON Games
        WHEN (SELECT foreign_keys FROM pragma_foreign_keys) != 1
        BEGIN SELECT RAISE(ABORT,'upgrade disabled foreign keys'); END;",
    )
    .unwrap();
    drop(db);
    let (app, handle) =
        database_app_with_grant(dir.path(), &path, "Upgrade", full_database_operations());
    (dir, app, handle, path)
}

fn assert_upgrade_result(path: &Path, upgraded: bool, game_count: i64, data_revision: u64) {
    let mut db = SqliteConnection::establish(path.to_str().unwrap()).unwrap();
    let version = info::table
        .filter(info::name.eq("Version"))
        .select(info::value)
        .first::<Option<String>>(&mut db)
        .unwrap();
    assert_eq!(
        version.as_deref(),
        Some(if upgraded {
            migrations::CURRENT_DATABASE_VERSION
        } else {
            migrations::PRE_EVENT_EDITION_DATABASE_VERSION
        })
    );
    assert_eq!(
        games::table.count().get_result::<i64>(&mut db).unwrap(),
        game_count
    );
    assert_eq!(
        repository::read_data_revision(&mut db).unwrap(),
        data_revision
    );
    if upgraded {
        assert_eq!(
            events::table
                .filter(events::name.eq("Annual"))
                .count()
                .get_result::<i64>(&mut db)
                .unwrap(),
            2
        );
        event_summary_tests::assert_event_summaries(&mut db);
        assert_eq!(
            diesel::select(diesel::dsl::sql::<diesel::sql_types::BigInt>(
                "(SELECT COUNT(*) FROM pragma_foreign_key_check)"
            ))
            .get_result::<i64>(&mut db)
            .unwrap(),
            0
        );
    } else {
        assert_eq!(
            diesel::select(diesel::dsl::sql::<diesel::sql_types::BigInt>(
                "(SELECT COUNT(*) FROM pragma_table_info('Events') WHERE name='Year')"
            ))
            .get_result::<i64>(&mut db)
            .unwrap(),
            0
        );
    }
}

#[test]
fn validated_mutation_keeps_the_committed_upgrade_when_it_fails() {
    for succeeds in [false, true] {
        let (_dir, app, handle, path) = upgrade_case();
        let state = app.state::<AppState>();
        let target = resolve_database(
            &state.pgn_path_authority,
            &handle,
            PathOperation::DatabaseMutate,
        )
        .unwrap();
        let result = with_validated_mutation(
            &state.database_repository,
            &state.search_cache,
            &target,
            &CancellationToken::new(),
            &state.pgn_path_authority,
            &handle,
            |db| {
                assert_eq!(
                    diesel::select(diesel::dsl::sql::<diesel::sql_types::Integer>(
                        "(SELECT foreign_keys FROM pragma_foreign_keys)"
                    ))
                    .get_result::<i32>(db)?,
                    1
                );
                assert_eq!(
                    events::table
                        .filter(events::name.eq("Annual"))
                        .count()
                        .get_result::<i64>(db)?,
                    2
                );
                if succeeds {
                    Ok(())
                } else {
                    Err(Error::Conflict("injected caller failure".into()))
                }
            },
        );
        assert_eq!(result.is_ok(), succeeds);
        if !succeeds {
            assert!(
                matches!(result,Err(Error::Conflict(message)) if message=="injected caller failure")
            );
        }
        assert_upgrade_result(&path, true, 2, u64::from(succeeds));
    }
}

#[test]
fn failed_upgrade_rolls_back_every_step_and_can_be_retried() {
    let (_dir, app, handle, path) = upgrade_case();
    let mut db = SqliteConnection::establish(path.to_str().unwrap()).unwrap();
    // The Version marker is the last write, so every earlier step has run.
    db.batch_execute(
        "CREATE TRIGGER fail_upgrade_insert BEFORE INSERT ON Info WHEN NEW.Name='Version'
         BEGIN SELECT RAISE(ABORT,'injected upgrade failure'); END;
         CREATE TRIGGER fail_upgrade_update BEFORE UPDATE ON Info WHEN NEW.Name='Version'
         BEGIN SELECT RAISE(ABORT,'injected upgrade failure'); END;",
    )
    .unwrap();
    drop(db);
    let state = app.state::<AppState>();
    let target = resolve_database(
        &state.pgn_path_authority,
        &handle,
        PathOperation::DatabaseMutate,
    )
    .unwrap();
    let error = state
        .database_repository
        .connection(&target, None)
        .map(|_| ())
        .unwrap_err();
    assert!(
        format!("{error:?}").contains("injected upgrade failure"),
        "{error:?}"
    );
    assert_upgrade_result(&path, false, 2, 0);

    let mut db = SqliteConnection::establish(path.to_str().unwrap()).unwrap();
    db.batch_execute(
        "PRAGMA foreign_keys=ON;
         DROP TRIGGER fail_upgrade_insert;
         DROP TRIGGER fail_upgrade_update;",
    )
    .unwrap();
    // The repository keeps reporting this failed job, so retry on a fresh connection.
    db.immediate_transaction::<_, Error, _>(migrations::validate_existing_database)
        .unwrap();
    drop(db);
    assert_upgrade_result(&path, true, 2, 0);
}

#[test]
fn pgn_conversion_keeps_the_committed_upgrade_when_it_fails() {
    #[cfg(unix)]
    pgn_conversion_after_upgrade_case(false);
    pgn_conversion_after_upgrade_case(true);
}

fn pgn_conversion_after_upgrade_case(succeeds: bool) {
    let (dir, app, handle, path) = upgrade_case();
    tauri_specta::Builder::<tauri::test::MockRuntime>::new()
        .events(tauri_specta::collect_events!(ConvertProgress))
        .mount_events(&app);
    let source = dir.path().join("import.pgn");
    std::fs::write(
        &source,
        // Within the gap of 2024.01.01, so it joins that edition.
        "[Event \"Annual\"]\n[Date \"2024.03.06\"]\n\n1. e4 *",
    )
    .unwrap();
    let file = grant_pgn_file(&app, &source, "import.pgn", vec![PathOperation::ReadPgn]);
    let state = app.state::<AppState>();
    #[cfg(unix)]
    let _failure = (!succeeds).then(repository::fail_next_revision_bump);
    let result = convert_pgn_blocking(
        &state.pgn_path_authority,
        &state.database_repository,
        &state.search_cache,
        vec![file],
        handle.clone(),
        None,
        app.clone(),
        "Upgrade".into(),
        None,
        handle.path_ref().id.clone(),
        &CancellationToken::new(),
    );
    assert_eq!(result.is_ok(), succeeds, "{result:?}");
    if !succeeds {
        assert!(
            matches!(result,Err(Error::Conflict(message)) if message=="injected revision bump failure")
        );
    }
    assert_upgrade_result(
        &path,
        true,
        if succeeds { 3 } else { 2 },
        u64::from(succeeds),
    );
}

/// (ID, Year, GameCount) of every edition of `name`, by ID.
fn edition_rows(db: &mut SqliteConnection, name: &str) -> Vec<(i32, i32, i32)> {
    events::table
        .filter(events::name.eq(name))
        .order(events::id)
        .select((events::id, events::year, events::game_count))
        .load(db)
        .unwrap()
}

fn memory_database() -> SqliteConnection {
    let mut db = SqliteConnection::establish(":memory:").unwrap();
    db.batch_execute("PRAGMA foreign_keys = ON;").unwrap();
    db.batch_execute(CREATE_TABLES_SQL).unwrap();
    db
}

fn import_dates(db: &mut SqliteConnection, name: &str, dates: &[&str]) {
    db.transaction::<_, Error, _>(|db| {
        for date in dates {
            TempGame {
                event_name: Some(name.into()),
                date: Some((*date).into()),
                ..Default::default()
            }
            .insert_to_db(db)?;
        }
        refresh_derived_database_data(db)
    })
    .unwrap();
}

#[test]
fn import_joins_a_season_across_new_year_and_splits_a_name_reused_in_one_year() {
    let mut db = memory_database();
    import_dates(
        &mut db,
        "Club",
        &["2023.10.05", "2023.12.14", "2024.01.11", "2024.03.21"],
    );
    import_dates(&mut db, "Cup", &["2024.03.09", "2024.10.26"]);
    let club = events::table
        .filter(events::name.eq("Club"))
        .load::<Event>(&mut db)
        .unwrap();
    assert_eq!(
        club.iter()
            .map(|event| (
                event.year,
                event.game_count,
                event.start_date.as_deref(),
                event.end_date.as_deref()
            ))
            .collect::<Vec<_>>(),
        [(2023, 4, Some("2023.10.05"), Some("2024.03.21"))]
    );
    // Two rows share (Cup, 2024): the edition identity is not the year.
    let cup = edition_rows(&mut db, "Cup");
    assert_eq!(
        cup.iter()
            .map(|(_, year, games)| (*year, *games))
            .collect::<Vec<_>>(),
        [(2024, 1), (2024, 1)]
    );
    event_summary_tests::assert_event_summaries(&mut db);
}

fn insert_game(
    state: &AppState,
    handle: &DatabaseHandle,
    event: &str,
    date: &str,
) -> InsertedDbGame {
    let pgn = format!(
        "[Event \"{event}\"]\n[Date \"{date}\"]\n[White \"One\"]\n[Black \"Two\"]\n\n1. e4 *"
    );
    insert_db_game_from_reader(
        &state.pgn_path_authority,
        &state.database_repository,
        &state.search_cache,
        handle.clone(),
        pgn.as_bytes(),
        &CancellationToken::new(),
    )
    .unwrap()
}

#[test]
fn production_bridging_game_merges_editions_and_its_deletion_splits_them() {
    let (_dir, app, handle, path) = blocking_database_case();
    let state = app.state::<AppState>();
    for date in ["2023.10.05", "2024.03.01", "2024.03.08", "2024.03.15"] {
        insert_game(&state, &handle, "Club", date);
    }
    let mut db = SqliteConnection::establish(path.to_str().unwrap()).unwrap();
    let before = edition_rows(&mut db, "Club");
    let [(_, 2023, 1), (later, 2024, 3)] = before.as_slice() else {
        panic!("two editions expected: {before:?}");
    };
    let later = *later;

    // 76 and 72 days to its neighbours: one edition, kept in the larger later row.
    let bridge = insert_game(&state, &handle, "Club", "2023.12.20");
    assert_eq!(edition_rows(&mut db, "Club"), [(later, 2023, 5)]);
    event_summary_tests::assert_event_summaries(&mut db);

    delete_db_game_blocking(
        &state.pgn_path_authority,
        &state.database_repository,
        &state.search_cache,
        handle,
        bridge.id,
        &bridge.stamp,
        &CancellationToken::new(),
    )
    .unwrap();
    let after = edition_rows(&mut db, "Club");
    let [(kept, 2024, 3), (_, 2023, 1)] = after.as_slice() else {
        panic!("the split editions expected: {after:?}");
    };
    assert_eq!(*kept, later);
    event_summary_tests::assert_event_summaries(&mut db);
}

#[test]
fn production_date_edit_within_one_year_across_a_gap_moves_to_a_new_edition() {
    let (_dir, app, handle, path) = blocking_database_case();
    let state = app.state::<AppState>();
    let first = insert_game(&state, &handle, "Cup", "2024.01.10");
    let second = insert_game(&state, &handle, "Cup", "2024.01.20");
    let mut db = SqliteConnection::establish(path.to_str().unwrap()).unwrap();
    let event_of = |db: &mut SqliteConnection, id: i32| {
        games::table
            .find(id)
            .select(games::event_id)
            .first::<i32>(db)
            .unwrap()
    };
    assert_eq!(event_of(&mut db, first.id), event_of(&mut db, second.id));

    // Same calendar year, so the provisional row is the same; the refresh splits.
    write_db_game_blocking(
        &state.pgn_path_authority,
        &state.database_repository,
        &state.search_cache,
        handle,
        second.id,
        "[Event \"Cup\"]\n[Date \"2024.09.20\"]\n[White \"One\"]\n[Black \"Two\"]\n\n1. e4 *"
            .into(),
        second.stamp,
        &CancellationToken::new(),
    )
    .unwrap();
    assert_ne!(event_of(&mut db, first.id), event_of(&mut db, second.id));
    assert_eq!(
        edition_rows(&mut db, "Cup")
            .iter()
            .map(|(_, year, games)| (*year, *games))
            .collect::<Vec<_>>(),
        [(2024, 1), (2024, 1)]
    );
    event_summary_tests::assert_event_summaries(&mut db);
}

#[test]
fn rows_without_a_usable_name_are_never_regrouped() {
    let mut db = memory_database();
    db.batch_execute(
        "INSERT INTO Events(ID,Name) VALUES(5,NULL),(6,''),(7,'Unknown');
         INSERT INTO Games(EventID,Date) VALUES
            (5,'2010.01.01'),(5,'2020.01.01'),
            (6,'2010.01.01'),(6,'2020.01.01'),
            (7,'2010.01.01'),(7,NULL);",
    )
    .unwrap();
    db.transaction::<_, Error, _>(refresh_derived_database_data)
        .unwrap();
    let rows = events::table
        .filter(events::id.ne(0))
        .order(events::id)
        .select((events::id, events::game_count))
        .load::<(i32, i32)>(&mut db)
        .unwrap();
    assert_eq!(rows, [(5, 2), (6, 2), (7, 2)]);
}

#[test]
fn an_undated_game_moves_out_of_a_dated_row() {
    let mut db = memory_database();
    db.batch_execute(
        "INSERT INTO Events(ID,Name,Year) VALUES(20,'Mixed',2024);
         INSERT INTO Games(ID,EventID,Date) VALUES(1,20,'2024.05.01'),(2,20,NULL);",
    )
    .unwrap();
    db.transaction::<_, Error, _>(refresh_derived_database_data)
        .unwrap();
    let rows = edition_rows(&mut db, "Mixed");
    let [(20, 2024, 1), (undated, 0, 1)] = rows.as_slice() else {
        panic!("a dated and an undated edition expected: {rows:?}");
    };
    assert_eq!(
        games::table
            .find(2)
            .select(games::event_id)
            .first::<i32>(&mut db)
            .unwrap(),
        *undated
    );
    event_summary_tests::assert_event_summaries(&mut db);
}

#[test]
fn create_event_reuses_the_lowest_id_row_of_a_name_and_year() {
    let mut db = memory_database();
    db.batch_execute("INSERT INTO Events(ID,Name,Year) VALUES(11,'Open',2024),(10,'Open',2024);")
        .unwrap();
    assert_eq!(
        ops::create_event(&mut db, "Open", Some("2024.05.01"))
            .unwrap()
            .id,
        10
    );
    let created = ops::create_event(&mut db, "Open", Some("2025.05.01")).unwrap();
    assert_eq!((created.year, created.id > 11), (2025, true));
    assert_eq!(
        ops::create_event(&mut db, "Open", Some("2025.06.01"))
            .unwrap()
            .id,
        created.id
    );
}

/// Inserts `games` as (event, date, white) through the production insert, applies `edit` to the
/// first game through the production rewrite, and returns the rows of every game before and
/// after, with the database for further checks.
fn edit_first_game(
    games_to_insert: &[(&str, &str, &str)],
    edit: (&str, &str, &str),
) -> (Vec<Game>, Vec<Game>, SqliteConnection, tempfile::TempDir) {
    let (dir, app, handle, path) = blocking_database_case();
    let state = app.state::<AppState>();
    let token = CancellationToken::new();
    let pgn = |(event, date, white): (&str, &str, &str)| {
        format!(
            "[Event \"{event}\"]\n[Date \"{date}\"]\n[White \"{white}\"]\n[Black \"X\"]\n\n1. e4 *"
        )
    };
    let inserted: Vec<_> = games_to_insert
        .iter()
        .map(|game| {
            insert_db_game_from_reader(
                &state.pgn_path_authority,
                &state.database_repository,
                &state.search_cache,
                handle.clone(),
                pgn(*game).as_bytes(),
                &token,
            )
            .unwrap()
        })
        .collect();
    let mut db = SqliteConnection::establish(path.to_str().unwrap()).unwrap();
    let rows = |db: &mut SqliteConnection| -> Vec<Game> {
        inserted
            .iter()
            .map(|game| games::table.find(game.id).first::<Game>(db).unwrap())
            .collect()
    };
    let before = rows(&mut db);
    write_db_game_blocking(
        &state.pgn_path_authority,
        &state.database_repository,
        &state.search_cache,
        handle,
        inserted[0].id,
        pgn(edit),
        inserted[0].stamp.clone(),
        &token,
    )
    .unwrap();
    let after = rows(&mut db);
    event_summary_tests::assert_event_summaries(&mut db);
    (before, after, db, dir)
}

fn row_and_stamp(game: &Game) -> (i32, String) {
    (game.event_id, queries::game_row_stamp(game))
}

#[test]
fn production_event_edit_leaves_a_distant_edition_of_the_same_year_on_its_row() {
    // f-20261220-08: the calendar-year lookup put A on B's row, and the regrouping then gave
    // that row to A, the earlier edition, and moved B to a new row.
    let (before, after, mut db, _dir) = edit_first_game(
        &[("Other", "2025.01.02", "A"), ("Open", "2025.09.01", "B")],
        ("Open", "2025.01.02", "A"),
    );
    assert_eq!(row_and_stamp(&after[1]), row_and_stamp(&before[1]));
    let rows = edition_rows(&mut db, "Open");
    assert_eq!(rows.len(), 2, "two editions of Open expected: {rows:?}");
}

#[test]
fn production_date_edit_away_from_a_shared_row_leaves_the_other_game_on_it() {
    // The row's stored bounds still hold A's old date: measured with it, 2025.01.01 lies 90
    // days from the row, A stayed and took the row from C, 151 days away.
    let (before, after, mut db, _dir) = edit_first_game(
        &[("Open", "2025.04.01", "A"), ("Open", "2025.06.01", "C")],
        ("Open", "2025.01.01", "A"),
    );
    assert_eq!(before[0].event_id, before[1].event_id);
    assert_eq!(row_and_stamp(&after[1]), row_and_stamp(&before[1]));
    assert_ne!(after[0].event_id, after[1].event_id);
    assert_eq!(edition_rows(&mut db, "Open").len(), 2);
}

#[test]
fn production_date_edit_of_a_sole_game_keeps_its_row() {
    let (before, after, mut db, _dir) =
        edit_first_game(&[("Open", "2025.01.02", "A")], ("Open", "2025.11.01", "A"));
    assert_eq!(after[0].event_id, before[0].event_id);
    assert_eq!(edition_rows(&mut db, "Open").len(), 1);
}

#[test]
fn create_event_joins_the_closest_dated_row_within_the_gap() {
    let mut db = memory_database();
    db.batch_execute(
        "INSERT INTO Events(ID,Name,Year,StartDate,EndDate,GameCount) VALUES
         (10,'Open',2024,'2024.10.01','2024.12.20',5),
         (11,'Open',2025,'2025.09.01','2025.09.01',1),
         (12,'Open',2025,'2025.03.01','2025.03.05',1);",
    )
    .unwrap();
    let id = |db: &mut SqliteConnection, date: &str| {
        ops::create_event(db, "Open", Some(date)).unwrap().id
    };
    // A game of the same calendar year as row 11 but 242 days away joins the 2024 season.
    assert_eq!(id(&mut db, "2025.01.02"), 10);
    assert_eq!(id(&mut db, "2025.04.01"), 12);
    assert_eq!(id(&mut db, "2025.08.20"), 11);
    // Nothing within the gap: a new row, which a later undated-bounds lookup of that year reuses.
    let created = id(&mut db, "2026.06.01");
    assert!(created > 12);
    assert_eq!(id(&mut db, "2026.11.30"), created);
}
