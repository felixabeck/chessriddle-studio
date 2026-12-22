//! The same-game pass over a database (`same_game::pass`): what `Build` drops, what
//! `DuplicatesOnly` keeps, both stages, the fill of the survivor and the copies that stay.

use diesel::connection::SimpleConnection;
use pgn_reader::BufferedReader;
use tokio_util::sync::CancellationToken;

use super::same_game::{clean_database, CleanupMode, CleanupReport};
use crate::db::schema::{events, games, players, sites};
use crate::db::*;

const SHUFFLE: [&str; 4] = ["Nf3", "Nf6", "Ng1", "Ng8"];

/// `plies` half-moves: `first`, then the knights shuffling.
fn movetext(plies: usize, first: (&str, &str)) -> String {
    let moves: Vec<&str> = [first.0, first.1]
        .into_iter()
        .chain((0..plies.saturating_sub(2)).map(|index| SHUFFLE[index % 4]))
        .take(plies)
        .collect();
    moves
        .iter()
        .enumerate()
        .map(|(index, mv)| {
            if index % 2 == 0 {
                format!("{}. {mv}", index / 2 + 1)
            } else {
                (*mv).to_owned()
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn pgn(tags: &[(&str, &str)], moves: &str) -> String {
    let mut text = String::new();
    for (name, value) in tags {
        text.push_str(&format!("[{name} \"{value}\"]\n"));
    }
    let result = tags
        .iter()
        .find(|(name, _)| *name == "Result")
        .map(|(_, value)| *value)
        .unwrap_or("*");
    text.push_str(&format!("\n{moves} {result}\n\n"));
    text
}

fn import(db: &mut SqliteConnection, text: &str) {
    let mut importer = Importer::new(None);
    for game in BufferedReader::new(text.as_bytes()).into_iter(&mut importer) {
        if let Some(game) = game.expect("PGN parses") {
            game.insert_to_db(db).expect("insert");
        }
    }
}

fn run(db: &mut SqliteConnection, mode: CleanupMode) -> CleanupReport {
    db.transaction::<_, Error, _>(|db| {
        clean_database(db, mode, None, &CancellationToken::new(), &mut |_, _| {})
    })
    .expect("pass")
}

fn game_count(db: &mut SqliteConnection) -> i64 {
    games::table.count().get_result(db).unwrap()
}

fn player_names(db: &mut SqliteConnection) -> Vec<String> {
    let mut names: Vec<String> = players::table
        .filter(players::id.ne(0))
        .select(players::name)
        .load::<Option<String>>(db)
        .unwrap()
        .into_iter()
        .flatten()
        .collect();
    names.sort();
    names
}

fn tags<'a>(white: &'a str, black: &'a str, date: &'a str) -> Vec<(&'a str, &'a str)> {
    vec![
        ("Event", "Open"),
        ("Date", date),
        ("White", white),
        ("Black", black),
    ]
}

/// A database with one game of every unusable kind and one good game.
fn unusable_games(db: &mut SqliteConnection) {
    let moves = movetext(30, ("e4", "e5"));
    let text = [
        pgn(&tags("(Bye)", "Kim, Lee", "2024.01.01"), &moves),
        pgn(&tags("*", "Kim, Lee", "2024.01.02"), &moves),
        pgn(&tags("NN", "Kim, Lee", "2024.01.03"), &moves),
        pgn(&[("Event", "Open"), ("Black", "Kim, Lee")], &moves),
        pgn(
            &[
                ("White", "Park, Su"),
                ("Black", "Kim, Lee"),
                ("SetUp", "1"),
                (
                    "FEN",
                    "rnbqkbnr/1ppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
                ),
            ],
            "1. e4 e5",
        ),
        pgn(&tags("Park, Su", "Kim, Lee", "2024.01.05"), ""),
        pgn(&tags("Smith, John", "John Smith", "2024.01.06"), &moves),
        pgn(
            &tags(", Gabriel Torres Suarez", "Kim, Lee", "2024.01.07"),
            &moves,
        ),
    ]
    .concat();
    import(db, &text);
}

#[test]
fn build_drops_unusable_games_and_cleans_player_names() {
    let db = &mut setup_test_db();
    unusable_games(db);
    assert_eq!(game_count(db), 8);

    let report = run(db, CleanupMode::Build);

    assert_eq!(report.dropped_placeholder_player, 3, "{report:?}");
    assert_eq!(report.dropped_absent_player, 1, "{report:?}");
    assert_eq!(report.dropped_set_up_position, 1, "{report:?}");
    assert_eq!(report.dropped_no_moves, 1, "{report:?}");
    assert_eq!(report.dropped_same_player, 1, "{report:?}");
    assert_eq!(report.players_renamed, 1, "{report:?}");
    assert_eq!(game_count(db), 1);
    assert_eq!(
        player_names(db),
        ["Gabriel Torres Suarez", "Kim, Lee"],
        "placeholder, dropped and renamed-away rows are gone"
    );
}

#[test]
fn duplicates_only_keeps_set_up_empty_and_analysis_games() {
    let db = &mut setup_test_db();
    unusable_games(db);

    let report = run(db, CleanupMode::DuplicatesOnly);

    assert_eq!(game_count(db), 8, "{report:?}");
    assert_eq!(report.players_renamed, 0);
}

#[test]
fn stage_one_merges_copies_with_initials_and_fills_the_survivor() {
    let db = &mut setup_test_db();
    let moves = movetext(52, ("Nc3", "Nc6"));
    // "So, W" first, so it survives; every field it lacks or has less precisely is the copy's.
    let bare = [
        ("Date", "2021.??.??"),
        ("White", "So, W"),
        ("Black", "Vachier-Lagrave, M"),
        ("Result", "*"),
    ];
    let mut full = tags("So, Wesley", "Vachier-Lagrave, Maxime", "2021.06.20");
    full.extend([
        ("Round", "3"),
        ("Result", "1-0"),
        ("ECO", "A00"),
        ("TimeControl", "900+10"),
        ("WhiteFideId", "5202213"),
        ("BlackFideId", "623539"),
        ("WhiteElo", "2770"),
        ("BlackElo", "2750"),
        ("Site", "Bad Wiessee GER"),
        ("UTCTime", "14:00:00"),
        ("Annotator", "Huebner"),
    ]);
    import(db, &[pgn(&bare, &moves), pgn(&full, &moves)].concat());

    let report = run(db, CleanupMode::DuplicatesOnly);

    assert_eq!(report.merged_same_moves, 1, "{report:?}");
    let merged = games::table.first::<Game>(db).unwrap();
    assert_eq!(merged.id, 1, "the first copy survives");
    assert_eq!(
        player_names(db),
        ["So, Wesley", "Vachier-Lagrave, Maxime"],
        "the sides with a FIDE id name the players"
    );
    let event: Option<String> = events::table
        .find(merged.event_id)
        .select(events::name)
        .first(db)
        .unwrap();
    assert_eq!(event.as_deref(), Some("Open"));
    assert_eq!(merged.date.as_deref(), Some("2021.06.20"), "more precise");
    assert_eq!(merged.round.as_deref(), Some("3"));
    assert_eq!(merged.result.as_deref(), Some("1-0"));
    assert_eq!(merged.eco.as_deref(), Some("A00"));
    assert_eq!(merged.time_control.as_deref(), Some("900+10"));
    assert_eq!(
        (merged.white_fide_id, merged.black_fide_id),
        (Some(5_202_213), Some(623_539))
    );
    assert_eq!(
        (merged.white_elo, merged.black_elo),
        (Some(2770), Some(2750))
    );
    assert_eq!(site_of(db, &merged).as_deref(), Some("Bad Wiessee GER"));
    assert_eq!(merged.time.as_deref(), Some("14:00:00"));
    assert_eq!(merged.annotator.as_deref(), Some("Huebner"));
}

fn site_of(db: &mut SqliteConnection, game: &Game) -> Option<String> {
    sites::table
        .find(game.site_id)
        .select(sites::name)
        .first(db)
        .unwrap()
}

#[test]
fn the_survivor_keeps_its_own_site_time_and_annotator() {
    let db = &mut setup_test_db();
    let moves = movetext(52, ("Nc3", "Nc6"));
    let copy = |site, time, annotator| {
        let mut tags = tags("So, Wesley", "Kim, Lee", "2021.06.20");
        tags.extend([("Site", site), ("UTCTime", time), ("Annotator", annotator)]);
        pgn(&tags, &moves)
    };
    import(
        db,
        &[
            copy("Prague CZE", "10:00:00", "Me"),
            copy("Praha", "14:00:00", "Huebner"),
        ]
        .concat(),
    );

    run(db, CleanupMode::DuplicatesOnly);

    let merged = games::table.load::<Game>(db).unwrap();
    assert_eq!(merged.len(), 1);
    assert_eq!(site_of(db, &merged[0]).as_deref(), Some("Prague CZE"));
    assert_eq!(merged[0].time.as_deref(), Some("10:00:00"));
    assert_eq!(merged[0].annotator.as_deref(), Some("Me"));
}

#[test]
fn a_start_time_comes_only_from_a_copy_with_the_stored_date() {
    let db = &mut setup_test_db();
    let moves = movetext(52, ("Nc3", "Nc6"));
    let copy = |date, site, time| {
        let mut tags = tags("So, Wesley", "Kim, Lee", date);
        tags.extend([("Site", site), ("UTCTime", time)]);
        pgn(&tags, &moves)
    };
    import(
        db,
        &[
            copy("2021.06.20", "?", "??:??:??"),
            copy("2021.06.21", "Praha", "14:00:00"),
        ]
        .concat(),
    );
    run(db, CleanupMode::DuplicatesOnly);
    let merged = games::table.first::<Game>(db).unwrap();
    assert_eq!(merged.date.as_deref(), Some("2021.06.20"));
    assert_eq!(
        merged.time.as_deref(),
        Some("??:??:??"),
        "another day's time"
    );
    assert_eq!(site_of(db, &merged).as_deref(), Some("Praha"));

    import(db, &copy("2021.06.20", "Praha", "15:00:00"));
    run(db, CleanupMode::DuplicatesOnly);
    let merged = games::table.load::<Game>(db).unwrap();
    assert_eq!(merged.len(), 1);
    assert_eq!(merged[0].time.as_deref(), Some("15:00:00"));
}

/// A 7-ply game of the same players on one day, with this Site and UTCTime.
fn short_online_game(site: &str, time: &str) -> String {
    let mut tags = tags("Fast, Finn", "Kim, Lee", "2024.01.01");
    tags.extend([("Site", site), ("UTCTime", time)]);
    pgn(&tags, &movetext(7, ("e4", "e5")))
}

#[test]
fn equal_short_provider_games_of_one_day_stay_two_games() {
    let first = ("https://lichess.org/AbCdEfGh", "12:00:00");
    let second = ("https://lichess.org/ZbCdEfGh", "12:05:00");
    let game = |(site, time): (&str, &str)| short_online_game(site, time);
    for mode in [CleanupMode::Build, CleanupMode::DuplicatesOnly] {
        for (games, expected) in [
            (vec![first, second], 2),
            (
                vec![("Chess.com", "12:00:00"), ("Chess.com", "12:05:00")],
                2,
            ),
            (vec![first, first], 1),
            (vec![("?", ""), ("?", "")], 1),
            (vec![first, ("?", "")], 1),
            // The row that names no game must not bring the two together, in any order, also not
            // in a second pass over what the first one stored.
            (vec![("?", ""), first, second], 2),
            (vec![first, ("?", ""), second], 2),
            (vec![first, second, ("?", "")], 2),
        ] {
            let db = &mut setup_test_db();
            import(db, &games.iter().copied().map(game).collect::<String>());
            run(db, mode);
            assert_eq!(game_count(db), expected, "{mode:?} {games:?}");
            run(db, mode);
            assert_eq!(game_count(db), expected, "second pass, {mode:?} {games:?}");
        }
    }
}

#[test]
fn a_survivor_with_its_own_site_still_refuses_another_online_game() {
    // The commented copy survives and keeps its site, so its row never names the Lichess game it
    // took over. The cut copy of another Lichess game meets it in stage 2 and in the next round.
    let db = &mut setup_test_db();
    let full = movetext(40, ("e4", "e5"));
    let game = |site, moves: &str| {
        let mut tags = tags("Fast, Finn", "Kim, Lee", "2024.01.01");
        tags.push(("Site", site));
        pgn(&tags, moves)
    };
    import(
        db,
        &[
            game("Club server", &full.replacen("1. e4", "1. e4 {Mine}", 1)),
            game("https://lichess.org/AbCdEfGh", &full),
            game("https://lichess.org/ZbCdEfGh", &movetext(30, ("e4", "e5"))),
        ]
        .concat(),
    );

    let report = run(db, CleanupMode::DuplicatesOnly);

    assert_eq!(report.merged_same_moves, 1, "{report:?}");
    assert_eq!(report.merged_other_ending, 0, "{report:?}");
    assert_eq!(game_count(db), 2);
}

#[test]
fn the_ids_of_an_account_download_keep_its_games_apart() {
    for (ids, expected) in [(["1", "2"], 2), (["1", ""], 1)] {
        let db = &mut setup_test_db();
        import(db, &short_online_game("Chess.com", "").repeat(2));
        db.batch_execute(
            "CREATE TABLE AccountProviderGames (Provider TEXT NOT NULL, \
             ProviderGameID TEXT NOT NULL, \
             GameID INTEGER NOT NULL UNIQUE REFERENCES Games(ID) ON DELETE CASCADE, \
             PRIMARY KEY (Provider, ProviderGameID));",
        )
        .unwrap();
        for (index, id) in ids.iter().enumerate().filter(|(_, id)| !id.is_empty()) {
            db.batch_execute(&format!(
                "INSERT INTO AccountProviderGames VALUES ('chesscom', '{id}', {});",
                index + 1
            ))
            .unwrap();
        }
        run(db, CleanupMode::DuplicatesOnly);
        assert_eq!(game_count(db), expected, "{ids:?}");
    }
}

#[test]
fn build_joins_every_spelling_that_cleans_to_one_stored_name() {
    let db = &mut setup_test_db();
    let game = |white: &str, black: &str, date: &str, first| {
        pgn(&tags(white, black, date), &movetext(24, first))
    };
    import(
        db,
        &[
            game("GM Carlsen, Magnus", "Kim, Lee", "2020.01.01", ("e4", "e5")),
            game(
                "Park, Su",
                ", GM Carlsen, Magnus",
                "2020.01.02",
                ("d4", "d5"),
            ),
            game("Carlsen, Magnus", "Park, Su", "2020.01.03", ("c4", "c5")),
        ]
        .concat(),
    );

    let report = run(db, CleanupMode::Build);

    assert_eq!(report.players_joined, 2, "{report:?}");
    assert_eq!(
        player_names(db),
        ["Carlsen, Magnus", "Kim, Lee", "Park, Su"]
    );
    assert_eq!(game_count(db), 3);
}

#[test]
fn stage_two_meets_a_copy_without_a_fide_id_through_the_linked_name() {
    for (cut_rating, expected) in [("2780", 1), ("1500", 2)] {
        let db = &mut setup_test_db();
        let side = |date, fide: Option<&'static str>, rating| {
            let mut tags = tags("Nepomniachtchi, Ian", "Beta, Bert", date);
            tags.extend(fide.map(|id| ("WhiteFideId", id)));
            tags.push(("WhiteElo", rating));
            tags
        };
        import(
            db,
            &[
                pgn(
                    &side("2024.05.04", Some("4168119"), "2770"),
                    &movetext(60, ("d4", "d5")),
                ),
                pgn(
                    &side("2024.05.04", None, cut_rating),
                    &movetext(30, ("d4", "d5")),
                ),
            ]
            .concat(),
        );
        let report = run(db, CleanupMode::DuplicatesOnly);
        assert_eq!(game_count(db), expected, "{cut_rating}: {report:?}");
    }
}

#[test]
fn build_drops_a_game_whose_two_unlinked_sides_are_one_name() {
    let db = &mut setup_test_db();
    let rated = |white_elo, black_elo, id: Option<&'static str>, black, date, first| {
        let mut tags = tags("Kim, Lee", black, date);
        tags.extend(id.map(|id| ("WhiteFideId", id)));
        tags.extend([("WhiteElo", white_elo), ("BlackElo", black_elo)]);
        pgn(&tags, &movetext(24, first))
    };
    import(
        db,
        &[
            rated(
                "2500",
                "2400",
                Some("77"),
                "Park, Su",
                "2024.01.01",
                ("e4", "e5"),
            ),
            // White links to id 77 by rating, Black does not: different linked players, one name.
            rated("2510", "1500", None, "Lee Kim", "2024.01.02", ("d4", "d5")),
        ]
        .concat(),
    );

    let report = run(db, CleanupMode::Build);

    assert_eq!(report.dropped_same_player, 1, "{report:?}");
    assert_eq!(game_count(db), 1);
}

#[test]
fn stage_two_merges_a_cut_copy_within_three_days_and_not_at_four() {
    for (days_apart, expected) in [(3, 1), (4, 2)] {
        let db = &mut setup_test_db();
        let date = format!("2024.05.{:02}", 4 + days_apart);
        import(
            db,
            &[
                pgn(
                    &tags("Alpha, Anna", "Beta, Bert", "2024.05.04"),
                    &movetext(60, ("d4", "d5")),
                ),
                pgn(
                    &tags("Alpha, Anna", "Beta, Bert", &date),
                    &movetext(30, ("d4", "d5")),
                ),
            ]
            .concat(),
        );
        let report = run(db, CleanupMode::DuplicatesOnly);
        assert_eq!(game_count(db), expected, "{days_apart} days: {report:?}");
        if expected == 1 {
            assert_eq!(report.merged_other_ending, 1);
            let plies: Option<i32> = games::table.select(games::ply_count).first(db).unwrap();
            assert_eq!(plies, Some(60), "the longer copy survives");
        }
    }
}

#[test]
fn annotated_copies_that_differ_stay_and_never_lose_moves() {
    let db = &mut setup_test_db();
    // 24 annotated plies, a prefix of the 44 plain ones: stage 2 joins them as a cut copy.
    let plain = movetext(44, ("c4", "e5"));
    let short = movetext(24, ("c4", "e5"));
    let annotated = short.replacen("1. c4 e5", "1. c4 { English } e5", 1);
    let other_annotation = short.replacen("1. c4 e5", "1. c4 { Reversed Sicilian } e5", 1);
    let base = tags("Gamma, Gil", "Delta, Dan", "2024.02.02");
    import(
        db,
        &[
            pgn(&base, &annotated),
            pgn(&base, &annotated),
            pgn(&base, &other_annotation),
            pgn(&base, &plain),
            pgn(&base, &plain),
        ]
        .concat(),
    );

    let report = run(db, CleanupMode::DuplicatesOnly);

    // The identical annotated copy goes; the other annotation stays; the two longer unannotated
    // copies become one beside them.
    assert_eq!(game_count(db), 3, "{report:?}");
    assert_eq!(report.annotated_copies_kept, 2, "{report:?}");
    assert_eq!(
        report.merged_same_moves + report.merged_other_ending,
        2,
        "{report:?}"
    );
    let longest: Option<i32> = games::table
        .select(games::ply_count)
        .order(games::ply_count.desc())
        .first(db)
        .unwrap();
    assert_eq!(longest, Some(44), "the longer unannotated copy stays");
}

#[test]
fn a_second_pass_and_remove_empty_games_find_nothing_after_a_build() {
    let db = &mut setup_test_db();
    unusable_games(db);
    let moves = movetext(50, ("e4", "c5"));
    import(
        db,
        &[
            pgn(&tags("Alpha, Anna", "Beta, Bert", "2024.03.03"), &moves),
            pgn(&tags("Anna Alpha", "Bert Beta", "2024.03.04"), &moves),
        ]
        .concat(),
    );
    run(db, CleanupMode::Build);
    let after = game_count(db);

    let again = run(db, CleanupMode::DuplicatesOnly);
    assert_eq!(again.games_after, again.games_before, "{again:?}");
    db.transaction::<_, Error, _>(crate::db::deletion::delete_empty_games_transaction)
        .unwrap();
    assert_eq!(game_count(db), after);
}

#[test]
fn a_damaged_move_stream_fails_naming_the_game() {
    let db = &mut setup_test_db();
    import(
        db,
        &pgn(&tags("Alpha, Anna", "Beta, Bert", "2024.03.03"), "1. e4 e5"),
    );
    db.batch_execute("UPDATE Games SET Moves = X'0C1CFD0A';")
        .unwrap();
    let failed = clean_database(
        db,
        CleanupMode::DuplicatesOnly,
        None,
        &CancellationToken::new(),
        &mut |_, _| {},
    );
    assert!(
        matches!(&failed, Err(Error::InvalidInput(message)) if message.starts_with("game 1 ")),
        "{failed:?}"
    );
}

#[test]
fn cancelling_at_any_step_rolls_everything_back() {
    let moves = movetext(50, ("e4", "c5"));
    let text = [
        pgn(&tags("GM Alpha, Anna", "Beta, Bert", "2024.03.03"), &moves),
        pgn(&tags("Alpha, Anna", "Beta, Bert", "2024.03.04"), &moves),
        pgn(
            &tags("Alpha, Anna", "Beta, Bert", "2024.03.03"),
            &movetext(30, ("e4", "c5")),
        ),
    ]
    .concat();
    // Scan, stage 1, stage 2 and merging start at 0, 3, 6 and 9 of 15 steps; the stages of the
    // second round, which finds nothing more, at 12, 13 and 14.
    for step in [0, 3, 6, 9, 12, 13, 14] {
        let db = &mut setup_test_db();
        import(db, &text);
        let before = player_names(db);
        let token = CancellationToken::new();
        let result = db.transaction::<CleanupReport, Error, _>(|db| {
            clean_database(db, CleanupMode::Build, None, &token, &mut |done, _| {
                if done == step {
                    token.cancel();
                }
            })
        });
        assert!(
            matches!(result, Err(Error::Cancellation)),
            "step {step}: {result:?}"
        );
        assert_eq!(game_count(db), 3, "step {step}");
        assert_eq!(player_names(db), before, "step {step}");
    }
}

#[test]
fn the_survivor_keeps_its_own_result_ratings_and_time_control() {
    let db = &mut setup_test_db();
    let copy = |result, white_elo, black_elo, time_control| {
        let mut tags = tags("Alpha, Anna", "Beta, Bert", "2024.03.03");
        tags.extend([
            ("Result", result),
            ("WhiteElo", white_elo),
            ("BlackElo", black_elo),
            ("TimeControl", time_control),
        ]);
        pgn(&tags, &movetext(30, ("e4", "c5")))
    };
    import(
        db,
        &[
            copy("1-0", "2750", "2700", "900"),
            copy("0-1", "1500", "1400", "60"),
        ]
        .concat(),
    );

    run(db, CleanupMode::DuplicatesOnly);

    let game = games::table.first::<Game>(db).unwrap();
    assert_eq!(game_count(db), 1);
    assert_eq!(game.result.as_deref(), Some("1-0"));
    assert_eq!((game.white_elo, game.black_elo), (Some(2750), Some(2700)));
    assert_eq!(game.time_control.as_deref(), Some("900"));
}

/// The stored game as movetext, comments, NAGs and variations included.
fn stored_movetext(db: &mut SqliteConnection, id: i32) -> String {
    let moves: Vec<u8> = games::table
        .find(id)
        .select(games::moves)
        .first(db)
        .unwrap();
    decode_game_to_movetext(&moves, Default::default()).unwrap()
}

#[test]
fn the_most_annotated_copy_absorbs_copies_whose_annotations_it_has() {
    let db = &mut setup_test_db();
    let line = movetext(44, ("c4", "e5"));
    // Lumbra's copy carries the symbols, the broadcast's the same symbols and their comments.
    let symbols = line.replacen("1. c4 e5 2. Nf3", "1. c4 e5 $6 2. Nf3 $4", 1);
    let comments = line.replacen(
        "1. c4 e5 2. Nf3",
        "1. c4 e5 $6 { Inaccuracy. c5 was best. } 2. Nf3 $4 { Blunder. g3 was best. } ( 2. g3 )",
        1,
    );
    let game = |moves: &str| pgn(&tags("Gamma, Gil", "Delta, Dan", "2024.02.02"), moves);
    import(db, &[game(&symbols), game(&line), game(&comments)].concat());
    let richest = stored_movetext(db, 3);

    let report = run(db, CleanupMode::Build);

    assert_eq!(report.merged_same_moves, 2, "{report:?}");
    assert_eq!(report.annotated_copies_kept, 0, "{report:?}");
    assert_eq!(game_count(db), 1);
    assert_eq!(stored_movetext(db, 3), richest, "its moves are untouched");

    // Another symbol, comment or variation, or one at another move, is something of its own.
    for other in [
        line.replacen("1. c4 e5", "1. c4 e5 $2", 1),
        line.replacen("1. c4 e5", "1. c4 e5 { Reversed }", 1),
        line.replacen("1. c4 e5 2. Nf3", "1. c4 e5 2. Nf3 ( 2. Nc3 )", 1),
        line.replacen("1. c4 e5", "1. c4 $6 e5", 1),
    ] {
        import(db, &game(&other));
        run(db, CleanupMode::DuplicatesOnly);
        assert_eq!(game_count(db), 2, "{other}");
        diesel::delete(games::table.filter(games::id.ne(3)))
            .execute(db)
            .unwrap();
    }
}

#[test]
fn annotations_inside_a_variation_belong_to_the_variation() {
    let db = &mut setup_test_db();
    let line = movetext(44, ("c4", "e5"));
    // A nested variation with a comment and a symbol, then a main-line comment after it.
    let rich = line.replacen(
        "1. c4 e5 2. Nf3 Nf6",
        "1. c4 e5 2. Nf3 ( 2. g3 $4 { Fianchetto } ( 2. Nc3 { English } 2... Nf6 ) 2... Nf6 ) 2... Nf6 { Four plies }",
        1,
    );
    let after = line.replacen(
        "1. c4 e5 2. Nf3 Nf6",
        "1. c4 e5 2. Nf3 Nf6 { Four plies }",
        1,
    );
    let game = |moves: &str| pgn(&tags("Gamma, Gil", "Delta, Dan", "2024.02.02"), moves);
    import(db, &[game(&rich), game(&after)].concat());
    run(db, CleanupMode::DuplicatesOnly);
    assert_eq!(game_count(db), 1, "the later comment keeps its ply");

    // The variation's comment, symbol or inner line on the main line is not the variation's.
    for other in [
        line.replacen("1. c4 e5 2. Nf3", "1. c4 e5 2. Nf3 { Fianchetto }", 1),
        line.replacen("1. c4 e5 2. Nf3", "1. c4 e5 2. Nf3 $4", 1),
        line.replacen(
            "1. c4 e5 2. Nf3",
            "1. c4 e5 2. Nf3 ( 2. Nc3 { English } 2... Nf6 )",
            1,
        ),
    ] {
        import(db, &game(&other));
        run(db, CleanupMode::DuplicatesOnly);
        assert_eq!(game_count(db), 2, "{other}");
        diesel::delete(games::table.filter(games::id.ne(1)))
            .execute(db)
            .unwrap();
    }
}

#[test]
fn of_two_equally_annotated_copies_the_longer_one_absorbs_the_cut_one() {
    let db = &mut setup_test_db();
    let annotated = |plies| {
        let moves = movetext(plies, ("c4", "e5")).replacen("1. c4 e5", "1. c4 e5 $6", 1);
        pgn(&tags("Gamma, Gil", "Delta, Dan", "2024.02.02"), &moves)
    };
    import(db, &[annotated(24), annotated(44)].concat());

    let report = run(db, CleanupMode::DuplicatesOnly);

    assert_eq!(report.merged_other_ending, 1, "{report:?}");
    let left: Vec<Option<i32>> = games::table.select(games::ply_count).load(db).unwrap();
    assert_eq!(left, [Some(44)]);
}

#[test]
fn a_copy_that_only_a_merge_lets_the_rule_see_is_merged_in_the_same_pass() {
    let db = &mut setup_test_db();
    let game = |black: &str, date: &str, id: Option<&str>, plies, first| {
        let mut tags = tags("Kim, Lee", black, date);
        tags.extend(id.map(|id| ("WhiteFideId", id)));
        tags.push(("WhiteElo", "2500"));
        pgn(&tags, &movetext(plies, first))
    };
    // "Kim, Lee" is FIDE player 11 in 19 games and a namesake, player 22, in one game stored
    // twice. While both copies count, 19 of 21 is under the 95 % that links the name to 11.
    let dates: Vec<String> = (2005..2023).map(|year| format!("{year}.01.01")).collect();
    let mut text: String = dates
        .iter()
        .map(|date| game("Park, Su", date, Some("11"), 24, ("e4", "e5")))
        .collect();
    text += &game("Stone, Sam", "2024.02.01", Some("22"), 60, ("d4", "d5"));
    text += &game("Stone, Sam", "2024.02.01", Some("22"), 30, ("d4", "d5"));
    // The cut copy names no id: only the link tells that it is player 11's game.
    text += &game("Beta, Bert", "2024.03.01", Some("11"), 60, ("c4", "c5"));
    text += &game("Beta, Bert", "2024.03.01", None, 30, ("c4", "c5"));
    import(db, &text);

    let report = run(db, CleanupMode::DuplicatesOnly);

    assert_eq!(report.merged_other_ending, 2, "{report:?}");
    assert_eq!(game_count(db), 20);
    let again = run(db, CleanupMode::DuplicatesOnly);
    assert_eq!(again.games_after, 20, "{again:?}");
}

#[test]
fn a_merged_game_meets_a_further_copy_through_what_it_took_over() {
    let db = &mut setup_test_db();
    let game = |black, id: Option<&'static str>, date, moves: &str| {
        let mut tags = tags("Kim, Lee", black, date);
        tags.extend(id.map(|id| ("BlackFideId", id)));
        tags.push(("BlackElo", "2400"));
        pgn(&tags, moves)
    };
    let other_ending = format!("{} 23. Nc3 Nc6", movetext(44, ("d4", "d5")));
    import(
        db,
        &[
            // The full game without an id; the cut copy three days earlier gives it id 22.
            game(
                "Beta, Bert",
                None,
                "2024.05.07",
                &movetext(60, ("d4", "d5")),
            ),
            game(
                "Beta, Bert",
                Some("22"),
                "2024.05.04",
                &movetext(30, ("d4", "d5")),
            ),
            // Player 22 under another name: no copy of the cut game (six days), and of the full
            // one only by the id that game has after the first merge.
            game("Gamma, Gustav", Some("22"), "2024.05.10", &other_ending),
        ]
        .concat(),
    );

    let report = run(db, CleanupMode::DuplicatesOnly);

    assert_eq!(game_count(db), 1, "{report:?}");
    assert_eq!(report.merged_other_ending, 2, "{report:?}");
}

