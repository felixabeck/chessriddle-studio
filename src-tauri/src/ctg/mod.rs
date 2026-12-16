//! Reads ChessBase opening books (`.ctg`) in place.
//!
//! A book is three files: `.ctg` holds one record per position in 4,096-byte pages, `.cto` maps a
//! position's hash to a page, and `.ctb` holds the bounds of that map. Layout, move table, hash and
//! probing follow the public unofficial specification, version 0.2 (Chess Programming Wiki, "CTG"),
//! checked on 2026-12-16 against four ChessBase books with 176 million positions. Those books hold
//! no annotated or marked move, so these two bytes are known from the specification only.
//!
//! Every byte is untrusted: each read is bounded, each slice is checked, and a file that contradicts
//! the layout is [`OpeningBookFailure::Unreadable`].

use std::{
    ffi::OsStr,
    io::{ErrorKind, Read, Seek, SeekFrom},
    path::Path,
};

use serde::Serialize;
use shakmaty::{
    uci::UciMove, CastlingMode, CastlingSide, Chess, Color, File, Move, Position, Rank, Role,
    Square,
};
use specta::Type;

use crate::{
    error::{Error, OpeningBookFailure},
    infra::{fs::SameStemSiblings, inode_ownership::OwnedFile, path_authority::FileSetSource},
};

pub(crate) mod answer;
#[cfg(test)]
pub(crate) mod fixture;
#[cfg(test)]
mod tests;

const PAGE_BYTES: usize = 4_096;
const PAGE_HEADER_BYTES: usize = 4;
const INDEX_HEADER_BYTES: u64 = 16;
const INDEX_ENTRY_BYTES: u64 = 4;
/// Bytes of the `.ctb` up to and including the upper bound.
const BOUNDS_BYTES: usize = 12;
/// The low five bits of a record's first byte hold the length of its position.
const KEY_LENGTH_MASK: u8 = 0x1f;
const KEY_HAS_CASTLING: u8 = 0x40;
const KEY_HAS_EN_PASSANT: u8 = 0x20;
/// Bytes of a record after its moves.
const FIGURES_BYTES: usize = 33;
/// `ff ff ff ff` in the index: no position has this hash.
const NO_PAGE: i32 = -1;
const LAST_HASH_MASK: u32 = 0x7fff_ffff;

/// Games of a position or move by result.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct Results {
    pub(crate) white: u32,
    pub(crate) draw: u32,
    pub(crate) black: u32,
}

impl Results {
    pub(crate) fn games(self) -> u32 {
        // Each count is 24 bits wide, so the sum fits.
        self.white + self.draw + self.black
    }
}

/// What the book's author set for a move in ChessBase's book window.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum BookMark {
    /// Main move, green in ChessBase.
    Main,
    /// Do not play in tournaments, red in ChessBase.
    Avoid,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct BookMove {
    pub(crate) played: Move,
    pub(crate) results: Results,
    pub(crate) average_rating: Option<u32>,
    /// The move's annotation as a NAG: 1 to 6 for `!` to `?!`, 7 for the only move, 22 for zugzwang.
    pub(crate) annotation: Option<u8>,
    pub(crate) mark: Option<BookMark>,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct BookPosition {
    pub(crate) results: Results,
    pub(crate) average_rating: Option<u32>,
    pub(crate) moves: Vec<BookMove>,
}

fn unreadable() -> Error {
    Error::OpeningBook(OpeningBookFailure::Unreadable)
}

fn read_error(error: std::io::Error) -> Error {
    match error.kind() {
        ErrorKind::UnexpectedEof => unreadable(),
        _ => error.into(),
    }
}

fn u24(bytes: &[u8], at: usize) -> Option<u32> {
    let bytes = bytes.get(at..at + 3)?;
    Some(u32::from_be_bytes([0, bytes[0], bytes[1], bytes[2]]))
}

fn u32_at(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(bytes.get(at..at + 4)?.try_into().ok()?))
}

