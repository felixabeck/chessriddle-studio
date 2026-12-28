use std::sync::Mutex;

use tauri::Manager;

use super::*;
use crate::{coach::personal::PersonalActivitySource, db::Outcome, infra::path_authority::PathRef};

/// The library's imported database, in an app that manages the application's own state too.
fn imported_search_database(
    pgn: &str,
) -> (
    tempfile::TempDir,
    tauri::AppHandle<tauri::test::MockRuntime>,
    DatabaseHandle,
    std::path::PathBuf,
) {
    let (dir, app, handle, path) = crate::db::imported_search_database(pgn);
    let core = app.state::<chessriddle_studio::AppState>().inner().clone();
    app.manage(StudioState::over(core));
    (dir, app, handle, path)
}

pub(crate) fn handle(id: &str) -> DatabaseHandle {
    DatabaseHandle::new(PathRef { id: id.into() })
}

pub(crate) fn entry(id: &str, title: &str) -> LookupDatabaseInput {
    LookupDatabaseInput {
        handle: handle(id),
        title: title.into(),
        source_key: Some(format!("database:{id}.db3")),
        games: None,
        reference: false,
        own_games: false,
    }
}

pub(crate) fn listed(entries: Vec<LookupDatabaseInput>) -> LookupList {
    validate_lookup(Some(PersonalLookupInput::List { databases: entries })).unwrap()
}

pub(crate) fn alias_of(list: &LookupList, index: usize) -> String {
    match list {
        LookupList::Listed(databases) => databases[index].alias.clone(),
        _ => panic!("not listed"),
    }
}

fn call(name: &str, arguments: Value) -> ToolCall {
    ToolCall {
        id: "c".into(),
        name: name.into(),
        arguments: arguments.to_string(),
        extra_content: None,
    }
}

pub(crate) fn game(id: i32) -> NormalizedGame {
    NormalizedGame {
        orientation: None,
        annotator: None,
        white_fide_id: None,
        black_fide_id: None,
        scoresheet_photos: None,
        stamp: None,
        linked: None,
        id,
        fen: String::new(),
        event: "Club championship".into(),
        event_id: 1,
        site: "Berlin".into(),
        site_id: 1,
        date: Some("2026.05.01".into()),
        time: None,
        round: None,
        white: "Doe, Jane".into(),
        white_id: 7,
        white_elo: Some(2010),
        black: "Roe, Rick".into(),
        black_id: 8,
        black_elo: None,
        result: Outcome::WhiteWin,
        time_control: None,
        eco: Some("B90".into()),
        ply_count: Some(3),
        moves: "e4 c5 Nf3".into(),
    }
}

/// What the double answers, and what it was asked (also the personal turn's tests).
#[derive(Default)]
pub(crate) struct Fake {
    pub(crate) exact: Vec<Player>,
    pub(crate) contains: Vec<Player>,
    pub(crate) games: Vec<NormalizedGame>,
    pub(crate) game: Option<NormalizedGame>,
    pub(crate) stats: Vec<PositionStats>,
    /// Every call fails with this error.
    pub(crate) fail: Option<fn() -> Error>,
    /// Only the search for names containing the text fails.
    pub(crate) fail_containing: bool,
    /// Every call waits for its token, then answers cancelled.
    pub(crate) hang: bool,
    pub(crate) orientation: Option<BoardOrientation>,
    pub(crate) asked: Mutex<Vec<String>>,
    pub(crate) queries: Mutex<Vec<GameQuery>>,
    pub(crate) stats_asked: Mutex<Vec<(String, Option<PositionStatsFilter>)>>,
}

fn counted<T>(data: Vec<T>) -> QueryResponse<Vec<T>> {
    QueryResponse {
        count: Some(data.len() as i32),
        data,
    }
}

impl Fake {
    async fn answer<T>(
        &self,
        what: String,
        token: &CancellationToken,
        value: T,
    ) -> Result<T, Error> {
        self.asked.lock().unwrap().push(what);
        if self.hang {
            token.cancelled().await;
            return Err(Error::Cancellation);
        }
        match self.fail {
            Some(fail) => Err(fail()),
            None => Ok(value),
        }
    }
}

#[async_trait]
impl LookupDatabases for Fake {
    async fn readable(
        &self,
        databases: Vec<DatabaseHandle>,
        token: &CancellationToken,
    ) -> Result<Vec<bool>, Error> {
        let readable = databases
            .iter()
            .map(|db| !db.path_ref().id.starts_with("gone"))
            .collect();
        self.answer("readable".into(), token, readable).await
    }

    async fn find_players(
        &self,
        database: DatabaseHandle,
        name: String,
        exact: bool,
        token: &CancellationToken,
    ) -> Result<QueryResponse<Vec<Player>>, Error> {
        if self.fail_containing && !exact {
            return Err(Error::Conflict("locked".into()));
        }
        let players = counted(if exact {
            self.exact.clone()
        } else {
            self.contains.clone()
        });
        let what = format!("find {} {name} {exact}", database.path_ref().id);
        self.answer(what, token, players).await
    }

    async fn player_games(
        &self,
        database: DatabaseHandle,
        query: GameQuery,
        token: &CancellationToken,
    ) -> Result<QueryResponse<Vec<NormalizedGame>>, Error> {
        let (limit, offset) = query.window.expect("a window");
        self.queries.lock().unwrap().push(query);
        let what = format!("games {}", database.path_ref().id);
        let mut games = counted(self.games.clone());
        games.data = games
            .data
            .into_iter()
            .skip(offset as usize)
            .take(limit as usize)
            .collect();
        self.answer(what, token, games).await
    }

    async fn read_game(
        &self,
        database: DatabaseHandle,
        id: i32,
        token: &CancellationToken,
    ) -> Result<DbGameLookup, Error> {
        let lookup = match &self.game {
            Some(game) if game.id == id => DbGameLookup::Found {
                game: Box::new(game.clone()),
            },
            _ => DbGameLookup::Missing,
        };
        let what = format!("read {} {id}", database.path_ref().id);
        self.answer(what, token, lookup).await
    }

    async fn game_orientation(
        &self,
        database: DatabaseHandle,
        id: i32,
        token: &CancellationToken,
    ) -> Result<Option<BoardOrientation>, Error> {
        let what = format!("orientation {} {id}", database.path_ref().id);
        self.answer(what, token, self.orientation).await
    }

    async fn position_stats(
        &self,
        database: DatabaseHandle,
        fen: String,
        filter: Option<PositionStatsFilter>,
        token: &CancellationToken,
    ) -> Result<Vec<PositionStats>, Error> {
        self.stats_asked.lock().unwrap().push((fen, filter));
        let what = format!("stats {}", database.path_ref().id);
        self.answer(what, token, self.stats.clone()).await
    }
}

async fn run(
    list: &LookupList,
    fake: &Arc<Fake>,
    call: ToolCall,
) -> (Result<String, CoachError>, Vec<PersonalActivity>) {
    let access: Arc<dyn LookupDatabases> = fake.clone();
    let tools = DatabaseTools::new(list, Some(access), CancellationToken::new());
    let mut activities = Vec::new();
    let result = tools
        .execute(&call, &mut |activity| activities.push(activity))
        .await
        .expect("a database tool");
    (result, activities)
}

