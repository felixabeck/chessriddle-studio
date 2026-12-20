use super::*;
use diesel::connection::SimpleConnection;
use tauri::Manager;

fn run_game_query(
    app: &tauri::AppHandle<tauri::test::MockRuntime>,
    handle: &DatabaseHandle,
    query: GameQuery,
) -> (Option<i32>, Vec<i32>) {
    let state = app.state::<AppState>();
    let response = get_games_blocking(
        &state.pgn_path_authority,
        &state.database_repository,
        handle.clone(),
        query,
        &CancellationToken::new(),
    )
    .unwrap();
    (
        response.count,
        response.data.into_iter().map(|game| game.id).collect(),
    )
}

fn run_player_query(
    app: &tauri::AppHandle<tauri::test::MockRuntime>,
    handle: &DatabaseHandle,
    sort: PlayerSort,
    direction: SortDirection,
    range: Option<(i32, i32)>,
    page: Option<i32>,
    page_size: Option<i32>,
) -> (Option<i32>, Vec<i32>) {
    let state = app.state::<AppState>();
    let response = get_players_blocking(
        &state.pgn_path_authority,
        &state.database_repository,
        handle.clone(),
        PlayerQuery {
            options: QueryOptions {
                skip_count: false,
                page,
                page_size,
                sort,
                direction,
            },
            name: None,
            name_match: None,
            range,
        },
        &CancellationToken::new(),
    )
    .unwrap();
    (
        response.count,
        response.data.into_iter().map(|player| player.id).collect(),
    )
}

fn check_sort_ties_and_pages(
    label: &str,
    expected_asc: &[i32],
    expected_desc: &[i32],
    mut query_ids: impl FnMut(SortDirection, Option<i32>, Option<i32>) -> (Option<i32>, Vec<i32>),
) -> Vec<String> {
    let page_size = 2;
    let mut failures = Vec::new();
    for (direction, expected) in [
        (SortDirection::Asc, expected_asc),
        (SortDirection::Desc, expected_desc),
    ] {
        let (count, unpaged_ids) = query_ids(direction.clone(), None, None);
        if count != Some(expected.len() as i32) {
            failures.push(format!(
                "{label} {direction:?}: expected count {:?}, got {count:?}",
                Some(expected.len() as i32)
            ));
        }
        if unpaged_ids != expected {
            failures.push(format!(
                "{label} {direction:?}: expected unpaged {expected:?}, got {unpaged_ids:?}"
            ));
        }

        let page_count = expected.len().div_ceil(page_size as usize) as i32;
        let mut paged_ids = Vec::new();
        for page in 1..=page_count {
            let (page_total, ids) = query_ids(direction.clone(), Some(page), Some(page_size));
            if page_total != Some(expected.len() as i32) {
                failures.push(format!(
                    "{label} {direction:?} page {page}: expected count {:?}, got {page_total:?}",
                    Some(expected.len() as i32)
                ));
            }
            paged_ids.extend(ids);
        }
        if paged_ids != unpaged_ids {
            failures.push(format!(
                "{label} {direction:?}: paged {paged_ids:?} != unpaged {unpaged_ids:?}"
            ));
        }

        let (_, past_end_ids) = query_ids(direction.clone(), Some(page_count + 1), Some(page_size));
        if !past_end_ids.is_empty() {
            failures.push(format!(
                "{label} {direction:?}: past-end page not empty: {past_end_ids:?}"
            ));
        }
    }
    failures
}

