use super::merge::{
    dates_match, merge_databases_blocking, name_key, MergeSources, STANDARD_START_FEN,
};
use super::*;
use std::collections::BTreeMap;
use tauri::Manager;

struct Case {
    _dir: tempfile::TempDir,
    app: tauri::AppHandle<tauri::test::MockRuntime>,
    target: DatabaseHandle,
    target_path: std::path::PathBuf,
    base: DatabaseHandle,
    base_path: std::path::PathBuf,
    source: DatabaseHandle,
    source_path: std::path::PathBuf,
}

/// Imports `pgn` into the empty database `handle` through the PGN importer.
fn import(
    case_app: &tauri::AppHandle<tauri::test::MockRuntime>,
    dir: &std::path::Path,
    handle: &DatabaseHandle,
    title: &str,
    pgn: &str,
) {
    let pgn_path = dir.join(format!("{title}.pgn"));
    std::fs::write(&pgn_path, pgn).unwrap();
    let pgn_handle = grant_pgn_file(
        case_app,
        &pgn_path,
        &format!("{title}.pgn"),
        vec![PathOperation::ReadPgn],
    );
    let state = case_app.state::<AppState>();
    convert_pgn_blocking(
        &state.pgn_path_authority,
        &state.database_repository,
        &state.search_cache,
        vec![pgn_handle],
        handle.clone(),
        None,
        case_app.clone(),
        title.into(),
        None,
        format!("import-{title}"),
        &CancellationToken::new(),
    )
    .unwrap();
}

fn case(base_pgn: &str, source_pgn: &str) -> Case {
    let dir = tempfile::tempdir().unwrap();
    let target_path = dir.path().join("Reference.db3");
    let base_path = dir.path().join("Base.db3");
    let source_path = dir.path().join("Source.db3");
    for path in [&target_path, &base_path, &source_path] {
        std::fs::File::create_new(path).unwrap();
    }
    let (app, target) = database_app_with_grant(
        dir.path(),
        &target_path,
        "Reference.db3",
        full_database_operations(),
    );
    tauri_specta::Builder::<tauri::test::MockRuntime>::new()
        .events(tauri_specta::collect_events!(ConvertProgress))
        .mount_events(&app);
    let base = grant_database(&app, &base_path);
    let source = grant_database(&app, &source_path);
    import(&app, dir.path(), &base, "Base", base_pgn);
    if !source_pgn.is_empty() {
        import(&app, dir.path(), &source, "Source", source_pgn);
    }
    Case {
        _dir: dir,
        app,
        target,
        target_path,
        base,
        base_path,
        source,
        source_path,
    }
}

fn request(case: &Case, sources: Vec<DatabaseHandle>) -> MergeSources {
    MergeSources {
        base: case.base.clone(),
        sources,
        title: "Reference".into(),
        description: Some("Base and Source".into()),
        catalog_sources: Some(BTreeMap::from([
            ("Base".to_owned(), "2026-12".to_owned()),
            ("Source".to_owned(), "2026-11".to_owned()),
        ])),
    }
}

fn merge_with(
    case: &Case,
    request: MergeSources,
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    let state = case.app.state::<AppState>();
    merge_databases_blocking(
        &state.pgn_path_authority,
        &state.database_repository,
        &state.search_cache,
        case.target.clone(),
        request,
        case.app.clone(),
        "merge-progress".into(),
        cancellation,
    )
}

fn merge(case: &Case) {
    merge_with(
        case,
        request(case, vec![case.source.clone()]),
        &CancellationToken::new(),
    )
    .unwrap();
}

fn target_db(case: &Case) -> crate::db::repository::DatabaseConnection {
    case.app
        .state::<AppState>()
        .database_repository
        .connection(&crate::db::repository::test_target(&case.target_path), None)
        .unwrap()
}

