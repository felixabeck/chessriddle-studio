use super::*;

#[test]
fn generic_online_pools_are_not_tournaments() {
    for name in [
        "Rated Blitz game",
        "Casual Correspondence game",
        "Rated Chess960 game",
        "  Rated Rapid game  ",
        "rated blitz game",
        "casual correspondence game",
        "rated chess960 game",
        "casual classical GAME",
        "RATED Blitz Game",
        "Live Chess",
        "Live Chess - Chess960",
        "Daily Chess",
        "Let's Play!",
    ] {
        assert!(is_generic_online_event(name), "{name}");
    }
    for name in [
        "Rated Blitz tournament https://lichess.org/tournament/abc",
        "Rated Blitz swiss https://lichess.org/swiss/abc",
        "Rated game",
        "Hourly SuperBlitz Arena",
        "Titled Tuesday Blitz",
        "Live Chess Championship",
        "Club Championship",
        "Rated Blitz games",
        "rated blitz tournament https://lichess.org/tournament/abc",
        "rated blitz swiss https://lichess.org/swiss/abc",
        "rated game",
        "rated blitz games",
        "unrated blitz game",
        "rated  game",
        // The suffix test must not slice inside a multi-byte character.
        "Rated Zürich",
    ] {
        assert!(!is_generic_online_event(name), "{name}");
    }
}

fn seed(db: &mut SqliteConnection) {
    db.batch_execute(
        "INSERT INTO Players (ID, Name) VALUES
            (1, 'Me'), (2, 'Me Alt'), (3, 'Opponent A'), (4, 'Opponent B');
        INSERT INTO Sites (ID, Name) VALUES (1, 'Berlin');
        INSERT INTO Events (ID, Name, StartDate, EndDate, SiteID, Year) VALUES
            (1, 'Club Championship', '2025.03.01', '2025.03.20', 1, 2025),
            (2, 'City Open', '2026.05.10', '2026.05.12', 0, 2026),
            (3, 'Rated Blitz game', '2026.01.01', '2026.01.01', 0, 2026),
            (4, 'Rated Blitz tournament https://lichess.org/tournament/abc', '2024.01.01',
                '2024.01.01', 0, 2024),
            (5, 'Live Chess - Chess960', '2026.02.01', '2026.02.01', 0, 2026),
            (6, '?', '2026.03.01', '2026.03.01', 0, 2026),
            (7, NULL, '2026.04.01', '2026.04.01', 0, 2026),
            (8, 'Unrated Cup', '2023.06.01', '2023.06.01', 0, 2023);
        INSERT INTO Games (ID, EventID, Date, Round, WhiteID, WhiteElo, BlackID, BlackElo, Result)
        VALUES
            -- Club: a win against 2000 in round 10 with the later rating.
            (1, 1, '2025.03.01', '10', 1, 1800, 3, 2000, '1-0'),
            -- Club: a draw as Black against an unrated (0) opponent in round 9, the first round.
            (2, 1, '2025.03.01', '9', 4, 0, 1, 1810, '1/2-1/2'),
            -- Club: the second id, a rated opponent, unknown result.
            (3, 1, '2025.03.02', '11', 2, 1790, 3, 2000, '*'),
            -- Club: both sides requested ids, no side to score.
            (4, 1, '2025.03.02', '12', 1, 1800, 2, 1790, '1-0'),
            -- City Open: a win as Black.
            (5, 2, '2026.05.10', '1', 3, 2100, 1, 1850, '0-1'),
            (6, 3, '2026.01.01', NULL, 1, 1700, 4, 1700, '1-0'),
            (7, 4, '2024.01.01', NULL, 1, 1500, 3, 1600, '0-1'),
            (8, 5, '2026.02.01', NULL, 1, 1500, 3, 1600, '1-0'),
            (9, 6, '2026.03.01', NULL, 1, 1500, 3, 1600, '1-0'),
            (10, 7, '2026.04.01', NULL, 1, 1500, 3, 1600, '1-0'),
            -- Unrated Cup: the player's rating is 0 once and absent once.
            (11, 8, '2023.06.01', '1', 1, 0, 3, 1600, '1-0'),
            (12, 8, '2023.06.01', '2', 4, 1500, 1, NULL, '0-1');",
    )
    .unwrap();
}

