//! SCID import tests. The fixtures in `fixtures/` were written by Scid 5's own codec from
//! `fixtures/games.pgn` (`games.si4/.sg4/.sn4` and `games.si5/.sg5/.sn5`); `windows1252.*` is the
//! SCID 5 set with its name file rewritten to Windows-1252, as Scid before 4.7 and Scid vs. PC
//! store it. The four games are:
//! 1. "Hübner, Robert" – "Müller, Jörg", Köln: comments, `$1`, a nested variation, an arrow, a
//!    comment holding `{`, and a variation that starts with a null move;
//! 2. a study from a set-up position with White to move (underpromotion, castling);
//! 3. a draw whose event holds quotes and a backslash;
//! 4. a set-up position with Black to move, queenside castling and a variation.

use std::io::Read as _;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use tokio_util::sync::CancellationToken;

use super::import_tests::Case;
use super::pgn_stream::{PgnStream, ReadReport};
use super::scid_reader::{render_parts, ScidGames};
use super::staging::DatabaseSet;
use crate::error::{DatabaseImportFailure, Error};

const FIXTURES: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/src/native_databases/fixtures");

fn fixture(name: &str) -> Vec<u8> {
    std::fs::read(Path::new(FIXTURES).join(name)).expect("fixture")
}

fn set_of(version: u8) -> DatabaseSet {
    if version == 4 {
        DatabaseSet::Scid4
    } else {
        DatabaseSet::Scid5
    }
}

/// Copies fixture set `stem` (`games` or `windows1252`) of `version` into `folder` as `name`,
/// passing each file's bytes through `change` first. Returns the index file's path.
fn copy_set(
    folder: &Path,
    stem: &str,
    version: u8,
    name: &str,
    mut change: impl FnMut(&str, &mut Vec<u8>),
) -> PathBuf {
    for kind in ["i", "g", "n"] {
        let extension = format!("s{kind}{version}");
        let mut bytes = fixture(&format!("{stem}.{extension}"));
        change(&extension, &mut bytes);
        std::fs::write(folder.join(format!("{name}.{extension}")), bytes).expect("write set");
    }
    folder.join(format!("{name}.si{version}"))
}

/// Reads a set in place the way an import does: through the SCID reader and the shared stream.
fn read_in_place(index: &Path, version: u8) -> Result<String, Error> {
    let game_file = index.with_extension(format!("sg{version}"));
    let game_file_len = std::fs::read(&game_file).expect("game file").len() as u64;
    let games =
        ScidGames::open_in_place(&index.with_extension(""), set_of(version), game_file_len)?;
    let report = Arc::new(ReadReport::default());
    let mut stream = PgnStream::new(games, Arc::clone(&report), CancellationToken::new());
    let mut text = String::new();
    match stream.read_to_string(&mut text) {
        Ok(_) => Ok(text),
        Err(error) => Err(report
            .take_failure()
            .unwrap_or_else(|| panic!("a stream error leaves its typed failure: {error}"))),
    }
}

fn site_names(case: &Case) -> Vec<String> {
    let connection = case.connection();
    let mut statement = connection
        .prepare("SELECT s.Name FROM Games g JOIN Sites s ON s.ID = g.SiteID ORDER BY g.ID")
        .expect("prepare sites");
    statement
        .query_map([], |row| row.get::<_, String>(0))
        .expect("query sites")
        .map(|row| row.expect("site"))
        .collect()
}

