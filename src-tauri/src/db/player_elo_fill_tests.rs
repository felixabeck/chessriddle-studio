use super::*;

// Player 1 is the player whose ratings are filled; 2 and 3 are opponents.
fn seed(db: &mut SqliteConnection) {
    db.batch_execute(
        "INSERT INTO Players (ID, Name) VALUES (1, 'Me'), (2, 'Opponent A'), (3, 'Opponent B');
        INSERT INTO Events (ID, Name, StartDate, EndDate, SiteID, Year) VALUES
            (1, 'Club Championship', '2025.03.01', '2025.03.20', 0, 2025);
        INSERT INTO Games (ID, EventID, Date, Round, WhiteID, WhiteElo, BlackID, BlackElo, Result,
            TimeControl, SiteID, WhiteMaterial, BlackMaterial, Moves, PawnHome)
        VALUES
            -- White, empty rating, one-digit month in the stored date.
            (1, 1, '2025.3.01', '1', 1, NULL, 2, NULL, '1-0', '5400+30', 0, 39, 39, X'', 0),
            -- Black, empty rating; the opponent's empty rating is not the player's.
            (2, 1, '2025.03.02', '2', 2, NULL, 1, NULL, '0-1', NULL, 0, 39, 39, X'', 0),
            -- Unrated (0) and an existing rating: a fill leaves them, a replacement may write them.
            (3, 1, '2025.03.03', '3', 1, 0, 3, 1900, '1/2-1/2', NULL, 0, 39, 39, X'', 0),
            (4, 1, '2025.03.04', '4', 3, 1900, 1, 1750, '1-0', NULL, 0, 39, 39, X'', 0),
            -- Another player's game.
            (5, 1, '2025.03.05', '5', 2, NULL, 3, NULL, '1-0', NULL, 0, 39, 39, X'', 0),
            -- The player on both sides: two entries in one page.
            (6, 1, NULL, NULL, 1, NULL, 1, NULL, '*', '180+2', 0, 39, 39, X'', 0);
        UPDATE Events SET AvgElo = NULL;",
    )
    .unwrap();
}

struct Case {
    _dir: tempfile::TempDir,
    app: tauri::AppHandle<tauri::test::MockRuntime>,
    handle: DatabaseHandle,
    database: std::path::PathBuf,
}

impl Case {
    fn new() -> Self {
        let (dir, app, handle, database) = blocking_database_case();
        let case = Case {
            _dir: dir,
            app,
            handle,
            database,
        };
        seed(&mut case.connection());
        case
    }

    fn connection(&self) -> impl std::ops::DerefMut<Target = SqliteConnection> + '_ {
        self.app
            .state::<AppState>()
            .database_repository
            .connection(&test_target(&self.database), None)
            .unwrap()
    }

    fn page(&self, player_id: i32, after: Option<i32>) -> Result<PlayerEloPage, Error> {
        self.scoped_page(player_id, EloGameScope::Missing, after)
    }

    fn scoped_page(
        &self,
        player_id: i32,
        scope: EloGameScope,
        after: Option<i32>,
    ) -> Result<PlayerEloPage, Error> {
        let state = self.app.state::<AppState>();
        get_player_elo_games_blocking(
            &state.pgn_path_authority,
            &state.database_repository,
            self.handle.clone(),
            player_id,
            scope,
            after,
            &CancellationToken::new(),
        )
    }

    fn fill(&self, player_id: i32, fills: Vec<EloFill>) -> Result<u32, Error> {
        let state = self.app.state::<AppState>();
        fill_player_elos_blocking(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            self.handle.clone(),
            player_id,
            "0",
            fills,
            &CancellationToken::new(),
        )
    }

    fn elos(&self, game_id: i32) -> (Option<i32>, Option<i32>) {
        games::table
            .find(game_id)
            .select((games::white_elo, games::black_elo))
            .first(&mut *self.connection())
            .unwrap()
    }

    fn stamp(&self, game_id: i32) -> String {
        let mut db = self.connection();
        let game = games::table.find(game_id).first::<Game>(&mut *db).unwrap();
        let photos = load_game_scoresheet_photos(&mut db, game_id).unwrap();
        game_row_stamp_with_photos(&game, photos.as_deref())
    }
}

fn fill(game_id: i32, side: EloSide, elo: i32) -> EloFill {
    EloFill {
        game_id,
        side,
        expected: None,
        elo,
    }
}

fn replace(game_id: i32, side: EloSide, expected: i32, elo: i32) -> EloFill {
    EloFill {
        game_id,
        side,
        expected: Some(expected),
        elo,
    }
}