#[test]
fn the_list_names_each_database_by_a_stable_alias_and_refuses_too_many_or_twice() {
    let first = listed(vec![entry("a", "Mega"), entry("b", "  Club\tgames \n")]);
    let LookupList::Listed(databases) = &first else {
        panic!("not listed");
    };
    assert_eq!(databases[1].title, "Club games");
    assert!(databases[1].title.chars().all(|c| !c.is_control()));
    for db in databases {
        assert_eq!(db.alias.len(), 7);
        assert!(db.alias.starts_with('d'));
    }
    assert_ne!(databases[0].alias, databases[1].alias);

    // The same database keeps its alias when the list around it changes.
    let second = listed(vec![entry("c", "New"), entry("b", "Club games")]);
    assert_eq!(alias_of(&second, 1), alias_of(&first, 1));

    // An empty title gets a name; a long one is cut.
    let titles = listed(vec![entry("x", " \u{7} "), entry("y", &"t".repeat(500))]);
    let LookupList::Listed(databases) = &titles else {
        panic!("not listed");
    };
    assert_eq!(databases[0].title, "Untitled database");
    assert_eq!(databases[1].title.chars().count(), MAX_LOOKUP_TITLE_CHARS);

    let too_many = (0..=MAX_LOOKUP_DATABASES)
        .map(|index| entry(&index.to_string(), "db"))
        .collect();
    assert_eq!(
        validate_lookup(Some(PersonalLookupInput::List {
            databases: too_many
        })),
        Err(CoachError::InvalidInput)
    );
    assert_eq!(
        validate_lookup(Some(PersonalLookupInput::List {
            databases: vec![entry("a", "One"), entry("a", "Again")]
        })),
        Err(CoachError::InvalidInput)
    );
    assert_eq!(validate_lookup(None), Ok(LookupList::NotSent));
    assert_eq!(
        validate_lookup(Some(PersonalLookupInput::Unavailable)),
        Ok(LookupList::Unavailable)
    );
}

#[test]
fn validate_lookup_refuses_a_present_bad_source_key_and_accepts_an_absent_one() {
    let mut empty = entry("a", "Mega");
    empty.source_key = Some(String::new());
    assert_eq!(
        validate_lookup(Some(PersonalLookupInput::List {
            databases: vec![empty]
        })),
        Err(CoachError::InvalidInput)
    );
    let mut control = entry("a", "Mega");
    control.source_key = Some("database:\u{7}club.db3".into());
    assert_eq!(
        validate_lookup(Some(PersonalLookupInput::List {
            databases: vec![control]
        })),
        Err(CoachError::InvalidInput)
    );
    let mut first = entry("a", "One");
    first.source_key = Some("database:same.db3".into());
    let mut second = entry("b", "Two");
    second.source_key = Some("database:same.db3".into());
    assert_eq!(
        validate_lookup(Some(PersonalLookupInput::List {
            databases: vec![first, second]
        })),
        Err(CoachError::InvalidInput)
    );
    let mut over_long = entry("a", "Mega");
    over_long.source_key = Some("x".repeat(crate::coach::review_cache::MAX_SOURCE_ID_BYTES + 1));
    assert_eq!(
        validate_lookup(Some(PersonalLookupInput::List {
            databases: vec![over_long]
        })),
        Err(CoachError::InvalidInput)
    );
    let mut absent = entry("a", "Mega");
    absent.source_key = None;
    let listed = validate_lookup(Some(PersonalLookupInput::List {
        databases: vec![absent],
    }))
    .unwrap();
    let LookupList::Listed(databases) = listed else {
        panic!("not listed");
    };
    assert_eq!(databases[0].source_key, None);
    assert!(lookup_game_link(&databases[0], &game(7)).is_none());
}

#[test]
fn a_look_up_link_names_the_game_by_its_moves_so_an_edited_comment_keeps_it() {
    let database = LookupDatabase {
        alias: "a".into(),
        handle: handle("a"),
        title: "t".into(),
        source_key: Some("database:t.db3".into()),
        games: None,
        reference: false,
        own_games: false,
    };
    let plain = lookup_game_link(&database, &game(7)).unwrap();
    let mut annotated = game(7);
    annotated.moves = "e4 { a comment } c5 (c6 d4) Nf3 $1".into();
    let annotated = lookup_game_link(&database, &annotated).unwrap();
    assert!(plain.analysis_key.is_some());
    assert_eq!(plain.analysis_key, annotated.analysis_key);
    assert_ne!(plain.content_id, annotated.content_id);
}

/// The same cases as `formatSheetPlayers` in `src/utils/coach/gameSheet.test.ts`.
#[test]
fn players_are_cut_as_a_game_sheet_cuts_them() {
    let long = format!("{}üx", "a".repeat(95));
    for (white, black, players) in [
        (" Doe, Jane ", "", "Doe, Jane – ?".to_owned()),
        (long.as_str(), "Roe", format!("{} – Roe", "a".repeat(95))),
        (
            &"b".repeat(200),
            &"c".repeat(200),
            format!("{} – {}", "b".repeat(96), "c".repeat(96)),
        ),
    ] {
        assert_eq!(super::lookup_game_players(white, black), players);
    }
}

#[test]
fn an_alias_taken_by_an_earlier_database_grows_instead_of_colliding() {
    let taken = vec![LookupDatabase {
        alias: alias_for(&handle("a"), &[]),
        handle: handle("other"),
        title: "t".into(),
        source_key: Some("database:other.db3".into()),
        games: None,
        reference: false,
        own_games: false,
    }];
    let grown = alias_for(&handle("a"), &taken);
    assert_eq!(grown.len(), 8);
    assert!(grown.starts_with(&taken[0].alias));
}

#[test]
fn the_block_lists_aliases_titles_and_marks_without_a_handle() {
    let mut reference = entry("ref-id", "Mega 2024");
    reference.games = Some(9_000_000);
    reference.reference = true;
    let mut own = entry("own-id", "My games");
    own.own_games = true;
    let list = listed(vec![reference, own]);
    let block = format_databases_block(&list);
    assert!(block.contains(&format!(
        "- {}: Mega 2024, 9000000 games [reference database]",
        alias_of(&list, 0)
    )));
    assert!(block.contains(&format!(
        "- {}: My games [one of the player's own-games sources]",
        alias_of(&list, 1)
    )));
    assert!(!block.contains("ref-id") && !block.contains("own-id"));

    assert!(format_databases_block(&LookupList::NotSent).ends_with("None."));
    assert!(format_databases_block(&LookupList::Unavailable).contains("could not be read"));
    assert!(format_databases_block(&LookupList::Listed(Vec::new())).contains("switched every"));
}

#[test]
fn model_dates_become_pgn_dates_at_either_end_of_their_interval() {
    assert_eq!(pgn_date("2024", true).as_deref(), Some("2024.01.01"));
    assert_eq!(pgn_date("2024", false).as_deref(), Some("2024.12.31"));
    assert_eq!(pgn_date("2024-03", false).as_deref(), Some("2024.03.31"));
    assert_eq!(
        pgn_date(" 2024-03-09 ", true).as_deref(),
        Some("2024.03.09")
    );
    for bad in [
        "24",
        "2024-3",
        "2024-03-9",
        "2024.03.09",
        "2024-03-09-01",
        "abcd",
        "",
    ] {
        assert_eq!(pgn_date(bad, true), None, "{bad}");
    }
}