#[test]
fn game_sorts_break_ties_by_id_in_sort_direction_across_pages() {
    struct GameSortCase {
        sort: GameSort,
        driver_index: &'static str,
        seed_sql: &'static str,
        range1: Option<(i32, i32)>,
        range2: Option<(i32, i32)>,
    }

    // Each case pairs an unfiltered scan (ascending ID order, catching a missing
    // Desc tiebreak) with a range-filtered scan over an indexed column whose values
    // decrease as ID increases (descending ID order, catching a missing Asc tiebreak).
    let cases = [
        GameSortCase {
            sort: GameSort::Date,
            driver_index: "CREATE INDEX games_white_elo_idx ON Games(WhiteElo);",
            seed_sql: "INSERT INTO Games(ID, WhiteMaterial, BlackMaterial, Moves, WhiteElo, Date, UTCTime) VALUES
                (10, 0, 0, X'', 2600, NULL, NULL),
                (11, 0, 0, X'', 2500, '2026.01.01', '12:00:00'),
                (12, 0, 0, X'', 2400, '2026.01.01', '12:00:00'),
                (13, 0, 0, X'', 2300, '2026.01.01', '12:00:00'),
                (14, 0, 0, X'', 2200, '2026.01.02', '08:00:00'),
                (15, 0, 0, X'', 2100, NULL, NULL);",
            range1: Some((2000, 3000)),
            range2: None,
        },
        GameSortCase {
            sort: GameSort::WhiteElo,
            driver_index: "CREATE INDEX games_black_elo_idx ON Games(BlackElo);",
            seed_sql: "INSERT INTO Games(ID, WhiteMaterial, BlackMaterial, Moves, BlackElo, WhiteElo) VALUES
                (10, 0, 0, X'', 2600, NULL),
                (11, 0, 0, X'', 2500, 2500),
                (12, 0, 0, X'', 2400, 2500),
                (13, 0, 0, X'', 2300, 2500),
                (14, 0, 0, X'', 2200, 2700),
                (15, 0, 0, X'', 2100, NULL);",
            range1: None,
            range2: Some((2000, 3000)),
        },
        GameSortCase {
            sort: GameSort::BlackElo,
            driver_index: "CREATE INDEX games_white_elo_idx ON Games(WhiteElo);",
            seed_sql: "INSERT INTO Games(ID, WhiteMaterial, BlackMaterial, Moves, WhiteElo, BlackElo) VALUES
                (10, 0, 0, X'', 2600, NULL),
                (11, 0, 0, X'', 2500, 2500),
                (12, 0, 0, X'', 2400, 2500),
                (13, 0, 0, X'', 2300, 2500),
                (14, 0, 0, X'', 2200, 2700),
                (15, 0, 0, X'', 2100, NULL);",
            range1: Some((2000, 3000)),
            range2: None,
        },
        GameSortCase {
            sort: GameSort::PlyCount,
            driver_index: "CREATE INDEX games_white_elo_idx ON Games(WhiteElo);",
            seed_sql: "INSERT INTO Games(ID, WhiteMaterial, BlackMaterial, Moves, WhiteElo, PlyCount) VALUES
                (10, 0, 0, X'', 2600, NULL),
                (11, 0, 0, X'', 2500, 40),
                (12, 0, 0, X'', 2400, 40),
                (13, 0, 0, X'', 2300, 40),
                (14, 0, 0, X'', 2200, 80),
                (15, 0, 0, X'', 2100, NULL);",
            range1: Some((2000, 3000)),
            range2: None,
        },
        GameSortCase {
            sort: GameSort::Round,
            driver_index: "CREATE INDEX games_white_elo_idx ON Games(WhiteElo);",
            seed_sql: "INSERT INTO Games(ID, WhiteMaterial, BlackMaterial, Moves, WhiteElo, Round) VALUES
                (10, 0, 0, X'', 2600, NULL),
                (11, 0, 0, X'', 2500, '1'),
                (12, 0, 0, X'', 2400, '1'),
                (13, 0, 0, X'', 2300, '1'),
                (14, 0, 0, X'', 2200, '2'),
                (15, 0, 0, X'', 2100, NULL);",
            range1: Some((2000, 3000)),
            range2: None,
        },
        GameSortCase {
            sort: GameSort::TimeControl,
            driver_index: "CREATE INDEX games_white_elo_idx ON Games(WhiteElo);",
            seed_sql: "INSERT INTO Games(ID, WhiteMaterial, BlackMaterial, Moves, WhiteElo, TimeControl) VALUES
                (10, 0, 0, X'', 2600, NULL),
                (11, 0, 0, X'', 2500, '180+2'),
                (12, 0, 0, X'', 2400, '180+2'),
                (13, 0, 0, X'', 2300, '180+2'),
                (14, 0, 0, X'', 2200, '1200+10'),
                (15, 0, 0, X'', 2100, NULL);",
            range1: Some((2000, 3000)),
            range2: None,
        },
    ];

    let mut failures = Vec::new();
    for case in cases {
        let (_dir, app, handle, path) = blocking_database_case();
        let mut db = SqliteConnection::establish(path.to_str().unwrap()).unwrap();
        db.batch_execute(case.driver_index).unwrap();
        db.batch_execute(case.seed_sql).unwrap();
        drop(db);

        for (filter_label, sides, range1, range2) in [
            ("unfiltered", None, None, None),
            (
                "reverse-scan",
                Some(Sides::WhiteBlack),
                case.range1,
                case.range2,
            ),
        ] {
            failures.extend(check_sort_ties_and_pages(
                &format!("{:?} ({filter_label})", case.sort),
                &[10, 15, 11, 12, 13, 14],
                &[14, 13, 12, 11, 15, 10],
                |direction, page, page_size| {
                    run_game_query(
                        &app,
                        &handle,
                        GameQuery {
                            options: Some(QueryOptions {
                                skip_count: false,
                                page,
                                page_size,
                                sort: case.sort.clone(),
                                direction,
                            }),
                            sides: sides.clone(),
                            range1,
                            range2,
                            ..GameQuery::new()
                        },
                    )
                },
            ));
        }
    }
    assert!(
        failures.is_empty(),
        "tiebreak failures:\n{}",
        failures.join("\n")
    );
}

