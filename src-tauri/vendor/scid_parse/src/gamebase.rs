use crate::parse::{read_cstring, read_string};
use crate::{AnnotatedMove, Game, Move, ReadError, Variation};
use shakmaty::Role::{Bishop, King, Knight, Pawn, Queen, Rook};
use shakmaty::Square::{
    A1, A2, A7, A8, B1, B2, B7, B8, C1, C2, C7, C8, D1, D2, D7, D8, E1, E2, E7, E8, F1, F2, F7, F8,
    G1, G2, G7, G8, H1, H2, H7, H8,
};
use shakmaty::{Chess, File, Piece, Position, Rank, Role, Square};
use std::borrow::Cow;
use std::collections::HashMap;
use std::io::{BufReader, Read, Seek, SeekFrom};
use std::num::NonZeroU8;
use std::path::Path;
use std::sync::Mutex;

const NORMAL_START: Chess = Chess::new();

const PAWN_MOVES: [i8; 16] = [7, 8, 9, 7, 8, 9, 7, 8, 9, 7, 8, 9, 7, 8, 9, 16];
const PAWN_PROMOTIONS: [Option<Role>; 16] = [
    None,
    None,
    None,
    Some(Queen),
    Some(Queen),
    Some(Queen),
    Some(Rook),
    Some(Rook),
    Some(Rook),
    Some(Bishop),
    Some(Bishop),
    Some(Bishop),
    Some(Knight),
    Some(Knight),
    Some(Knight),
    None,
];
const KING_MOVES: [i8; 11] = [0, -9, -8, -7, -1, 1, 7, 8, 9, -2, 2];
const KNIGHT_MOVES: [i8; 8] = [-17, -15, -10, -6, 6, 10, 15, 17];

const MAX_TAG_LEN: u8 = 240;
const COMMON_TAGS: [&str; 10] = [
    // 241, 242: Country
    "WhiteCountry",
    "BlackCountry",
    // 243: Annotator
    "Annotator",
    // 244: PlyCount
    "PlyCount",
    // 245: EventDate (plain text encoding)
    "EventDate",
    // 246, 247: Opening, Variation
    "Opening",
    "Variation",
    // 248-250: Setup and Source
    "Setup",
    "Source",
    "SetUp",
];

const ENCODE_NAG: u8 = 11;
const ENCODE_COMMENT: u8 = 12;
const ENCODE_START_MARKER: u8 = 13;
const ENCODE_END_MARKER: u8 = 14;
const ENCODE_END_GAME: u8 = 15;
/// ChessRiddle Studio patch (see CHESSFABLE.md): the deepest variation nesting read. Each level is
/// one recursive call, and a damaged game could otherwise nest tens of thousands of levels.
pub(crate) const MAX_VARIATION_DEPTH: usize = 256;

pub(crate) struct Gamebase<R: Read + Seek> {
    input: Mutex<BufReader<R>>,
}

impl Gamebase<std::fs::File> {
    pub fn new<P: AsRef<Path>>(path: P) -> Result<Self, ReadError> {
        Ok(Self {
            input: Mutex::new(BufReader::new(std::fs::File::open(path)?)),
        })
    }
}

impl<T: Read + Seek> Gamebase<T> {
    pub fn read_game(&self, offset: usize, length: usize) -> Result<Game<'static>, ReadError> {
        let mut buf = vec![0; length];
        {
            let mut guard = self.input.lock().unwrap();
            guard.seek(SeekFrom::Start(offset as u64))?;
            guard.read_exact(&mut buf)?;
        }
        let bufptr: &mut &[u8] = &mut buf.as_slice();
        let pgn_tags = Self::read_headers(bufptr)?;
        // Check for custom starting position.
        let flag_byte = bufptr[0];
        *bufptr = &bufptr[1..];
        let (position, piece_at) = if flag_byte & 0x1 != 0 {
            // The starting position is stored as a null-terminated FEN string.
            let mut piece_at = PieceAt::new();
            let fen: shakmaty::fen::Fen = read_cstring(bufptr)?.parse()?;
            let position: Chess = fen.into_position(shakmaty::CastlingMode::Chess960)?;
            /* This is a bit annoying, but SCID fills the piece_at list while
             * parsing the FEN string, which means that to get the same
             * result, we need to iterate over the board back-to-front and
             * left-to-right like this. */
            for rank in Rank::ALL.into_iter().rev() {
                for file in File::ALL {
                    let sq = Square::from_coords(file, rank);
                    if let Some(piece) = position.board().piece_at(sq) {
                        piece_at.add(piece, sq);
                    }
                }
            }
            (position, piece_at)
        } else {
            (Chess::default(), PieceAt::default())
        };

