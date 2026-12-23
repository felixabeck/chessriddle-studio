use super::*;

fn seeded_case() -> (
    tempfile::TempDir,
    tauri::AppHandle<tauri::test::MockRuntime>,
    DatabaseHandle,
    std::path::PathBuf,
) {
    let (dir, app, handle, database) = blocking_database_case();
    {
        let state = app.state::<AppState>();
        let mut db = state
            .database_repository
            .connection(&test_target(&database), None)
            .unwrap();
        db.batch_execute(
            "INSERT INTO Players (ID, Name) VALUES (1, 'Ann'), (2, 'Ben'), (3, NULL);
            INSERT INTO Events (ID, Name) VALUES (1, 'Cup'), (2, 'Other');
            INSERT INTO Games (ID, EventID, Date, Round, WhiteID, WhiteElo, BlackID, BlackElo,
                Result, PlyCount, Moves, WhiteMaterial, BlackMaterial)
            VALUES
                (1, 1, '2026.01.02', '2', 1, 2100, 2, NULL, '1-0', 40, X'', 39, 39),
                (2, 1, '????.??.??', '?', 2, NULL, 1, 2100, '1/2-1/2', NULL, X'', 39, 39),
                (3, 2, '2026.01.01', '1', 1, 2100, 2, 2000, '0-1', 10, X'', 39, 39),
                (4, 1, '2026.1.2', '', 1, 2100, 3, 0, NULL, 60, X'', 39, 39),
                (5, 1, '2026.01.01', '10', 3, 0, 2, 2000, '*', 40, X'', 39, 39),
                (6, 1, NULL, NULL, 2, 2000, 1, 2100, '0-1', 60, X'', 39, 39),
                (7, 1, '2026.??.??', '2', 2, 2000, 1, 2100, '0-1', 20, X'', 39, 39);",
        )
        .unwrap();
    }
    (dir, app, handle, database)
}

#[test]
fn lists_every_game_of_the_tournament_without_reading_its_moves() {
    let (_dir, app, handle, database) = seeded_case();
    let state = app.state::<AppState>();
    let read = |tournament| {
        get_tournament_cross_table_games_blocking(
            &state.pgn_path_authority,
            &state.database_repository,
            handle.clone(),
            tournament,
            &CancellationToken::new(),
        )
        .unwrap()
    };
    let page = || {
        get_games_blocking(
            &state.pgn_path_authority,
            &state.database_repository,
            handle.clone(),
            GameQuery {
                tournament_id: Some(1),
                ..GameQuery::default()
            },
            &CancellationToken::new(),
        )
    };
    assert_eq!(page().unwrap().data.len(), 6);
    // Moves that cannot be decoded: the page read, which decodes them, fails now.
    state
        .database_repository
        .connection(&test_target(&database), None)
        .unwrap()
        .batch_execute("UPDATE Games SET Moves = X'FFFFFF' WHERE ID = 1;")
        .unwrap();
    assert!(page().is_err());
    let games = read(1);
    let ids: Vec<i32> = games.iter().map(|game| game.id).collect();
    assert_eq!(ids, [1, 2, 4, 5, 6, 7]);
    assert_eq!(
        serde_json::to_value(&games[0]).unwrap(),
        serde_json::json!({
            "id": 1, "white_id": 1, "white": "Ann", "white_elo": 2100,
            "black_id": 2, "black": "Ben", "black_elo": null,
            "date": "2026.01.02", "round": "2", "result": "1-0",
        })
    );
    // A player without a name and a game without a result.
    assert_eq!(games[2].black, "");
    assert_eq!(serde_json::to_value(&games[2].result).unwrap(), "*");
    assert!(read(99).is_empty());
}

#[test]
fn a_tournament_page_puts_blank_cells_last_in_both_directions() {
    let (_dir, app, handle, _database) = seeded_case();
    let state = app.state::<AppState>();
    let ids = |sort: GameSort, direction: SortDirection, page: Option<(i32, i32)>| {
        let response = get_games_blocking(
            &state.pgn_path_authority,
            &state.database_repository,
            handle.clone(),
            GameListQuery {
                options: Some(QueryOptions {
                    skip_count: false,
                    page: page.map(|(page, _)| page),
                    page_size: page.map(|(_, size)| size),
                    sort,
                    direction,
                }),
                tournament_id: Some(1),
                blanks_last: Some(true),
                ..GameListQuery::default()
            }
            .into(),
            &CancellationToken::new(),
        )
        .unwrap();
        assert_eq!(response.count, Some(6));
        response
            .data
            .into_iter()
            .map(|game| game.id)
            .collect::<Vec<_>>()
    };
    for (sort, ascending, descending) in [
        // "2026.1.2" is the date of "2026.01.02"; an unknown month comes before a known one.
        (GameSort::Date, [7, 5, 1, 4, 2, 6], [1, 4, 5, 7, 2, 6]),
        // Rounds compare as text, as in the game list.
        (GameSort::Round, [5, 1, 7, 2, 4, 6], [1, 7, 5, 2, 4, 6]),
        (GameSort::PlyCount, [7, 1, 5, 4, 6, 2], [4, 6, 1, 5, 7, 2]),
    ] {
        for (direction, expected) in [
            (SortDirection::Asc, ascending),
            (SortDirection::Desc, descending),
        ] {
            assert_eq!(
                ids(sort.clone(), direction.clone(), None),
                expected,
                "{sort:?} {direction:?}"
            );
            let paged: Vec<i32> = (1..=3)
                .flat_map(|page| ids(sort.clone(), direction.clone(), Some((page, 2))))
                .collect();
            assert_eq!(paged, expected, "{sort:?} {direction:?} in pages");
        }
    }
}