/// An opened book. `R` is the same file type for the `.ctg` and the `.cto`.
pub(crate) struct CtgBook<R> {
    pages: R,
    page_count: u64,
    index: R,
    entry_count: u64,
    lower: u32,
    upper: u32,
}

/// A book opened from the user's files.
pub(crate) type FileBook = CtgBook<OwnedFile>;

/// Whether a file name is a ChessBase book's.
pub(crate) fn is_book_name(leaf: &OsStr) -> bool {
    Path::new(leaf)
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("ctg"))
}

/// Opens a picked `.ctg` and the `.cto` and `.ctb` beside it. A grant for another kind of opening
/// book stays a single file: nothing beside it is opened.
pub(crate) fn open_book(source: FileSetSource) -> Result<FileBook, Error> {
    if !is_book_name(&source.leaf) {
        return Err(unreadable());
    }
    let siblings = SameStemSiblings::of(&source.parent, &source.leaf).ok_or_else(unreadable)?;
    let open = |extension| {
        siblings
            .open(extension)
            .map_err(|error| {
                log::warn!("opening book file refused: {}", error.diagnostic());
                unreadable()
            })?
            .ok_or(Error::OpeningBook(OpeningBookFailure::MissingFile))
    };
    CtgBook::open(source.file, open("cto")?, open("ctb")?)
}

/// A position's record, checked against its page.
struct Record {
    /// Two bytes per move: the encoded move and its annotation.
    moves: Vec<u8>,
    figures: [u8; FIGURES_BYTES],
}

impl Record {
    fn results(&self, turn: Color) -> Option<Results> {
        // Offset 0 is the number of games, which also counts those without a result.
        let mover = u24(&self.figures, 3)?;
        let other = u24(&self.figures, 6)?;
        let draw = u24(&self.figures, 9)?;
        let (white, black) = match turn {
            Color::White => (mover, other),
            Color::Black => (other, mover),
        };
        Some(Results { white, draw, black })
    }

    fn average_rating(&self) -> Option<u32> {
        let games = u24(&self.figures, 16)?;
        let sum = u32_at(&self.figures, 19)?;
        sum.checked_div(games)
    }

    fn mark(&self) -> Option<BookMark> {
        // Other values exist (0x04, 0x10, 0x20, 0x60, 0xa0) without a known meaning.
        match self.figures[30] {
            0x80 | 0xa4 => Some(BookMark::Main),
            0x40 => Some(BookMark::Avoid),
            _ => None,
        }
    }
}

fn annotation_nag(annotation: u8) -> Option<u8> {
    match annotation {
        1..=6 => Some(annotation),
        0x08 => Some(7),
        0x16 => Some(22),
        _ => None,
    }
}

impl<R: Read + Seek> CtgBook<R> {
    /// Checks that the three files belong together and reads the index bounds.
    pub(crate) fn open(mut pages: R, mut index: R, mut bounds: impl Read) -> Result<Self, Error> {
        let page_bytes = pages.seek(SeekFrom::End(0))?;
        // The first page is the header.
        let page_count = (page_bytes / PAGE_BYTES as u64)
            .checked_sub(1)
            .filter(|count| *count > 0)
            .ok_or_else(unreadable)?;

        let index_bytes = index.seek(SeekFrom::End(0))?;
        let mut header = [0u8; INDEX_HEADER_BYTES as usize];
        index.seek(SeekFrom::Start(0))?;
        index.read_exact(&mut header).map_err(read_error)?;
        let entry_count = u64::from(u32_at(&header, 4).ok_or_else(unreadable)?);
        if index_bytes < INDEX_HEADER_BYTES + entry_count * INDEX_ENTRY_BYTES {
            return Err(unreadable());
        }

        let mut head = [0u8; BOUNDS_BYTES];
        bounds.read_exact(&mut head).map_err(read_error)?;
        let lower = u32_at(&head, 4).ok_or_else(unreadable)?;
        let upper = u32_at(&head, 8).ok_or_else(unreadable)?;
        if lower > upper || u64::from(upper) >= entry_count {
            return Err(unreadable());
        }
        // Every page is reached through at least one entry. ChessBase leaves the empty index of a
        // new book behind when it did not finish writing it, and then no position is ever found.
        if entry_count < page_count {
            return Err(Error::OpeningBook(OpeningBookFailure::IndexMismatch));
        }
        Ok(Self {
            pages,
            page_count,
            index,
            entry_count,
            lower,
            upper,
        })
    }