        // ChessRiddle Studio patch (see CHESSFABLE.md): a set-up position may have Black to move.
        let white_turn = position.turn() == shakmaty::Color::White;
        let mut variation = Self::read_variation(bufptr, 0, white_turn, piece_at)?;
        Self::read_comments(bufptr, &mut variation)?;

        if bufptr.is_empty() {
            Ok(Game {
                starting_position: if position == NORMAL_START {
                    None
                } else {
                    Some(position)
                },
                mainline: variation,
                pgn_tags,
            })
        } else {
            Err(ReadError::LeftoverData)
        }
    }

    fn read_headers(
        data: &mut &[u8],
    ) -> Result<HashMap<Cow<'static, str>, Cow<'static, str>>, std::io::Error> {
        let mut tags = HashMap::new();

        loop {
            let b = data[0];
            if b == 0 {
                *data = &data[1..];
                break;
            }
            if b == 255 {
                let date_num = u32::from_le_bytes([data[1], data[2], data[3], 0]);
                let year = date_num >> 9;
                let month = (date_num >> 5) & 0xf;
                let day = date_num & 0x1f;
                let year_str = if year != 0 {
                    year.to_string()
                } else {
                    "????".to_string()
                };
                let month_str = if month != 0 {
                    month.to_string()
                } else {
                    "??".to_string()
                };
                let day_str = if day != 0 {
                    day.to_string()
                } else {
                    "??".to_string()
                };
                let date_string = format!("{year_str}.{month_str}.{day_str}");
                tags.insert("EventDate".into(), date_string.into());
                *data = &data[4..];
            } else if b > MAX_TAG_LEN {
                let tag = COMMON_TAGS[(b - 240 - 1) as usize];
                *data = &data[1..];
                let value = read_string(data)?;
                tags.insert(tag.into(), value.into());
            } else {
                let tag = read_string(data)?;
                let value = read_string(data)?;
                tags.insert(tag.into(), value.into());
            }
        }

        Ok(tags)
    }

    fn read_variation(
        data: &mut &[u8],
        depth: usize,
        mut white_turn: bool,
        mut piece_at: PieceAt,
    ) -> Result<Variation, ReadError> {
        /* SCID encodes almost all moves in a single byte (only diagonal queen
         * moves need two), using the top half of the byte as an index into
         * the side to move's pieces and the low half to encode the move. */
        let mut buf = [0u8; 1];
        let mut moves: Vec<AnnotatedMove> = Vec::new();
        let mut initial_comment = None;

        let mut prev_piece_at = piece_at.clone();

        loop {
            data.read_exact(&mut buf)?;
            let code = buf[0];
            match code {
                ENCODE_END_GAME => {
                    if depth != 0 {
                        return Err(ReadError::UnbalancedEnd(depth));
                    }
                    break;
                }
                ENCODE_END_MARKER => {
                    if depth == 0 {
                        return Err(ReadError::UnbalancedEnd(depth));
                    }
                    break;
                }
                ENCODE_START_MARKER => {
                    // ChessRiddle Studio patch (see CHESSFABLE.md): bounded recursion.
                    if depth >= MAX_VARIATION_DEPTH {
                        return Err(ReadError::VariationTooDeep);
                    }
                    if let Some(target_move) = moves.last_mut() {
                        let variation = Self::read_variation(
                            data,
                            depth + 1,
                            !white_turn,
                            prev_piece_at.clone(),
                        )?;
                        target_move.variations.push(variation);
                    } else {
                        return Err(ReadError::VariationBeforeMove);
                    }
                }
                ENCODE_NAG => {
                    if let Some(target_move) = moves.last_mut() {
                        data.read_exact(&mut buf)?;
                        target_move.nags.push(buf[0])
                    } else {
                        return Err(ReadError::NagBeforeMove);
                    }
                }
                ENCODE_COMMENT => {
                    // The actual comment text is stored out-of-band, so we store a dummy initially.
                    /* I haven't been able to convince the GUI to create a comment before the first
                    move of a variation, but not on the parent move, but from looking at the C++
                    code I'm pretty sure the file format supports it. */
                    if let Some(target_move) = moves.last_mut() {
                        target_move.comment = Some("".to_string());
                    } else {
                        initial_comment = Some("".to_string());
                    }
                }
                _ => {
                    prev_piece_at = piece_at.clone();

                    // Actual move
                    let piece_code = code >> 4;
                    let destination = code & 0x0f;
                    let ix = if white_turn {
                        piece_code as usize
                    } else {
                        piece_code as usize + 16
                    };

                    let (from, mut role) = piece_at.get(ix)?;
                    piece_at.clear(from);

                    let m: Move = match role {
                        King => {
                            /* This will panic if destination is outside the range 0-10,
                             * but that should never happen since 11-15 correspond to
                             * special markers handled elsewhere. */
                            let offset = KING_MOVES[destination as usize] as i32;
                            if offset == 0 {
                                Move::Null
                            } else if offset == 2 {
                                Move::Castle {
                                    king: from,
                                    rook: piece_at.right_rook(white_turn),
                                }
                            } else if offset == -2 {
                                Move::Castle {
                                    king: from,
                                    rook: piece_at.left_rook(white_turn),
                                }
                            } else {
                                let to = from.offset(offset).ok_or(ReadError::Offset {
                                    square: from,
                                    offset,
                                })?;
                                Move::Normal {
                                    from,
                                    to,
                                    role: King,
                                    capture: piece_at.role_at(to),
                                    promotion: None,
                                }
                            }
                        }
                        Bishop => {
                            /* Bishop moves are encoded as the index
                             * of the destination file in the low
                             * three bits and up left/down right is
                             * flagged in the high bit. */
                            let destfile = (destination & 0x07) as i32;
                            let file_diff = destfile - i32::from(from.file());
                            let upleft = destination & 0x08 != 0;
                            let mul = if upleft { -7i32 } else { 9i32 };
                            let offset = file_diff * mul;
                            let to = from.offset(offset).ok_or(ReadError::Offset {
                                square: from,
                                offset,
                            })?;
                            Move::Normal {
                                from,
                                to,
                                role: Bishop,
                                capture: piece_at.role_at(to),
                                promotion: None,
                            }
                        }
                        Rook => {
                            /* Rook moves only change file or rank coordinate,
                             * so these moves are encoded with the destination
                             * index in the low three bits and vertical moves are
                             * flagged by the high bit. */
                            let new_val = destination & 0x07;
                            let vertical = destination & 0x08 != 0;
                            let to = if vertical {
                                Square::from_coords(from.file(), Rank::new(new_val as u32))
                            } else {
                                Square::from_coords(File::new(new_val as u32), from.rank())
                            };
                            Move::Normal {
                                from,
                                to,
                                role: Rook,
                                capture: piece_at.role_at(to),
                                promotion: None,
                            }
                        }
                        Queen => {
                            // Horizontal and vertical queen moves are like rook moves.
                            // But a horizontal move to the same file signals a diagonal
                            // move, which is in the next byte.
                            let new_val = destination & 0x07;
                            let vertical = destination & 0x08 != 0;
                            let to = if vertical {
                                Square::from_coords(from.file(), Rank::new(new_val as u32))
                            } else if u8::from(from.file()) != new_val {
                                Square::from_coords(File::new(new_val as u32), from.rank())
                            } else {
                                data.read_exact(&mut buf)?;
                                let val = buf[0];
                                if !(64..=127).contains(&val) {
                                    return Err(ReadError::QueenMove(val));
                                }
                                Square::new(val as u32 - 64)
                            };
                            Move::Normal {
                                from,
                                to,
                                role: Queen,
                                capture: piece_at.role_at(to),
                                promotion: None,
                            }
                        }
                        Knight => {
                            // A badly encoded move can overflow the array.
                            let offset = *KNIGHT_MOVES
                                .get(destination as usize - 1)
                                .ok_or(ReadError::KnightMove(destination))?
                                as i32;
                            let to = from.offset(offset).ok_or(ReadError::Offset {
                                square: from,
                                offset,
                            })?;
                            Move::Normal {
                                from,
                                to,
                                role: Knight,
                                capture: piece_at.role_at(to),
                                promotion: None,
                            }
                        }
                        Pawn => {
                            // These array lookups can't panic because the arrays are
                            // length 16 and destination is < 16 (code & 0x0f).
                            let offset_abs = PAWN_MOVES[destination as usize] as i32;
                            let offset = if white_turn { offset_abs } else { -offset_abs };
                            let to = from.offset(offset).ok_or(ReadError::Offset {
                                square: from,
                                offset,
                            })?;
                            let promotion = PAWN_PROMOTIONS[destination as usize];
                            if (offset_abs == 7 || offset_abs == 9) && piece_at.ix(to).is_none() {
                                Move::EnPassant { from, to }
                            } else {
                                Move::Normal {
                                    from,
                                    to,
                                    role: Pawn,
                                    capture: piece_at.role_at(to),
                                    promotion,
                                }
                            }
                        }
                    };

                    let to = match m {
                        Move::Normal { to, promotion, .. } => {
                            // If the target square is occupied, remove the captured piece.
                            if piece_at.ix(to).is_some() {
                                piece_at.remove(to);
                            }
                            // Update piece role if there's a promotion.
                            if let Some(promotion) = promotion {
                                role = promotion;
                            }
                            to
                        }
                        Move::EnPassant { to, .. } => {
                            let captured_square = if white_turn {
                                to.offset(-8).ok_or(ReadError::Offset {
                                    square: to,
                                    offset: -8,
                                })
                            } else {
                                to.offset(8).ok_or(ReadError::Offset {
                                    square: to,
                                    offset: 8,
                                })
                            }?;
                            piece_at.remove(captured_square);
                            to
                        }
                        Move::Castle { king, rook } => {
                            let (new_rook, new_king) = if rook < king {
                                (
                                    Square::from_coords(File::D, rook.rank()),
                                    Square::from_coords(File::C, king.rank()),
                                )
                            } else {
                                (
                                    Square::from_coords(File::F, rook.rank()),
                                    Square::from_coords(File::G, king.rank()),
                                )
                            };
                            let rook_ix = piece_at.ix(rook).unwrap();
                            piece_at.set(rook_ix, new_rook, Rook);
                            piece_at.clear(rook);
                            new_king
                        }
                        Move::Null => from,
                    };
                    piece_at.set(ix, to, role);
                    moves.push(AnnotatedMove {
                        m,
                        variations: Vec::new(),
                        nags: Vec::new(),
                        comment: None,
                    });
                    white_turn = !white_turn;
                }
            }
        }

        Ok(Variation {
            moves,
            initial_comment,
        })
    }

    fn read_comments(data: &mut &[u8], variation: &mut Variation) -> Result<(), std::io::Error> {
        if variation.initial_comment.is_some() {
            variation.initial_comment = Some(read_cstring(data)?);
        }
        for m in variation.moves.iter_mut() {
            if m.comment.is_some() {
                m.comment = Some(read_cstring(data)?);
            }
            if !m.variations.is_empty() {
                for child_variation in m.variations.iter_mut() {
                    Self::read_comments(data, child_variation)?;
                }
            }
        }
        Ok(())
    }
}

