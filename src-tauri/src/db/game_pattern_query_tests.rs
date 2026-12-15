//! The game list's pattern and ECO filters (`db::game_patterns`, issue #10).

use super::*;
use crate::db::game_patterns::{
    encode_stored_value, BishopRelation, CountRange, GamePattern, GamePatternPreset as P,
    PawnConstraint, SideMaterial, PATTERN_CATALOGUE_VERSION,
};
use diesel::sql_types::BigInt;
use tauri::Manager;

const PANOV_IQP: &str = "1. e4 c6 2. d4 d5 3. exd5 cxd5 4. c4 Nf6 5. Nc3 e6 6. Nf3 Be7 \
    7. cxd5 Nxd5 8. Bd3 O-O 9. O-O Nc6 10. Re1 Bf6 11. Be4 h6 12. h3 b6";
const FOOLS_MATE: &str = "1. f3 e5 2. g4 Qh4#";
const PROMOTION_FEN: &str = "8/P6k/8/8/8/8/8/K7 w - - 0 1";

struct Case {
    _dir: tempfile::TempDir,
    app: tauri::AppHandle<tauri::test::MockRuntime>,
    handle: DatabaseHandle,
    path: std::path::PathBuf,
}

impl Case {
    fn new() -> Self {
        let (dir, app, handle, path) = blocking_database_case();
        Case {
            _dir: dir,
            app,
            handle,
            path,
        }
    }

    fn insert(&self, white: &str, eco: Option<&str>, fen: Option<&str>, moves: &str) -> i32 {
        let mut pgn = format!("[Event \"?\"]\n[White \"{white}\"]\n[Black \"Opponent\"]\n");
        if let Some(eco) = eco {
            pgn.push_str(&format!("[ECO \"{eco}\"]\n"));
        }
        if let Some(fen) = fen {
            pgn.push_str(&format!("[SetUp \"1\"]\n[FEN \"{fen}\"]\n"));
        }
        pgn.push_str(&format!("[Result \"*\"]\n\n{moves} *\n"));
        let state = self.app.state::<AppState>();
        insert_db_game_from_reader(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            self.handle.clone(),
            pgn.as_bytes(),
            &CancellationToken::new(),
        )
        .unwrap()
        .id
    }

    fn with_db<T>(&self, work: impl FnOnce(&mut SqliteConnection) -> T) -> T {
        let state = self.app.state::<AppState>();
        let mut db = state
            .database_repository
            .connection(&test_target(&self.path), None)
            .unwrap();
        work(&mut db)
    }

    fn list(&self, query: GameQuery) -> Result<(Vec<i32>, Option<i32>), Error> {
        self.list_with(query, &CancellationToken::new())
    }

    fn list_with(
        &self,
        query: GameQuery,
        cancellation: &CancellationToken,
    ) -> Result<(Vec<i32>, Option<i32>), Error> {
        let state = self.app.state::<AppState>();
        let response = get_games_blocking(
            &state.pgn_path_authority,
            &state.database_repository,
            self.handle.clone(),
            query,
            cancellation,
        )?;
        Ok((
            response.data.iter().map(|game| game.id).collect(),
            response.count,
        ))
    }

    fn ids(&self, query: GameQuery) -> Vec<i32> {
        self.list(query).unwrap().0
    }

    fn place(&self, game_id: i32, query: GameListQuery) -> Option<u32> {
        let state = self.app.state::<AppState>();
        get_game_position_blocking(
            &state.pgn_path_authority,
            &state.database_repository,
            self.handle.clone(),
            game_id,
            Some(query),
            &CancellationToken::new(),
        )
        .unwrap()
    }
}

fn presets(list: &[P]) -> GameQuery {
    GameQuery {
        patterns: Some(list.to_vec()),
        ..GameQuery::default()
    }
}

/// Three games: a White IQP that holds, fool's mate, and an underpromotion from a FEN.
fn seeded() -> (Case, i32, i32, i32) {
    let case = Case::new();
    let iqp = case.insert("Panov", Some("B14"), None, PANOV_IQP);
    let mate = case.insert("Fool", Some("A00"), None, FOOLS_MATE);
    let promotion = case.insert("Promoter", None, Some(PROMOTION_FEN), "1. a8=N");
    (case, iqp, mate, promotion)
}

#[test]
fn a_preset_filter_lists_and_counts_only_matching_games() {
    let (case, iqp, mate, promotion) = seeded();
    assert_eq!(
        case.list(presets(&[P::WhiteIqp])).unwrap(),
        (vec![iqp], Some(1))
    );
    assert_eq!(
        case.list(presets(&[P::Checkmate])).unwrap(),
        (vec![mate], Some(1))
    );
    assert_eq!(case.ids(presets(&[P::Underpromotion])), vec![promotion]);
    // Several presets: a game must carry all of them.
    assert_eq!(
        case.ids(presets(&[P::Checkmate, P::WhiteNeverCastled])),
        vec![mate]
    );
    assert!(case.ids(presets(&[P::Checkmate, P::WhiteIqp])).is_empty());
    // An empty list filters nothing.
    assert_eq!(case.ids(presets(&[])).len(), 3);
}

