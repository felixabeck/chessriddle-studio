//! Converts a source PGN into a catalog database with the converter Studio's own imports use.
//!
//! Not a test of behaviour: an ignored entry point for the monthly catalog refresh described in
//! `docs/catalog-databases.md`. It runs only when asked for by name:
//!
//! ```text
//! CATALOG_PGN=/abs/source.pgn CATALOG_DB=/abs/out.db3 CATALOG_TITLE="Lumbra's Gigabase" \
//! CATALOG_RELEASE=YYYY-MM CATALOG_DESCRIPTION="…" \
//! cargo test --lib catalog_conversion -- --ignored --exact db::catalog_conversion::catalog_conversion --nocapture
//! ```
//!
//! `CATALOG_PGN` may name several files, one absolute path per line (`.pgn`, `.pgn.zst` or
//! `.pgn.bz2`), imported in that order. With `CATALOG_KEEP_EVENTS` (one substring per line) only
//! the games whose event name contains one of them and that start from the standard position are
//! kept (`keep_catalog_events`). With `CATALOG_STRIP_COMMANDS=1` the `[%…]` commands (Lichess's
//! `[%clk]` and `[%eval]` on every move) are removed from the stored comments
//! (`strip_catalog_commands`); other comment text stays.

use super::encoding::{read_comment, skip_nag, COMMENT_MARKER, NAG_MARKER};
use super::game_comments::{collapse_whitespace, strip_commands};
use super::*;
use tauri::Manager;

/// An absolute path from the environment variable `name`; the catalog conversions' inputs.
pub(crate) fn required_path(name: &str) -> std::path::PathBuf {
    let value = std::env::var(name).unwrap_or_else(|_| panic!("{name} must be set"));
    let path = std::path::PathBuf::from(value);
    assert!(path.is_absolute(), "{name} must be an absolute path");
    path
}

/// The non-empty lines of the environment variable `name`.
fn env_lines(name: &str) -> Vec<String> {
    std::env::var(name)
        .unwrap_or_default()
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(str::to_owned)
        .collect()
}

/// `comment` without its `[%…]` commands (clock, eval, arrows), whitespace collapsed; `None` when
/// nothing else remains.
fn comment_without_commands(comment: &str) -> Option<String> {
    let text = collapse_whitespace(&strip_commands(comment));
    (!text.is_empty()).then_some(text)
}

/// Rewrites a stored move stream with every comment passed through `comment_without_commands`;
/// moves, NAGs and variations stay byte for byte.
fn strip_moves_commands(moves: &[u8]) -> Result<Vec<u8>, Error> {
    let mut output = Vec::with_capacity(moves.len());
    let mut cursor = 0;
    while cursor < moves.len() {
        let start = cursor;
        cursor += 1;
        match moves[start] {
            COMMENT_MARKER => {
                let comment = read_comment(moves, &mut cursor)?;
                if let Some(text) = comment_without_commands(&String::from_utf8_lossy(&comment)) {
                    encode_comment(&text, &mut output);
                }
            }
            NAG_MARKER => {
                skip_nag(moves, &mut cursor)?;
                output.extend_from_slice(&moves[start..cursor]);
            }
            byte => output.push(byte),
        }
    }
    Ok(output)
}

/// Games read and rewritten per step of `strip_catalog_commands`, so a 1.3-million-game file is
/// never held in memory at once.
const STRIP_BATCH: i64 = 10_000;