const ANNA: &str = "Alpha, Anna";
const BERT: &str = "Beta, Bert";
const CARL: &str = "Gamma, Carl";
const DORA: &str = "Delta, Dora";
const EMIL: &str = "Kowalski, Emil";
const FINN: &str = "Ostrander, Finn";
const GRET: &str = "Ruiz, Gret";
const HUGO: &str = "Tanaka, Hugo";

/// Every game of an all-play-all between `players`.
fn all_play_all<'a>(players: &[&'a str]) -> Vec<(&'a str, &'a str)> {
    let mut pairs = Vec::new();
    for (index, white) in players.iter().enumerate() {
        for black in &players[index + 1..] {
            pairs.push((*white, *black));
        }
    }
    pairs
}

/// The copy of a game that `event` names. A commented copy survives a bare one. Each player has
/// an own first move with either colour, so no two pairings share their moves.
fn copy_in(event: &str, (white, black): (&str, &str), commented: bool) -> String {
    let first_moves = [
        (ANNA, "a3", "a6"),
        (BERT, "b3", "b6"),
        (CARL, "c3", "c6"),
        (DORA, "d3", "d6"),
        (EMIL, "e3", "e6"),
        (FINN, "g3", "g6"),
        (GRET, "h3", "h6"),
        (HUGO, "a4", "a5"),
    ];
    let of = |player: &str| {
        *first_moves
            .iter()
            .find(|(name, ..)| *name == player)
            .unwrap()
    };
    let (first, reply) = (of(white).1, of(black).2);
    let mut moves = movetext(44, (first, reply));
    if commented {
        moves = moves.replacen(first, &format!("{first} {{from the broadcast}}"), 1);
    }
    pgn(
        &[
            ("Event", event),
            ("Date", "2026.03.29"),
            ("White", white),
            ("Black", black),
        ],
        &moves,
    )
}