    /// The position's figures and the moves the book holds for it; `None` when it is not in the
    /// book.
    pub(crate) fn lookup(&mut self, position: &Chess) -> Result<Option<BookPosition>, Error> {
        let Some(record) = self.record(position)? else {
            return Ok(None);
        };
        let turn = position.turn();
        let view = View::of(position);
        let mut moves = Vec::with_capacity(record.moves.len() / 2);
        for pair in record.moves.as_chunks::<2>().0 {
            let Some(played) = view.decode(position, pair[0]) else {
                continue;
            };
            let mut after = position.clone();
            after.play_unchecked(&played);
            // ChessBase hides a move whose position it cannot find, such as an underpromotion.
            let Some(child) = self.record(&after)? else {
                continue;
            };
            moves.push(BookMove {
                played,
                results: child.results(turn.other()).ok_or_else(unreadable)?,
                average_rating: child.average_rating(),
                annotation: annotation_nag(pair[1]),
                mark: child.mark(),
            });
        }
        // The book stores its moves in no useful order.
        moves.sort_by_key(|entry: &BookMove| std::cmp::Reverse(entry.results.games()));
        Ok(Some(BookPosition {
            results: record.results(turn).ok_or_else(unreadable)?,
            average_rating: record.average_rating(),
            moves,
        }))
    }

    fn record(&mut self, position: &Chess) -> Result<Option<Record>, Error> {
        let Some(key) = encode_position(position) else {
            return Ok(None);
        };
        let hash = hash_key(&key);
        let mut mask = 0u32;
        while mask < LAST_HASH_MASK {
            let entry = (hash & mask) + mask;
            if entry >= self.lower {
                if let Some(page) = self.page_of(entry)? {
                    if let Some(record) = self.record_on_page(page, &key)? {
                        return Ok(Some(record));
                    }
                }
            }
            if entry >= self.upper {
                break;
            }
            mask = 2 * mask + 1;
        }
        Ok(None)
    }

    fn page_of(&mut self, entry: u32) -> Result<Option<u64>, Error> {
        let entry = u64::from(entry);
        if entry >= self.entry_count {
            return Ok(None);
        }
        self.index.seek(SeekFrom::Start(
            INDEX_HEADER_BYTES + entry * INDEX_ENTRY_BYTES,
        ))?;
        let mut bytes = [0u8; INDEX_ENTRY_BYTES as usize];
        self.index.read_exact(&mut bytes).map_err(read_error)?;
        let page = i32::from_be_bytes(bytes);
        if page == NO_PAGE {
            return Ok(None);
        }
        u64::try_from(page)
            .ok()
            .filter(|page| *page < self.page_count)
            .map(Some)
            .ok_or_else(unreadable)
    }

    fn record_on_page(&mut self, page: u64, key: &[u8]) -> Result<Option<Record>, Error> {
        let mut bytes = [0u8; PAGE_BYTES];
        self.pages
            .seek(SeekFrom::Start((page + 1) * PAGE_BYTES as u64))?;
        self.pages.read_exact(&mut bytes).map_err(read_error)?;
        find_record(&bytes, key).ok_or_else(unreadable)
    }
}