/// `(white, black, date, result)` of every target game, sorted.
fn target_games(case: &Case) -> Vec<(String, String, Option<String>, Option<String>)> {
    let db = &mut *target_db(case);
    let (white_players, black_players) = diesel::alias!(players as white, players as black);
    let mut rows = games::table
        .inner_join(white_players.on(games::white_id.eq(white_players.field(players::id))))
        .inner_join(black_players.on(games::black_id.eq(black_players.field(players::id))))
        .select((
            white_players.field(players::name),
            black_players.field(players::name),
            games::date,
            games::result,
        ))
        .load::<(
            Option<String>,
            Option<String>,
            Option<String>,
            Option<String>,
        )>(db)
        .unwrap()
        .into_iter()
        .map(|(white, black, date, result)| {
            (
                white.unwrap_or_default(),
                black.unwrap_or_default(),
                date,
                result,
            )
        })
        .collect::<Vec<_>>();
    rows.sort();
    rows
}

fn game(white: &str, black: &str, date: &str, result: &str, moves: &str) -> String {
    format!(
        "[Event \"Open\"]\n[Site \"Munich\"]\n[Date \"{date}\"]\n[White \"{white}\"]\n[Black \"{black}\"]\n[Result \"{result}\"]\n\n{moves} {result}\n\n"
    )
}

fn game_with_fen(white: &str, black: &str, date: &str, fen: &str, moves: &str) -> String {
    format!(
        "[Event \"Open\"]\n[Site \"Munich\"]\n[Date \"{date}\"]\n[White \"{white}\"]\n[Black \"{black}\"]\n[Result \"1-0\"]\n[SetUp \"1\"]\n[FEN \"{fen}\"]\n\n{moves} 1-0\n\n"
    )
}

const MOVES: &str = "1. e4 e5 2. Nf3 Nc6";
const CLOCKED: &str =
    "1. e4 { [%clk 1:30:00] } e5 { [%eval 0.2] [%clk 1:30:00] } 2. Nf3 { [%clk 1:29:50] } Nc6";
const OTHER_MOVES: &str = "1. d4 d5 2. c4 e6";
const NO_A7_PAWN: &str = "rnbqkbnr/1ppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

#[test]
fn name_keys_join_name_orders_and_fold_accents() {
    assert_eq!(
        name_key("Steuer, Christopher"),
        name_key("Christopher Steuer")
    );
    assert_eq!(name_key("Müller, José"), name_key("Jose Muller"));
    assert_ne!(
        name_key("Steuer, Christopher"),
        name_key("Steuer, Christoph")
    );
    assert_eq!(name_key("."), None);
    assert_eq!(name_key("- -"), None);
}

#[test]
fn dates_match_within_a_week_by_year_when_partial_and_always_when_absent() {
    assert!(dates_match(Some("2025.12.25"), Some("2026.01.01")));
    assert!(!dates_match(Some("2025.12.25"), Some("2026.01.02")));
    assert!(dates_match(Some("2022.01.30"), Some("2022.01.31")));
    assert!(dates_match(Some("2022.??.??"), Some("2022.05.01")));
    assert!(dates_match(Some("2022.05.??"), Some("2022.11.20")));
    assert!(!dates_match(Some("2021.??.??"), Some("2022.05.01")));
    assert!(dates_match(None, Some("2022.05.01")));
    assert!(dates_match(Some("????.??.??"), Some("2022.05.01")));
}

