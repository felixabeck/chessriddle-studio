use std::io::Cursor;

use shakmaty::uci::UciMove;

use super::{
    fixture::{
        after, book, bounds_file, index_file, play, position, sample, BookFiles, Entry, LOWER,
        UPPER,
    },
    *,
};

type MemoryBook = CtgBook<Cursor<Vec<u8>>>;
/// Changes a good book's files into bad ones.
type Damage = Box<dyn Fn(&mut BookFiles)>;

fn open(files: BookFiles) -> Result<MemoryBook, Error> {
    CtgBook::open(
        Cursor::new(files.ctg),
        Cursor::new(files.cto),
        files.ctb.as_slice(),
    )
}

fn failure<T>(result: Result<T, Error>) -> Option<OpeningBookFailure> {
    match result {
        Err(Error::OpeningBook(failure)) => Some(failure),
        Err(error) => panic!("expected a typed book failure, got {error}"),
        Ok(_) => None,
    }
}

fn uci(entry: &BookMove) -> String {
    UciMove::from_standard(&entry.played).to_string()
}

fn results(white: u32, draw: u32, black: u32) -> Results {
    Results { white, draw, black }
}

/// Keys read from a ChessBase book (OM Corr 2025, 28 million positions), each found there under
/// this encoding.
#[test]
fn encodes_positions_as_a_real_book_stores_them() {
    for (line, key) in [
        ("", "56b60f7960f3a60f58b078e0c1e1a60f5960f3b60f7f"),
        // Black to move, stored as White.
        ("e2e4", "56b60f7960f3a60f58b078e0c721a60f5960f3b60f7f"),
        // One side has castled.
        (
            "e2e4 e7e5 g1f3 b8c6 f1b5 a7a6 b5a4 g8f6 e1g1",
            "56b32af760f3a690f58b078e03714d227eec1e1b60e3",
        ),
        // A rook move ends one castling right.
        (
            "e2e4 c7c5 g1f3 d7d6 d2d4 c5d4 f3d4 g8f6 b1c3 a7a6 h1g1",
            "56b30f7960ea04fd6264c8e0c721a690f560f7b60e07",
        ),
        // En passant is possible, with castling rights.
        (
            "e2e4 e7e6 e4e5 d7d5",
            "77b60f7960f3a60f58b1c8e01ba1a60f5960f3b60f703f",
        ),
        // Nobody can castle.
        (
            "e2e4 c7c5 g1f3 d7d6 d2d4 c5d4 f3d4 g8f6 b1c3 g7g6 c1e3 f8g7 f2f3 e8g8 d1d2 b8c6 e1c1",
            "16b60e60ea244fc313268eec7a96d23ab0530e60f700",
        ),
        // Mirrored, nobody can castle: Black to move with the king on d8, then White with c1.
        (
            "e2e4 e7e5 g1f3 b8c6 f1b5 g8f6 e1g1 f6e4 d2d4 e4d6 b5c6 d7c6 d4e5 d6f5 d1d8 e8d8 b1c3",
            "13b60e60f0d3249fb8e1000a6c4fd583ad83dc",
        ),
        (
            "e2e4 c7c5 g1f3 d7d6 d2d4 c5d4 f3d4 g8f6 b1c3 g7g6 c1e3 f8g7 f2f3 e8g8 d1d2 b8c6 e1c1 \
             d6d5",
            "16b60e61eb0d189fb94c75a24b91c1a44d560e60f700",
        ),
    ] {
        let hex: String = encode_position(&after(line))
            .unwrap()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        assert_eq!(hex, key, "{line}");
    }
}

#[test]
fn a_double_pawn_step_without_a_capturing_neighbour_stores_no_en_passant() {
    let key = encode_position(&after("e2e4")).unwrap();
    assert_eq!(key[0] & KEY_HAS_EN_PASSANT, 0);
}

