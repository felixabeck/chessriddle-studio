//! Converts Lichess's puzzle export into the puzzle database Studio's catalog offers.
//!
//! Not a test of behaviour: `puzzle_catalog_conversion` is an ignored entry point for the yearly
//! refresh described in `docs/catalog-databases.md`. It runs only when asked for by name:
//!
//! ```text
//! PUZZLE_CSV_ZST=/abs/lichess_db_puzzle.csv.zst PUZZLE_DB=/abs/out.db3 \
//! cargo test --bins puzzle_catalog_conversion -- --ignored --nocapture
//! ```
//!
//! The schema is the one the catalog's earlier file had, which `puzzle.rs` reads.

use super::*;
use crate::db::catalog_conversion::required_path;

const LICHESS_PUZZLE_COLUMNS: [&str; 11] = [
    "PuzzleId",
    "FEN",
    "Moves",
    "Rating",
    "RatingDeviation",
    "Popularity",
    "NbPlays",
    "Themes",
    "GameUrl",
    "OpeningTags",
    "DailyDate",
];
const FEN: usize = 1;
const MOVES: usize = 2;
const RATING: usize = 3;
const RATING_DEVIATION: usize = 4;
const POPULARITY: usize = 5;
const NB_PLAYS: usize = 6;
const THEMES: usize = 7;

const PUZZLE_SCHEMA: &str = "
    CREATE TABLE puzzles (
        id INTEGER PRIMARY KEY,
        fen TEXT,
        moves TEXT,
        rating INTEGER,
        rating_deviation INTEGER,
        popularity INTEGER,
        nb_plays INTEGER);
    CREATE TABLE themes (
        id INTEGER PRIMARY KEY,
        name TEXT UNIQUE);
    CREATE TABLE puzzle_themes (
        puzzle_id INTEGER,
        theme_id INTEGER,
        PRIMARY KEY (theme_id, puzzle_id),
        FOREIGN KEY(puzzle_id) REFERENCES puzzles(id),
        FOREIGN KEY(theme_id) REFERENCES themes(id)) WITHOUT ROWID;";

const PUZZLE_INDEXES: &str = "
    CREATE INDEX idx_puzzles_rating ON puzzles(rating);
    CREATE INDEX idx_puzzle_themes_puzzle_id ON puzzle_themes(puzzle_id);";

#[derive(Debug, PartialEq, Eq)]
struct ConvertedPuzzles {
    puzzles: i64,
    themes: i64,
}

/// Writes every puzzle of a Lichess puzzle CSV into an empty database: puzzles in file order with
/// sequential ids, FEN and moves verbatim, themes numbered in first-seen order.
fn write_lichess_puzzles(
    csv: impl std::io::Read,
    connection: &mut rusqlite::Connection,
) -> Result<ConvertedPuzzles, String> {
    let mut reader = csv::Reader::from_reader(csv);
    let header = reader.headers().map_err(|error| error.to_string())?;
    if header.iter().collect::<Vec<_>>() != LICHESS_PUZZLE_COLUMNS {
        return Err(format!("unexpected puzzle columns: {header:?}"));
    }
    let transaction = connection
        .transaction()
        .map_err(|error| error.to_string())?;
    transaction
        .execute_batch(PUZZLE_SCHEMA)
        .map_err(|error| error.to_string())?;
    let mut theme_ids = std::collections::HashMap::<String, i64>::new();
    let mut puzzles = 0_i64;
    {
        let mut insert_puzzle = transaction
            .prepare("INSERT INTO puzzles VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)")
            .map_err(|error| error.to_string())?;
        let mut insert_theme = transaction
            .prepare("INSERT INTO themes VALUES (?1, ?2)")
            .map_err(|error| error.to_string())?;
        let mut link_theme = transaction
            .prepare("INSERT INTO puzzle_themes VALUES (?1, ?2)")
            .map_err(|error| error.to_string())?;
        for (row, record) in reader.records().enumerate() {
            let record = record.map_err(|error| error.to_string())?;
            let line = row + 2;
            let number = |column: usize| -> Result<i64, String> {
                record[column].parse::<i64>().map_err(|_| {
                    format!(
                        "line {line}: {} is not a number: {:?}",
                        LICHESS_PUZZLE_COLUMNS[column], &record[column]
                    )
                })
            };
            puzzles += 1;
            insert_puzzle
                .execute(rusqlite::params![
                    puzzles,
                    &record[FEN],
                    &record[MOVES],
                    number(RATING)?,
                    number(RATING_DEVIATION)?,
                    number(POPULARITY)?,
                    number(NB_PLAYS)?,
                ])
                .map_err(|error| format!("line {line}: {error}"))?;
            for theme in record[THEMES].split_whitespace() {
                let theme_id = match theme_ids.get(theme) {
                    Some(id) => *id,
                    None => {
                        let id = theme_ids.len() as i64 + 1;
                        insert_theme
                            .execute(rusqlite::params![id, theme])
                            .map_err(|error| error.to_string())?;
                        theme_ids.insert(theme.to_owned(), id);
                        id
                    }
                };
                link_theme
                    .execute(rusqlite::params![puzzles, theme_id])
                    .map_err(|error| format!("line {line}: {error}"))?;
            }
        }
    }
    transaction
        .execute_batch(PUZZLE_INDEXES)
        .map_err(|error| error.to_string())?;
    transaction.commit().map_err(|error| error.to_string())?;
    Ok(ConvertedPuzzles {
        puzzles,
        themes: theme_ids.len() as i64,
    })
}