/// Walks a page's records. The outer `None` is a page that contradicts the layout.
fn find_record(page: &[u8; PAGE_BYTES], key: &[u8]) -> Option<Option<Record>> {
    let records = u16::from_be_bytes([page[0], page[1]]);
    let used = usize::from(u16::from_be_bytes([page[2], page[3]]));
    let page = page.get(..used)?;
    let mut at = PAGE_HEADER_BYTES;
    for _ in 0..records {
        let key_length = usize::from(page.get(at)? & KEY_LENGTH_MASK);
        let moves_at = at + key_length;
        // The length counts its own byte, so a record without moves holds 1 here.
        let moves_length = usize::from(*page.get(moves_at)?);
        let figures_at = moves_at + moves_length;
        let end = figures_at + FIGURES_BYTES;
        if key_length == 0 || moves_length % 2 == 0 || end > page.len() {
            return None;
        }
        if page.get(at..moves_at)? == key {
            return Some(Some(Record {
                moves: page.get(moves_at + 1..figures_at)?.to_vec(),
                figures: page.get(figures_at..end)?.try_into().ok()?,
            }));
        }
        at = end;
    }
    Some(None)
}

/// How a position is turned before it is stored: the side to move is always White, and without any
/// castling right its king stands on the e to h files.
struct View {
    ranks_flipped: bool,
    files_flipped: bool,
}

impl View {
    fn of(position: &Chess) -> Self {
        let king_on_queen_side = position
            .board()
            .king_of(position.turn())
            .is_some_and(|king| king.file() < File::E);
        Self {
            ranks_flipped: position.turn() == Color::Black,
            files_flipped: king_on_queen_side && position.castles().is_empty(),
        }
    }

    /// Translates between a stored and a real square; its own inverse.
    fn square(&self, square: Square) -> Square {
        let square = if self.ranks_flipped {
            square.flip_vertical()
        } else {
            square
        };
        if self.files_flipped {
            square.flip_horizontal()
        } else {
            square
        }
    }

    /// The legal move an encoded move byte stands for in `position`.
    fn decode(&self, position: &Chess, encoded: u8) -> Option<Move> {
        let row = MOVES.binary_search_by_key(&encoded, |entry| entry.0).ok()?;
        let (_, role, number, forward, right) = MOVES[row];
        let from = stored_squares()
            .filter(|square| {
                position.board().piece_at(self.square(*square)) == Some(role.of(position.turn()))
            })
            .nth(number - 1)?;
        // Moves wrap around the board: seven squares forward is one square back.
        let file = (i32::from(from.file()) + right).rem_euclid(8) as u32;
        let rank = (i32::from(from.rank()) + forward).rem_euclid(8) as u32;
        let to = Square::from_coords(File::new(file), Rank::new(rank));
        UciMove::Normal {
            from: self.square(from),
            to: self.square(to),
            // The format has no underpromotion.
            promotion: (role == Role::Pawn && to.rank() == Rank::Eighth).then_some(Role::Queen),
        }
        .to_move(position)
        .ok()
    }
}

/// The order squares are stored in: a1, a2, … a8, b1, … h8.
fn stored_squares() -> impl Iterator<Item = Square> {
    File::ALL
        .into_iter()
        .flat_map(|file| Rank::ALL.map(|rank| Square::from_coords(file, rank)))
}

#[derive(Default)]
struct Bits {
    bytes: Vec<u8>,
    /// Bits used in the last byte, 0 when it is full.
    used: u32,
}

impl Bits {
    fn push(&mut self, value: u8, count: u32) {
        for shift in (0..count).rev() {
            if self.used == 0 {
                self.bytes.push(0);
            }
            if let Some(last) = self.bytes.last_mut() {
                *last |= ((value >> shift) & 1) << (7 - self.used);
            }
            self.used = (self.used + 1) % 8;
        }
    }
}