#[test]
fn refuses_positions_the_format_cannot_hold() {
    // Chess960: the rook with the castling right stands on g1.
    let shuffled = "1rk3r1/pppppppp/8/8/8/8/PPPPPPPP/1RK3R1 w GBgb - 0 1"
        .parse::<shakmaty::fen::Fen>()
        .unwrap()
        .into_position::<Chess>(shakmaty::CastlingMode::Chess960)
        .unwrap();
    assert!(encode_position(&shuffled).is_none());
    assert!(open(sample()).unwrap().lookup(&shuffled).unwrap().is_none());

    // Chess960 with the remaining king and rooks on their usual squares.
    let usual = "r2k1r2/8/8/8/8/8/8/R3K2R w KQ - 0 1"
        .parse::<shakmaty::fen::Fen>()
        .unwrap()
        .into_position::<Chess>(shakmaty::CastlingMode::Chess960)
        .unwrap();
    assert!(encode_position(&usual).is_none());
}

#[test]
fn every_encoded_move_is_listed_once_in_order() {
    assert!(MOVES.windows(2).all(|pair| pair[0].0 < pair[1].0));
}

#[test]
fn reads_figures_marks_and_ratings_for_both_sides() {
    let mut book = open(sample()).unwrap();

    let start = book.lookup(&after("")).unwrap().unwrap();
    assert_eq!(start.results, results(60, 20, 30));
    let moves: Vec<_> = start
        .moves
        .iter()
        .map(|entry| {
            (
                uci(entry),
                entry.results,
                entry.average_rating,
                entry.annotation,
                entry.mark,
            )
        })
        .collect();
    assert_eq!(
        moves,
        [
            // The record after 1.e4 counts Black's wins first: 18 for Black, 40 for White.
            (
                "e2e4".to_owned(),
                results(40, 12, 18),
                Some(2405),
                Some(1),
                Some(BookMark::Main)
            ),
            ("d2d4".to_owned(), results(19, 8, 10), None, None, None),
            (
                "g2g4".to_owned(),
                results(1, 0, 2),
                None,
                Some(4),
                Some(BookMark::Avoid)
            ),
        ]
    );

    let reply = book.lookup(&after("e2e4")).unwrap().unwrap();
    assert_eq!(reply.results, results(40, 12, 18));
    assert_eq!(reply.moves.len(), 1);
    assert_eq!(uci(&reply.moves[0]), "e7e5");
    assert_eq!(reply.moves[0].results, results(21, 5, 9));
}

#[test]
fn reads_the_second_main_mark_and_the_annotations_outside_the_nag_range() {
    let marked = |recommendation| Entry {
        mover: 1,
        recommendation,
        ..Entry::default()
    };
    let mut book = open(book(&[
        (
            after(""),
            Entry {
                moves: vec![("e2e4", 0x08), ("d2d4", 0x16), ("c2c4", 0x7f)],
                mover: 3,
                ..Entry::default()
            },
        ),
        (after("e2e4"), marked(0xa4)),
        (after("d2d4"), marked(0x20)),
        (after("c2c4"), marked(0)),
    ]))
    .unwrap();
    let mut moves: Vec<_> = book
        .lookup(&after(""))
        .unwrap()
        .unwrap()
        .moves
        .iter()
        .map(|entry| (uci(entry), entry.annotation, entry.mark))
        .collect();
    moves.sort_by(|a, b| a.0.cmp(&b.0));
    assert_eq!(
        moves,
        [
            ("c2c4".to_owned(), None, None),
            ("d2d4".to_owned(), Some(22), None),
            ("e2e4".to_owned(), Some(7), Some(BookMark::Main)),
        ]
    );
}

#[test]
fn a_position_outside_the_book_has_no_answer() {
    let mut book = open(sample()).unwrap();
    assert!(book.lookup(&after("c2c4")).unwrap().is_none());
    // In the book, but without a move.
    assert!(book
        .lookup(&after("d2d4"))
        .unwrap()
        .unwrap()
        .moves
        .is_empty());
}