#[test]
fn a_game_in_both_sources_is_kept_once_and_every_other_difference_keeps_both() {
    let base = [
        game(
            "Steuer, Christopher",
            "Beck, Felix",
            "2022.01.30",
            "*",
            MOVES,
        ),
        game("Draw, Waiting", "Result, Missing", "2023.03.03", "*", MOVES),
    ]
    .concat();
    let source = [
        // The same game: other name order, clock and eval comments, a day later, a result.
        game(
            "Christopher Steuer",
            "Felix Beck",
            "2022.01.31",
            "1-0",
            CLOCKED,
        ),
        // The draw replaces the base game's missing result.
        game(
            "Waiting Draw",
            "Missing Result",
            "2023.03.04",
            "1/2-1/2",
            MOVES,
        ),
        // Each of these differs in one clause and is kept.
        game("Someone Else", "Felix Beck", "2022.01.30", "1-0", MOVES),
        game(
            "Christopher Steuer",
            "Felix Beck",
            "2022.01.30",
            "0-1",
            OTHER_MOVES,
        ),
        game(
            "Felix Beck",
            "Christopher Steuer",
            "2022.01.30",
            "0-1",
            MOVES,
        ),
        game(
            "Christopher Steuer",
            "Felix Beck",
            "2022.02.07",
            "1-0",
            MOVES,
        ),
        game(
            "Christopher Steuer",
            "Felix Beck",
            "2021.??.??",
            "1-0",
            MOVES,
        ),
        game_with_fen(
            "Christopher Steuer",
            "Felix Beck",
            "2022.01.30",
            NO_A7_PAWN,
            MOVES,
        ),
    ]
    .concat();
    let case = case(&base, &source);

    merge(&case);

    let steuer = "Steuer, Christopher".to_owned();
    let beck = "Beck, Felix".to_owned();
    let games = target_games(&case);
    assert_eq!(
        games,
        vec![
            (beck.clone(), steuer.clone(), Some("2022.01.30".into()), Some("0-1".into())),
            ("Draw, Waiting".into(), "Result, Missing".into(), Some("2023.03.03".into()), Some("1/2-1/2".into())),
            ("Someone Else".into(), beck.clone(), Some("2022.01.30".into()), Some("1-0".into())),
            (steuer.clone(), beck.clone(), Some("2021.??.??".into()), Some("1-0".into())),
            (steuer.clone(), beck.clone(), Some("2022.01.30".into()), Some("0-1".into())),
            (steuer.clone(), beck.clone(), Some("2022.01.30".into()), Some("1-0".into())),
            (steuer.clone(), beck.clone(), Some("2022.01.30".into()), Some("1-0".into())),
            (steuer.clone(), beck.clone(), Some("2022.02.07".into()), Some("1-0".into())),
        ],
        "the clocked copy is skipped and gives the base game its result; inserted games use the base's spelling"
    );
    let db = &mut *target_db(&case);
    assert_info_counts_match_tables(db);
    let fen_games = games::table
        .filter(games::fen.is_not_null())
        .count()
        .get_result::<i64>(db)
        .unwrap();
    assert_eq!(
        fen_games, 1,
        "the same moves from another start position are another game"
    );
}

#[test]
fn a_standard_start_fen_header_equals_no_fen_and_absent_or_partial_dates_match() {
    let base = game("A, Player", "B, Player", "2024.06.01", "1-0", MOVES);
    let source = [
        game_with_fen(
            "Player A",
            "Player B",
            "2024.06.01",
            STANDARD_START_FEN,
            MOVES,
        ),
        game("Player A", "Player B", "????.??.??", "1-0", MOVES),
        game("Player A", "Player B", "2024.??.??", "1-0", MOVES),
    ]
    .concat();
    let case = case(&base, &source);

    merge(&case);

    assert_eq!(target_games(&case).len(), 1);
}

#[test]
fn players_map_to_the_one_player_with_their_name_key_and_never_to_an_ambiguous_one() {
    let base = [
        game("Steuer, Christopher", "Li, Wei", "2020.01.01", "1-0", MOVES),
        game("Wei Li", ".", "2020.01.02", "1-0", MOVES),
    ]
    .concat();
    let source = [
        game(
            "Christopher Steuer",
            "Wei, Li",
            "2025.01.01",
            "1-0",
            OTHER_MOVES,
        ),
        game("..", "Christopher Steuer", "2025.01.02", "1-0", OTHER_MOVES),
    ]
    .concat();
    let case = case(&base, &source);

    merge(&case);

    let db = &mut *target_db(&case);
    let mut names = players::table
        .filter(players::id.ne(0))
        .select(players::name)
        .load::<Option<String>>(db)
        .unwrap()
        .into_iter()
        .flatten()
        .collect::<Vec<_>>();
    names.sort();
    assert_eq!(
        names,
        [
            ".",
            "..",
            "Li, Wei",
            "Steuer, Christopher",
            "Wei Li",
            "Wei, Li"
        ],
        "Steuer maps to the base spelling; the ambiguous Wei Li key and names without key do not"
    );
}