/**
This structure is a core part of SCID's chess logic, and we have to replicate it quite closely
because the move encoding is defined in terms of its internal state. Each side has (up to)
16 pieces, whose position and role are stored in the `piece_at` and `role` arrays, and piece_ix
contains the reverse mapping for the squares of the board, indicating which piece is on that
square.

The first sixteen places are the white pieces, and the next sixteen the black ones, with the kings
stored first in each half. If a piece is removed from the board that is not at the end of that
side's piece list, the piece at the end is moved into the freed-up slot, so that the arrays are
always compact.

All of this is important because SCID encodes moves differently based on the role of the moved
piece, and the moved piece is indicated by an index into the piece arrays.
*/
#[derive(Clone)]
struct PieceAt {
    piece_at: [Option<(Square, Role)>; 32],
    piece_ix: [Option<NonZeroU8>; 64],
    white_count: u8,
    black_count: u8,
}

impl PieceAt {
    fn new() -> Self {
        PieceAt {
            white_count: 0,
            black_count: 0,
            piece_at: [None; 32],
            piece_ix: [None; 64],
        }
    }

    fn add(&mut self, piece: Piece, sq: Square) {
        let (king, target) = if piece.color.is_white() {
            let t = self.white_count;
            self.white_count += 1;
            (0, t)
        } else {
            let t = 16 + self.black_count;
            self.black_count += 1;
            (16, t)
        };
        // The king must be in the first slot.
        if piece.role == King && target != king {
            let old = self.piece_at[king as usize].unwrap();
            let old_sq = old.0;
            // Place the king
            self.piece_at[king as usize] = Some((sq, piece.role));
            self.piece_ix[usize::from(sq)] = NonZeroU8::new(king + 1);
            // Update indexes for the piece previously in the king position.
            self.piece_at[target as usize] = Some(old);
            self.piece_ix[usize::from(old_sq)] = NonZeroU8::new(target + 1);
        } else {
            //self.role[target as usize] = Some(piece.role);
            self.piece_at[target as usize] = Some((sq, piece.role));
            self.piece_ix[usize::from(sq)] = NonZeroU8::new(target + 1);
        }
    }