#[test]
fn player_name_sort_breaks_ties_by_id_in_sort_direction_across_pages() {
    let (_dir, app, handle, path) = blocking_database_case();
    let mut db = SqliteConnection::establish(path.to_str().unwrap()).unwrap();
    // Players.Name is TEXT UNIQUE (nullable), so multiple NULL-named rows tie.
    // Non-monotonic Elo values indexed by test_players_elo_idx make the range
    // query scan the tied NULL rows in [12, 10, 11] order (neither ascending
    // nor descending ID), so reverting either direction's tiebreak fails.
    db.batch_execute(
        "CREATE INDEX test_players_elo_idx ON Players(Elo);
         INSERT INTO Players(ID, Name, Elo) VALUES
            (10, NULL, 2200),
            (11, NULL, 2400),
            (12, NULL, 2100),
            (13, 'Alpha', 2150),
            (14, 'Zulu', 2250);",
    )
    .unwrap();
    drop(db);

    let mut failures = Vec::new();
    for range in [None, Some((2000, 2500))] {
        failures.extend(check_sort_ties_and_pages(
            &format!("PlayerSort::Name range={range:?}"),
            &[10, 11, 12, 13, 14],
            &[14, 13, 12, 11, 10],
            |direction, page, page_size| {
                run_player_query(
                    &app,
                    &handle,
                    PlayerSort::Name,
                    direction,
                    range,
                    page,
                    page_size,
                )
            },
        ));
    }
    assert!(
        failures.is_empty(),
        "tiebreak failures:\n{}",
        failures.join("\n")
    );
}