#[derive(diesel::QueryableByName)]
struct Sequence {
    #[diesel(sql_type = diesel::sql_types::BigInt)]
    seq: i64,
}

#[test]
fn a_shared_edition_reuses_the_target_row() {
    // Base and source both hold the 2025 "Open"; the source's game joins the base's row.
    let case = case(
        &game("A", "B", "2025.03.01", "1-0", MOVES),
        &game("C", "D", "2025.03.02", "0-1", OTHER_MOVES),
    );
    let source = case.source.clone();
    merge_with(
        &case,
        request(&case, vec![source]),
        &CancellationToken::new(),
    )
    .unwrap();

    let db = &mut *target_db(&case);
    let editions = events::table
        .filter(events::name.eq("Open"))
        .select((events::id, events::year, events::game_count))
        .load::<(i32, i32, i32)>(db)
        .unwrap();
    let [(id, year, game_count)] = editions.as_slice() else {
        panic!("one Open edition expected: {editions:?}");
    };
    assert_eq!((*year, *game_count), (2025, 2));
    // No row was inserted for the source and dropped again by the regrouping.
    let sequence = diesel::sql_query("SELECT seq FROM sqlite_sequence WHERE name = 'Events'")
        .get_result::<Sequence>(db)
        .unwrap()
        .seq;
    assert_eq!(sequence, i64::from(*id));
}

#[test]
fn a_merge_joins_editions_that_meet_across_new_year() {
    // Each source has its own calendar-year edition; together they are one event.
    let case = case(
        &game("A", "B", "2024.12.20", "1-0", MOVES),
        &game("C", "D", "2025.01.10", "0-1", OTHER_MOVES),
    );
    let source = case.source.clone();
    merge_with(
        &case,
        request(&case, vec![source]),
        &CancellationToken::new(),
    )
    .unwrap();

    let db = &mut *target_db(&case);
    let editions = events::table
        .filter(events::name.eq("Open"))
        .select((events::year, events::game_count))
        .load::<(i32, i32)>(db)
        .unwrap();
    assert_eq!(editions, [(2024, 2)]);
}

#[test]
fn the_merged_database_names_its_sources_and_carries_no_catalog_release() {
    let case = case(
        &game("A", "B", "2024.01.01", "1-0", MOVES),
        &game("C", "D", "2024.01.01", "1-0", MOVES),
    );
    {
        let state = case.app.state::<AppState>();
        let mut db = state
            .database_repository
            .connection(&crate::db::repository::test_target(&case.base_path), None)
            .unwrap();
        db.batch_execute("INSERT INTO Info (Name, Value) VALUES ('CatalogRelease', '2026-12');")
            .unwrap();
    }
    let frames = {
        let frames = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let captured = frames.clone();
        ConvertProgress::listen(&case.app, move |event| {
            captured.lock().unwrap().push(event.payload);
        });
        frames
    };

    merge(&case);

    let state = case.app.state::<AppState>();
    let metadata = get_db_info_blocking(
        &state.pgn_path_authority,
        &state.database_repository,
        case.target.clone(),
    )
    .unwrap();
    let DatabaseInfoResult::Ready(info) = metadata.info else {
        panic!("the merged database is readable");
    };
    assert_eq!(info.catalog_release, None);
    assert_eq!(
        info.catalog_sources,
        Some(BTreeMap::from([
            ("Base".to_owned(), "2026-12".to_owned()),
            ("Source".to_owned(), "2026-11".to_owned()),
        ]))
    );
    assert_eq!(info.title, "Reference");
    assert_eq!(info.game_count, 2);
    let frames = frames.lock().unwrap();
    assert!(
        frames.iter().all(|frame| frame.id == "merge-progress"),
        "{frames:?}"
    );
    let sources = frames
        .iter()
        .map(|frame| frame.source_file_name.clone())
        .collect::<Vec<_>>();
    assert_eq!(
        sources,
        [Some("Base".to_owned()), None, None],
        "a frame before every thousandth game, named by its source's title, the search index \
         phase, then the final one"
    );
    let phases = frames.iter().map(|frame| frame.phase).collect::<Vec<_>>();
    assert_eq!(
        phases,
        [None, Some(crate::progress::WorkPhase::SearchIndex), None]
    );
    assert_eq!(frames.last().unwrap().imported_games, 2);
}