#[test]
fn both_scid_versions_import_every_game_with_its_names_moves_and_annotations() {
    for version in [4u8, 5] {
        let case = Case::new();
        let index = copy_set(&case.sources, "games", version, "Bundesliga", |_, _| {});
        let summary = case.import(case.grant(&index), None).expect("import");
        assert_eq!(case.game_count(), 4, "SCID {version}");
        assert_eq!(summary.skipped_games, 0, "nothing was left out");
        let games = case.games();
        let (white, black, event, _, movetext) = &games[0];
        assert_eq!(white, "Hübner, Robert", "SCID {version}");
        assert_eq!(black, "Müller, Jörg");
        assert_eq!(event, "Bundesliga");
        for expected in [
            "{Opening note} 1. e4 {Königsbauer} e5",
            "3. Bb5! (3. Bc4 Bc5 (3... Nf6) 4. c3) 3... Nf6",
            "Kxd8 {[%cal Ge1d1] Berlin (open brace}",
        ] {
            assert!(
                movetext.contains(expected),
                "SCID {version}: {expected:?} missing from {movetext}"
            );
        }
        // The variation `(9. -- Ke8)` starts with a null move, which ends a playable line in the
        // importer, as it does when the same game is imported as PGN: the mainline goes on.
        assert!(movetext.ends_with("9. Nc3 Ke8"), "{movetext}");
        assert!(
            games[1].4.contains("1. a8=N Kd7 2. O-O Kc6"),
            "{}",
            games[1].4
        );
        assert_eq!(
            games[2].2, "Club \\\"Open\\\" C:\\\\Cup",
            "an event keeps its PGN spelling, as when the same PGN is imported (`db::Importer`)"
        );
        assert!(
            games[3].4.contains(
                "40... O-O-O {long castle} 41. Ke2 Rd2+ 42. Ke3 (42. Ke1 Rd1+) 42... Kb7"
            ),
            "a set-up position with Black to move: {}",
            games[3].4
        );
        assert_eq!(site_names(&case)[0], "Köln");
        assert!(
            case.staging_folders().is_empty(),
            "the staging folder is removed"
        );
    }
}

#[test]
fn windows_1252_names_are_read_as_windows_1252() {
    let case = Case::new();
    let index = copy_set(&case.sources, "windows1252", 5, "Legacy", |_, _| {});
    case.import(case.grant(&index), None).expect("import");
    let games = case.games();
    assert_eq!(games[0].0, "Hübner, Robert");
    assert_eq!(games[0].1, "Müller, Jörg");
    assert_eq!(site_names(&case)[0], "Köln");
}

#[test]
fn a_missing_game_file_is_reported_as_missing() {
    let case = Case::new();
    let index = copy_set(&case.sources, "games", 4, "Partial", |_, _| {});
    std::fs::remove_file(index.with_extension("sg4")).expect("remove game file");
    let result = case.import(case.grant(&index), None);
    assert!(
        matches!(
            result,
            Err(Error::DatabaseImport(DatabaseImportFailure::MissingFile))
        ),
        "{result:?}"
    );
    assert!(case.staging_folders().is_empty());
}

#[test]
fn an_upper_case_set_imports() {
    let case = Case::new();
    let index = copy_set(&case.sources, "games", 4, "GAMES", |_, _| {});
    for extension in ["si4", "sg4", "sn4"] {
        let upper = case
            .sources
            .join(format!("GAMES.{}", extension.to_ascii_uppercase()));
        std::fs::rename(index.with_extension(extension), &upper).expect("rename");
    }
    case.import(case.grant(&case.sources.join("GAMES.SI4")), None)
        .expect("import");
    assert_eq!(case.game_count(), 4);
}

/// The SCID 4 index entry of game `game` (from 0): 182 header bytes, then 47 bytes per game.
fn entry_v4(index: &mut [u8], game: usize) -> &mut [u8] {
    let start = 182 + game * 47;
    &mut index[start..start + 47]
}

#[test]
fn deleted_games_are_left_out_without_being_reported_as_unreadable() {
    for (name, deleted) in [("One", vec![2]), ("All", vec![0, 1, 2, 3])] {
        let case = Case::new();
        let index = copy_set(&case.sources, "games", 4, name, |extension, bytes| {
            if extension == "si4" {
                for game in &deleted {
                    // Flags are bytes 7..9 of the entry, big-endian; 0x08 marks a deleted game.
                    entry_v4(bytes, *game)[8] |= 0x08;
                }
            }
        });
        let summary = case.import(case.grant(&index), None).expect("import");
        assert_eq!(summary.skipped_games, 0, "{name}");
        let games = case.games();
        assert_eq!(games.len(), 4 - deleted.len(), "{name}");
        assert!(games.iter().all(|game| !game.2.contains("Club")), "{name}");
    }
}