fn copies(event: &str, pairs: &[(&str, &str)]) -> String {
    pairs
        .iter()
        .map(|pair| copy_in(event, *pair, false))
        .collect()
}

/// As [`copies`], every second one commented, so the survivors come from both sources.
fn broadcast(event: &str, pairs: &[(&str, &str)]) -> String {
    pairs
        .iter()
        .enumerate()
        .map(|(index, pair)| copy_in(event, *pair, index % 2 == 0))
        .collect()
}

/// `(name, games)` of every event that holds a game, by name.
fn event_sizes(db: &mut SqliteConnection) -> Vec<(String, i64)> {
    let mut sizes = events::table
        .inner_join(games::table.on(games::event_id.eq(events::id)))
        .group_by(events::name)
        .select((events::name, diesel::dsl::count_star()))
        .load::<(Option<String>, i64)>(db)
        .unwrap()
        .into_iter()
        .map(|(name, games)| (name.unwrap_or_default(), games))
        .collect::<Vec<_>>();
    sizes.sort();
    sizes
}

/// The events after cleaning a database of one source.
fn sizes_after_build(text: &str) -> Vec<(String, i64)> {
    let db = &mut setup_test_db();
    import(db, text);
    run(db, CleanupMode::Build);
    event_sizes(db)
}