#[test]
fn lists_only_the_players_empty_ratings_with_canonical_dates() {
    let case = Case::new();
    let page = case.page(1, None).unwrap();
    let entries: Vec<(i32, EloSide)> = page
        .entries
        .iter()
        .map(|entry| (entry.game_id, entry.side))
        .collect();
    assert_eq!(
        entries,
        [
            (1, EloSide::White),
            (2, EloSide::Black),
            (6, EloSide::White),
            (6, EloSide::Black),
        ]
    );
    assert_eq!(page.entries[0].date.as_deref(), Some("2025.03.01"));
    assert_eq!(page.entries[0].time_control.as_deref(), Some("5400+30"));
    assert_eq!(page.entries[2].date, None);
    assert_eq!(page.next_after, None);
}

#[test]
fn pages_visit_every_entry_once_without_splitting_a_game() {
    let case = Case::new();
    {
        let mut db = case.connection();
        let rows: Vec<String> = (0..PLAYER_ELO_PAGE as i32)
            .map(|offset| {
                let id = 100 + offset;
                format!("({id}, 1, '2025.04.01', 1, NULL, 2, 1500, '1-0')")
            })
            .collect();
        db.batch_execute(&format!(
            "INSERT INTO Games (ID, EventID, Date, WhiteID, WhiteElo, BlackID, BlackElo, Result)
             VALUES {};",
            rows.join(",")
        ))
        .unwrap();
    }
    let first = case.page(1, None).unwrap();
    assert_eq!(first.entries.len(), PLAYER_ELO_PAGE);
    let after = first.next_after.expect("a later page");
    let second = case.page(1, Some(after)).unwrap();
    let mut seen: Vec<(i32, EloSide)> = first
        .entries
        .iter()
        .chain(second.entries.iter())
        .map(|entry| (entry.game_id, entry.side))
        .collect();
    let total = seen.len();
    seen.sort_by_key(|(id, side)| (*id, *side == EloSide::Black));
    seen.dedup();
    assert_eq!(seen.len(), total, "no entry twice");
    assert_eq!(total, PLAYER_ELO_PAGE + 4);
    // Game 6 (both colours) is never split across pages.
    let in_first = first.entries.iter().filter(|e| e.game_id == 6).count();
    assert!(in_first == 0 || in_first == 2, "game 6 split: {in_first}");
    let third = second
        .next_after
        .map(|after| case.page(1, Some(after)).unwrap());
    assert!(third.is_none_or(|page| page.entries.is_empty()));
}

#[test]
fn query_plan_uses_the_player_indexes() {
    #[derive(QueryableByName)]
    struct QueryPlanRow {
        #[diesel(sql_type = diesel::sql_types::Text)]
        detail: String,
    }
    let case = Case::new();
    let mut db = case.connection();
    create_required_indexes(&mut db).unwrap();
    let query = player_games_query(1, 0).select(games::id);
    let sql = diesel::debug_query::<diesel::sqlite::Sqlite, _>(&query)
        .to_string()
        .split(" -- binds")
        .next()
        .unwrap()
        .replacen('?', "1", 2)
        .replacen('?', "0", 1);
    let details: Vec<String> = sql_query(format!("EXPLAIN QUERY PLAN {sql}"))
        .load::<QueryPlanRow>(&mut *db)
        .unwrap()
        .into_iter()
        .map(|row| row.detail)
        .collect();
    let plan = details.join(" | ");
    assert!(plan.contains("games_white_idx"), "{plan}");
    assert!(plan.contains("games_black_idx"), "{plan}");
    assert!(!plan.contains("elo_idx"), "{plan}");
}

#[test]
fn fills_only_empty_ratings_on_the_players_side() {
    let case = Case::new();
    let before = case.stamp(1);
    let filled = case
        .fill(
            1,
            vec![
                fill(1, EloSide::White, 1800),
                fill(2, EloSide::Black, 1810),
                // Unrated (0), an existing rating, the opponent's side, another player's game.
                fill(3, EloSide::White, 1820),
                fill(4, EloSide::Black, 1830),
                fill(2, EloSide::White, 1840),
                fill(5, EloSide::White, 1850),
            ],
        )
        .unwrap();
    assert_eq!(filled, 2);
    assert_eq!(case.elos(1), (Some(1800), None));
    assert_eq!(case.elos(2), (None, Some(1810)));
    assert_eq!(case.elos(3), (Some(0), Some(1900)));
    assert_eq!(case.elos(4), (Some(1900), Some(1750)));
    assert_eq!(case.elos(5), (None, None));
    assert_ne!(
        case.stamp(1),
        before,
        "an open edit sees the game as changed"
    );

    // A rating filled meanwhile is not replaced and counts 0.
    assert_eq!(
        case.fill(1, vec![fill(1, EloSide::White, 1900)]).unwrap(),
        0
    );
    assert_eq!(case.elos(1), (Some(1800), None));
}