#[test]
fn a_game_pointing_outside_the_game_file_is_skipped_and_the_rest_imports() {
    let folder = tempfile::tempdir().expect("folder");
    let index = copy_set(folder.path(), "games", 4, "Damaged", |extension, bytes| {
        if extension == "si4" {
            // Offset: bytes 0..4 of the entry, big-endian.
            entry_v4(bytes, 2)[0..4].copy_from_slice(&0x00ff_0000u32.to_be_bytes());
        }
    });
    let text = read_in_place(&index, 4).expect("read");
    assert_eq!(text.matches("[Event ").count(), 3, "{text}");
    assert!(
        text.contains("Black to move"),
        "the game after it is read: {text}"
    );
}

/// Points game 3 of a SCID 4 copy at a new record: d4, then `depth` variations nested inside each
/// other, each starting with d4 again and each closed, then the end of the game. Game 3 of the
/// fixture is `00 00 bf bf 0f`: no extra tags, no set-up, d4, d5, end of game.
fn nest_game_3(index: &Path, depth: usize) {
    let game_file = index.with_extension("sg4");
    let mut games = std::fs::read(&game_file).expect("game file");
    let offset = games.len() as u32;
    games.extend_from_slice(&[0x00, 0x00, 0xbf]);
    for _ in 0..depth {
        games.extend_from_slice(&[0x0d, 0xbf]);
    }
    games.extend(std::iter::repeat_n(0x0e, depth));
    games.push(0x0f);
    let length = games.len() as u32 - offset;
    std::fs::write(&game_file, &games).expect("write game file");
    let mut index_bytes = std::fs::read(index).expect("index");
    let entry = entry_v4(&mut index_bytes, 2);
    entry[0..4].copy_from_slice(&offset.to_be_bytes());
    entry[4..6].copy_from_slice(&(length as u16).to_be_bytes());
    std::fs::write(index, index_bytes).expect("write index");
}

#[test]
fn the_import_reports_a_damaged_game_it_left_out() {
    let case = Case::new();
    let index = copy_set(&case.sources, "games", 4, "Damaged", |extension, bytes| {
        if extension == "si4" {
            entry_v4(bytes, 2)[0..4].copy_from_slice(&0x00ff_0000u32.to_be_bytes());
        }
    });
    let summary = case.import(case.grant(&index), None).expect("import");
    assert_eq!(case.game_count(), 3);
    assert_eq!(summary.skipped_games, 1);
}

#[test]
fn variations_nest_to_the_limit_and_a_deeper_game_alone_is_skipped() {
    let folder = tempfile::tempdir().expect("folder");
    let at_limit = copy_set(folder.path(), "games", 4, "Limit", |_, _| {});
    nest_game_3(&at_limit, 256);
    let text = read_in_place(&at_limit, 4).expect("read");
    assert_eq!(text.matches("[Event ").count(), 4, "{text}");
    let game_3 = text
        .split("[Event ")
        .find(|game| game.starts_with("\"Club"))
        .expect("game 3 is read");
    assert_eq!(game_3.matches('(').count(), 256, "{game_3}");

    let past = copy_set(folder.path(), "games", 4, "Past", |_, _| {});
    nest_game_3(&past, 257);
    let text = read_in_place(&past, 4).expect("read");
    assert_eq!(text.matches("[Event ").count(), 3, "{text}");
    assert!(!text.contains("Club"), "{text}");
}