/// The events after the cleanup that follows copying `base` and then `source`.
fn sizes_after_merge(base: &str, source: &str) -> (Vec<(String, i64)>, CleanupReport) {
    let db = &mut setup_test_db();
    import(db, base);
    let last_base_game = games::table
        .select(diesel::dsl::max(games::id))
        .first::<Option<i32>>(db)
        .unwrap();
    import(db, source);
    let report = db
        .transaction::<_, Error, _>(|db| {
            clean_database(
                db,
                CleanupMode::Build,
                last_base_game,
                &CancellationToken::new(),
                &mut |_, _| {},
            )
        })
        .expect("pass");
    (event_sizes(db), report)
}

fn sizes(expected: &[(&str, i64)]) -> Vec<(String, i64)> {
    expected
        .iter()
        .map(|(name, games)| ((*name).to_owned(), *games))
        .collect()
}

#[test]
fn a_tournament_both_sources_hold_stays_whole_under_the_base_name() {
    let pairs = all_play_all(&[ANNA, BERT, CARL, DORA, EMIL]);
    // The base misses the last game; the source's copy of it comes along.
    let (events, report) = sizes_after_merge(
        &copies("Candidates Open", &pairs[..9]),
        &broadcast("FIDE Candidates Tournament", &pairs),
    );
    assert_eq!(events, sizes(&[("Candidates Open", 10)]));
    // Five commented copies survived under the source's name, and one game has no copy.
    assert_eq!(report.tournament_games_moved, 6, "{report:?}");
}