/// Removes the `[%…]` commands from every stored comment, in one transaction, reading the games
/// in id order a batch at a time. Returns the number of games changed. Rewriting `Moves` marks a
/// game's pattern value stale; the same transaction stores it again, so the shipped catalog keeps
/// every value.
pub(crate) fn strip_catalog_commands(db: &mut SqliteConnection) -> Result<usize, Error> {
    db.transaction::<_, Error, _>(|db| {
        let mut changed = 0;
        let mut after = i32::MIN;
        loop {
            let batch = games::table
                .filter(games::id.gt(after))
                .order(games::id.asc())
                .limit(STRIP_BATCH)
                .select((games::id, games::moves))
                .load::<(i32, Vec<u8>)>(db)?;
            let Some((last, _)) = batch.last() else {
                super::game_patterns::fill_dirty_game_patterns(
                    db,
                    &tokio_util::sync::CancellationToken::new(),
                )?;
                return Ok(changed);
            };
            after = *last;
            for (id, moves) in batch {
                let stripped = strip_moves_commands(&moves)?;
                if stripped != moves {
                    diesel::update(games::table.find(id))
                        .set(games::moves.eq(stripped))
                        .execute(db)?;
                    changed += 1;
                }
            }
        }
    })
}

/// Keeps the games whose event name contains one of `event_substrings` and whose start position
/// is the standard one (`FEN` NULL; a chess960 game always carries its start FEN), deletes every
/// other game, then removes the players, events and sites no game uses any more and refreshes
/// event summaries and the `Info` counts. Returns the number of games kept.
pub(crate) fn keep_catalog_events(
    db: &mut SqliteConnection,
    event_substrings: &[String],
) -> Result<i64, Error> {
    if event_substrings.is_empty() {
        return Err(Error::InvalidInput(
            "keep_catalog_events needs at least one event substring".into(),
        ));
    }
    db.transaction::<_, Error, _>(|db| {
        let matches_event = event_substrings
            .iter()
            .map(|_| "instr(e.Name, ?) > 0")
            .collect::<Vec<_>>()
            .join(" OR ");
        let mut delete = diesel::sql_query(format!(
            "DELETE FROM Games WHERE FEN IS NOT NULL OR NOT EXISTS (
                SELECT 1 FROM Events e WHERE e.ID = Games.EventID AND ({matches_event})
            )"
        ))
        .into_boxed();
        for substring in event_substrings {
            delete = delete.bind::<diesel::sql_types::Text, _>(substring.clone());
        }
        delete.execute(db)?;
        remove_orphans_and_refresh_derived_data(db)?;
        Ok(games::table.count().get_result(db)?)
    })
}

/// Whether `release` is a catalog build id: the source's release month `YYYY-MM`, or a re-issue of
/// it `YYYY-MM.N` with `N` ≥ 2 (plan `2026-12-18-catalog-same-game-cleanup`, F).
pub(crate) fn is_catalog_build_id(release: &str) -> bool {
    let (month, edition) = match release.split_once('.') {
        Some((month, edition)) => (month, Some(edition)),
        None => (release, None),
    };
    let bytes = month.as_bytes();
    let month_ok = bytes.len() == 7
        && bytes[4] == b'-'
        && bytes
            .iter()
            .enumerate()
            .all(|(i, b)| i == 4 || b.is_ascii_digit())
        && matches!(month[5..].parse::<u32>(), Ok(1..=12));
    month_ok
        && edition.is_none_or(|edition| {
            !edition.starts_with('0') && edition.parse::<u32>().is_ok_and(|edition| edition >= 2)
        })
}

/// What follows a catalog file's import, in one transaction: the event selection, removing the
/// `[%…]` commands, then the same-game cleanup in `Build` mode (after the stripping, so copies
/// that differ only in clock comments meet) and the derived-data refresh; then `VACUUM`, so the
/// shipped file holds no freed pages.
pub(crate) fn finish_catalog_database(
    db: &mut SqliteConnection,
    keep_events: &[String],
    strip_commands: bool,
    cancellation: &CancellationToken,
) -> Result<super::same_game::CleanupReport, Error> {
    let report = db.transaction::<_, Error, _>(|db| {
        if !keep_events.is_empty() {
            let kept = keep_catalog_events(db, keep_events)?;
            eprintln!("kept {kept} games whose event matches {keep_events:?}");
        }
        if strip_commands {
            let changed = strip_catalog_commands(db)?;
            eprintln!("removed [%…] commands from {changed} games");
        }
        let report = super::same_game::clean_database(
            db,
            super::same_game::CleanupMode::Build,
            None,
            cancellation,
            &mut |_, _| {},
        )?;
        remove_orphans_and_refresh_derived_data(db)?;
        Ok(report)
    })?;
    db.batch_execute("VACUUM;")?;
    Ok(report)
}