#[test]
fn a_malformed_catalog_sources_row_reads_as_absent() {
    let case = case(&game("A", "B", "2024.01.01", "1-0", MOVES), "");
    let mut request = request(&case, Vec::new());
    request.catalog_sources = None;
    merge_with(&case, request, &CancellationToken::new()).unwrap();
    target_db(&case)
        .batch_execute("INSERT INTO Info (Name, Value) VALUES ('CatalogSources', '{not json');")
        .unwrap();

    let state = case.app.state::<AppState>();
    let metadata = get_db_info_blocking(
        &state.pgn_path_authority,
        &state.database_repository,
        case.target.clone(),
    )
    .unwrap();
    let DatabaseInfoResult::Ready(info) = metadata.info else {
        panic!("a malformed row keeps the database readable");
    };
    assert_eq!(info.catalog_sources, None);
}

#[test]
fn a_merge_refuses_its_own_target_a_repeated_source_and_an_empty_base() {
    let case = case(&game("A", "B", "2024.01.01", "1-0", MOVES), "");
    let no_cancel = CancellationToken::new();

    let into_itself = request(&case, vec![case.target.clone()]);
    assert!(matches!(
        merge_with(&case, into_itself, &no_cancel),
        Err(Error::InvalidInput(_))
    ));
    let repeated = request(&case, vec![case.source.clone(), case.source.clone()]);
    assert!(matches!(
        merge_with(&case, repeated, &no_cancel),
        Err(Error::InvalidInput(_))
    ));
    let base_again = request(&case, vec![case.base.clone()]);
    assert!(matches!(
        merge_with(&case, base_again, &no_cancel),
        Err(Error::InvalidInput(_))
    ));
    // A further source that was never initialised fails the merge before anything is kept.
    let uninitialised = request(&case, vec![case.source.clone()]);
    assert!(merge_with(&case, uninitialised, &no_cancel).is_err());
    assert_eq!(target_game_count(&case), 0);
    // An initialised database without games cannot be the base.
    import(&case.app, case._dir.path(), &case.source, "Empty", "");
    let mut empty_base = request(&case, Vec::new());
    empty_base.base = case.source.clone();
    assert!(matches!(
        merge_with(&case, empty_base, &no_cancel),
        Err(Error::InvalidInput(message)) if message.contains("no games")
    ));
    assert_eq!(target_game_count(&case), 0);
}

#[test]
fn a_recorded_result_is_never_replaced_and_a_missing_one_only_by_a_result() {
    let base = [
        game("A, Player", "B, Player", "2024.06.01", "1-0", MOVES),
        game("C, Player", "D, Player", "2024.06.01", "*", MOVES),
    ]
    .concat();
    let source = [
        // A conflicting result does not overwrite the recorded one.
        game("Player A", "Player B", "2024.06.01", "0-1", MOVES),
        // No result does not replace no result.
        game("Player C", "Player D", "2024.06.01", "*", MOVES),
    ]
    .concat();
    let case = case(&base, &source);

    merge(&case);

    let results = target_games(&case)
        .into_iter()
        .map(|(white, _, _, result)| (white, result))
        .collect::<Vec<_>>();
    assert_eq!(
        results,
        [
            ("A, Player".to_owned(), Some("1-0".to_owned())),
            ("C, Player".to_owned(), Some("*".to_owned())),
        ]
    );
}