#[test]
fn a_tournament_the_base_holds_only_in_part_takes_the_fuller_name() {
    let pairs = all_play_all(&[ANNA, BERT, CARL, DORA, EMIL]);
    let source = broadcast("FIDE Candidates", &pairs);
    // Seven of ten games are less than three quarters, eight are more.
    let (events, _) = sizes_after_merge(&copies("Candidates | Open", &pairs[..7]), &source);
    assert_eq!(events, sizes(&[("FIDE Candidates", 10)]));
    let (events, _) = sizes_after_merge(&copies("Candidates | Open", &pairs[..8]), &source);
    assert_eq!(events, sizes(&[("Candidates | Open", 10)]));
}

#[test]
fn the_base_name_is_found_through_an_event_between() {
    let pairs = all_play_all(&[ANNA, BERT, CARL, DORA, EMIL]);
    // The base's event shares most games with the middle one, which follows the largest.
    let (events, _) = sizes_after_merge(
        &copies("Base", &pairs[..8]),
        &[
            broadcast("Middle", &pairs[..9]),
            copies("Largest", &pairs[1..]),
            copies("Largest", &all_play_all(&[ANNA, FINN])),
        ]
        .concat(),
    );
    assert_eq!(events, sizes(&[("Base", 11)]));
}

#[test]
fn within_one_source_the_fuller_name_wins() {
    let pairs = all_play_all(&[ANNA, BERT, CARL, DORA, EMIL]);
    assert_eq!(
        sizes_after_build(
            &[
                copies("Candidates (Rounds 1-8)", &pairs[..8]),
                broadcast("Candidates", &pairs),
            ]
            .concat()
        ),
        sizes(&[("Candidates", 10)])
    );
}