#[test]
fn player_elo_sort_breaks_ties_by_id_in_sort_direction_across_pages() {
    let (_dir, app, handle, path) = blocking_database_case();
    let mut db = SqliteConnection::establish(path.to_str().unwrap()).unwrap();
    // An (Elo ASC, ID DESC) index causes an untied `ORDER BY Elo ASC` to walk
    // tied rows in descending ID order, and an untied `ORDER BY Elo DESC` to walk
    // them in ascending ID order, so reverting either direction's tiebreak fails.
    db.batch_execute(
        "CREATE INDEX test_players_elo_id_desc ON Players(Elo ASC, ID DESC);
         INSERT INTO Players(ID, Name, Elo) VALUES
            (10, 'P10', NULL),
            (11, 'P11', 2500),
            (12, 'P12', 2500),
            (13, 'P13', 2500),
            (14, 'P14', 2700),
            (15, 'P15', NULL);",
    )
    .unwrap();
    drop(db);

    let failures = check_sort_ties_and_pages(
        "PlayerSort::Elo",
        &[10, 15, 11, 12, 13, 14],
        &[14, 13, 12, 11, 15, 10],
        |direction, page, page_size| {
            run_player_query(
                &app,
                &handle,
                PlayerSort::Elo,
                direction,
                None,
                page,
                page_size,
            )
        },
    );
    assert!(
        failures.is_empty(),
        "tiebreak failures:\n{}",
        failures.join("\n")
    );
}

#[cfg(unix)]
#[test]
fn game_date_sort_query_plan_uses_date_sort_index_without_temp_btree() {
    #[derive(QueryableByName)]
    struct QueryPlanRow {
        #[diesel(sql_type = Text)]
        detail: String,
    }

    let (_dir, app, handle, path) = blocking_database_case();
    let mut db = SqliteConnection::establish(path.to_str().unwrap()).unwrap();
    create_required_indexes(&mut db).unwrap();
    db.batch_execute(
        "INSERT INTO Games(ID, WhiteMaterial, BlackMaterial, Moves, Date, UTCTime) VALUES
            (10, 0, 0, X'', '2026.01.01', '12:00:00'),
            (11, 0, 0, X'', '2026.01.01', '12:00:00'),
            (12, 0, 0, X'', '2026.01.02', '08:00:00');",
    )
    .unwrap();

    for (sort, direction) in [
        (GameSort::Date, SortDirection::Asc),
        (GameSort::Date, SortDirection::Desc),
        (GameSort::Newest, SortDirection::Desc),
    ] {
        run_game_query(
            &app,
            &handle,
            GameQuery {
                options: Some(QueryOptions {
                    skip_count: false,
                    page: Some(1),
                    page_size: Some(25),
                    sort: sort.clone(),
                    direction: direction.clone(),
                }),
                ..GameQuery::new()
            },
        );
        let sql = queries::take_last_game_page_sql().unwrap();
        let sql = sql
            .split(" -- binds")
            .next()
            .unwrap()
            .replace("LIMIT ? OFFSET ?", "LIMIT 25 OFFSET 0");
        let details: Vec<String> = sql_query(format!("EXPLAIN QUERY PLAN {sql}"))
            .load::<QueryPlanRow>(&mut db)
            .unwrap()
            .into_iter()
            .map(|row| row.detail)
            .collect();
        assert!(
            details
                .iter()
                .any(|detail| detail.contains("games_date_sort_idx")),
            "expected games_date_sort_idx for {sort:?} {direction:?}, got: {details:?}"
        );
        assert!(
            !details
                .iter()
                .any(|detail| detail.contains("USE TEMP B-TREE")),
            "unexpected temp B-tree sort for {sort:?} {direction:?}, got: {details:?}"
        );
    }
}