#[test]
#[ignore = "catalog refresh tool; run by name, see docs/catalog-databases.md"]
fn puzzle_catalog_conversion() {
    let source = required_path("PUZZLE_CSV_ZST");
    let database = required_path("PUZZLE_DB");
    assert!(
        !database.exists(),
        "PUZZLE_DB already exists; pick a new path"
    );
    let start = std::time::Instant::now();
    let csv = zstd::stream::read::Decoder::new(std::fs::File::open(&source).expect("open source"))
        .expect("PUZZLE_CSV_ZST is a zstd stream");
    let mut connection = rusqlite::Connection::open(&database).expect("create PUZZLE_DB");
    connection
        .execute_batch("PRAGMA journal_mode=DELETE; PRAGMA synchronous=OFF;")
        .expect("configure the new database");
    let converted = write_lichess_puzzles(csv, &mut connection).expect("conversion");
    connection.execute_batch("VACUUM").expect("vacuum");
    let integrity: Vec<String> = connection
        .prepare("PRAGMA integrity_check")
        .and_then(|mut statement| {
            statement
                .query_map([], |row| row.get(0))?
                .collect::<Result<_, _>>()
        })
        .expect("integrity check");
    assert_eq!(integrity, vec!["ok".to_owned()]);
    drop(connection);
    eprintln!(
        "converted {converted:?} into {} ({} bytes) in {:?}",
        database.display(),
        std::fs::metadata(&database).unwrap().len(),
        start.elapsed()
    );
}

mod tests {
    use super::*;

    const SAMPLE: &str = "PuzzleId,FEN,Moves,Rating,RatingDeviation,Popularity,NbPlays,Themes,GameUrl,OpeningTags,DailyDate
00008,r6k/pp2r2p/4Rp1Q/3p4/8/1N1P2R1/PqP2bPP/7K b - - 0 24,f2g3 e6e7 b2b1 b3c1 b1c1 h6c1,1866,76,95,10675,crushing hangingPiece long middlegame,https://lichess.org/game/787zsVup/black#48,,
0000D,5rk1/1p3ppp/pq3b2/8/8/1P1Q1N2/P4PPP/3R2K1 w - - 2 27,d3d6 f8d8 d6d8 f6d8,1460,75,96,37953,advantage endgame short,https://lichess.org/game/F8M8OS71#53,,
0009B,r2qr1k1/b1p2ppp/pp4n1/P1P1p3/4P1n1/B2P2Pb/3NBP1P/RN1QR1K1 b - - 1 16,b6c5 e2g4 h3g4 d1g4,1112,74,87,569,advantage middlegame short,https://lichess.org/game/4MWQCxQ6/black#32,Kings_Pawn_Game,2026-11-30
";