#[test]
fn a_fill_refreshes_the_event_average() {
    let case = Case::new();
    case.fill(
        1,
        vec![fill(1, EloSide::White, 1800), fill(2, EloSide::Black, 2000)],
    )
    .unwrap();
    let average: Option<i64> = sql_query("SELECT AvgElo FROM Events WHERE ID = 1")
        .get_result::<AvgEloRow>(&mut *case.connection())
        .unwrap()
        .avg_elo;
    // Games 3 and 4 add 1900, 1900 and 1750 (0 is unrated): (1800 + 2000 + 1900 + 1900 + 1750) / 5.
    assert_eq!(average, Some(1870));
}

#[derive(QueryableByName)]
struct AvgEloRow {
    #[diesel(sql_type = diesel::sql_types::Nullable<diesel::sql_types::BigInt>, column_name = AvgElo)]
    avg_elo: Option<i64>,
}

#[test]
fn refuses_out_of_range_ratings_and_too_many_fills() {
    let case = Case::new();
    for elo in [0, -1, MAX_GAME_HEADER_ELO + 1] {
        assert!(matches!(
            case.fill(1, vec![fill(1, EloSide::White, elo)]),
            Err(Error::InvalidInput(_))
        ));
    }
    let too_many = (0..=MAX_ELO_FILLS as i32)
        .map(|id| fill(id, EloSide::White, 1500))
        .collect();
    assert!(matches!(
        case.fill(1, too_many),
        Err(Error::InvalidInput(_))
    ));
    assert_eq!(case.elos(1), (None, None));
}

#[test]
fn an_empty_fill_list_writes_nothing() {
    let case = Case::new();
    let revision_before = repository::read_data_revision(&mut case.connection()).unwrap();
    assert_eq!(case.fill(1, Vec::new()).unwrap(), 0);
    // No write transaction ran: the database revision is unchanged.
    assert_eq!(
        repository::read_data_revision(&mut case.connection()).unwrap(),
        revision_before
    );
    // A real fill does bump it, so the check above can tell the two apart.
    case.fill(1, vec![fill(1, EloSide::White, 1800)]).unwrap();
    assert_ne!(
        repository::read_data_revision(&mut case.connection()).unwrap(),
        revision_before
    );
}

#[test]
fn a_self_game_on_the_page_boundary_stays_on_one_page() {
    let case = Case::new();
    // The seed gives player 1 four entries (games 1, 2 and both sides of 6). With 4,995 more
    // single-side games, a self-game with a later id brings entries 5,000 and 5,001.
    {
        let mut db = case.connection();
        let mut rows: Vec<String> = (0..(PLAYER_ELO_PAGE as i32 - 5))
            .map(|offset| {
                let id = 100 + offset;
                format!("({id}, 1, '2025.04.01', 1, NULL, 2, 1500, '1-0', 0, 39, 39, X'', 0)")
            })
            .collect();
        rows.push("(99999, 1, '2025.05.01', 1, NULL, 1, NULL, '*', 0, 39, 39, X'', 0)".into());
        db.batch_execute(&format!(
            "INSERT INTO Games (ID, EventID, Date, WhiteID, WhiteElo, BlackID, BlackElo, Result,
                SiteID, WhiteMaterial, BlackMaterial, Moves, PawnHome)
             VALUES {};",
            rows.join(",")
        ))
        .unwrap();
    }
    let first = case.page(1, None).unwrap();
    assert_eq!(first.entries.len(), PLAYER_ELO_PAGE + 1);
    let tail: Vec<(i32, EloSide)> = first.entries[PLAYER_ELO_PAGE - 1..]
        .iter()
        .map(|entry| (entry.game_id, entry.side))
        .collect();
    assert_eq!(tail, [(99999, EloSide::White), (99999, EloSide::Black)]);
    assert_eq!(first.next_after, Some(99999));
    assert!(case.page(1, first.next_after).unwrap().entries.is_empty());
}

#[test]
fn the_all_scope_lists_every_side_with_its_rating_and_whether_it_was_online() {
    let case = Case::new();
    case.connection()
        .batch_execute(
            "INSERT INTO Sites (ID, Name) VALUES (7, 'https://lichess.org/AbCdEfGh'),
                (8, 'https://lichess.org/broadcast/norway-chess/round-2/e9EUk35H/Hr1e4YLg'),
                (9, NULL);
            INSERT INTO Events (ID, Name) VALUES (70, 'FIDE Online Olympiad'), (71, NULL);
            UPDATE Games SET SiteID = 7 WHERE ID = 1;
            UPDATE Games SET SiteID = 8 WHERE ID = 3;
            UPDATE Games SET SiteID = 9, EventID = 71 WHERE ID = 4;
            UPDATE Games SET EventID = 70 WHERE ID = 6;",
        )
        .unwrap();
    let page = case.scoped_page(1, EloGameScope::All, None).unwrap();
    let entries: Vec<(i32, EloSide, Option<i32>, bool)> = page
        .entries
        .iter()
        .map(|entry| (entry.game_id, entry.side, entry.elo, entry.online))
        .collect();
    assert_eq!(
        entries,
        [
            (1, EloSide::White, None, true),
            (2, EloSide::Black, None, false),
            // A tournament Lichess relays is played over the board.
            (3, EloSide::White, Some(0), false),
            // Neither the site nor the event has a name.
            (4, EloSide::Black, Some(1750), false),
            (6, EloSide::White, None, true),
            (6, EloSide::Black, None, true),
        ]
    );
    // The missing scope tells it for the sides it lists too.
    let missing = case.page(1, None).unwrap();
    assert!(missing.entries[0].online);
}