#[test]
fn single_broadcast_games_join_their_tournament() {
    let pairs = all_play_all(&[ANNA, BERT, CARL, DORA]);
    let rounds: String = pairs
        .iter()
        .map(|(white, black)| copy_in(&format!("Round: {white} - {black}"), (*white, *black), true))
        .collect();
    assert_eq!(
        sizes_after_build(&[copies("Masters", &pairs), rounds].concat()),
        sizes(&[("Masters", 6)])
    );
}

#[test]
fn groups_whose_players_meet_only_each_other_stay_apart() {
    let open = all_play_all(&[ANNA, BERT, CARL, DORA]);
    let women = all_play_all(&[EMIL, FINN, GRET, HUGO]);
    // The second source files both groups, and the open's last game, under one name.
    let festival = [&open[..], &women[..]].concat();
    assert_eq!(
        sizes_after_build(
            &[
                copies("Festival | Open", &open[..5]),
                copies("Festival | Women", &women),
                broadcast("Festival", &festival),
            ]
            .concat()
        ),
        sizes(&[
            ("Festival", 1),
            ("Festival | Open", 5),
            ("Festival | Women", 6)
        ])
    );
}

#[test]
fn board_ranges_whose_players_change_boards_are_one_tournament() {
    let pairs = all_play_all(&[ANNA, BERT, CARL, DORA, EMIL, FINN]);
    let (low, high): (Vec<_>, Vec<_>) = pairs
        .iter()
        .enumerate()
        .partition(|(index, _)| index % 2 == 0);
    let boards = |half: Vec<(usize, &(&'static str, &'static str))>| -> Vec<_> {
        half.into_iter().map(|(_, pair)| *pair).collect()
    };
    assert_eq!(
        sizes_after_build(
            &[
                copies("Open | Boards 1-8", &boards(low)),
                copies("Open | Boards 9-15", &boards(high)),
                broadcast("Open 2026", &pairs),
            ]
            .concat()
        ),
        sizes(&[("Open 2026", 15)])
    );
}