#[test]
fn a_name_used_exactly_256_times_keeps_every_name_in_place() {
    // Scid writes a frequency of 256 in two bytes (`codec_scid4.cpp`); read in one, every name
    // after it would be misread or the name file would not open.
    let folder = tempfile::tempdir().expect("folder");
    let index = copy_set(folder.path(), "frequency256", 4, "Open", |_, _| {});
    let text = read_in_place(&index, 4).expect("read");
    assert_eq!(text.matches("[Event \"Open\"]").count(), 256, "{text}");
    assert_eq!(text.matches("[Site \"Bern\"]").count(), 256);
    assert_eq!(text.matches("[White \"Weiß\"]").count(), 256);
    assert_eq!(text.matches("[Black \"Schwarz\"]").count(), 256);
    assert!(text.contains("[Round \"256\"]"), "{text}");
}

#[test]
fn an_index_of_partial_entries_is_unreadable() {
    let folder = tempfile::tempdir().expect("folder");
    let index = copy_set(folder.path(), "games", 5, "Cut", |extension, bytes| {
        if extension == "si5" {
            bytes.pop();
        }
    });
    let result = read_in_place(&index, 5);
    assert!(
        matches!(
            result,
            Err(Error::DatabaseImport(DatabaseImportFailure::Unreadable))
        ),
        "{result:?}"
    );
}

#[test]
fn windows_1252_punctuation_and_letters_from_0x80_to_0x9f_are_read() {
    // 0x8A is Š in Windows-1252 and an unassigned control character in Latin-1.
    let folder = tempfile::tempdir().expect("folder");
    let index = copy_set(
        folder.path(),
        "windows1252",
        5,
        "Legacy",
        |extension, bytes| {
            if extension == "sn5" {
                let at = bytes
                    .windows(6)
                    .position(|window| window == b"H\xfcbner")
                    .expect("name in the fixture");
                bytes[at + 1] = 0x8a;
            }
        },
    );
    let text = read_in_place(&index, 5).expect("read");
    assert!(text.contains("[White \"HŠbner, Robert\"]"), "{text}");
}

#[test]
fn only_the_operating_system_refusing_a_read_ends_the_import() {
    use super::scid_reader::is_system_failure;
    for kind in [
        std::io::ErrorKind::PermissionDenied,
        std::io::ErrorKind::Other,
        std::io::ErrorKind::StorageFull,
    ] {
        assert!(is_system_failure(&std::io::Error::from(kind)), "{kind:?}");
    }
    for kind in [
        std::io::ErrorKind::UnexpectedEof,
        std::io::ErrorKind::InvalidData,
    ] {
        assert!(!is_system_failure(&std::io::Error::from(kind)), "{kind:?}");
    }
}

#[test]
fn a_cancelled_import_stops_before_the_next_record() {
    let folder = tempfile::tempdir().expect("folder");
    let index = copy_set(folder.path(), "games", 4, "Cancel", |_, _| {});
    let game_file_len = fixture("games.sg4").len() as u64;
    let games =
        ScidGames::open_in_place(&index.with_extension(""), DatabaseSet::Scid4, game_file_len)
            .expect("open");
    let report = Arc::new(ReadReport::default());
    let cancellation = CancellationToken::new();
    cancellation.cancel();
    let mut stream = PgnStream::new(games, Arc::clone(&report), cancellation);
    let mut text = String::new();
    assert!(stream.read_to_string(&mut text).is_err());
    assert!(text.is_empty());
    assert!(matches!(report.take_failure(), Some(Error::Cancellation)));
}

#[test]
fn an_oversized_name_length_is_unreadable_not_an_allocation() {
    let folder = tempfile::tempdir().expect("folder");
    let index = copy_set(folder.path(), "games", 5, "Huge", |extension, bytes| {
        if extension == "sn5" {
            // A varint length of about 2^40 bytes as the first record.
            let mut huge = vec![0xff, 0xff, 0xff, 0xff, 0xff, 0x01];
            huge.extend_from_slice(bytes);
            *bytes = huge;
        }
    });
    let result = read_in_place(&index, 5);
    assert!(
        matches!(
            result,
            Err(Error::DatabaseImport(DatabaseImportFailure::Unreadable))
        ),
        "{result:?}"
    );
}