#[test]
fn stored_missing_and_stale_values_give_the_same_list() {
    let (case, iqp, mate, _) = seeded();
    let expected = vec![iqp];
    assert_eq!(case.ids(presets(&[P::WhiteIqp])), expected);
    case.with_db(|db| {
        db.batch_execute("UPDATE Games SET Patterns = NULL")
            .unwrap()
    });
    assert_eq!(case.ids(presets(&[P::WhiteIqp])), expected);
    // A value of another catalogue version is never read as current, whatever its bits say.
    let stale = ((PATTERN_CATALOGUE_VERSION + 1) << 56) | P::WhiteIqp.bit();
    case.with_db(|db| {
        sql_query("UPDATE Games SET Patterns = ?")
            .bind::<BigInt, _>(stale)
            .execute(db)
            .unwrap()
    });
    assert_eq!(case.ids(presets(&[P::WhiteIqp])), expected);
    // A current stored value is trusted: it is what the backfill wrote.
    case.with_db(|db| {
        sql_query("UPDATE Games SET Patterns = ? WHERE ID = ?")
            .bind::<BigInt, _>(encode_stored_value(P::WhiteIqp.bit()))
            .bind::<diesel::sql_types::Integer, _>(mate)
            .execute(db)
            .unwrap()
    });
    let mut both = case.ids(presets(&[P::WhiteIqp]));
    both.sort_unstable();
    assert_eq!(both, vec![iqp, mate]);
}

#[test]
fn pattern_filters_combine_with_player_filters_and_the_place_agrees() {
    let (case, iqp, _, _) = seeded();
    let fool = case.with_db(|db| {
        players::table
            .filter(players::name.eq("Fool"))
            .select(players::id)
            .first::<i32>(db)
            .unwrap()
    });
    let mut query = presets(&[P::WhiteIqp]);
    query.player1 = Some(fool);
    query.sides = Some(Sides::Any);
    assert!(case.ids(query).is_empty());

    let list = GameListQuery {
        patterns: Some(vec![P::WhiteIqp]),
        ..GameListQuery::default()
    };
    // The only match has the first place of the filtered list.
    let first = case.place(iqp, list.clone());
    assert!(matches!(first, Some(0 | 1)), "{first:?}");
    let other = case.ids(GameQuery::default())[1];
    assert_eq!(case.place(other, list), None);
}

#[test]
fn the_eco_range_matches_valid_codes_only() {
    let case = Case::new();
    let mut ids = std::collections::BTreeMap::new();
    for (name, eco) in [
        ("b20", Some("B20")),
        ("c50", Some("C50a")),
        ("unknown", Some("?")),
        ("empty", Some("")),
        ("letter", Some("B")),
        ("outside", Some("Z00")),
        ("none", None),
        ("a00", Some("A00")),
    ] {
        ids.insert(name, case.insert(name, eco, None, "1. e4 e5"));
    }
    let range = |from: Option<&str>, to: Option<&str>| {
        let mut found = case.ids(GameQuery {
            eco_from: from.map(str::to_owned),
            eco_to: to.map(str::to_owned),
            ..GameQuery::default()
        });
        found.sort_unstable();
        found
    };
    assert_eq!(
        range(Some("B00"), Some("C99")),
        vec![ids["b20"], ids["c50"]]
    );
    assert_eq!(
        range(None, Some("C50")),
        vec![ids["b20"], ids["c50"], ids["a00"]]
    );
    assert_eq!(range(Some("B21"), None), vec![ids["c50"]]);
    assert_eq!(range(Some("A00"), Some("A00")), vec![ids["a00"]]);
}

#[test]
fn invalid_eco_bounds_and_patterns_are_refused() {
    let case = Case::new();
    for (from, to) in [
        (Some("C00"), Some("B99")),
        (Some("F00"), None),
        (None, Some("b20")),
        (Some("B2"), None),
        (Some("B200"), None),
    ] {
        let query = GameQuery {
            eco_from: from.map(str::to_owned),
            eco_to: to.map(str::to_owned),
            ..GameQuery::default()
        };
        assert!(
            matches!(case.list(query), Err(Error::InvalidInput(_))),
            "{from:?}..{to:?}"
        );
    }
    let invalid = GameQuery {
        custom_pattern: Some(GamePattern {
            white_pawns: PawnConstraint {
                required: vec!["z9".into()],
                forbidden: vec![],
            },
            black_pawns: PawnConstraint::default(),
            white: SideMaterial::default(),
            black: SideMaterial::default(),
            bishops: None,
            pawns_on_both_wings: false,
            min_plies: 2,
        }),
        ..GameQuery::default()
    };
    assert!(matches!(case.list(invalid), Err(Error::InvalidInput(_))));
    let unknown = serde_json::from_value::<GameListQuery>(serde_json::json!({
        "patterns": ["noSuchPreset"]
    }));
    assert!(unknown.is_err());
}

