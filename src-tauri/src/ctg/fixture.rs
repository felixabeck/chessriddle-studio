//! Writes small ChessBase opening books for tests, with the module's own encoder; the encodings
//! pinned from a real book in `tests.rs` keep the two honest.

use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};

use shakmaty::{fen::Fen, uci::UciMove, CastlingMode, Chess, Position};

use super::{
    encode_position, hash_key, View, FIGURES_BYTES, INDEX_HEADER_BYTES, MOVES, NO_PAGE, PAGE_BYTES,
    PAGE_HEADER_BYTES,
};

/// A position's record as the test states it; `mover` and `other` are wins of the side to move and
/// of the other side.
#[derive(Clone, Default)]
pub(crate) struct Entry {
    pub(crate) moves: Vec<(&'static str, u8)>,
    pub(crate) mover: u32,
    pub(crate) other: u32,
    pub(crate) draw: u32,
    pub(crate) rated: (u32, u32),
    pub(crate) recommendation: u8,
}

#[derive(Default)]
pub(crate) struct BookFiles {
    pub(crate) ctg: Vec<u8>,
    pub(crate) cto: Vec<u8>,
    pub(crate) ctb: Vec<u8>,
}

/// The position after `line`, moves in UCI separated by spaces.
pub(crate) fn after(line: &str) -> Chess {
    play(Chess::default(), line)
}

pub(crate) fn position(fen: &str) -> Chess {
    fen.parse::<Fen>()
        .unwrap()
        .into_position(CastlingMode::Standard)
        .unwrap()
}

pub(crate) fn play(mut position: Chess, line: &str) -> Chess {
    for uci in line.split_whitespace() {
        let played = uci.parse::<UciMove>().unwrap().to_move(&position).unwrap();
        position.play_unchecked(&played);
    }
    position
}

fn encoded_move(position: &Chess, uci: &str) -> u8 {
    let wanted = uci.parse::<UciMove>().unwrap().to_move(position).unwrap();
    let view = View::of(position);
    MOVES
        .iter()
        .map(|row| row.0)
        .find(|encoded| view.decode(position, *encoded).as_ref() == Some(&wanted))
        .unwrap()
}

/// A position's whole record: key, moves, figures.
pub(crate) fn record(position: &Chess, entry: &Entry) -> Vec<u8> {
    let mut record = encode_position(position).unwrap();
    record.push(u8::try_from(entry.moves.len() * 2 + 1).unwrap());
    for (uci, annotation) in &entry.moves {
        record.extend([encoded_move(position, uci), *annotation]);
    }
    let mut figures = Vec::with_capacity(FIGURES_BYTES);
    let total = entry.mover + entry.other + entry.draw;
    for count in [total, entry.mover, entry.other, entry.draw] {
        figures.extend(&count.to_be_bytes()[1..]);
    }
    figures.extend([0; 4]);
    for _ in 0..2 {
        figures.extend(&entry.rated.0.to_be_bytes()[1..]);
        figures.extend(entry.rated.1.to_be_bytes());
    }
    figures.extend([entry.recommendation, 0, 0]);
    record.extend(figures);
    record
}

/// Index entries of every fixture book: the probe with mask 7 is the first inside the bounds.
const ENTRIES: u32 = 16;
pub(crate) const LOWER: u32 = 7;
pub(crate) const UPPER: u32 = 14;

/// Lays records out as ChessBase does: a header page, then one page per used index entry.
pub(crate) fn book(entries: &[(Chess, Entry)]) -> BookFiles {
    let mut pages: BTreeMap<u32, Vec<Vec<u8>>> = BTreeMap::new();
    for (position, entry) in entries {
        let key = encode_position(position).unwrap();
        pages
            .entry((hash_key(&key) & 7) + 7)
            .or_default()
            .push(record(position, entry));
    }
    let mut ctg = vec![0; PAGE_BYTES];
    let mut index = vec![NO_PAGE; ENTRIES as usize];
    for (number, (slot, records)) in pages.iter().enumerate() {
        index[*slot as usize] = i32::try_from(number).unwrap();
        let used = PAGE_HEADER_BYTES + records.iter().map(Vec::len).sum::<usize>();
        let mut page = Vec::with_capacity(PAGE_BYTES);
        page.extend(u16::try_from(records.len()).unwrap().to_be_bytes());
        page.extend(u16::try_from(used).unwrap().to_be_bytes());
        page.extend(records.concat());
        // ChessBase leaves old bytes behind a page's last record.
        page.resize(PAGE_BYTES, 0xa5);
        ctg.extend(page);
    }
    BookFiles {
        ctg,
        cto: index_file(ENTRIES, &index),
        ctb: bounds_file(LOWER, UPPER),
    }
}

pub(crate) fn index_file(declared: u32, index: &[i32]) -> Vec<u8> {
    let mut cto = vec![0, 0x10, 0, 1];
    cto.extend(declared.to_be_bytes());
    cto.resize(INDEX_HEADER_BYTES as usize, 0);
    cto.extend(index.iter().flat_map(|page| page.to_be_bytes()));
    cto
}

pub(crate) fn bounds_file(lower: u32, upper: u32) -> Vec<u8> {
    let mut ctb = vec![0, 0x0c, 0, 1];
    ctb.extend(lower.to_be_bytes());
    ctb.extend(upper.to_be_bytes());
    ctb
}

impl BookFiles {
    /// Writes the three files and returns the `.ctg`.
    pub(crate) fn write(&self, dir: &Path, stem: &str) -> PathBuf {
        let path = |extension: &str| dir.join(format!("{stem}.{extension}"));
        std::fs::write(path("cto"), &self.cto).unwrap();
        std::fs::write(path("ctb"), &self.ctb).unwrap();
        std::fs::write(path("ctg"), &self.ctg).unwrap();
        path("ctg")
    }
}

/// A small opening book: the start position with three moves stored from the least played up, one
/// of them marked each way.
pub(crate) fn sample() -> BookFiles {
    book(&[
        (
            after(""),
            Entry {
                moves: vec![("g2g4", 4), ("d2d4", 0), ("e2e4", 1)],
                mover: 60,
                other: 30,
                draw: 20,
                rated: (100, 240_000),
                ..Entry::default()
            },
        ),
        (
            after("e2e4"),
            Entry {
                moves: vec![("e7e5", 0)],
                mover: 18,
                other: 40,
                draw: 12,
                rated: (10, 24_055),
                recommendation: 0x80,
            },
        ),
        (
            after("d2d4"),
            Entry {
                mover: 10,
                other: 19,
                draw: 8,
                ..Entry::default()
            },
        ),
        (
            after("g2g4"),
            Entry {
                mover: 2,
                other: 1,
                recommendation: 0x40,
                ..Entry::default()
            },
        ),
        (
            after("e2e4 e7e5"),
            Entry {
                mover: 21,
                other: 9,
                draw: 5,
                ..Entry::default()
            },
        ),
    ])
}