#[test]
fn an_empty_database_imports_nothing_without_an_error() {
    let folder = tempfile::tempdir().expect("folder");
    let index = copy_set(folder.path(), "games", 4, "Empty", |extension, bytes| {
        match extension {
            // Header only: game count 0 (bytes 14..17).
            "si4" => {
                bytes.truncate(182);
                bytes[14..17].fill(0);
            }
            // Header only: every name count and frequency 0.
            "sn4" => {
                bytes.truncate(36);
                bytes[12..36].fill(0);
            }
            _ => bytes.clear(),
        }
    });
    assert_eq!(read_in_place(&index, 4).expect("read"), "");
}

/// Every single-byte change of every file of both fixture sets reads to the end or fails with a
/// typed error; the reader never unwinds into the import.
#[test]
fn damaged_bytes_never_unwind_out_of_the_reader() {
    let folder = tempfile::tempdir().expect("folder");
    for version in [4u8, 5] {
        for kind in ["i", "g", "n"] {
            let target = format!("s{kind}{version}");
            let length = fixture(&format!("games.{target}")).len();
            for position in 0..length {
                for replace in [|_: u8| 0x00, |_: u8| 0xff, |byte: u8| byte ^ 0x5a] {
                    let index = copy_set(
                        folder.path(),
                        "games",
                        version,
                        "Fuzz",
                        |extension, bytes| {
                            if extension == target {
                                bytes[position] = replace(bytes[position]);
                            }
                        },
                    );
                    let outcome = std::panic::catch_unwind(|| read_in_place(&index, version));
                    match outcome {
                        Ok(Ok(_)) => {}
                        Ok(Err(Error::DatabaseImport(_) | Error::Io(_))) => {}
                        Ok(Err(other)) => {
                            panic!("{target} byte {position}: unexpected error {other:?}")
                        }
                        Err(_) => panic!("{target} byte {position}: the reader unwound"),
                    }
                }
            }
        }
    }
}

/// Opens fixture game `game` (from 0) of the SCID 5 set and renders it with `tags`.
fn render_with(game: usize, tags: &[(&str, &str)]) -> Result<String, String> {
    let database =
        scid_parse::ScidDatabase::new_v5(Path::new(FIXTURES).join("games")).expect("fixture");
    let game = database.get_game(game).expect("read").expect("game");
    render_parts(tags, game.starting_position(), game.mainline())
}

#[test]
fn rendering_writes_the_roster_first_and_escapes_tag_values() {
    let text = render_with(
        2,
        &[
            ("White", "C"),
            ("Annotator", "Back\\slash \"quoted\""),
            ("Event", "Club"),
            ("Result", "1/2-1/2"),
        ],
    )
    .expect("render");
    assert_eq!(
        text,
        "[Event \"Club\"]\n[Site \"?\"]\n[Date \"????.??.??\"]\n[Round \"?\"]\n[White \"C\"]\n\
         [Black \"?\"]\n[Result \"1/2-1/2\"]\n[Annotator \"Back\\\\slash \\\"quoted\\\"\"]\n\n\
         1. d4 d5 1/2-1/2\n\n"
    );
}

#[test]
fn a_result_outside_the_four_outcomes_becomes_unfinished() {
    for result in ["{unclosed", "2-0", ""] {
        let text = render_with(2, &[("Result", result)]).expect("render");
        assert!(text.contains("[Result \"*\"]"), "{text}");
        assert!(text.ends_with("1. d4 d5 *\n\n"), "{text}");
    }
}

#[test]
fn an_illegal_move_refuses_the_game() {
    // Game 3 is 1. d4 d5; from a start where a knight stands on d3, d4 is not legal.
    let database =
        scid_parse::ScidDatabase::new_v5(Path::new(FIXTURES).join("games")).expect("fixture");
    let game = database.get_game(2).expect("read").expect("game");
    let blocked: shakmaty::Chess = "rnbqkbnr/pppppppp/8/8/8/3N4/PPPPPPPP/R1BQKBNR w KQkq - 0 1"
        .parse::<shakmaty::fen::Fen>()
        .expect("fen")
        .into_position(shakmaty::CastlingMode::Standard)
        .expect("position");
    let result = render_parts(&[], Some(&blocked), game.mainline());
    assert!(result.is_err(), "{result:?}");
}