fn tournaments(ids: Vec<i32>) -> (tempfile::TempDir, Result<Vec<PlayerTournament>, Error>) {
    let (dir, app, handle, database) = blocking_database_case();
    let state = app.state::<AppState>();
    {
        let mut db = state
            .database_repository
            .connection(&test_target(&database), None)
            .unwrap();
        seed(&mut db);
    }
    let result = get_player_tournaments_blocking(
        &state.pgn_path_authority,
        &state.database_repository,
        handle,
        ids,
        &CancellationToken::new(),
    );
    (dir, result)
}

#[test]
fn groups_a_players_games_by_event_from_the_players_side() {
    let (_dir, result) = tournaments(vec![2, 1, 1]);
    let rows = result.unwrap();
    let names: Vec<&str> = rows.iter().map(|row| row.name.as_str()).collect();
    // Pools, placeholder and unnamed events are absent; the Lichess arena stays; newest first.
    assert_eq!(
        names,
        [
            "City Open",
            "Club Championship",
            "Rated Blitz tournament https://lichess.org/tournament/abc",
            "Unrated Cup"
        ]
    );
    let unrated = &rows[3];
    assert_eq!(unrated.player_elo, None);
    assert_eq!((unrated.games, unrated.won, unrated.rated_won), (2, 2, 2));
    let mut unrated_opponents = unrated.rated_opponent_elos.clone();
    unrated_opponents.sort_unstable();
    assert_eq!(unrated_opponents, [1500, 1600]);

    let club = &rows[1];
    assert_eq!(club.id, 1);
    assert_eq!(club.site.as_deref(), Some("Berlin"));
    assert_eq!(club.start_date.as_deref(), Some("2025.03.01"));
    assert_eq!(club.end_date.as_deref(), Some("2025.03.20"));
    assert_eq!(club.games, 3);
    assert_eq!((club.won, club.drawn, club.lost), (1, 1, 0));
    assert_eq!(
        (club.rated_won, club.rated_drawn, club.rated_lost),
        (1, 0, 0)
    );
    // The unknown result against 2000 and the draw against an unrated opponent are not in it.
    assert_eq!(club.rated_opponent_elos, [2000]);
    // Round 9 comes before round 10 numerically.
    assert_eq!(club.player_elo, Some(1810));

    let open = &rows[0];
    assert_eq!(open.site, None);
    assert_eq!((open.games, open.won, open.rated_won), (1, 1, 1));
    assert_eq!(open.rated_opponent_elos, [2100]);
    assert_eq!(open.player_elo, Some(1850));

    let arena = &rows[2];
    assert_eq!((arena.games, arena.lost, arena.rated_lost), (1, 1, 1));
    assert_eq!(arena.rated_opponent_elos, [1600]);
}

#[test]
fn a_single_id_scores_games_against_the_other_id() {
    let (_dir, result) = tournaments(vec![1]);
    let club = result.unwrap().into_iter().find(|row| row.id == 1).unwrap();
    // Game 4 against the second id now counts; game 3 (the second id's own game) does not.
    assert_eq!(club.games, 3);
    assert_eq!((club.won, club.drawn, club.lost), (2, 1, 0));
    let mut opponents = club.rated_opponent_elos.clone();
    opponents.sort_unstable();
    assert_eq!(opponents, [1790, 2000]);
}