/// The line `scripts/refresh-catalog-database.sh` reads: the games the import left out, then the
/// cleanup's counts.
#[derive(serde::Serialize)]
struct ConversionReport {
    skipped: usize,
    #[serde(flatten)]
    cleanup: super::same_game::CleanupReport,
}

#[test]
#[ignore = "catalog refresh tool; run by name, see docs/catalog-databases.md"]
fn catalog_conversion() {
    let pgns: Vec<std::path::PathBuf> = env_lines("CATALOG_PGN")
        .into_iter()
        .map(std::path::PathBuf::from)
        .collect();
    assert!(!pgns.is_empty(), "CATALOG_PGN must name at least one file");
    let keep_events = env_lines("CATALOG_KEEP_EVENTS");
    let strip_commands = std::env::var("CATALOG_STRIP_COMMANDS").as_deref() == Ok("1");
    let database = required_path("CATALOG_DB");
    let title = std::env::var("CATALOG_TITLE").expect("CATALOG_TITLE must be set");
    let release = std::env::var("CATALOG_RELEASE").expect("CATALOG_RELEASE must be set");
    assert!(
        is_catalog_build_id(&release),
        "CATALOG_RELEASE must be YYYY-MM or YYYY-MM.N"
    );
    let description = std::env::var("CATALOG_DESCRIPTION").ok();
    for pgn in &pgns {
        assert!(pgn.is_absolute(), "CATALOG_PGN paths must be absolute");
        assert!(pgn.is_file(), "CATALOG_PGN {} is not a file", pgn.display());
    }
    assert!(
        !database.exists(),
        "CATALOG_DB already exists; pick a new path"
    );
    let parent = database.parent().expect("CATALOG_DB has a parent");
    std::fs::File::create_new(&database).expect("create the empty target database");

    let registry = tempfile::tempdir().unwrap();
    let (app, db_handle) = database_app_with_grant(
        registry.path(),
        &database,
        &database.file_name().unwrap().to_string_lossy(),
        full_database_operations(),
    );
    tauri_specta::Builder::<tauri::test::MockRuntime>::new()
        .events(tauri_specta::collect_events!(ConvertProgress))
        .mount_events(&app);
    let pgn_handles = pgns
        .iter()
        .map(|pgn| {
            grant_pgn_file(
                &app,
                pgn,
                &pgn.file_name().unwrap().to_string_lossy(),
                vec![PathOperation::ReadPgn],
            )
        })
        .map(ImportSource::Workspace)
        .collect();
    let start = std::time::Instant::now();
    let skipped = {
        let state = app.state::<AppState>();
        convert_sources_blocking(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            pgn_handles,
            db_handle,
            None,
            app.clone(),
            title,
            description,
            "catalog-conversion".into(),
            &CancellationToken::new(),
            |_| Ok(()),
        )
        .expect("conversion")
        .expect("CATALOG_PGN names at least one file")
        .skipped
    };
    // Release the app and its repository connections before reopening the file.
    drop(app);
    // The Add database card compares this row with the catalog entry's build id (`catalogBuildId`).
    let mut connection =
        diesel::SqliteConnection::establish(database.to_str().expect("UTF-8 CATALOG_DB"))
            .expect("reopen the converted database");
    diesel::sql_query("INSERT INTO Info (Name, Value) VALUES ('CatalogRelease', ?)")
        .bind::<diesel::sql_types::Text, _>(&release)
        .execute(&mut connection)
        .expect("record the catalog release");
    let cleanup = finish_catalog_database(
        &mut connection,
        &keep_events,
        strip_commands,
        &CancellationToken::new(),
    )
    .expect("finish the catalog database");
    println!(
        "CATALOG_CLEANUP {}",
        serde_json::to_string(&ConversionReport { skipped, cleanup }).expect("report as JSON")
    );
    drop(connection);
    eprintln!(
        "converted into {} in {:?}; leftovers in {}: {:?}",
        database.display(),
        start.elapsed(),
        parent.display(),
        std::fs::read_dir(parent)
            .unwrap()
            .filter_map(|entry| entry.ok().map(|entry| entry.file_name()))
            .collect::<Vec<_>>()
    );
}