    fn get(&self, ix: usize) -> Result<(Square, Role), ReadError> {
        self.piece_at[ix].ok_or(ReadError::MissingPieceAt)
    }

    fn ix(&self, sq: Square) -> Option<usize> {
        self.piece_ix[usize::from(sq)].map(|x| usize::from(x.get()) - 1)
    }

    fn set(&mut self, ix: usize, sq: Square, role: Role) {
        self.piece_at[ix] = Some((sq, role));
        self.piece_ix[usize::from(sq)] = NonZeroU8::new(ix as u8 + 1);
    }

    fn clear(&mut self, sq: Square) {
        let sq_usize = usize::from(sq);
        self.piece_ix[sq_usize] = None;
    }

    fn remove(&mut self, sq: Square) {
        let sq_ix = usize::from(sq);
        let taken = self.piece_ix[sq_ix].unwrap().get() - 1;

        // Clear square.
        self.piece_ix[sq_ix] = None;

        // Clear role and square fields, and move down if appropriate.
        if taken < 16 {
            self.white_count -= 1;
            if taken < self.white_count {
                self.piece_at[taken as usize] = self.piece_at[self.white_count as usize];
                self.piece_ix[usize::from(self.piece_at[self.white_count as usize].unwrap().0)] =
                    NonZeroU8::new(taken + 1);
            }
            self.piece_at[self.white_count as usize] = None;
        } else {
            self.black_count -= 1;
            if taken < self.black_count + 16 {
                self.piece_at[taken as usize] = self.piece_at[self.black_count as usize + 16];
                self.piece_ix
                    [usize::from(self.piece_at[self.black_count as usize + 16].unwrap().0)] =
                    NonZeroU8::new(taken + 1);
            }
            self.piece_at[self.black_count as usize + 16] = None;
        }
    }