#[tokio::test]
async fn other_tools_are_not_database_tools_and_no_access_answers_no_database() {
    let list = listed(vec![entry("a", "Mega")]);
    let tools = DatabaseTools::new(&list, None, CancellationToken::new());
    let mut ignore = |_: PersonalActivity| {};
    assert!(tools
        .execute(&call("read_game", json!({})), &mut ignore)
        .await
        .is_none());
    let answer = tools
        .execute(&call(FIND_PLAYER, json!({ "name": "Doe" })), &mut ignore)
        .await
        .unwrap()
        .unwrap();
    assert!(answer.contains("There is no database"));
}

#[tokio::test]
async fn find_player_asks_for_both_kinds_of_match_and_names_a_database_that_failed() {
    let list = listed(vec![entry("a", "Mega"), entry("b", "Club")]);
    let player = Player {
        id: 7,
        name: Some("Doe, Jane".into()),
        elo: Some(2010),
        game_count: 42,
        sort_name: None,
    };
    let fake = Arc::new(Fake {
        contains: vec![player],
        ..Fake::default()
    });
    let (result, activities) =
        run(&list, &fake, call(FIND_PLAYER, json!({ "name": " Doe " }))).await;
    let result = result.unwrap();
    assert!(result.contains("\"id\": 7") && result.contains("Doe, Jane"));
    assert!(result.contains("\"games\": 42") && result.contains("\"rating\": 2010"));
    assert!(result.contains(&alias_of(&list, 0)) && result.contains(&alias_of(&list, 1)));
    // Exact and containing, in each database.
    assert_eq!(
        *fake.asked.lock().unwrap(),
        [
            "find a Doe true",
            "find a Doe false",
            "find b Doe true",
            "find b Doe false"
        ]
    );
    assert_eq!(activities.len(), 1);
    assert_eq!(
        activities[0].source,
        PersonalActivitySource::SearchingDatabase
    );
    assert_eq!(activities[0].text, None);

    // One database: its title is the activity's text; a failure is named, not fatal.
    let failing = Arc::new(Fake {
        fail: Some(|| Error::NotIndexed),
        ..Fake::default()
    });
    let alias = alias_of(&list, 1);
    let (result, activities) = run(
        &list,
        &failing,
        call(FIND_PLAYER, json!({ "name": "Doe", "database": alias })),
    )
    .await;
    let result = result.unwrap();
    assert!(result.contains("\"failed\"") && result.contains("notIndexed"));
    assert_eq!(activities[0].text.as_deref(), Some("Club"));

    for bad in [
        json!({ "name": "D" }),
        json!({ "name": "x".repeat(101) }),
        json!({}),
    ] {
        let (result, _) = run(&list, &fake, call(FIND_PLAYER, bad)).await;
        assert!(result.unwrap().contains("Invalid arguments"));
    }
    let (result, _) = run(
        &list,
        &fake,
        call(FIND_PLAYER, json!({ "name": "Doe", "database": "d1" })),
    )
    .await;
    assert!(result.unwrap().contains("unknownDatabase"));
}