#[test]
fn a_page_names_the_speeds_of_each_games_event() {
    use ReviewTimeClass::{Blitz, Rapid};
    let case = Case::new();
    case.connection()
        .batch_execute(
            "INSERT INTO Events (ID, Name) VALUES (70, 'World Rapid Championship 2023'),
                (71, 'Superbet Rapid & Blitz'), (72, NULL);
            UPDATE Games SET EventID = 70 WHERE ID = 2;
            UPDATE Games SET EventID = 71 WHERE ID = 3;
            UPDATE Games SET EventID = 72 WHERE ID = 4;",
        )
        .unwrap();
    let page = case.scoped_page(1, EloGameScope::All, None).unwrap();
    let classes: Vec<(i32, &[ReviewTimeClass])> = page
        .entries
        .iter()
        .map(|entry| (entry.game_id, entry.event_classes.as_slice()))
        .collect();
    assert_eq!(
        classes,
        [
            (1, &[][..]),
            (2, &[Rapid][..]),
            (3, &[Blitz, Rapid][..]),
            (4, &[][..]),
            (6, &[][..]),
            (6, &[][..]),
        ]
    );
}

#[test]
fn a_page_with_more_sites_than_one_lookup_resolves_every_site() {
    let case = Case::new();
    let count = NAME_LOOKUP_CHUNK as i32 * 2 + 5;
    {
        let mut db = case.connection();
        let sites: Vec<String> = (0..count)
            .map(|offset| format!("({}, 'https://lichess.org/g{offset}')", 1000 + offset))
            .collect();
        let games: Vec<String> = (0..count)
            .map(|offset| {
                format!(
                    "({}, 1, '2025.04.01', 1, 1500, 2, 1500, '1-0', {}, 39, 39, X'', 0)",
                    1000 + offset,
                    1000 + offset
                )
            })
            .collect();
        db.batch_execute(&format!(
            "INSERT INTO Sites (ID, Name) VALUES {};
             INSERT INTO Games (ID, EventID, Date, WhiteID, WhiteElo, BlackID, BlackElo, Result,
                SiteID, WhiteMaterial, BlackMaterial, Moves, PawnHome)
             VALUES {};",
            sites.join(","),
            games.join(",")
        ))
        .unwrap();
    }
    let page = case.scoped_page(1, EloGameScope::All, Some(999)).unwrap();
    assert_eq!(page.entries.len(), count as usize);
    assert!(page.entries.iter().all(|entry| entry.online));
}

#[test]
fn a_replacement_writes_only_where_the_rating_still_holds_the_expected_value() {
    let case = Case::new();
    let filled = case
        .fill(
            1,
            vec![
                // DWZ 1750 becomes the FIDE rating; unrated 0 too.
                replace(4, EloSide::Black, 1750, 1802),
                replace(3, EloSide::White, 0, 1801),
                // A rating changed meanwhile (expected 1600, stored empty) stays.
                replace(1, EloSide::White, 1600, 1800),
                // The opponent's side is never written.
                replace(4, EloSide::White, 1900, 1700),
            ],
        )
        .unwrap();
    assert_eq!(filled, 2);
    assert_eq!(case.elos(4), (Some(1900), Some(1802)));
    assert_eq!(case.elos(3), (Some(1801), Some(1900)));
    assert_eq!(case.elos(1), (None, None));

    // A stored rating that differs from the expected one stays, on either side.
    case.connection()
        .batch_execute("UPDATE Games SET WhiteElo = 1650 WHERE ID = 6")
        .unwrap();
    let filled = case
        .fill(
            1,
            vec![
                replace(4, EloSide::Black, 1750, 1900),
                replace(3, EloSide::White, 1700, 1900),
                replace(6, EloSide::White, 1600, 1900),
                // An expected empty rating does not match a stored one.
                fill(6, EloSide::White, 1900),
            ],
        )
        .unwrap();
    assert_eq!(filled, 0);
    assert_eq!(case.elos(4), (Some(1900), Some(1802)));
    assert_eq!(case.elos(3), (Some(1801), Some(1900)));
    assert_eq!(case.elos(6), (Some(1650), None));
}