#[test]
fn finds_the_position_after_rook_moves_castling_promotion_and_en_passant() {
    let one = |mover| Entry {
        mover,
        ..Entry::default()
    };
    for (fen, played) in [
        // The rook's move ends White's king side right.
        ("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1", "h1g1"),
        ("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1", "e1g1"),
        ("r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1", "e8c8"),
        ("8/P6k/8/8/8/8/8/K7 w - - 0 1", "a7a8q"),
        ("8/7k/8/8/8/8/p7/7K b - - 0 1", "a2a1q"),
        (
            "rnbqkbnr/ppp1p1pp/8/3pPp2/8/8/PPPP1PPP/RNBQKBNR w KQkq f6 0 3",
            "e5f6",
        ),
        // Mirrored: the king of the side to move stands on the queen side.
        ("8/7k/8/8/8/8/5R2/1K6 w - - 0 1", "f2f7"),
        ("1k6/5r2/8/8/8/8/8/7K b - - 0 1", "f7a7"),
    ] {
        let start = position(fen);
        let entry = Entry {
            moves: vec![(played, 0)],
            ..one(1)
        };
        let mut book = open(book(&[
            (start.clone(), entry),
            (play(start.clone(), played), one(7)),
        ]))
        .unwrap();
        let found = book.lookup(&start).unwrap().unwrap();
        assert_eq!(found.moves.len(), 1, "{fen} {played}");
        assert_eq!(uci(&found.moves[0]), played);
        let expected = if start.turn() == Color::White {
            results(0, 0, 7)
        } else {
            results(7, 0, 0)
        };
        assert_eq!(found.moves[0].results, expected, "{fen} {played}");
    }
}

#[test]
fn leaves_out_moves_without_a_record_or_a_legal_meaning() {
    let mut files = book(&[(
        after(""),
        Entry {
            moves: vec![("e2e4", 0), ("d2d4", 0)],
            mover: 3,
            ..Entry::default()
        },
    )]);
    // Neither position after the moves is in the book.
    let found = open(BookFiles {
        ctg: files.ctg.clone(),
        cto: files.cto.clone(),
        ctb: files.ctb.clone(),
    })
    .unwrap()
    .lookup(&after(""))
    .unwrap()
    .unwrap();
    assert_eq!(found.results, results(3, 0, 0));
    assert!(found.moves.is_empty());

    // An unknown move byte and an illegal move (0x6b castles short).
    let key = encode_position(&after("")).unwrap();
    let moves_at = PAGE_BYTES + PAGE_HEADER_BYTES + key.len() + 1;
    files.ctg[moves_at] = 0xff;
    files.ctg[moves_at + 2] = 0x6b;
    let found = open(files).unwrap().lookup(&after("")).unwrap().unwrap();
    assert!(found.moves.is_empty());
}

#[test]
fn refuses_files_that_are_cut_off_or_contradict_the_layout() {
    use OpeningBookFailure::{IndexMismatch, Unreadable};
    let cases: Vec<(&str, OpeningBookFailure, Damage)> = vec![
        ("empty book", Unreadable, Box::new(|f| f.ctg.clear())),
        (
            "header page only",
            Unreadable,
            Box::new(|f| f.ctg.truncate(PAGE_BYTES)),
        ),
        (
            "short index header",
            Unreadable,
            Box::new(|f| f.cto.truncate(10)),
        ),
        (
            "index shorter than declared",
            Unreadable,
            Box::new(|f| f.cto.truncate(40)),
        ),
        ("short bounds", Unreadable, Box::new(|f| f.ctb.truncate(11))),
        (
            "reversed bounds",
            Unreadable,
            Box::new(|f| f.ctb = bounds_file(UPPER, LOWER)),
        ),
        (
            "bounds beyond the index",
            Unreadable,
            Box::new(|f| f.ctb = bounds_file(LOWER, u32::MAX)),
        ),
        (
            "the empty index ChessBase creates for a new book",
            IndexMismatch,
            Box::new(|f| {
                f.cto = index_file(1, &[0]);
                f.ctb = bounds_file(0, 0);
            }),
        ),
    ];
    for (name, expected, damage) in cases {
        let mut files = sample();
        damage(&mut files);
        assert_eq!(failure(open(files)), Some(expected), "{name}");
    }
}