#[test]
fn a_damaged_source_game_with_new_players_fails_the_merge_naming_its_source() {
    let case = case(
        &game("A", "B", "2024.01.01", "1-0", MOVES),
        &game("New", "Players", "2024.01.01", "1-0", MOVES),
    );
    {
        let state = case.app.state::<AppState>();
        let mut db = state
            .database_repository
            .connection(
                &crate::db::repository::test_target(&case.base_path.with_file_name("Source.db3")),
                None,
            )
            .unwrap();
        db.batch_execute("UPDATE Games SET Moves = X'0C1CFD0A';")
            .unwrap();
    }

    let failed = merge_with(
        &case,
        request(&case, vec![case.source.clone()]),
        &CancellationToken::new(),
    );

    assert!(
        matches!(&failed, Err(Error::InvalidInput(message)) if message.starts_with("Source: game ")),
        "{failed:?}"
    );
    assert_eq!(target_game_count(&case), 0);
}

/// Games in the target, 0 while it has no schema.
fn target_game_count(case: &Case) -> i64 {
    let mut db = diesel::SqliteConnection::establish(case.target_path.to_str().unwrap()).unwrap();
    diesel::sql_query("SELECT COUNT(*) AS count FROM Games")
        .get_result::<Count>(&mut db)
        .map(|row| row.count)
        .unwrap_or(0)
}

#[derive(QueryableByName)]
struct Count {
    #[diesel(sql_type = diesel::sql_types::BigInt)]
    count: i64,
}

#[test]
fn a_cancelled_or_failed_merge_leaves_the_target_without_games() {
    // The same players, so the source game's moves are compared and validated.
    let case = case(
        &game("A", "B", "2024.01.01", "1-0", MOVES),
        &game("A", "B", "2024.01.01", "1-0", MOVES),
    );
    {
        let state = case.app.state::<AppState>();
        let mut db = state
            .database_repository
            .connection(
                &crate::db::repository::test_target(&case.base_path.with_file_name("Source.db3")),
                None,
            )
            .unwrap();
        // A move stream that ends inside a comment's length prefix.
        db.batch_execute("UPDATE Games SET Moves = X'0C1CFD0A';")
            .unwrap();
    }

    let failed = merge_with(
        &case,
        request(&case, vec![case.source.clone()]),
        &CancellationToken::new(),
    );
    assert!(
        failed.is_err(),
        "a corrupt source move stream fails the merge"
    );
    let cancelled = CancellationToken::new();
    cancelled.cancel();
    assert!(merge_with(&case, request(&case, Vec::new()), &cancelled).is_err());

    assert_eq!(target_game_count(&case), 0, "the transaction rolled back");
}

/// How many `merge_pair_idx` the target holds; the merge must leave none.
fn pair_index_count(case: &Case) -> i64 {
    diesel::sql_query(
        "SELECT count(*) AS count FROM sqlite_master WHERE type = 'index' AND name = 'merge_pair_idx'",
    )
    .get_result::<Count>(&mut *target_db(case))
    .unwrap()
    .count
}