/// Whether every castling right belongs to a king and rook on their usual squares. The format holds
/// no other kind (Chess960).
fn has_standard_castling(position: &Chess) -> bool {
    if position.castles().is_empty() {
        return true;
    }
    // A Chess960 game's castling is written differently even where king and rook stand as usual.
    position.castles().mode() == CastlingMode::Standard
        && Color::ALL.into_iter().all(|color| {
            let back_rank = color.fold_wb(Rank::First, Rank::Eighth);
            [
                (CastlingSide::KingSide, File::H),
                (CastlingSide::QueenSide, File::A),
            ]
            .into_iter()
            .all(|(side, rook_file)| {
                position.castles().rook(color, side).is_none_or(|rook| {
                    rook == Square::from_coords(rook_file, back_rank)
                        && position.board().king_of(color)
                            == Some(Square::from_coords(File::E, back_rank))
                })
            })
        })
}

/// The bytes a position is stored and hashed under; `None` for a position the format cannot hold.
fn encode_position(position: &Chess) -> Option<Vec<u8>> {
    if !has_standard_castling(position) {
        return None;
    }
    let view = View::of(position);
    let mover = position.turn();
    let mut bits = Bits::default();
    for square in stored_squares() {
        let Some(piece) = position.board().piece_at(view.square(square)) else {
            bits.push(0, 1);
            continue;
        };
        let (code, length) = match piece.role {
            Role::Pawn => (0b110, 3),
            Role::Rook => (0b10110, 5),
            Role::Bishop => (0b10100, 5),
            Role::Knight => (0b10010, 5),
            Role::Queen => (0b100010, 6),
            Role::King => (0b100000, 6),
        };
        bits.push(code | u8::from(piece.color != mover), length);
    }

    let castles = position.castles();
    let has_castling = !castles.is_empty();
    let en_passant = position
        .pseudo_legal_ep_square()
        .map(|square| view.square(square).file() as u8);
    // The castling and en passant bits end on a byte boundary; without them a full byte is padded.
    let trailing = match (en_passant.is_some(), has_castling) {
        (false, false) => 8,
        (false, true) => 4,
        (true, false) => 3,
        (true, true) => 7,
    };
    if bits.used == 0 && trailing == 8 {
        bits.push(0, 8);
    } else {
        while (8 - bits.used) % 8 != trailing % 8 {
            bits.push(0, 1);
        }
    }
    if let Some(file) = en_passant {
        bits.push(file, 3);
    }
    if has_castling {
        for color in [mover.other(), mover] {
            for side in [CastlingSide::KingSide, CastlingSide::QueenSide] {
                bits.push(u8::from(castles.has(color, side)), 1);
            }
        }
    }

    let length = u8::try_from(bits.bytes.len() + 1)
        .ok()
        .filter(|length| *length <= KEY_LENGTH_MASK)?;
    let mut key = Vec::with_capacity(usize::from(length));
    key.push(
        length
            | if has_castling { KEY_HAS_CASTLING } else { 0 }
            | if en_passant.is_some() {
                KEY_HAS_EN_PASSANT
            } else {
                0
            },
    );
    key.extend_from_slice(&bits.bytes);
    Some(key)
}

fn hash_key(key: &[u8]) -> u32 {
    let mut hash = 0u32;
    let mut step = 0u32;
    for byte in key {
        let byte = u32::from(*byte);
        step += ((0x0f - (byte & 0x0f)) << 2) + 1;
        hash = hash.wrapping_add(HASH_TERMS[(step & 0x3f) as usize]);
        step += ((0xf0 - (byte & 0xf0)) >> 2) + 1;
        hash = hash.wrapping_add(HASH_TERMS[(step & 0x3f) as usize]);
    }
    hash
}