    fn convert(csv: &str) -> (tempfile::TempDir, PathBuf, Result<ConvertedPuzzles, String>) {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("puzzles.db3");
        let mut connection = rusqlite::Connection::open(&path).unwrap();
        let result = write_lichess_puzzles(csv.as_bytes(), &mut connection);
        drop(connection);
        (directory, path, result)
    }

    fn opened(path: &Path) -> (crate::infra::inode_ownership::OwnedFile, (u64, u64)) {
        let file =
            crate::infra::inode_ownership::OwnedFile::from(std::fs::File::open(path).unwrap());
        let object = crate::infra::path_authority::opened_file_identity(&file).unwrap();
        (file, object)
    }

    #[test]
    fn converted_puzzles_read_through_studios_puzzle_queries() {
        let (_directory, path, result) = convert(SAMPLE);
        assert_eq!(
            result.unwrap(),
            ConvertedPuzzles {
                puzzles: 3,
                themes: 7
            }
        );
        let connection = rusqlite::Connection::open(&path).unwrap();
        let indexes: Vec<String> = connection
            .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL ORDER BY name")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(
            indexes,
            vec!["idx_puzzle_themes_puzzle_id", "idx_puzzles_rating"]
        );
        drop(connection);
        let repository = DatabaseRepository::default();
        let token = CancellationToken::new();

        let (file, object) = opened(&path);
        let mut all = load_puzzles(&repository, file, object, 0, u16::MAX, None, &token).unwrap();
        all.sort_by_key(|puzzle| puzzle.id);
        assert_eq!(all.len(), 3);
        assert_eq!(all[0].id, 1);
        assert_eq!(
            all[0].fen,
            "r6k/pp2r2p/4Rp1Q/3p4/8/1N1P2R1/PqP2bPP/7K b - - 0 24"
        );
        assert_eq!(all[0].moves, "f2g3 e6e7 b2b1 b3c1 b1c1 h6c1");
        assert_eq!(
            (
                all[0].rating,
                all[0].rating_deviation,
                all[0].popularity,
                all[0].nb_plays
            ),
            (1866, 76, 95, 10675)
        );
        assert_eq!(all[2].fen.split(' ').nth(1), Some("b"));

        let (file, object) = opened(&path);
        let middlegame = load_puzzles(
            &repository,
            file,
            object,
            1000,
            1900,
            Some("middlegame"),
            &token,
        )
        .unwrap();
        let mut ids: Vec<i32> = middlegame.iter().map(|puzzle| puzzle.id).collect();
        ids.sort();
        assert_eq!(ids, vec![1, 3]);

        let (file, object) = opened(&path);
        assert_eq!(
            load_puzzle_themes(&repository, file, object, &token).unwrap(),
            vec![
                "advantage",
                "crushing",
                "endgame",
                "hangingPiece",
                "long",
                "middlegame",
                "short"
            ]
        );
        let (file, object) = opened(&path);
        assert_eq!(
            load_themes_for_puzzle(&repository, file, object, 2, &token).unwrap(),
            vec!["advantage", "endgame", "short"]
        );
    }

    #[test]
    fn conversion_refuses_another_header_and_a_malformed_number() {
        let (_directory, _path, result) = convert("PuzzleId,FEN,Moves\n1,x,y\n");
        assert!(result.unwrap_err().starts_with("unexpected puzzle columns"));

        let broken = SAMPLE.replacen(",1460,", ",14x0,", 1);
        let (_directory, path, result) = convert(&broken);
        assert_eq!(
            result.unwrap_err(),
            "line 3: Rating is not a number: \"14x0\""
        );
        // Nothing of a refused conversion is committed.
        let connection = rusqlite::Connection::open(&path).unwrap();
        let tables: i64 = connection
            .query_row("SELECT COUNT(*) FROM sqlite_master", [], |row| row.get(0))
            .unwrap();
        assert_eq!(tables, 0);
    }
}