#[test]
fn the_duplicate_lookup_reads_only_head_to_head_games_of_one_length_and_its_index_leaves_with_the_merge(
) {
    // Lumbra's Gigabase plus Lichess broadcasts ran for hours when the lookup went through
    // `games_plycount_idx` and read every game of the same length.
    let case = case(
        &game(
            "Steuer, Christopher",
            "Beck, Felix",
            "2022.01.30",
            "*",
            MOVES,
        ),
        &game(
            "Christopher Steuer",
            "Felix Beck",
            "2022.01.31",
            "1-0",
            MOVES,
        ),
    );
    merge(&case);
    assert_eq!(
        pair_index_count(&case),
        0,
        "the pair index is dropped before commit"
    );

    let base_only = case_with_base_only();
    assert_eq!(
        pair_index_count(&base_only),
        0,
        "a base-only merge never creates it"
    );

    let db = &mut *target_db(&case);
    db.batch_execute(crate::db::merge::CREATE_PAIR_INDEX_SQL)
        .unwrap();
    #[derive(QueryableByName)]
    struct Plan {
        #[diesel(sql_type = diesel::sql_types::Text)]
        detail: String,
    }
    let plan = |sql: &str, db: &mut SqliteConnection| {
        // Literal ids stand in for the bound parameters; the plan is the same.
        diesel::sql_query(format!("EXPLAIN QUERY PLAN {}", sql.replace('?', "1")))
            .load::<Plan>(db)
            .unwrap()
            .into_iter()
            .map(|row| row.detail)
            .collect::<Vec<_>>()
    };
    assert_eq!(
        plan(crate::db::merge::DUPLICATE_CANDIDATES_SQL, db),
        ["SEARCH Games USING INDEX merge_pair_idx (WhiteID=? AND BlackID=? AND PlyCount=?)"]
    );
    assert_eq!(
        plan(crate::db::merge::DUPLICATE_CANDIDATES_ANY_LENGTH_SQL, db),
        ["SEARCH Games USING INDEX merge_pair_idx (WhiteID=? AND BlackID=?)"]
    );
}

fn case_with_base_only() -> Case {
    let case = case(
        &game("Base, Only", "Other, Player", "2024.01.01", "1-0", MOVES),
        "",
    );
    merge_with(&case, request(&case, vec![]), &CancellationToken::new()).unwrap();
    case
}

#[test]
fn a_duplicate_is_found_through_any_candidate_pair_of_ambiguous_names() {
    // Both spellings of both players are base players, so each key names two candidates, and the
    // game sits under the first White and the second Black: neither the first pair, nor pairs
    // zipped in order, nor the first Black alone reaches it.
    let base = [
        game(
            "Christopher Steuer",
            "Beck, Felix",
            "2020.01.01",
            "1-0",
            OTHER_MOVES,
        ),
        game(
            "Steuer, Christopher",
            "Li, Wei",
            "2020.01.02",
            "1-0",
            OTHER_MOVES,
        ),
        game("Li, Wei", "Felix Beck", "2020.01.03", "1-0", OTHER_MOVES),
        game(
            "Christopher Steuer",
            "Felix Beck",
            "2022.02.01",
            "1-0",
            MOVES,
        ),
    ]
    .concat();
    let source = game(
        "Steuer, Christopher",
        "Beck, Felix",
        "2022.02.01",
        "1-0",
        MOVES,
    );
    let case = case(&base, &source);
    merge(&case);
    assert_eq!(
        target_game_count(&case),
        4,
        "the source game is the base's fourth game"
    );
}

#[test]
fn a_source_game_without_a_stored_ply_count_is_compared_at_every_length() {
    let case = case(
        &game(
            "Steuer, Christopher",
            "Beck, Felix",
            "2022.01.30",
            "*",
            MOVES,
        ),
        &game(
            "Christopher Steuer",
            "Felix Beck",
            "2022.01.31",
            "1-0",
            MOVES,
        ),
    );
    let mut source =
        diesel::SqliteConnection::establish(case.source_path.to_str().unwrap()).unwrap();
    diesel::sql_query("UPDATE Games SET PlyCount = NULL")
        .execute(&mut source)
        .unwrap();
    drop(source);
    merge(&case);
    assert_eq!(target_game_count(&case), 1);
    assert_eq!(
        target_games(&case)[0].3.as_deref(),
        Some("1-0"),
        "the duplicate was found and gave the base game its result"
    );
}

fn sidecar(path: &std::path::Path) -> std::path::PathBuf {
    std::path::PathBuf::from(format!("{}.ecsi", path.display()))
}