#[cfg(test)]
mod selection_tests {
    use super::*;
    use pgn_reader::BufferedReader;

    #[test]
    fn finishing_merges_copies_that_differ_only_in_clock_comments_after_stripping() {
        let db = &mut setup_test_db();
        let game = |clock: &str| {
            format!(
                "[Event \"Open\"]\n[Date \"2024.05.04\"]\n[White \"Alpha, Anna\"]\n[Black \"Beta, Bert\"]\n[Result \"1-0\"]\n\n1. e4 {{ [%clk {clock}] }} e5 2. Nf3 Nc6 1-0\n\n"
            )
        };
        let mut importer = Importer::new(None);
        let pgn = [game("1:30:00"), game("1:29:58")].concat();
        for game in BufferedReader::new(pgn.as_bytes()).into_iter(&mut importer) {
            game.unwrap().unwrap().insert_to_db(db).unwrap();
        }
        let report = finish_catalog_database(db, &[], true, &CancellationToken::new()).unwrap();
        assert_eq!(report.merged_same_moves, 1, "{report:?}");
        assert_eq!(games::table.count().get_result::<i64>(db).unwrap(), 1);
    }

    #[test]
    fn a_catalog_build_id_is_a_release_month_or_a_re_issue_of_it() {
        for (release, expected) in [
            ("2026-12", true),
            ("2026-12.2", true),
            ("2026-12.10", true),
            ("2026-12.1", false),
            ("2026-12.02", false),
            ("2026-13", false),
            ("2026-1", false),
            ("2026-12.", false),
        ] {
            assert_eq!(is_catalog_build_id(release), expected, "{release}");
        }
    }

    fn import(db: &mut SqliteConnection, pgn: &str) {
        let mut importer = Importer::new(None);
        for game in BufferedReader::new(pgn.as_bytes()).into_iter(&mut importer) {
            game.expect("PGN parses")
                .expect("game retained")
                .insert_to_db(db)
                .expect("insert");
        }
    }

    fn game(event: &str, white: &str, fen: Option<&str>) -> String {
        let setup = fen
            .map(|fen| format!("[SetUp \"1\"]\n[FEN \"{fen}\"]\n"))
            .unwrap_or_default();
        format!(
            "[Event \"{event}\"]\n[Site \"?\"]\n[Date \"2024.01.01\"]\n[White \"{white}\"]\n[Black \"B\"]\n[Result \"1-0\"]\n{setup}\n1. e4 e5 1-0\n\n"
        )
    }