#[test]
fn a_tag_longer_than_the_parser_takes_refuses_the_game() {
    let long = "x".repeat(64 * 1024 + 1);
    assert!(render_with(2, &[("Event", &long)]).is_err());
    assert!(render_with(2, &[("Event", &long[1..])]).is_ok());
}

#[test]
fn a_line_break_or_a_bad_name_in_a_tag_refuses_the_game() {
    assert!(render_with(2, &[("Event", "Open\n2024")]).is_err());
    assert!(render_with(2, &[("Ev ent", "Open")]).is_err());
}

#[test]
fn a_set_up_position_is_written_as_set_up_and_fen() {
    let text = render_with(1, &[("SetUp", "1"), ("FEN", "ignored")]).expect("render");
    assert!(
        text.contains("[SetUp \"1\"]\n[FEN \"4k3/P7/8/8/8/8/8/4K2R w K - 0 1\"]\n"),
        "{text}"
    );
    assert!(!text.contains("ignored"), "{text}");
}

#[test]
fn long_movetext_wraps_between_whole_tokens() {
    let text = render_with(0, &[]).expect("render");
    let movetext = text.split("\n\n").nth(1).expect("movetext");
    for line in movetext.lines() {
        assert!(line.chars().count() <= 79, "{line:?}");
        assert!(!line.starts_with(' ') && !line.ends_with(' '), "{line:?}");
    }
    assert!(movetext.contains("Bb5 $1 (3. Bc4"), "{movetext}");
}

/// The real-data proof of the plan: `SCID_REAL_DATABASES` names SCID index files (`.si4`, `.si5`)
/// separated by the platform's path separator, all made from the PGN file `SCID_REAL_PGN`. Each is
/// imported next to that PGN, and the first 200 games are compared in players and moves.
#[test]
#[ignore = "needs local SCID databases; run with --ignored scid_real_data"]
fn scid_real_data() {
    let (Some(paths), Some(pgn)) = (
        std::env::var_os("SCID_REAL_DATABASES"),
        std::env::var_os("SCID_REAL_PGN"),
    ) else {
        panic!("set SCID_REAL_DATABASES and SCID_REAL_PGN");
    };
    let from_pgn = Case::new();
    let state = tauri::Manager::state::<crate::AppState>(&from_pgn.app);
    let pgn_handle = crate::workspace_commands::issue_import_workspace_blocking(
        &state.pgn_path_authority,
        PathBuf::from(&pgn),
    )
    .expect("grant PGN")
    .handle;
    from_pgn.import(pgn_handle, None).expect("import PGN");
    let expected = from_pgn.games();
    println!("PGN: {} games", from_pgn.game_count());
    for path in std::env::split_paths(&paths) {
        let case = Case::new();
        let started = std::time::Instant::now();
        case.import(case.grant(&path), None).expect("import");
        let games = case.games();
        let same = games
            .iter()
            .zip(&expected)
            .filter(|(scid, pgn)| scid.0 == pgn.0 && scid.1 == pgn.1 && scid.4 == pgn.4)
            .count();
        // Counts and positions only: these are the user's files.
        let differing: Vec<usize> = games
            .iter()
            .zip(&expected)
            .enumerate()
            .filter(|(_, (scid, pgn))| scid.0 != pgn.0 || scid.1 != pgn.1 || scid.4 != pgn.4)
            .map(|(index, _)| index + 1)
            .take(10)
            .collect();
        println!(
            "{}: {} games in {:.1} s; {same} of the first {} equal to the PGN import, differing {differing:?}",
            path.display(),
            case.game_count(),
            started.elapsed().as_secs_f64(),
            games.len().min(expected.len()),
        );
        assert!(differing.is_empty(), "games differ from the PGN import");
        assert!(case.staging_folders().is_empty());
    }
}