/// Six games with distinct, tied and missing values in every sorted column, including the joined
/// player, event and site names.
fn seed_position_games(path: &std::path::Path) {
    let mut db = SqliteConnection::establish(path.to_str().unwrap()).unwrap();
    db.batch_execute(
        "INSERT INTO Players(ID, Name) VALUES (11, 'Carlsen'), (12, 'Anand'), (13, 'Carlsen Junior'), (14, 'Ding');
         INSERT INTO Events(ID, Name, Year) VALUES (21, 'Open', 2026), (22, 'Club', 2025), (23, 'Open', 2025);
         INSERT INTO Sites(ID, Name) VALUES (31, 'Berlin'), (32, 'Aachen');
         INSERT INTO Games(ID, WhiteID, BlackID, EventID, SiteID, WhiteMaterial, BlackMaterial, Moves, WhiteElo, BlackElo, Date, UTCTime, PlyCount, Round, Result, TimeControl) VALUES
            (10, 11, 12, 21, 31, 0, 0, X'', 2600, 2100, NULL, NULL, 40, '2', '1-0', '600+5'),
            (11, 12, 13, 22, 32, 0, 0, X'', 2500, NULL, '2026.01.01', '12:00:00', 40, '1', '0-1', '180+2'),
            (12, 13, 14, 23, 31, 0, 0, X'', NULL, 2400, '2026.01.01', '12:00:00', NULL, '1', '1/2-1/2', NULL),
            (13, 14, 11, 21, 32, 0, 0, X'', 2300, 2400, '2025.??.??', NULL, 80, NULL, '1-0', '180+2'),
            (14, 11, 14, 22, 31, 0, 0, X'', 2200, 2700, '2026.01.02', '08:00:00', 20, '3', NULL, '?'),
            (15, 13, 12, 23, 32, 0, 0, X'', 2500, 2000, NULL, NULL, 40, '2', '1-0', '1200+10');",
    )
    .unwrap();
}

const POSITION_SORTS: [GameSort; 13] = [
    GameSort::Id,
    GameSort::Date,
    GameSort::Newest,
    GameSort::WhiteElo,
    GameSort::BlackElo,
    GameSort::PlyCount,
    GameSort::Result,
    GameSort::White,
    GameSort::Black,
    GameSort::Event,
    GameSort::Site,
    GameSort::Round,
    GameSort::TimeControl,
];

fn position_of(
    app: &tauri::AppHandle<tauri::test::MockRuntime>,
    handle: &DatabaseHandle,
    id: i32,
    query: GameListQuery,
) -> Option<u32> {
    let state = app.state::<AppState>();
    get_game_position_blocking(
        &state.pgn_path_authority,
        &state.database_repository,
        handle.clone(),
        id,
        Some(query),
        &CancellationToken::new(),
    )
    .unwrap()
}

#[test]
fn game_position_matches_the_shown_list_for_every_sort_direction_and_filter() {
    let (_dir, app, handle, path) = blocking_database_case();
    seed_position_games(&path);

    let mut failures = Vec::new();
    for sort in POSITION_SORTS {
        for direction in [SortDirection::Asc, SortDirection::Desc] {
            for (label, outcome, range1, player_name) in [
                ("unfiltered", None, None, None),
                ("white wins", Some("1-0".to_string()), None, None),
                ("rated white", None, Some((2200, 2550)), None),
                ("Carlsen's games", None, None, Some("carlsen".to_string())),
            ] {
                // The list sends its page; the place is in the whole filtered list regardless.
                let list_query = GameListQuery {
                    options: Some(QueryOptions {
                        skip_count: false,
                        page: Some(2),
                        page_size: Some(2),
                        sort: sort.clone(),
                        direction: direction.clone(),
                    }),
                    outcome: outcome.clone(),
                    sides: Some(Sides::WhiteBlack),
                    range1,
                    player_name: player_name.clone(),
                    ..GameListQuery::default()
                };
                let mut whole: GameQuery = list_query.clone().into();
                if let Some(options) = whole.options.as_mut() {
                    options.page = None;
                    options.page_size = None;
                }
                let (_, shown) = run_game_query(&app, &handle, whole);
                for id in 9..=16 {
                    let position = position_of(&app, &handle, id, list_query.clone());
                    let expected = shown
                        .iter()
                        .position(|shown_id| *shown_id == id)
                        .map(|index| index as u32 + 1);
                    if position != expected {
                        failures.push(format!(
                            "{sort:?} {direction:?} {label}: game {id} expected {expected:?}, got {position:?} (list {shown:?})"
                        ));
                    }
                }
            }
        }
    }
    assert!(
        failures.is_empty(),
        "position failures:\n{}",
        failures.join("\n")
    );
}