    fn right_rook(&self, white: bool) -> Square {
        let rank = if white { Rank::First } else { Rank::Eighth };
        let right_of_king = self.piece_at[if white { 0 } else { 16 }]
            .unwrap()
            .0
            .offset(1)
            .unwrap() as usize;
        for sq in (right_of_king..=(Square::from_coords(File::H, rank) as usize)).rev() {
            if let Some(ix) = self.piece_ix[sq] {
                let ix = ix.get() - 1;
                if self.piece_at[ix as usize].map(|(_, r)| r) == Some(Rook) {
                    return Square::try_from(sq).unwrap();
                }
            }
        }
        panic!("Failed to find left rook")
    }

    fn left_rook(&self, white: bool) -> Square {
        let rank = if white { Rank::First } else { Rank::Eighth };
        let king = self.piece_at[if white { 0 } else { 16 }].unwrap().0 as usize;
        for sq in (Square::from_coords(File::A, rank) as usize)..king {
            if let Some(ix) = self.piece_ix[sq] {
                let ix = ix.get() - 1;
                if self.piece_at[ix as usize].map(|(_, r)| r) == Some(Rook) {
                    return Square::try_from(sq).unwrap();
                }
            }
        }
        panic!("Failed to find right rook")
    }

    fn role_at(&self, square: Square) -> Option<Role> {
        self.piece_ix[square as usize]
            .and_then(|ix| self.piece_at[ix.get() as usize - 1].map(|(_, r)| r))
    }
}

