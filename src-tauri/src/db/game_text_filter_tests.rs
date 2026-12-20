//! The game list's annotator, comment and time control filters, and the stored annotator's round trips
//! (issue #10).

use super::*;
use tauri::Manager;

struct Case {
    dir: tempfile::TempDir,
    app: tauri::AppHandle<tauri::test::MockRuntime>,
    handle: DatabaseHandle,
}

fn pgn(annotator: Option<&str>, moves: &str) -> String {
    let tag = annotator.map_or_else(String::new, |name| {
        format!("[Annotator \"{}\"]\n", escape_pgn_tag_value(name))
    });
    format!("[White \"W\"]\n[Black \"B\"]\n[Result \"1-0\"]\n{tag}\n{moves} 1-0\n")
}

impl Case {
    fn new() -> Self {
        let (dir, app, handle, _path) = blocking_database_case();
        Self { dir, app, handle }
    }

    fn state(&self) -> tauri::State<'_, AppState> {
        self.app.state::<AppState>()
    }

    fn insert(&self, annotator: Option<&str>, moves: &str) -> InsertedDbGame {
        self.insert_pgn(&pgn(annotator, moves))
    }

    fn insert_pgn(&self, pgn: &str) -> InsertedDbGame {
        let state = self.state();
        insert_db_game_from_reader(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            self.handle.clone(),
            pgn.as_bytes(),
            &CancellationToken::new(),
        )
        .unwrap()
    }

    fn games(&self, query: GameListQuery) -> Result<QueryResponse<Vec<NormalizedGame>>, Error> {
        let state = self.state();
        get_games_blocking(
            &state.pgn_path_authority,
            &state.database_repository,
            self.handle.clone(),
            query.into(),
            &CancellationToken::new(),
        )
    }

    /// The matching games in game-number order.
    fn ids(&self, query: GameListQuery) -> Vec<i32> {
        let response = self.games(query).unwrap();
        let mut ids: Vec<i32> = response.data.iter().map(|game| game.id).collect();
        ids.sort_unstable();
        ids
    }

    fn annotator_of(&self, id: i32) -> Option<String> {
        let games = self.games(GameListQuery::default()).unwrap().data;
        let game = games.into_iter().find(|game| game.id == id).unwrap();
        game.annotator
    }
}

fn annotator(text: &str) -> GameListQuery {
    GameListQuery {
        annotator: Some(text.into()),
        ..GameListQuery::default()
    }
}

fn comment(text: &str) -> GameListQuery {
    GameListQuery {
        comment: Some(text.into()),
        ..GameListQuery::default()
    }
}

#[test]
fn the_annotator_filter_matches_words_in_any_order_and_case() {
    let case = Case::new();
    let nunn = case.insert(Some("Nunn, John"), "1. e4").id;
    let huebner = case.insert(Some("H\u{fc}bner, Robert"), "1. d4").id;
    let plain = case.insert(None, "1. c4").id;
    for text in ["Nunn, John", "john nunn", "NUN"] {
        assert_eq!(case.ids(annotator(text)), [nunn], "{text}");
    }
    assert_eq!(case.ids(annotator("H\u{dc}BNER")), [huebner]);
    assert!(case.ids(annotator("Nunn Robert")).is_empty());
    assert!(case.ids(annotator("%")).is_empty());
    for text in ["", "  ", ", ,"] {
        assert_eq!(
            case.ids(annotator(text)),
            [nunn, huebner, plain],
            "{text:?}"
        );
    }
}

#[test]
fn the_comment_filter_searches_variations_and_combines_with_other_filters_and_paging() {
    let case = Case::new();
    let first = case
        .insert(Some("Nunn"), "1. e4 {A typical\nminority attack} e5")
        .id;
    let second = case
        .insert(None, "1. d4 d5 (1... Nf6 {The Minority Attack!}) 2. c4")
        .id;
    case.insert(None, "1. c4 {minority} e5 {attack}");
    case.insert(None, "1. Nf3");
    assert_eq!(case.ids(comment("minority attack")), [first, second]);
    let both = GameListQuery {
        annotator: Some("nunn".into()),
        ..comment("minority attack")
    };
    assert_eq!(case.ids(both), [first]);
    let page = case
        .games(GameListQuery {
            options: Some(QueryOptions {
                skip_count: false,
                page: Some(2),
                page_size: Some(1),
                sort: GameSort::Id,
                direction: SortDirection::Asc,
            }),
            ..comment("minority attack")
        })
        .unwrap();
    assert_eq!(page.count, Some(2));
    assert_eq!(page.data.len(), 1);
    assert_eq!(page.data[0].id, second);
    assert_eq!(case.ids(comment(" \n ")).len(), 4);
}

#[test]
fn a_text_filter_over_the_limit_is_refused() {
    let case = Case::new();
    case.insert(None, "1. e4");
    for query in [annotator, comment] {
        assert!(case.games(query(&"\u{e4}".repeat(200))).is_ok());
        assert!(matches!(
            case.games(query(&"x".repeat(201))),
            Err(Error::InvalidInput(_))
        ));
    }
}

#[test]
fn an_empty_or_unknown_annotator_is_not_stored() {
    let case = Case::new();
    for name in ["", "  ", "?", "-"] {
        let id = case.insert(Some(name), "1. e4").id;
        assert_eq!(case.annotator_of(id), None, "{name:?}");
    }
    let id = case.insert(Some("  Nunn "), "1. e4").id;
    assert_eq!(case.annotator_of(id).as_deref(), Some("Nunn"));
}