/// The `phase` of every `ConvertProgress` frame of the merge, in order.
fn merge_phases(case: &Case, request: MergeSources) -> (Result<(), Error>, Vec<Option<String>>) {
    use tauri::Listener;
    let frames = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let recorded = frames.clone();
    let listener = case.app.listen_any(
        <ConvertProgress as tauri_specta::Event>::NAME,
        move |event| {
            let payload: serde_json::Value = serde_json::from_str(event.payload()).unwrap();
            if payload["id"] == "merge-progress" {
                recorded
                    .lock()
                    .unwrap()
                    .push(payload["phase"].as_str().map(str::to_owned));
            }
        },
    );
    let result = merge_with(case, request, &CancellationToken::new());
    case.app.unlisten(listener);
    let phases = frames.lock().unwrap().clone();
    (result, phases)
}

#[test]
fn a_merge_into_a_new_database_leaves_its_search_index_ready_and_reports_that_phase() {
    let case = case(
        &game("A", "B", "2024.01.01", "1-0", MOVES),
        &game("C", "D", "2024.01.02", "0-1", MOVES),
    );
    let (result, phases) = merge_phases(&case, request(&case, vec![case.source.clone()]));
    result.unwrap();
    let building = phases
        .iter()
        .position(|phase| phase.as_deref() == Some("searchIndex"))
        .expect("the index phase is reported");
    assert_eq!(building, phases.len() - 2, "{phases:?}");
    assert_eq!(
        phases.last(),
        Some(&None),
        "the final frame carries no phase"
    );

    // The index is there and current: the next search loads it without generating a new one.
    let index = sidecar(&case.target_path);
    let built = std::fs::metadata(&index).unwrap().modified().unwrap();
    let state = case.app.state::<AppState>();
    let (_, loaded) = crate::db::search::load_search_index_cancellable(
        &state.pgn_path_authority,
        &state.database_repository,
        &state.search_cache,
        &case.target,
        &CancellationToken::new(),
    )
    .unwrap();
    assert_eq!(loaded.len(), 2);
    assert_eq!(
        std::fs::metadata(&index).unwrap().modified().unwrap(),
        built
    );
}

#[test]
fn a_pgn_import_builds_the_index_of_a_new_database_but_not_of_an_existing_one() {
    let case = case(&game("A", "B", "2024.01.01", "1-0", MOVES), "");
    // `case` imported Base into the empty file it created.
    assert!(sidecar(&case.base_path).exists());

    std::fs::remove_file(sidecar(&case.base_path)).unwrap();
    import(
        &case.app,
        case._dir.path(),
        &case.base,
        "Base again",
        &game("E", "F", "2024.02.01", "1-0", MOVES),
    );
    assert!(
        !sidecar(&case.base_path).exists(),
        "an import into an existing database leaves the index to the next search"
    );
}

#[test]
fn a_failed_index_build_after_the_merge_keeps_the_merged_database() {
    let case = case(&game("A", "B", "2024.01.01", "1-0", MOVES), "");
    crate::db::import::CONVERSION_INDEX_FAILURE.with(|fail| fail.set(true));
    merge_with(&case, request(&case, Vec::new()), &CancellationToken::new()).unwrap();
    assert!(
        !crate::db::import::CONVERSION_INDEX_FAILURE.with(std::cell::Cell::get),
        "the merge reached the index build and failed it"
    );
    assert_eq!(target_game_count(&case), 1);
    assert!(!sidecar(&case.target_path).exists());
}

#[test]
fn a_merged_game_keeps_its_annotator() {
    let case = case(
        "[White \"A\"]\n[Black \"B\"]\n[Annotator \"Base\"]\n\n1. e4 e5 *\n",
        "[White \"C\"]\n[Black \"D\"]\n[Annotator \"Source\"]\n\n1. d4 d5 *\n",
    );
    merge(&case);
    let mut annotators = games::table
        .select(games::annotator)
        .load::<Option<String>>(&mut *target_db(&case))
        .unwrap();
    annotators.sort();
    assert_eq!(annotators, [Some("Base".into()), Some("Source".into())]);
}