#[test]
fn rounds_of_one_group_are_no_group_of_their_own() {
    // The players of the four games meet two more times there, so the four are only a part,
    // although most of the festival goes on without them.
    let group = all_play_all(&[ANNA, BERT, CARL, DORA]);
    let festival = [&group[..], &all_play_all(&[EMIL, FINN, GRET, HUGO])[..]].concat();
    assert_eq!(
        sizes_after_build(
            &[
                copies("Rounds 1-2", &group[..4]),
                broadcast("Festival", &festival),
            ]
            .concat()
        ),
        sizes(&[("Festival", 12)])
    );
}

#[test]
fn most_of_a_tournament_is_no_group_of_its_own() {
    // 16 of the 21 games: more than three quarters, but the other five have the same players.
    let pairs = all_play_all(&[ANNA, BERT, CARL, DORA, EMIL, FINN, GRET]);
    assert_eq!(
        sizes_after_build(
            &[
                copies("Masters (part)", &pairs[..16]),
                broadcast("Masters", &pairs),
            ]
            .concat()
        ),
        sizes(&[("Masters", 21)])
    );
}

#[test]
fn a_fragment_follows_into_the_group_not_the_event_around_it() {
    let women = all_play_all(&[EMIL, FINN, GRET, HUGO]);
    let festival = [&all_play_all(&[ANNA, BERT, CARL, DORA])[..], &women[..]].concat();
    // Two of the fragment's three games stand in the group and in the festival around it.
    let fragment = [women[0], women[1], (EMIL, ANNA)];
    assert_eq!(
        sizes_after_build(
            &[
                copies("Fragment", &fragment),
                copies("Women", &women),
                copies("Festival", &festival),
            ]
            .concat()
        ),
        sizes(&[("Festival", 6), ("Women", 7)])
    );
}