#[test]
fn a_position_walk_past_its_budget_answers_unknown_and_a_game_number_count_does_not_walk() {
    let (_dir, app, handle, path) = blocking_database_case();
    seed_position_games(&path);
    let query = |sort: GameSort| GameListQuery {
        options: Some(QueryOptions {
            skip_count: false,
            page: None,
            page_size: None,
            sort,
            direction: SortDirection::Asc,
        }),
        ..GameListQuery::default()
    };
    queries::POSITION_WALK_BUDGET_OVERRIDE
        .with(|budget| budget.set(Some(std::time::Duration::ZERO)));
    let walked = position_of(&app, &handle, 12, query(GameSort::Date));
    let counted = position_of(&app, &handle, 12, query(GameSort::Id));
    let missing = position_of(&app, &handle, 99, query(GameSort::Date));
    queries::POSITION_WALK_BUDGET_OVERRIDE.with(|budget| budget.set(None));
    assert_eq!(walked, None, "a walk past its budget has no answer");
    assert_eq!(counted, Some(3), "game-number order is counted, not walked");
    assert_eq!(missing, None);
    assert_eq!(
        position_of(&app, &handle, 12, query(GameSort::Date)),
        Some(5)
    );
}

#[test]
fn player_name_sort_folds_accents_case_and_leading_punctuation() {
    let (_dir, app, handle, path) = blocking_database_case();
    let mut db = SqliteConnection::establish(path.to_str().unwrap()).unwrap();
    let mut id = |name: &str| create_player(&mut db, name).unwrap().id;
    let (zulu, pedersen, oster, gabriel) = (
        id("zulu, Anna"),
        id("Pedersen, Ole"),
        id("Østergaard, Jens"),
        id(", Gabriel Torres Suarez"),
    );
    drop(db);
    let (_, ascending) = run_player_query(
        &app,
        &handle,
        PlayerSort::Name,
        SortDirection::Asc,
        None,
        None,
        None,
    );
    assert_eq!(ascending, [gabriel, oster, pedersen, zulu]);
}

#[test]
fn time_control_sort_orders_by_length_and_keeps_equal_lengths_in_groups() {
    let (_dir, app, handle, path) = blocking_database_case();
    let mut db = SqliteConnection::establish(path.to_str().unwrap()).unwrap();
    db.batch_execute(
        "INSERT INTO Games(ID, WhiteMaterial, BlackMaterial, Moves, TimeControl) VALUES
            (10, 0, 0, X'', '1200+10'),
            (11, 0, 0, X'', '300+0'),
            (12, 0, 0, X'', '180+3'),
            (13, 0, 0, X'', '300+0'),
            (14, 0, 0, X'', '180+3'),
            (15, 0, 0, X'', '3+2'),
            (16, 0, 0, X'', '90 min + 30 sec'),
            (17, 0, 0, X'', '120+1'),
            (18, 0, 0, X'', '?'),
            (19, 0, 0, X'', NULL);",
    )
    .unwrap();
    drop(db);
    let sorted = |direction| {
        run_game_query(
            &app,
            &handle,
            GameQuery {
                options: Some(QueryOptions {
                    skip_count: false,
                    page: None,
                    page_size: None,
                    sort: GameSort::TimeControl,
                    direction,
                }),
                ..GameQuery::new()
            },
        )
        .1
    };
    let ascending = [19, 18, 17, 15, 12, 14, 11, 13, 10, 16];
    assert_eq!(sorted(SortDirection::Asc), ascending);
    let mut descending = ascending;
    descending.reverse();
    assert_eq!(sorted(SortDirection::Desc), descending);
}