impl Default for PieceAt {
    fn default() -> Self {
        PieceAt {
            white_count: 16,
            black_count: 16,
            #[rustfmt::skip]
            piece_at: [
                // White
                Some((E1, King)), Some((A1, Rook)), Some((B1, Knight)), Some((C1, Bishop)), Some((D1, Queen)), Some((F1, Bishop)), Some((G1, Knight)), Some((H1, Rook)),
                Some((A2, Pawn)), Some((B2, Pawn)), Some((C2, Pawn)), Some((D2, Pawn)), Some((E2, Pawn)), Some((F2, Pawn)), Some((G2, Pawn)), Some((H2, Pawn)),
                // Black
                Some((E8, King)), Some((A8, Rook)), Some((B8, Knight)), Some((C8, Bishop)), Some((D8, Queen)), Some((F8, Bishop)), Some((G8, Knight)), Some((H8, Rook)),
                Some((A7, Pawn)), Some((B7, Pawn)), Some((C7, Pawn)), Some((D7, Pawn)), Some((E7, Pawn)), Some((F7, Pawn)), Some((G7, Pawn)), Some((H7, Pawn)),
            ],
            #[rustfmt::skip]
            piece_ix: [
                NonZeroU8::new(2), NonZeroU8::new(3), NonZeroU8::new(4), NonZeroU8::new(5), NonZeroU8::new(1), NonZeroU8::new(6), NonZeroU8::new(7), NonZeroU8::new(8),
                NonZeroU8::new(9), NonZeroU8::new(10), NonZeroU8::new(11), NonZeroU8::new(12), NonZeroU8::new(13), NonZeroU8::new(14), NonZeroU8::new(15), NonZeroU8::new(16),
                None, None, None, None, None, None, None, None,
                None, None, None, None, None, None, None, None,
                None, None, None, None, None, None, None, None,
                None, None, None, None, None, None, None, None,
                NonZeroU8::new(25), NonZeroU8::new(26), NonZeroU8::new(27), NonZeroU8::new(28), NonZeroU8::new(29), NonZeroU8::new(30), NonZeroU8::new(31), NonZeroU8::new(32),
                NonZeroU8::new(18), NonZeroU8::new(19), NonZeroU8::new(20), NonZeroU8::new(21), NonZeroU8::new(17), NonZeroU8::new(22), NonZeroU8::new(23), NonZeroU8::new(24),
            ],
        }
    }
}