#[test]
fn overwriting_a_game_stores_the_annotator_it_is_given() {
    let case = Case::new();
    let game = case.insert(Some("Nunn"), "1. e4");
    let state = case.state();
    let write = |annotator: Option<&str>, stamp: String| {
        write_db_game_blocking(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            case.handle.clone(),
            game.id,
            pgn(annotator, "1. e4"),
            stamp,
            &CancellationToken::new(),
        )
        .unwrap()
    };
    let changed = write(Some("Speelman"), game.stamp.clone());
    assert_eq!(case.annotator_of(game.id).as_deref(), Some("Speelman"));
    let cleared = write(None, changed.clone());
    assert_eq!(case.annotator_of(game.id), None);
    assert!(game.stamp != changed && changed != cleared && cleared != game.stamp);
}

#[test]
fn the_stamp_hashes_an_annotator_and_the_fide_ids_apart_from_the_photos() {
    let plain = Game::default();
    let annotated = Game {
        annotator: Some("x".into()),
        ..Game::default()
    };
    assert_ne!(game_row_stamp(&plain), game_row_stamp(&annotated));
    let with_ids = |white, black| {
        game_row_stamp(&Game {
            white_fide_id: white,
            black_fide_id: black,
            ..Game::default()
        })
    };
    assert_eq!(game_row_stamp(&plain), with_ids(None, None));
    assert_ne!(with_ids(None, None), with_ids(Some(7), None));
    assert_ne!(with_ids(Some(7), None), with_ids(None, Some(7)));
    assert_ne!(
        game_row_stamp(&annotated),
        game_row_stamp_with_photos(&plain, Some("x"))
    );
}

#[test]
fn renumber_and_export_keep_the_annotator() {
    let name = "O\"Neill \\ Nunn";
    let case = Case::new();
    case.insert(None, "1. e4");
    case.insert(Some(name), "1. d4");
    let state = case.state();
    renumber_games_blocking(
        &state.pgn_path_authority,
        &state.database_repository,
        &state.search_cache,
        case.handle.clone(),
        GameOrder {
            sort: GameSort::Id,
            direction: SortDirection::Desc,
        },
        vec![],
        &CancellationToken::new(),
    )
    .unwrap();
    assert_eq!(case.annotator_of(1).as_deref(), Some(name));
    assert_eq!(case.annotator_of(2), None);

    let path = case.dir.path().join("out.pgn");
    std::fs::write(&path, "").unwrap();
    let destination = grant_pgn_file(&case.app, &path, "out.pgn", vec![PathOperation::WritePgn]);
    export_to_pgn_blocking(
        &state.pgn_path_authority,
        &state.database_repository,
        case.handle.clone(),
        destination,
        None,
        &CancellationToken::new(),
    )
    .unwrap();
    let exported = std::fs::read_to_string(path).unwrap();
    assert_eq!(exported.matches("[Annotator ").count(), 1);
    let parsed = parse_first_db_game(exported.as_bytes(), &CancellationToken::new()).unwrap();
    assert_eq!(parsed.annotator.as_deref(), Some(name));
}

#[test]
fn the_time_control_filter_reads_each_value_at_its_own_site() {
    let case = Case::new();
    let insert = |site: &str, time_control: Option<&str>| {
        let tag = time_control.map_or_else(String::new, |value| {
            format!("[TimeControl \"{}\"]\n", escape_pgn_tag_value(value))
        });
        case.insert_pgn(&format!(
            "[Site \"{site}\"]\n[White \"W\"]\n[Black \"B\"]\n[Result \"1-0\"]\n{tag}\n1. e4 1-0\n"
        ))
        .id
    };
    let lichess = insert("https://lichess.org/AbCdEfGh", Some("300+5"));
    // The player statistics count this site name as Lichess too.
    let lichess_by_name = insert("Lichess", Some("300+5"));
    let chess_com = insert("Chess.com", Some("300+5"));
    let classical = insert("Berlin GER", Some("90+30"));
    let unstated = insert("Berlin GER", None);

    let ids = |lichess: &[&str], chess_com: &[&str], other: &[&str]| {
        let values = |values: &[&str]| values.iter().map(|value| (*value).to_owned()).collect();
        case.ids(GameListQuery {
            site_time_controls: Some(SiteTimeControls {
                lichess: values(lichess),
                chess_com: values(chess_com),
                other: values(other),
            }),
            ..GameListQuery::default()
        })
    };
    assert_eq!(ids(&["300+5"], &[], &[]), [lichess, lichess_by_name]);
    assert_eq!(ids(&[], &["300+5"], &["90+30"]), [chess_com, classical]);
    assert_eq!(ids(&[], &[], &[""]), [unstated]);
    assert_eq!(ids(&[], &[], &["90+30", ""]), [classical, unstated]);
    assert!(ids(&[], &[], &["300+5"]).is_empty());
    assert!(ids(&[], &[], &[]).is_empty());

    let too_long = case.games(GameListQuery {
        site_time_controls: Some(SiteTimeControls {
            other: vec!["9".repeat(513)],
            ..SiteTimeControls::default()
        }),
        ..GameListQuery::default()
    });
    assert!(matches!(too_long, Err(Error::InvalidInput(_))));
}