#[tokio::test]
async fn player_games_builds_the_query_and_lists_references_without_a_handle() {
    let list = listed(vec![entry("secret-handle", "Mega")]);
    let alias = alias_of(&list, 0);
    let fake = Arc::new(Fake {
        games: vec![game(4711)],
        ..Fake::default()
    });
    let (result, _) = run(
        &list,
        &fake,
        call(
            PLAYER_GAMES,
            json!({ "database": alias, "player_id": 7, "color": "black", "opponent_id": 8,
                    "result": "0-1", "since": "2024", "until": "2025-06", "limit": 5 }),
        ),
    )
    .await;
    let result = result.unwrap();
    assert!(result.contains(&format!("\"game\": \"{alias}:4711\"")));
    assert!(result.contains("Doe, Jane") && result.contains("\"result\": \"1-0\""));
    assert!(!result.contains("secret-handle"));
    let query = fake.queries.lock().unwrap()[0].clone();
    assert_eq!(query.player1, Some(7));
    assert_eq!(query.player2, Some(8));
    assert!(matches!(query.sides, Some(Sides::BlackWhite)));
    assert_eq!(query.outcome.as_deref(), Some("0-1"));
    assert_eq!(query.start_date.as_deref(), Some("2024.01.01"));
    assert_eq!(query.end_date.as_deref(), Some("2025.06.31"));
    let options = query.options.unwrap();
    assert_eq!(query.window, Some((5, 0)));
    assert!(!options.skip_count);
    assert!(matches!(options.sort, GameSort::Newest));
    assert!(matches!(options.direction, SortDirection::Desc));

    for (field, value, reason) in [
        ("color", json!("green"), "color must be"),
        ("result", json!("win"), "result must be"),
        ("limit", json!(21), "limit must be"),
        ("limit", json!(0), "limit must be"),
        ("since", json!("May"), "since and until must be"),
        ("offset", json!(-1), "offset: invalid value"),
        ("player_id", json!("7"), "player_id: invalid type"),
    ] {
        let mut bad = json!({ "database": alias, "player_id": 7 });
        bad[field] = value;
        let (result, _) = run(&list, &fake, call(PLAYER_GAMES, bad)).await;
        let result = result.unwrap();
        assert!(
            result.contains("Invalid arguments") && result.contains(reason),
            "{reason}: {result}"
        );
    }
    assert_eq!(fake.queries.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn read_db_game_reads_by_reference_and_answers_not_found() {
    let list = listed(vec![entry("a", "Mega")]);
    let alias = alias_of(&list, 0);
    let fake = Arc::new(Fake {
        game: Some(NormalizedGame {
            time_control: Some("5400+30".into()),
            ..game(12)
        }),
        ..Fake::default()
    });
    let (result, activities) = run(
        &list,
        &fake,
        call(READ_DB_GAME, json!({ "game": format!("{alias}:12") })),
    )
    .await;
    let result = result.unwrap();
    assert!(result.contains("\"moves\": \"e4 c5 Nf3\""));
    assert!(result.contains("\"time_control\": \"5400+30\""));
    assert_eq!(activities[0].text.as_deref(), Some("Mega"));
    let (result, _) = run(
        &list,
        &fake,
        call(READ_DB_GAME, json!({ "game": format!("{alias}:13") })),
    )
    .await;
    assert!(result.unwrap().contains("notFound"));
    for bad in ["12", "x:12", &format!("{alias}:twelve")] {
        let (result, _) = run(&list, &fake, call(READ_DB_GAME, json!({ "game": bad }))).await;
        let result = result.unwrap();
        assert!(result.contains("Invalid arguments") || result.contains("unknownDatabase"));
    }
}

/// The JSON inside a fenced tool result.
fn body(result: &str) -> Value {
    let inner = result
        .split_once('\n')
        .and_then(|(_, rest)| rest.rsplit_once('\n'))
        .map(|(inner, _)| inner)
        .unwrap_or_else(|| panic!("not fenced: {result}"));
    serde_json::from_str(inner).unwrap_or_else(|error| panic!("{error}: {result}"))
}

fn player(id: i32, name: &str, games: i32) -> Player {
    Player {
        id,
        name: Some(name.into()),
        elo: None,
        game_count: games,
        sort_name: None,
    }
}

#[tokio::test]
async fn find_player_marks_the_exact_name_and_says_how_many_match() {
    let list = listed(vec![entry("a", "Mega")]);
    let exact = player(3, "Müller", 3);
    let mut contains: Vec<Player> = (10..21)
        .map(|id| player(id, &format!("Müller, {id}"), 200 - id))
        .collect();
    contains.push(exact.clone());
    let fake = Arc::new(Fake {
        exact: vec![exact.clone()],
        contains,
        ..Fake::default()
    });
    let ask = call(FIND_PLAYER, json!({ "name": "Müller" }));
    let found = body(&run(&list, &fake, ask.clone()).await.0.unwrap());
    let players = found[0]["players"].as_array().unwrap();
    // The exact name first, although it has the fewest games, and only once.
    assert_eq!(players[0]["id"], 3);
    assert_eq!(players[0]["exact"], true);
    assert_eq!(players[1]["id"], 10);
    assert_eq!(players[1].get("exact"), None);
    assert_eq!(players.len(), 10);
    assert_eq!(players.iter().filter(|p| p["id"] == 3).count(), 1);
    assert_eq!(
        (&found[0]["total"], &found[0]["listed"]),
        (&json!(12), &json!(10))
    );

    // A unique name gives one player.
    let unique = Arc::new(Fake {
        exact: vec![exact.clone()],
        contains: vec![exact.clone()],
        ..Fake::default()
    });
    let found = body(&run(&list, &unique, ask.clone()).await.0.unwrap());
    assert_eq!(found[0]["players"].as_array().unwrap().len(), 1);
    assert_eq!(found[0]["total"], 1);

    // The wider search failed: the exact name still answers, and the total is not made up.
    let half = Arc::new(Fake {
        exact: vec![exact],
        fail_containing: true,
        ..Fake::default()
    });
    let found = body(&run(&list, &half, ask).await.0.unwrap());
    assert_eq!(found[0]["players"][0]["id"], 3);
    assert_eq!(found[0]["failed"]["code"], "unreadable");
    assert_eq!(found[0].get("total"), None);
}

#[tokio::test]
async fn find_player_names_every_database_when_the_result_would_be_too_long() {
    let list = listed(
        (0..MAX_LOOKUP_DATABASES)
            .map(|index| entry(&index.to_string(), "db"))
            .collect(),
    );
    let fake = Arc::new(Fake {
        contains: (0..10)
            .map(|id| player(id, &format!("Müller, Hans-Joachim {id}"), 50 - id))
            .collect(),
        ..Fake::default()
    });
    let result = run(&list, &fake, call(FIND_PLAYER, json!({ "name": "Müller" })))
        .await
        .0
        .unwrap();
    assert!(result.len() <= MAX_TOOL_RESULT_BYTES);
    let found = body(&result);
    let found = found.as_array().unwrap();
    assert_eq!(found.len(), MAX_LOOKUP_DATABASES);
    for (index, database) in found.iter().enumerate() {
        assert_eq!(database["database"], alias_of(&list, index));
        assert_eq!(database["total"], 10);
        let shown = database["players"].as_array().unwrap().len();
        assert!((1..10).contains(&shown));
        assert_eq!(database["listed"], shown);
    }
}

#[tokio::test]
async fn player_games_says_how_many_match_and_where_the_list_goes_on() {
    let list = listed(vec![entry("a", "Mega")]);
    let alias = alias_of(&list, 0);
    let fake = Arc::new(Fake {
        games: (1..=12).map(game).collect(),
        ..Fake::default()
    });
    let ask = |more: Value| {
        let mut arguments = json!({ "database": alias, "player_id": 7 });
        for (name, value) in more.as_object().unwrap() {
            arguments[name] = value.clone();
        }
        call(PLAYER_GAMES, arguments)
    };
    let page = body(&run(&list, &fake, ask(json!({}))).await.0.unwrap());
    assert_eq!((&page["total"], &page["listed"]), (&json!(12), &json!(10)));
    assert_eq!(page["next_offset"], 10);
    assert_eq!(page["games"].as_array().unwrap().len(), 10);
    assert_eq!(page["games"][0].get("start_fen"), None);
    let rest = body(
        &run(&list, &fake, ask(json!({ "offset": 10 })))
            .await
            .0
            .unwrap(),
    );
    assert_eq!((&rest["total"], &rest["listed"]), (&json!(12), &json!(2)));
    assert_eq!(rest.get("next_offset"), None);
    assert_eq!(rest["games"][0]["game"], format!("{alias}:11"));

    // Games with long names: whole games only, and the offset goes on after the last one shown.
    let long = Arc::new(Fake {
        games: (1..=20)
            .map(|id| NormalizedGame {
                event: "e".repeat(3000),
                ..game(id)
            })
            .collect(),
        ..Fake::default()
    });
    let resolved = crate::coach::personal_game_links::new_resolved_turn_games();
    let access: Arc<dyn LookupDatabases> = long.clone();
    let tools = DatabaseTools::new(&list, Some(access), CancellationToken::new())
        .with_resolved_games(resolved.clone());
    let result = tools
        .execute(&ask(json!({ "limit": 20 })), &mut |_| {})
        .await
        .unwrap()
        .unwrap();
    let page = body(&result);
    let shown = page["games"].as_array().unwrap().len();
    assert!((1..20).contains(&shown));
    assert_eq!(
        (&page["total"], &page["listed"]),
        (&json!(20), &json!(shown))
    );
    assert_eq!(page["next_offset"], shown);
    // Only a game the Coach was shown can be linked.
    let linked = crate::coach::personal_game_links::snapshot_resolved_games(&resolved);
    assert_eq!(linked.len(), shown);
}

const STUDY_FEN: &str = "8/8/8/4k3/8/8/4P3/4K3 b - - 3 40";

#[tokio::test]
async fn a_game_from_a_position_names_it_in_the_list_and_when_read() {
    let list = listed(vec![entry("a", "Mega")]);
    let alias = alias_of(&list, 0);
    let study = NormalizedGame {
        fen: STUDY_FEN.into(),
        moves: "40... Kd5 41. Kd2 Kd4 *".into(),
        ..game(5)
    };
    let usual = NormalizedGame {
        // The usual start as another program may write it, with an impossible en-passant square.
        fen: INITIAL_FEN.replace(" - ", " e3 "),
        ..game(6)
    };
    let fake = Arc::new(Fake {
        games: vec![study.clone(), usual.clone()],
        game: Some(study),
        ..Fake::default()
    });
    let page = call(PLAYER_GAMES, json!({ "database": alias, "player_id": 7 }));
    let page = body(&run(&list, &fake, page).await.0.unwrap());
    assert_eq!(page["games"][0]["start_fen"], STUDY_FEN);
    assert_eq!(page["games"][1].get("start_fen"), None);
    let read = |from: u32| {
        call(
            READ_DB_GAME,
            json!({ "game": format!("{alias}:5"), "from_move": from }),
        )
    };
    // The numbers are the position's own; one before them is the start.
    let whole = body(&run(&list, &fake, read(1)).await.0.unwrap());
    assert_eq!(whole["start_fen"], STUDY_FEN);
    assert_eq!(whole["moves"], "40... Kd5 41. Kd2 Kd4 *");
    let later = body(&run(&list, &fake, read(41)).await.0.unwrap());
    assert_eq!(later["moves"], "41. Kd2 Kd4 *");
    let beyond = run(&list, &fake, read(42)).await.0.unwrap();
    assert!(beyond.contains("last move is number 41"), "{beyond}");

    let fake = Arc::new(Fake {
        game: Some(usual),
        ..Fake::default()
    });
    let read = call(READ_DB_GAME, json!({ "game": format!("{alias}:6") }));
    let read = body(&run(&list, &fake, read).await.0.unwrap());
    assert_eq!(read.get("start_fen"), None);
    assert_eq!(read.get("not_shown"), None);
}

/// The move number a read game says it goes on from.
fn goes_on_from(read: &Value) -> Option<u32> {
    let text = read.get("not_shown")?.as_str()?;
    let rest = text.split("from_move ").nth(1)?;
    rest.split(' ').next()?.parse().ok()
}

#[tokio::test]
async fn a_long_game_keeps_its_headers_and_is_read_on_from_a_whole_move() {
    let list = listed(vec![entry("a", "Mega")]);
    let alias = alias_of(&list, 0);
    // Numbers in comments and variations begin no move of the game; quotes grow in JSON.
    let moves: Vec<String> = (1..=80)
        .map(|n| {
            format!(
                "{n}. Nf3 {{see 7. \"x\" (and 8. y) {}}} ({n}. Nc3 {{9. z}} Nc6 {}. e4) {n}... Nf6",
                ["word"; 90].join(" "),
                n + 1
            )
        })
        .collect();
    let movetext = format!("{{Before the game.}} {} 1-0", moves.join(" "));
    assert!(movetext.len() > 40 * 1024);
    let fake = Arc::new(Fake {
        game: Some(NormalizedGame {
            moves: movetext.clone(),
            time_control: Some("5400+30".into()),
            ..game(12)
        }),
        ..Fake::default()
    });
    let mut from = None;
    let mut parts = Vec::new();
    loop {
        let mut arguments = json!({ "game": format!("{alias}:12") });
        if let Some(from) = from {
            arguments["from_move"] = json!(from);
        }
        let result = run(&list, &fake, call(READ_DB_GAME, arguments))
            .await
            .0
            .unwrap();
        assert!(result.len() <= MAX_TOOL_RESULT_BYTES);
        let read = body(&result);
        assert_eq!(read["white"], "Doe, Jane");
        assert_eq!(read["result"], "1-0");
        assert_eq!(read["time_control"], "5400+30");
        assert!(result.find("\"white\"") < result.find("\"moves\""));
        let part = read["moves"].as_str().unwrap().to_owned();
        if let Some(from) = from {
            assert!(part.starts_with(&format!("{from}. Nf3")), "{part}");
        }
        parts.push(part);
        let next = goes_on_from(&read);
        assert!(next.is_none() || next > from, "{next:?} after {from:?}");
        from = next;
        if from.is_none() {
            break;
        }
    }
    assert!(parts.len() > 1);
    assert_eq!(parts.join(" "), movetext);
}

#[tokio::test]
async fn a_move_with_more_notes_than_a_result_holds_is_cut_and_the_game_still_goes_on() {
    let list = listed(vec![entry("a", "Mega")]);
    let alias = alias_of(&list, 0);
    let fake = Arc::new(Fake {
        game: Some(NormalizedGame {
            moves: format!("1. e4 {{{}}} 1... c5 2. Nf3 d6 1-0", "word ".repeat(8000)),
            ..game(12)
        }),
        ..Fake::default()
    });
    let read = call(READ_DB_GAME, json!({ "game": format!("{alias}:12") }));
    let result = run(&list, &fake, read).await.0.unwrap();
    assert!(result.len() <= MAX_TOOL_RESULT_BYTES && result.len() > MAX_TOOL_RESULT_BYTES - 100);
    let read = body(&result);
    assert_eq!(read["result"], "1-0");
    assert!(read["moves"]
        .as_str()
        .unwrap()
        .starts_with("1. e4 {word word"));
    let not_shown = read["not_shown"].as_str().unwrap();
    assert!(
        not_shown.starts_with("Move 1 has more comments"),
        "{not_shown}"
    );
    // Black's reply stands behind the long comment and is not lost with it.
    assert!(
        not_shown.contains("The moves played in the game there: 1. e4 1... c5."),
        "{not_shown}"
    );
    assert_eq!(goes_on_from(&read), Some(2));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_native_look_ups_count_every_match_and_read_a_start_position() {
    // Twelve games of one pair with either colour, and eleven more players of that name.
    let mut pgn = String::new();
    for index in 0..12 {
        let (white, black) = if index % 2 == 0 {
            ("Müller", "Doe, Jane")
        } else {
            ("Doe, Jane", "Müller")
        };
        pgn.push_str(&format!(
            "[Event \"Match\"]\n[Date \"2025.01.{:02}\"]\n[White \"{white}\"]\n[Black \"{black}\"]\n\
             [Result \"1-0\"]\n\n1. e4 e5 1-0\n\n",
            index + 1
        ));
    }
    for index in 0..11 {
        let other = char::from(b'A' + index);
        for round in 0..13 {
            pgn.push_str(&format!(
                "[Event \"Open\"]\n[Round \"{round}\"]\n[White \"Müller, {other}\"]\n\
                 [Black \"Roe, Rick\"]\n[Result \"0-1\"]\n\n1. d4 d5 0-1\n\n"
            ));
        }
    }
    pgn.push_str(&format!(
        "[Event \"Study\"]\n[White \"Smith, Sam\"]\n[Black \"Roe, Rick\"]\n[Result \"*\"]\n\
         [SetUp \"1\"]\n[FEN \"{STUDY_FEN}\"]\n\n40... Kd5 41. Kd2 *\n"
    ));
    let (_dir, app, db, _path) = imported_search_database(&pgn);
    let access: Arc<dyn LookupDatabases> = Arc::new(NativeLookupDatabases::new(
        app.state::<StudioState>().inner().clone(),
        app.clone(),
        "coach:test".into(),
    ));
    let mut input = entry("", "Club games");
    input.handle = db;
    let list = listed(vec![input]);
    let alias = alias_of(&list, 0);
    let tools = DatabaseTools::new(&list, Some(access), CancellationToken::new());
    let ask = |name: &str, arguments: Value| {
        let call = call(name, arguments);
        let tools = &tools;
        async move { body(&tools.execute(&call, &mut |_| {}).await.unwrap().unwrap()) }
    };

    let found = ask(FIND_PLAYER, json!({ "name": "Müller" })).await;
    assert_eq!(
        (&found[0]["total"], &found[0]["listed"]),
        (&json!(12), &json!(10))
    );
    // It has fewer games than any other of the name, and is still the first.
    assert_eq!(found[0]["players"][0]["name"], "Müller");
    assert_eq!(found[0]["players"][0]["games"], 12);
    let muller = found[0]["players"][0]["id"].clone();
    let jane =
        ask(FIND_PLAYER, json!({ "name": "Doe, Jane" })).await[0]["players"][0]["id"].clone();

    let pair = |more: Value| {
        let mut arguments = json!({ "database": alias, "player_id": jane, "opponent_id": muller });
        for (name, value) in more.as_object().unwrap() {
            arguments[name] = value.clone();
        }
        ask(PLAYER_GAMES, arguments)
    };
    let first = pair(json!({})).await;
    assert_eq!(
        (&first["total"], &first["listed"]),
        (&json!(12), &json!(10))
    );
    assert_eq!(first["games"][0]["date"], "2025.01.12");
    assert_eq!(first["games"][0].get("start_fen"), None);
    let rest = pair(json!({ "offset": first["next_offset"] })).await;
    let dates: Vec<&str> = rest["games"]
        .as_array()
        .unwrap()
        .iter()
        .map(|game| game["date"].as_str().unwrap())
        .collect();
    assert_eq!(dates, ["2025.01.02", "2025.01.01"]);
    // A score is read from the totals, whatever the limit.
    let won = pair(json!({ "color": "white", "result": "1-0", "limit": 1 })).await;
    assert_eq!((&won["total"], &won["listed"]), (&json!(6), &json!(1)));

    let sam = ask(FIND_PLAYER, json!({ "name": "Smith" })).await[0]["players"][0]["id"].clone();
    let study = ask(PLAYER_GAMES, json!({ "database": alias, "player_id": sam })).await;
    assert_eq!(study["games"][0]["start_fen"], STUDY_FEN);
    let read = ask(READ_DB_GAME, json!({ "game": study["games"][0]["game"] })).await;
    assert_eq!(read["start_fen"], STUDY_FEN);
    assert_eq!(read["moves"], "40... Kd5 41. Kd2 *");
}

#[tokio::test]
async fn player_games_and_read_db_game_record_alias_marks() {
    use crate::coach::personal_game_links::{
        link_games, new_resolved_turn_games, snapshot_resolved_games, PersonalSegment,
    };
    use crate::coach::review_cache::ReviewCache;
    use crate::infra::path_authority::AppDataDir;

    let list = listed(vec![entry("a", "Mega")]);
    let alias = alias_of(&list, 0);
    let fake = Arc::new(Fake {
        games: vec![game(12)],
        game: Some(game(13)),
        ..Fake::default()
    });
    let resolved = new_resolved_turn_games();
    let access: Arc<dyn LookupDatabases> = fake.clone();
    let tools = DatabaseTools::new(&list, Some(access), CancellationToken::new())
        .with_resolved_games(resolved.clone());
    let mut ignore = |_: PersonalActivity| {};
    tools
        .execute(
            &call(PLAYER_GAMES, json!({ "database": alias, "player_id": 7 })),
            &mut ignore,
        )
        .await
        .unwrap()
        .unwrap();
    let after_list = snapshot_resolved_games(&resolved);
    assert!(
        after_list.contains_key(&format!("{alias}:12")),
        "{after_list:?}"
    );
    assert!(
        !after_list.contains_key(&format!("{alias}:13")),
        "{after_list:?}"
    );
    tools
        .execute(
            &call(READ_DB_GAME, json!({ "game": format!("{alias}:13") })),
            &mut ignore,
        )
        .await
        .unwrap()
        .unwrap();
    let map = snapshot_resolved_games(&resolved);
    assert!(map.contains_key(&format!("{alias}:12")), "{map:?}");
    assert!(map.contains_key(&format!("{alias}:13")), "{map:?}");

    let dir = tempfile::tempdir().unwrap();
    let cache = ReviewCache::for_test_default(AppDataDir::for_test(dir.path()));
    let segments = link_games(
        vec![PersonalSegment::Text {
            text: format!("See [[game:{alias}:12]] and [[game:{alias}:99]]."),
        }],
        &cache,
        1,
        "turn-record",
        &CancellationToken::new(),
        &map,
    )
    .await
    .unwrap();
    assert!(segments
        .iter()
        .any(|segment| matches!(segment, PersonalSegment::Game { .. })));
    assert!(segments.iter().all(|segment| match segment {
        PersonalSegment::Text { text } => {
            !text.contains(&format!("{alias}:12")) && !text.contains("99")
        }
        _ => true,
    }));
}

#[tokio::test]
async fn read_db_game_shows_the_coachs_comments_as_coach_text_apart_from_the_players() {
    let list = listed(vec![entry("a", "Mega")]);
    let alias = alias_of(&list, 0);
    let mut stored = game(12);
    stored.moves = "e4 {mine [%crcoach Sharp.]} c5 (e5 {[%crcoachline]}) Nf3".into();
    let fake = Arc::new(Fake {
        game: Some(stored),
        ..Fake::default()
    });
    let (result, _) = run(
        &list,
        &fake,
        call(READ_DB_GAME, json!({ "game": format!("{alias}:12") })),
    )
    .await;
    let result = result.unwrap();
    assert!(
        result.contains("\"moves\": \"e4 {mine Coach: Sharp.} c5 (e5) Nf3\""),
        "{result}"
    );
}

#[tokio::test]
async fn position_stats_resolves_a_line_or_a_fen_and_filters_by_player_and_date() {
    let list = listed(vec![entry("a", "Mega")]);
    let alias = alias_of(&list, 0);
    let fake = Arc::new(Fake {
        stats: vec![PositionStats {
            move_: "c5".into(),
            white: 3,
            draw: 1,
            black: 2,
            ..PositionStats::default()
        }],
        ..Fake::default()
    });
    let after_e4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
    let (result, _) = run(
        &list,
        &fake,
        call(
            POSITION_STATS,
            json!({ "database": alias, "line": "1. e4", "player_id": 9,
                    "player_color": "black", "since": "2020" }),
        ),
    )
    .await;
    let result = result.unwrap();
    assert!(result.contains("c5") && result.contains(&alias));
    let (fen, filter) = fake.stats_asked.lock().unwrap()[0].clone();
    assert_eq!(fen, after_e4);
    let filter = filter.unwrap();
    assert_eq!((filter.player1, filter.player2), (None, Some(9)));
    assert_eq!(filter.start_date.as_deref(), Some("2020.01.01"));
    // Games without a result count as they do without a filter: not at all.
    assert_eq!(filter.include_unknown_results, None);

    // A FEN, no filter; the start position without either.
    run(
        &list,
        &fake,
        call(
            POSITION_STATS,
            json!({ "database": alias, "fen": after_e4 }),
        ),
    )
    .await
    .0
    .unwrap();
    run(
        &list,
        &fake,
        call(POSITION_STATS, json!({ "database": alias })),
    )
    .await
    .0
    .unwrap();
    let asked = fake.stats_asked.lock().unwrap().clone();
    assert_eq!(asked[1], (after_e4.to_owned(), None));
    assert!(asked[2]
        .0
        .starts_with("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w"));

    // A FEN is read under the database's setup policy: an impossible en-passant square is dropped.
    run(
        &list,
        &fake,
        call(
            POSITION_STATS,
            json!({ "database": alias,
                    "fen": "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq e3 0 1" }),
        ),
    )
    .await
    .0
    .unwrap();
    assert_eq!(
        fake.stats_asked.lock().unwrap().last().unwrap().0,
        "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
    );
    for bad in [
        json!({ "database": alias, "line": "e4", "fen": after_e4 }),
        json!({ "database": alias, "fen": "not a fen" }),
        json!({ "database": alias, "line": "e5" }),
        json!({ "database": alias, "player_id": 9 }),
        json!({ "database": alias, "player_color": "white" }),
        json!({ "database": alias, "player_id": 9, "player_color": "red" }),
        json!({ "database": alias, "since": "soon" }),
        json!({ "database": alias, "line": "e4 e5 Nf3 Nc6 Bc4 Bc5 ".repeat(7) }),
    ] {
        let (result, _) = run(&list, &fake, call(POSITION_STATS, bad.clone())).await;
        assert!(result.unwrap().contains("Invalid arguments"), "{bad}");
    }
    // `since` alone filters by date only.
    run(
        &list,
        &fake,
        call(
            POSITION_STATS,
            json!({ "database": alias, "since": "2021-05" }),
        ),
    )
    .await
    .0
    .unwrap();
    let since_only = fake
        .stats_asked
        .lock()
        .unwrap()
        .last()
        .unwrap()
        .1
        .clone()
        .unwrap();
    assert_eq!((since_only.player1, since_only.player2), (None, None));
    assert_eq!(since_only.start_date.as_deref(), Some("2021.05.01"));
    assert_eq!(since_only.include_unknown_results, None);
    assert_eq!(fake.stats_asked.lock().unwrap().len(), 5);
}

#[tokio::test]
async fn failures_reach_the_model_as_codes_and_the_deadline_stops_only_the_call() {
    let list = listed(vec![entry("a", "Mega")]);
    let alias = alias_of(&list, 0);
    let stats_call = call(POSITION_STATS, json!({ "database": alias }));
    for (fail, code) in [
        ((|| Error::NotIndexed) as fn() -> Error, "notIndexed"),
        (
            || Error::Io(Box::new(std::io::Error::from(std::io::ErrorKind::NotFound))),
            "unknownDatabase",
        ),
        (
            || Error::Conflict("/home/someone/db.db3 is locked".into()),
            "unreadable",
        ),
        (|| Error::Cancellation, "tooSlow"),
    ] {
        let fake = Arc::new(Fake {
            fail: Some(fail),
            ..Fake::default()
        });
        let result = run(&list, &fake, stats_call.clone()).await.0.unwrap();
        assert!(result.contains(code), "{code}: {result}");
        assert!(!result.contains("/home/someone"));
    }

    // The deadline answers tooSlow and cancels the call's token; the turn goes on.
    let hanging = Arc::new(Fake {
        hang: true,
        ..Fake::default()
    });
    let access: Arc<dyn LookupDatabases> = hanging.clone();
    let turn = CancellationToken::new();
    let tools = DatabaseTools::new(&list, Some(access), turn.clone())
        .with_deadline(Duration::from_millis(50));
    let mut ignore = |_: PersonalActivity| {};
    let result = tools
        .execute(&stats_call, &mut ignore)
        .await
        .unwrap()
        .unwrap();
    assert!(result.contains("tooSlow"));
    assert!(!turn.is_cancelled());

    // The turn's cancellation ends the turn.
    let access: Arc<dyn LookupDatabases> = hanging;
    let tools = DatabaseTools::new(&list, Some(access), turn.clone());
    let cancel = turn.clone();
    let (result, ()) = tokio::join!(tools.execute(&stats_call, &mut ignore), async move {
        tokio::time::sleep(Duration::from_millis(20)).await;
        cancel.cancel();
    });
    assert_eq!(result.unwrap(), Err(CoachError::Cancelled));
}

#[test]
fn every_database_tool_is_declared_with_a_closed_schema() {
    let specs = tool_specs();
    let names: Vec<&str> = specs.iter().map(|spec| spec.name).collect();
    assert_eq!(
        names,
        [FIND_PLAYER, PLAYER_GAMES, READ_DB_GAME, POSITION_STATS]
    );
    for spec in specs {
        assert_eq!(spec.parameters["additionalProperties"], json!(false));
    }
}

const PGN: &str = r#"[Event "Club championship"]
[Date "2025.03.01"]
[White "Doe, Jane"]
[Black "Roe, Rick"]
[WhiteElo "2010"]
[Result "1-0"]

1. e4 c5 2. Nf3 d6 1-0

[Event "Club championship"]
[Date "2025.04.01"]
[White "Roe, Rick"]
[Black "Doe, Jane"]
[Result "0-1"]

1. d4 Nf6 2. c4 e6 0-1

[Event "Undated"]
[Date "????.??.??"]
[White "Doe, Jane"]
[Black "Unknown, Una"]
[Result "1-0"]

1. c4 e5 1-0

[Event "Open"]
[Date "2024.07.01"]
[White "Doe, Jane"]
[Black "Smith, Sam"]
[Result "1/2-1/2"]

1. e4 e5 2. Nf3 Nc6 1/2-1/2
"#;

/// Every file under `dir` with its bytes, but for SQLite's shared-memory index, which readers
/// write their read marks to.
fn snapshot(dir: &std::path::Path) -> std::collections::BTreeMap<std::path::PathBuf, Vec<u8>> {
    let mut files = std::collections::BTreeMap::new();
    let mut pending = vec![dir.to_path_buf()];
    while let Some(next) = pending.pop() {
        for item in std::fs::read_dir(&next).unwrap() {
            let path = item.unwrap().path();
            if path.is_dir() {
                pending.push(path);
            } else if !path.to_string_lossy().ends_with("-shm") {
                files.insert(path.clone(), std::fs::read(&path).unwrap());
            }
        }
    }
    files
}

fn number_after(text: &str, key: &str) -> i32 {
    let start = text.find(key).unwrap() + key.len();
    text[start..]
        .chars()
        .take_while(char::is_ascii_digit)
        .collect::<String>()
        .parse()
        .unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_native_look_ups_read_a_real_database_without_writing_next_to_it() {
    let (dir, app, db, _path) = imported_search_database(PGN);
    let state = app.state::<StudioState>().inner().clone();
    // The explorer builds the search index the first time it is opened; the Coach never does.
    crate::db::position_stats_for_operation(
        &state,
        app.clone(),
        "explorer".into(),
        db.clone(),
        "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1".into(),
        None,
        IndexBuild::Allowed,
        &CancellationToken::new(),
    )
    .await
    .unwrap();
    let access: Arc<dyn LookupDatabases> = Arc::new(NativeLookupDatabases::new(
        state,
        app.clone(),
        "coach:test".into(),
    ));
    let mut input = entry("", "Club games");
    input.handle = db.clone();
    let list = listed(vec![input]);
    let alias = alias_of(&list, 0);
    let before = snapshot(dir.path());
    let tools = DatabaseTools::new(&list, Some(access), CancellationToken::new());
    let mut ignore = |_: PersonalActivity| {};
    let ask = |name: &str, arguments: Value| {
        let call = call(name, arguments);
        let tools = &tools;
        async move { tools.execute(&call, &mut |_| {}).await.unwrap().unwrap() }
    };

    let found = ask(FIND_PLAYER, json!({ "name": "Doe" })).await;
    assert!(found.contains("Doe, Jane"), "{found}");
    let jane = number_after(&found, "\"id\": ");

    let games = ask(
        PLAYER_GAMES,
        json!({ "database": alias, "player_id": jane }),
    )
    .await;
    assert!(
        games.contains("Roe, Rick") && games.contains("Smith, Sam"),
        "{games}"
    );
    let as_black = ask(
        PLAYER_GAMES,
        json!({ "database": alias, "player_id": jane, "color": "black" }),
    )
    .await;
    assert!(
        as_black.contains("2025.04.01") && !as_black.contains("Smith, Sam"),
        "{as_black}"
    );
    // Newest first: an undated game does not push the newest one out.
    let newest = ask(
        PLAYER_GAMES,
        json!({ "database": alias, "player_id": jane, "limit": 1 }),
    )
    .await;
    assert!(newest.contains("2025.04.01"), "{newest}");
    let won_as_black = ask(
        PLAYER_GAMES,
        json!({ "database": alias, "player_id": jane, "result": "0-1" }),
    )
    .await;
    assert!(
        won_as_black.contains("2025.04.01") && !won_as_black.contains("2025.03.01"),
        "{won_as_black}"
    );
    let since = ask(
        PLAYER_GAMES,
        json!({ "database": alias, "player_id": jane, "since": "2025" }),
    )
    .await;
    assert!(
        !since.contains("Smith, Sam") && since.contains("Roe, Rick"),
        "{since}"
    );

    let reference = games
        .split(&format!("\"{alias}:"))
        .nth(1)
        .and_then(|rest| rest.split('"').next())
        .unwrap()
        .to_owned();
    let read = ask(
        READ_DB_GAME,
        json!({ "game": format!("{alias}:{reference}") }),
    )
    .await;
    assert!(read.contains("\"moves\""), "{read}");
    let missing = ask(READ_DB_GAME, json!({ "game": format!("{alias}:999999") })).await;
    assert!(missing.contains("notFound"), "{missing}");

    let stats = ask(POSITION_STATS, json!({ "database": alias, "line": "e4" })).await;
    assert!(stats.contains("c5") && stats.contains("e5"), "{stats}");
    let filtered = ask(
        POSITION_STATS,
        json!({ "database": alias, "line": "e4", "player_id": jane, "player_color": "white",
                "since": "2025" }),
    )
    .await;
    assert!(
        filtered.contains("c5") && !filtered.contains("\"e5\""),
        "{filtered}"
    );

    // No result carries a path or a handle.
    let folder = dir.path().to_string_lossy().into_owned();
    for result in [&found, &games, &read, &stats] {
        assert!(!result.contains(&folder) && !result.contains(&db.path_ref().id));
    }
    let _ = &mut ignore;

    // Reading wrote nothing next to the database.
    assert_eq!(snapshot(dir.path()), before);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_statistics_of_a_database_without_an_index_answer_not_indexed_and_build_none() {
    // A database just imported has no search index, as one never opened in the explorer.
    let (dir, app, db, _path) = imported_search_database(PGN);
    let state = app.state::<StudioState>().inner().clone();
    let before = snapshot(dir.path());

    let access: Arc<dyn LookupDatabases> = Arc::new(NativeLookupDatabases::new(
        state,
        app.clone(),
        "coach:test".into(),
    ));
    let mut input = entry("", "Club games");
    input.handle = db;
    let list = listed(vec![input]);
    let alias = alias_of(&list, 0);
    let tools = DatabaseTools::new(&list, Some(access), CancellationToken::new());
    let result = tools
        .execute(
            &call(POSITION_STATS, json!({ "database": alias, "line": "e4" })),
            &mut |_| {},
        )
        .await
        .unwrap()
        .unwrap();
    assert!(result.contains("notIndexed"), "{result}");
    assert_eq!(snapshot(dir.path()), before);
}

#[tokio::test]
async fn the_turn_leaves_out_a_database_that_does_not_resolve_and_keeps_the_others_aliases() {
    let list = listed(vec![
        entry("a", "Mega"),
        entry("gone-1", "Deleted"),
        entry("b", "Club"),
    ]);
    let fake = Arc::new(Fake::default());
    let access: Arc<dyn LookupDatabases> = fake.clone();
    let token = CancellationToken::new();
    let kept = keep_readable(list.clone(), Some(&access), &token)
        .await
        .unwrap();
    let LookupList::Listed(databases) = &kept else {
        panic!("not listed");
    };
    let titles: Vec<&str> = databases.iter().map(|db| db.title.as_str()).collect();
    assert_eq!(titles, ["Mega", "Club"]);
    assert_eq!(databases[1].alias, alias_of(&list, 2));

    // A list whose every database fails the check is unavailable, not empty.
    let gone = listed(vec![
        entry("gone-1", "Deleted"),
        entry("gone-2", "Also deleted"),
    ]);
    assert_eq!(
        keep_readable(gone, Some(&access), &token).await,
        Ok(LookupList::Unavailable)
    );
    fake.asked.lock().unwrap().clear();

    // A list the player emptied stays empty: "none", not "unreadable".
    assert_eq!(
        keep_readable(LookupList::Listed(Vec::new()), Some(&access), &token).await,
        Ok(LookupList::Listed(Vec::new()))
    );
    fake.asked.lock().unwrap().clear();

    // Without access, or without a list, nothing is checked.
    assert_eq!(
        keep_readable(list.clone(), None, &token).await,
        Ok(list.clone())
    );
    assert_eq!(
        keep_readable(LookupList::Unavailable, Some(&access), &token).await,
        Ok(LookupList::Unavailable)
    );
    assert!(fake.asked.lock().unwrap().is_empty());

    // A failed check makes the list unavailable; the turn's cancellation ends the turn.
    let failing: Arc<dyn LookupDatabases> = Arc::new(Fake {
        fail: Some(|| Error::Conflict("locked".into())),
        ..Fake::default()
    });
    assert_eq!(
        keep_readable(list.clone(), Some(&failing), &token).await,
        Ok(LookupList::Unavailable)
    );
    let hanging: Arc<dyn LookupDatabases> = Arc::new(Fake {
        hang: true,
        ..Fake::default()
    });
    let cancelled = CancellationToken::new();
    cancelled.cancel();
    assert_eq!(
        keep_readable(list, Some(&hanging), &cancelled).await,
        Err(CoachError::Cancelled)
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_handle_the_path_authority_does_not_know_is_left_out_natively() {
    let (_dir, app, db, _path) = imported_search_database(PGN);
    let state = app.state::<StudioState>().inner().clone();
    let access: Arc<dyn LookupDatabases> = Arc::new(NativeLookupDatabases::new(
        state,
        app.clone(),
        "coach:test".into(),
    ));
    let mut known = entry("", "Club games");
    known.handle = db;
    let list = listed(vec![entry("not-registered", "Forged"), known]);
    let kept = keep_readable(list, Some(&access), &CancellationToken::new())
        .await
        .unwrap();
    let LookupList::Listed(databases) = kept else {
        panic!("not listed");
    };
    assert_eq!(databases.len(), 1);
    assert_eq!(databases[0].title, "Club games");
}

#[test]
fn a_turn_reads_the_databases_natively_exactly_when_the_app_state_is_managed() {
    let (_dir, app, _db, _path) = imported_search_database(PGN);
    assert!(crate::coach::personal::native_lookup_access(&app, "t").is_some());
    let bare = tauri::test::mock_app();
    assert!(crate::coach::personal::native_lookup_access(bare.handle(), "t").is_none());
}