#[test]
fn refuses_damaged_pages_and_index_entries_at_the_lookup() {
    let single = || {
        book(&[(
            after(""),
            Entry {
                mover: 1,
                ..Entry::default()
            },
        )])
    };
    let key_length = encode_position(&after("")).unwrap().len();
    let record_at = PAGE_BYTES + PAGE_HEADER_BYTES;
    let cases: Vec<(&str, Damage)> = vec![
        (
            "used bytes beyond the page",
            Box::new(|f| f.ctg[PAGE_BYTES + 2] = 0xff),
        ),
        (
            "more records than used bytes",
            Box::new(move |f| {
                f.ctg[PAGE_BYTES + 1] = 9;
                f.ctg[record_at + 1] ^= 1;
            }),
        ),
        ("empty key", Box::new(move |f| f.ctg[record_at] = 0)),
        (
            "moves past the page's records",
            Box::new(move |f| f.ctg[record_at + key_length] = 0xff),
        ),
        (
            "half a move",
            Box::new(move |f| f.ctg[record_at + key_length] = 0),
        ),
        (
            "a page the book does not have",
            Box::new(|f| {
                for entry in f.cto[INDEX_HEADER_BYTES as usize..].as_chunks_mut::<4>().0 {
                    if *entry != [0xff; 4] {
                        *entry = 500_i32.to_be_bytes();
                    }
                }
            }),
        ),
        (
            "a negative page",
            Box::new(|f| {
                for entry in f.cto[INDEX_HEADER_BYTES as usize..].as_chunks_mut::<4>().0 {
                    if *entry != [0xff; 4] {
                        *entry = (-2_i32).to_be_bytes();
                    }
                }
            }),
        ),
    ];
    for (name, damage) in cases {
        let mut files = single();
        damage(&mut files);
        let mut book = open(files).unwrap();
        assert_eq!(
            failure(book.lookup(&after(""))),
            Some(OpeningBookFailure::Unreadable),
            "{name}"
        );
    }
}

/// Every single changed byte gives an answer or a typed failure, never a panic.
#[test]
fn survives_any_changed_byte() {
    let files = sample();
    let used = files.ctg.len();
    for at in (PAGE_BYTES..used).filter(|at| at % PAGE_BYTES < 400) {
        for value in [0x00, 0x1f, 0x7f, 0xff] {
            let mut ctg = files.ctg.clone();
            ctg[at] = value;
            let mut book = open(BookFiles {
                ctg,
                cto: files.cto.clone(),
                ctb: files.ctb.clone(),
            })
            .unwrap();
            if let Err(error) = book.lookup(&after("")) {
                assert!(matches!(error, Error::OpeningBook(_)), "{error}");
            }
        }
    }
}

mod files {
    use super::*;
    use std::{ffi::OsString, fs, path::Path};

    fn source(path: &Path) -> FileSetSource {
        FileSetSource {
            file: fs::File::open(path).unwrap().into(),
            parent: crate::infra::path_authority::open_directory_for_identity_probe(
                path.parent().unwrap(),
            )
            .unwrap(),
            leaf: path.file_name().unwrap().to_owned(),
        }
    }

    #[test]
    fn opens_the_three_files_in_either_letter_case() {
        let dir = tempfile::tempdir().unwrap();
        let ctg = sample().write(dir.path(), "Book");
        let found = open_book(source(&ctg))
            .unwrap()
            .lookup(&after(""))
            .unwrap()
            .unwrap();
        assert_eq!(found.moves.len(), 3);

        let dir = tempfile::tempdir().unwrap();
        sample().write(dir.path(), "BOOK");
        for extension in ["ctg", "cto", "ctb"] {
            fs::rename(
                dir.path().join(format!("BOOK.{extension}")),
                dir.path()
                    .join(format!("BOOK.{}", extension.to_ascii_uppercase())),
            )
            .unwrap();
        }
        assert!(open_book(source(&dir.path().join("BOOK.CTG"))).is_ok());
    }

    #[test]
    fn names_a_missing_companion() {
        for extension in ["cto", "ctb"] {
            let dir = tempfile::tempdir().unwrap();
            let ctg = sample().write(dir.path(), "Book");
            fs::remove_file(dir.path().join(format!("Book.{extension}"))).unwrap();
            assert_eq!(
                failure(open_book(source(&ctg))),
                Some(OpeningBookFailure::MissingFile)
            );
        }
    }