#[rustfmt::skip]
const HASH_TERMS: [u32; 64] = [
    0x3100d2bf, 0x3118e3de, 0x34ab1372, 0x2807a847, 0x1633f566, 0x2143b359, 0x26d56488, 0x3b9e6f59,
    0x37755656, 0x3089ca7b, 0x18e92d85, 0x0cd0e9d8, 0x1a9e3b54, 0x3eaa902f, 0x0d9bfaae, 0x2f32b45b,
    0x31ed6102, 0x3d3c8398, 0x146660e3, 0x0f8d4b76, 0x02c77a5f, 0x146c8799, 0x1c47f51f, 0x249f8f36,
    0x24772043, 0x1fbc1e4d, 0x1e86b3fa, 0x37df36a6, 0x16ed30e4, 0x02c3148e, 0x216e5929, 0x0636b34e,
    0x317f9f56, 0x15f09d70, 0x131026fb, 0x38c784b1, 0x29ac3305, 0x2b485dc5, 0x3c049ddc, 0x35a9fbcd,
    0x31d5373b, 0x2b246799, 0x0a2923d3, 0x08a96e9d, 0x30031a9f, 0x08f525b5, 0x33611c06, 0x2409db98,
    0x0ca4feb2, 0x1000b71e, 0x30566e32, 0x39447d31, 0x194e3752, 0x08233a95, 0x0f38fe36, 0x29c7cd57,
    0x0f7b3a39, 0x328e8a16, 0x1e7d1388, 0x0fba78f5, 0x274c7e7c, 0x1e8be65c, 0x2fa0b0bb, 0x1eb6c371,
];