#[test]
fn a_game_without_an_event_takes_its_copys_and_a_second_build_moves_nothing() {
    let pairs = all_play_all(&[ANNA, BERT, CARL, DORA]);
    // As many nameless copies as named ones, so only leaving them out keeps the name.
    let nameless = broadcast("", &pairs).replace("[Event \"\"]\n", "");
    let db = &mut setup_test_db();
    import(db, &[nameless, copies("Masters", &pairs)].concat());

    let report = run(db, CleanupMode::Build);

    assert_eq!(event_sizes(db), sizes(&[("Masters", 6)]));
    assert_eq!(report.tournament_games_moved, 0, "{report:?}");
    let again = run(db, CleanupMode::Build);
    assert_eq!(again.games_after, again.games_before, "{again:?}");
    assert_eq!(again.tournament_games_moved, 0, "{again:?}");
}

#[test]
fn a_tournament_that_shares_a_few_games_stays_separate() {
    let open = all_play_all(&[ANNA, BERT, CARL, DORA, EMIL]);
    let other = all_play_all(&[ANNA, BERT, FINN, GRET]);
    // One game, Alpha against Beta, stands under both names.
    assert_eq!(
        sizes_after_build(&[copies("Open", &open), copies("Cup", &other)].concat()),
        sizes(&[("Cup", 5), ("Open", 10)])
    );
}

#[test]
fn removing_duplicates_renames_no_tournament() {
    let pairs = all_play_all(&[ANNA, BERT, CARL, DORA]);
    let db = &mut setup_test_db();
    import(
        db,
        &[copies("Mine", &pairs), broadcast("Theirs", &pairs)].concat(),
    );

    let report = run(db, CleanupMode::DuplicatesOnly);

    assert_eq!(event_sizes(db), sizes(&[("Mine", 3), ("Theirs", 3)]));
    assert_eq!(report.tournament_games_moved, 0);
}