    #[test]
    fn opens_nothing_beside_another_kind_of_book() {
        let dir = tempfile::tempdir().unwrap();
        let ctg = sample().write(dir.path(), "Book");
        let bin = dir.path().join("Book.bin");
        fs::rename(&ctg, &bin).unwrap();
        assert_eq!(
            failure(open_book(source(&bin))),
            Some(OpeningBookFailure::Unreadable)
        );
    }

    #[cfg(unix)]
    #[test]
    fn refuses_a_symlinked_companion() {
        let dir = tempfile::tempdir().unwrap();
        let ctg = sample().write(dir.path(), "Book");
        let cto = dir.path().join("Book.cto");
        fs::rename(&cto, dir.path().join("elsewhere")).unwrap();
        std::os::unix::fs::symlink(dir.path().join("elsewhere"), &cto).unwrap();
        assert_eq!(
            failure(open_book(source(&ctg))),
            Some(OpeningBookFailure::Unreadable)
        );
    }

    #[cfg(windows)]
    #[test]
    fn refuses_a_junction_in_a_companions_place() {
        let dir = tempfile::tempdir().unwrap();
        let ctg = sample().write(dir.path(), "Book");
        let cto = dir.path().join("Book.cto");
        fs::remove_file(&cto).unwrap();
        let elsewhere = dir.path().join("elsewhere");
        fs::create_dir(&elsewhere).unwrap();
        crate::infra::fs::windows_test_junction(&cto, &elsewhere);
        assert_eq!(
            failure(open_book(source(&ctg))),
            Some(OpeningBookFailure::Unreadable)
        );
    }

    /// Walks real books: `CTG_REAL_BOOKS` names `.ctg` files separated by `:`. Run in release with
    /// `--ignored ctg_real_books`.
    #[test]
    #[ignore = "needs ChessBase books that cannot be committed"]
    fn ctg_real_books() {
        const POSITIONS: usize = 20_000;
        let books = std::env::var_os("CTG_REAL_BOOKS").expect("CTG_REAL_BOOKS");
        for path in std::env::split_paths(&books) {
            let mut book = match open_book(source(&path)) {
                Ok(book) => book,
                Err(error) => {
                    println!("{}: {error}", path.display());
                    continue;
                }
            };
            let started = std::time::Instant::now();
            let mut queue = std::collections::VecDeque::from([after("")]);
            let (mut positions, mut moves, mut games_lost) = (0, 0, 0);
            while let Some(position) = queue.pop_front() {
                if positions == POSITIONS {
                    break;
                }
                let Some(found) = book.lookup(&position).unwrap() else {
                    continue;
                };
                positions += 1;
                for entry in found.moves {
                    moves += 1;
                    if entry.results.games() == 0 {
                        games_lost += 1;
                    }
                    if queue.len() < 3 * POSITIONS {
                        let mut next = position.clone();
                        next.play_unchecked(&entry.played);
                        queue.push_back(next);
                    }
                }
            }
            let start = book.lookup(&after("")).unwrap().unwrap();
            println!(
                "{}: {positions} positions, {moves} moves, {games_lost} without games, {:?}",
                path.display(),
                started.elapsed()
            );
            println!("  start {:?}", start.results);
            for entry in start.moves.iter().take(4) {
                println!(
                    "  {} {:?} {:?}",
                    uci(entry),
                    entry.results,
                    entry.average_rating
                );
            }
            assert_eq!(positions, POSITIONS);
            // White scores better than Black in every large collection of games.
            assert!(start.results.white > start.results.black);
            let first = &start.moves[0].results;
            assert!(first.white > first.black);
        }
    }

    #[test]
    fn leaf_without_an_extension_is_not_a_book() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("Book"), b"x").unwrap();
        let mut picked = source(&dir.path().join("Book"));
        picked.leaf = OsString::from("Book");
        assert!(open_book(picked).is_err());
    }
}