/// Encoded move, piece, which of the mover's pieces of that kind in stored square order, squares
/// forward, squares to the right. Sorted by the encoded move.
#[rustfmt::skip]
const MOVES: [(u8, Role, usize, i32, i32); 166] = [
    (0x00, Role::Pawn, 5, 1, 1),
    (0x01, Role::Knight, 2, -1, -2),
    (0x03, Role::Queen, 2, 0, 2),
    (0x04, Role::Pawn, 2, 1, 0),
    (0x05, Role::Queen, 1, 1, 0),
    (0x06, Role::Pawn, 4, 1, -1),
    (0x08, Role::Queen, 2, 0, 4),
    (0x09, Role::Bishop, 2, 6, 6),
    (0x0a, Role::King, 1, -1, 0),
    (0x0c, Role::Pawn, 1, 1, -1),
    (0x0d, Role::Bishop, 1, 3, 3),
    (0x0e, Role::Rook, 2, 0, 3),
    (0x0f, Role::Knight, 1, -1, -2),
    (0x12, Role::Bishop, 1, 7, 7),
    (0x13, Role::King, 1, 1, 0),
    (0x14, Role::Pawn, 8, 1, 1),
    (0x15, Role::Bishop, 1, 5, 5),
    (0x18, Role::Pawn, 7, 1, 0),
    (0x1a, Role::Queen, 2, 6, 0),
    (0x1b, Role::Bishop, 1, 1, -1),
    (0x1d, Role::Bishop, 2, 7, 7),
    (0x21, Role::Rook, 2, 0, 7),
    (0x22, Role::Bishop, 2, 2, -2),
    (0x23, Role::Queen, 2, 6, 6),
    (0x24, Role::Pawn, 8, 1, -1),
    (0x26, Role::Bishop, 1, 7, -7),
    (0x27, Role::Pawn, 3, 1, -1),
    (0x28, Role::Queen, 1, 5, 5),
    (0x29, Role::Queen, 1, 0, 6),
    (0x2a, Role::Knight, 2, -2, 1),
    (0x2d, Role::Pawn, 6, 1, 1),
    (0x2e, Role::Bishop, 1, 1, 1),
    (0x2f, Role::Queen, 1, 0, 1),
    (0x30, Role::Knight, 2, -2, -1),
    (0x31, Role::Queen, 1, 0, 3),
    (0x32, Role::Bishop, 2, 5, 5),
    (0x34, Role::Knight, 1, 2, 1),
    (0x36, Role::Knight, 1, 1, 2),
    (0x37, Role::Queen, 1, 4, 0),
    (0x38, Role::Queen, 2, 4, -4),
    (0x39, Role::Queen, 1, 0, 5),
    (0x3a, Role::Bishop, 1, 6, 6),
    (0x3b, Role::Queen, 2, 5, -5),
    (0x3c, Role::Bishop, 1, 5, -5),
    (0x41, Role::Queen, 2, 5, 5),
    (0x42, Role::Queen, 1, 7, -7),
    (0x44, Role::King, 1, -1, 1),
    (0x45, Role::Queen, 1, 3, 3),
    (0x4a, Role::Pawn, 8, 2, 0),
    (0x4b, Role::Queen, 1, 5, -5),
    (0x4c, Role::Knight, 2, 2, 1),
    (0x4d, Role::Queen, 2, 1, 0),
    (0x50, Role::Rook, 1, 6, 0),
    (0x52, Role::Rook, 1, 0, 6),
    (0x54, Role::Bishop, 2, 1, -1),
    (0x55, Role::Pawn, 3, 1, 0),
    (0x5c, Role::Pawn, 7, 1, 1),
    (0x5f, Role::Pawn, 5, 2, 0),
    (0x61, Role::Queen, 1, 6, 6),
    (0x62, Role::Pawn, 2, 2, 0),
    (0x63, Role::Queen, 2, 7, -7),
    (0x66, Role::Bishop, 1, 3, -3),
    (0x67, Role::King, 1, 1, 1),
    (0x69, Role::Rook, 2, 7, 0),
    (0x6a, Role::Bishop, 1, 4, 4),
    (0x6b, Role::King, 1, 0, 2),
    (0x6e, Role::Rook, 1, 0, 5),
    (0x6f, Role::Queen, 2, 7, 7),
    (0x72, Role::Bishop, 2, 7, -7),
    (0x74, Role::Queen, 1, 0, 2),
    (0x79, Role::Bishop, 2, 6, -6),
    (0x7a, Role::Rook, 1, 3, 0),
    (0x7b, Role::Rook, 2, 6, 0),
    (0x7c, Role::Pawn, 3, 1, 1),
    (0x7d, Role::Rook, 2, 1, 0),
    (0x7e, Role::Queen, 1, 3, -3),
    (0x7f, Role::Rook, 1, 0, 1),
    (0x80, Role::Queen, 1, 6, -6),
    (0x81, Role::Rook, 1, 1, 0),
    (0x82, Role::Pawn, 6, 1, -1),
    (0x85, Role::Knight, 1, 2, -1),
    (0x86, Role::Rook, 1, 0, 7),
    (0x87, Role::Rook, 1, 5, 0),
    (0x8a, Role::Knight, 1, -2, 1),
    (0x8b, Role::Pawn, 1, 1, 1),
    (0x8c, Role::King, 1, -1, -1),
    (0x8e, Role::Queen, 2, 2, -2),
    (0x8f, Role::Queen, 1, 0, 7),
    (0x92, Role::Queen, 2, 1, 1),
    (0x94, Role::Queen, 1, 3, 0),
    (0x96, Role::Pawn, 2, 1, 1),
    (0x97, Role::King, 1, 0, -1),
    (0x98, Role::Rook, 1, 0, 3),
    (0x99, Role::Rook, 1, 4, 0),
    (0x9a, Role::Queen, 1, 6, 0),
    (0x9b, Role::Pawn, 3, 2, 0),
    (0x9d, Role::Queen, 1, 2, 0),
    (0x9f, Role::Bishop, 2, 4, -4),
    (0xa0, Role::Queen, 2, 3, 0),
    (0xa2, Role::Queen, 1, 2, 2),
    (0xa3, Role::Pawn, 8, 1, 0),
    (0xa5, Role::Rook, 2, 5, 0),
    (0xa9, Role::Rook, 2, 0, 2),
    (0xab, Role::Queen, 2, 6, -6),
    (0xad, Role::Rook, 2, 0, 4),
    (0xae, Role::Queen, 2, 3, 3),
    (0xb0, Role::Queen, 2, 4, 0),
    (0xb1, Role::Pawn, 6, 2, 0),
    (0xb2, Role::Bishop, 1, 6, -6),
    (0xb5, Role::Rook, 2, 0, 5),
    (0xb7, Role::Queen, 1, 5, 0),
    (0xb9, Role::Bishop, 2, 3, 3),
    (0xbb, Role::Pawn, 5, 1, 0),
    (0xbc, Role::Queen, 2, 0, 5),
    (0xbd, Role::Queen, 2, 2, 0),
    (0xbe, Role::King, 1, 0, 1),
    (0xc1, Role::Bishop, 1, 2, 2),
    (0xc2, Role::Bishop, 2, 2, 2),
    (0xc3, Role::Bishop, 1, 2, -2),
    (0xc4, Role::Rook, 2, 0, 1),
    (0xc5, Role::Rook, 2, 4, 0),
    (0xc6, Role::Queen, 2, 5, 0),
    (0xc7, Role::Pawn, 7, 1, -1),
    (0xc8, Role::Pawn, 7, 2, 0),
    (0xc9, Role::Queen, 2, 7, 0),
    (0xca, Role::Bishop, 2, 3, -3),
    (0xcb, Role::Pawn, 6, 1, 0),
    (0xcc, Role::Bishop, 2, 5, -5),
    (0xcd, Role::Rook, 1, 0, 2),
    (0xcf, Role::Pawn, 4, 1, 0),
    (0xd1, Role::Pawn, 2, 1, -1),
    (0xd2, Role::Knight, 2, 1, 2),
    (0xd3, Role::Knight, 2, 1, -2),
    (0xd7, Role::Queen, 1, 1, -1),
    (0xd8, Role::Rook, 2, 0, 6),
    (0xd9, Role::Queen, 1, 2, -2),
    (0xda, Role::Knight, 1, -2, -1),
    (0xdb, Role::Pawn, 1, 2, 0),
    (0xde, Role::Pawn, 5, 1, -1),
    (0xdf, Role::King, 1, 1, -1),
    (0xe0, Role::Knight, 2, -1, 2),
    (0xe1, Role::Rook, 1, 7, 0),
    (0xe3, Role::Rook, 2, 3, 0),
    (0xe5, Role::Queen, 1, 0, 4),
    (0xe6, Role::Pawn, 4, 2, 0),
    (0xe7, Role::Queen, 1, 4, 4),
    (0xe8, Role::Rook, 1, 2, 0),
    (0xe9, Role::Knight, 1, -1, 2),
    (0xeb, Role::Pawn, 4, 1, 1),
    (0xec, Role::Pawn, 1, 1, 0),
    (0xed, Role::Queen, 1, 7, 7),
    (0xee, Role::Queen, 2, 1, -1),
    (0xef, Role::Rook, 1, 0, 4),
    (0xf0, Role::Queen, 2, 0, 7),
    (0xf1, Role::Queen, 1, 1, 1),
    (0xf3, Role::Knight, 2, 2, -1),
    (0xf4, Role::Rook, 2, 2, 0),
    (0xf5, Role::Bishop, 2, 1, 1),
    (0xf6, Role::King, 1, 0, -2),
    (0xf7, Role::Knight, 1, 1, -2),
    (0xf8, Role::Queen, 2, 0, 1),
    (0xf9, Role::Queen, 2, 6, 0),
    (0xfa, Role::Queen, 2, 0, 3),
    (0xfb, Role::Queen, 2, 2, 2),
    (0xfd, Role::Queen, 1, 7, 0),
    (0xfe, Role::Queen, 2, 3, -3),
];