#[test]
fn refuses_no_ids_and_more_than_the_cap() {
    let (_dir, result) = tournaments(Vec::new());
    assert!(matches!(result, Err(Error::InvalidInput(_))));
    let too_many: Vec<i32> = (1..=(MAX_PLAYER_TOURNAMENT_IDS as i32 + 1)).collect();
    let (_dir, result) = tournaments(too_many);
    assert!(matches!(result, Err(Error::InvalidInput(_))));
    // Duplicates count once, so the cap is on distinct ids.
    let at_cap: Vec<i32> = (1..=MAX_PLAYER_TOURNAMENT_IDS as i32)
        .chain(std::iter::once(1))
        .collect();
    let (_dir, result) = tournaments(at_cap);
    assert!(result.is_ok());
}

#[test]
fn a_cancelled_request_reads_nothing() {
    let (_dir, app, handle, _database) = blocking_database_case();
    let state = app.state::<AppState>();
    let cancellation = CancellationToken::new();
    cancellation.cancel();
    let result = get_player_tournaments_blocking(
        &state.pgn_path_authority,
        &state.database_repository,
        handle,
        vec![1],
        &cancellation,
    );
    assert!(matches!(result, Err(Error::Cancellation)));
}

#[test]
fn text_that_is_no_date_is_undated_and_day_first_game_dates_count() {
    let (_dir, app, handle, database) = blocking_database_case();
    let state = app.state::<AppState>();
    {
        let mut db = state
            .database_repository
            .connection(&test_target(&database), None)
            .unwrap();
        seed(&mut db);
        // A database summarised before unreadable dates were left out, with games stored before
        // `22/07/2022` was read as a date.
        db.batch_execute(
            "INSERT INTO Events (ID, Name, StartDate, EndDate, SiteID, Year) VALUES
                (9, 'Slovakia Open', 'NaN-NaN-NaN', 'øøøø.øø.øø', 0, 0);
            INSERT INTO Games (ID, EventID, Date, Round, WhiteID, WhiteElo, BlackID, BlackElo,
                Result)
            VALUES
                (13, 9, '0000-00-00', '1', 1, 1900, 3, 2000, '1-0'),
                (14, 9, '22/07/2022', '2', 1, 1950, 3, 2000, '1-0');",
        )
        .unwrap();
    }
    let rows = get_player_tournaments_blocking(
        &state.pgn_path_authority,
        &state.database_repository,
        handle,
        vec![1],
        &CancellationToken::new(),
    )
    .unwrap();
    let last = rows.last().unwrap();
    assert_eq!(last.name, "Slovakia Open");
    assert_eq!(
        (last.start_date.as_deref(), last.end_date.as_deref()),
        (None, None)
    );
    // The dated game comes before the one whose date is no date, whatever their rounds.
    assert_eq!(last.player_elo, Some(1950));
}

#[test]
fn an_unknown_month_ranks_below_a_known_one_of_the_same_year() {
    let (_dir, app, handle, database) = blocking_database_case();
    let state = app.state::<AppState>();
    {
        let mut db = state
            .database_repository
            .connection(&test_target(&database), None)
            .unwrap();
        db.batch_execute(
            "INSERT INTO Players (ID, Name) VALUES (1, 'Me'), (3, 'Opponent');
            INSERT INTO Events (ID, Name, StartDate, EndDate, SiteID, Year) VALUES
                (1, 'Partly dated', '2024.??.??', '2024.??.??', 0, 2024),
                (2, 'June', '2024.06.01', '2024.06.01', 0, 2024);
            INSERT INTO Games (ID, EventID, Date, WhiteID, BlackID, Result) VALUES
                (1, 1, '2024.??.??', 1, 3, '1-0'),
                (2, 2, '2024.06.01', 1, 3, '1-0');",
        )
        .unwrap();
    }
    let rows = get_player_tournaments_blocking(
        &state.pgn_path_authority,
        &state.database_repository,
        handle,
        vec![1],
        &CancellationToken::new(),
    )
    .unwrap();
    let names: Vec<&str> = rows.iter().map(|row| row.name.as_str()).collect();
    assert_eq!(names, ["June", "Partly dated"]);
}