fn custom(pattern: GamePattern) -> GameQuery {
    GameQuery {
        custom_pattern: Some(pattern),
        ..GameQuery::default()
    }
}

fn empty_pattern(min_plies: u16) -> GamePattern {
    GamePattern {
        white_pawns: PawnConstraint::default(),
        black_pawns: PawnConstraint::default(),
        white: SideMaterial::default(),
        black: SideMaterial::default(),
        bishops: None,
        pawns_on_both_wings: false,
        min_plies,
    }
}

#[test]
fn a_custom_pattern_filters_by_pawns_material_and_duration() {
    let (case, iqp, mate, promotion) = seeded();
    // White d4 with no white c- or e-pawn, for ten plies: the IQP game only.
    let isolated_d4 = GamePattern {
        white_pawns: PawnConstraint {
            required: vec!["d4".into()],
            forbidden: ["c", "e"]
                .iter()
                .flat_map(|file| (2..=7).map(move |rank| format!("{file}{rank}")))
                .collect(),
        },
        ..empty_pattern(10)
    };
    assert_eq!(case.ids(custom(isolated_d4)), vec![iqp]);
    // Material: a white knight and no other white piece but the king — the promoted knight.
    // The game starts with no knight at all, so a minimum-material bound would lose it.
    let knight_only = GamePattern {
        white: SideMaterial {
            queens: Some(CountRange { min: 0, max: 0 }),
            rooks: Some(CountRange { min: 0, max: 0 }),
            bishops: Some(CountRange { min: 0, max: 0 }),
            knights: Some(CountRange { min: 1, max: 1 }),
            pawns: Some(CountRange { min: 0, max: 0 }),
        },
        ..empty_pattern(1)
    };
    assert_eq!(case.ids(custom(knight_only)), vec![promotion]);
    // A bishop relation needs one bishop each: none of these games ends that way.
    let bishops = GamePattern {
        bishops: Some(BishopRelation::OppositeColoured),
        ..empty_pattern(1)
    };
    assert!(case.ids(custom(bishops)).is_empty());
    // Combined with a preset.
    let mut both = custom(empty_pattern(1));
    both.patterns = Some(vec![P::Checkmate]);
    assert_eq!(case.ids(both), vec![mate]);
}

#[test]
fn a_custom_pattern_function_fails_closed_on_a_broken_spec() {
    let case = Case::new();
    case.with_db(|db| {
        #[derive(QueryableByName)]
        struct Matched {
            #[diesel(sql_type = diesel::sql_types::Bool)]
            matched: bool,
        }
        let good = serde_json::to_string(&empty_pattern(1)).unwrap();
        let ok: Matched = sql_query("SELECT game_matches_pattern(NULL, X'', ?) AS matched")
            .bind::<Text, _>(good)
            .get_result(db)
            .unwrap();
        assert!(ok.matched);
        let broken = sql_query("SELECT game_matches_pattern(NULL, X'', 'not json') AS matched")
            .get_result::<Matched>(db);
        assert!(broken.is_err());
        let invalid = r#"{"minPlies":0}"#;
        assert!(
            sql_query("SELECT game_matches_pattern(NULL, X'', ?) AS matched")
                .bind::<Text, _>(invalid)
                .get_result::<Matched>(db)
                .is_err()
        );
    });
}

#[test]
fn a_cancelled_custom_scan_reports_cancellation() {
    let (case, _, _, _) = seeded();
    let cancelled = CancellationToken::new();
    cancelled.cancel();
    assert!(matches!(
        case.list_with(custom(empty_pattern(1)), &cancelled),
        Err(Error::Cancellation)
    ));
}

#[test]
fn the_list_query_converts_the_pattern_fields() {
    let query: GameListQuery = serde_json::from_value(serde_json::json!({
        "patterns": ["whiteIqp", "checkmate"],
        "customPattern": { "minPlies": 4, "whitePawns": { "required": ["d4"] } },
        "ecoFrom": "B00",
        "ecoTo": "B99"
    }))
    .unwrap();
    let query = GameQuery::from(query);
    assert_eq!(query.patterns, Some(vec![P::WhiteIqp, P::Checkmate]));
    assert_eq!(
        query.custom_pattern.unwrap().white_pawns.required,
        vec!["d4"]
    );
    assert_eq!(query.eco_from.as_deref(), Some("B00"));
    assert_eq!(query.eco_to.as_deref(), Some("B99"));
}