    #[test]
    fn keep_catalog_events_keeps_matching_standard_games_and_refreshes_counts() {
        let db = &mut setup_test_db();
        let chess960 = "bqnrkrnb/pppppppp/8/8/8/8/PPPPPPPP/BQNRKRNB w KQkq - 0 1";
        import(
            db,
            &[
                game("TCEC Season 28 - Superfinal", "Kept SF", None),
                game("TCEC Season 28 - Division P", "Kept P", None),
                game("TCEC Season 28 - Superfinal", "Dropped 960", Some(chess960)),
                game("TCEC Season 28 - League 1", "Dropped League", None),
                game("TCEC Bonus", "Dropped Bonus", None),
            ]
            .concat(),
        );

        let kept =
            keep_catalog_events(db, &["Superfinal".to_owned(), "Division P".to_owned()]).unwrap();

        assert_eq!(kept, 2);
        let mut whites = players::table
            .inner_join(games::table.on(games::white_id.eq(players::id)))
            .select(players::name)
            .load::<Option<String>>(db)
            .unwrap()
            .into_iter()
            .flatten()
            .collect::<Vec<_>>();
        whites.sort();
        assert_eq!(whites, ["Kept P", "Kept SF"]);
        // The players of deleted games are gone; "B" plays in the kept ones.
        let mut names = players::table
            .filter(players::id.ne(0))
            .select(players::name)
            .load::<Option<String>>(db)
            .unwrap()
            .into_iter()
            .flatten()
            .collect::<Vec<_>>();
        names.sort();
        assert_eq!(names, ["B", "Kept P", "Kept SF"]);
        assert_info_counts_match_tables(db);
    }

    #[test]
    fn comments_keep_their_text_without_commands() {
        assert_eq!(comment_without_commands(" [%clk 1:30:00] "), None);
        assert_eq!(
            comment_without_commands("[%eval 0.2] [%clk 1:29:50] Black resigns"),
            Some("Black resigns".into())
        );
        assert_eq!(
            comment_without_commands("A [%cal Ge2e4] good move"),
            Some("A good move".into())
        );
        assert_eq!(
            comment_without_commands("unterminated [%clk"),
            Some("unterminated [%clk".into())
        );
    }

    #[test]
    fn strip_catalog_commands_removes_command_only_comments_and_keeps_the_rest() {
        let db = &mut setup_test_db();
        import(
            db,
            "[Event \"E\"]\n[White \"A\"]\n[Black \"B\"]\n[Result \"*\"]\n\n1. e4 { [%clk 1:30:00] } e5 { [%eval 0.2] [%clk 1:30:00] Solid } 2. Nf3 $1 ( 2. Nc3 { [%clk 0:01:00] } ) Nc6 *\n\n",
        );
        let before = games::table
            .select(games::moves)
            .first::<Vec<u8>>(db)
            .unwrap();

        assert_eq!(strip_catalog_commands(db).unwrap(), 1);

        let after = games::table
            .select(games::moves)
            .first::<Vec<u8>>(db)
            .unwrap();
        assert!(after.len() < before.len());
        assert_eq!(
            decode_game_to_movetext(&after, Fen::default()).unwrap(),
            "1. e4 e5 {Solid} 2. Nf3! (2. Nc3) 2... Nc6"
        );
        // The rewrite marked the game's pattern value stale; the strip stores it again.
        let dirty: i64 = diesel::select(diesel::dsl::sql::<diesel::sql_types::BigInt>(
            "(SELECT COUNT(*) FROM PatternDirty)",
        ))
        .get_result(db)
        .unwrap();
        assert_eq!(dirty, 0);
        assert!(games::table
            .select(games::patterns)
            .first::<Option<i64>>(db)
            .unwrap()
            .is_some());
        assert_eq!(
            strip_catalog_commands(db).unwrap(),
            0,
            "a second pass changes nothing"
        );
    }

    #[test]
    fn strip_moves_commands_keeps_a_comment_longer_than_one_chunk_and_refuses_a_cut_stream() {
        let long = "x".repeat(usize::from(u16::MAX) + 10);
        let mut moves = vec![12];
        encode_comment(&format!("{long} [%clk 0:01]"), &mut moves);
        moves.push(28);
        let mut expected = vec![12];
        encode_comment(&long, &mut expected);
        expected.push(28);
        assert_eq!(strip_moves_commands(&moves).unwrap(), expected);
        assert!(strip_moves_commands(&[12, COMMENT_MARKER, 10]).is_err());
    }

    #[test]
    fn keep_catalog_events_refuses_an_empty_selection() {
        let db = &mut setup_test_db();
        assert!(matches!(
            keep_catalog_events(db, &[]),
            Err(Error::InvalidInput(_))
        ));
    }
}
