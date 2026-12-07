//! The closed catalogue of endgame families and techniques.
//!
//! Every stored position is canonical: the attacker is White and the trainee is to move, so an
//! attacker technique stores White-to-move positions and a defender technique Black-to-move ones.
//! Pawn positions are stored with the pawn on files a to d; the other half is reached by the
//! left-right mirror when an exercise is picked.

use serde::{Deserialize, Serialize};
use shakmaty::{
    Bitboard, Board, ByColor, CastlingMode, Chess, Color, FromSetup, Piece, Position, Role, Setup,
    Square,
};
#[cfg(test)]
use shakmaty::{File, Rank};
use specta::Type;
use std::num::NonZeroU32;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum EndgameRole {
    Attacker,
    Defender,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum EndgameFamily {
    KingPawnKing,
    QueenPawn,
    RookPawn,
    BishopKnightMate,
    QueenRook,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum EndgameTechnique {
    PawnWin,
    PawnHold,
    QueenPawnWin,
    QueenPawnHold,
    RookPawnWin,
    RookPawnHold,
    BishopKnightMate,
    QueenRookWin,
}

/// The built-in set's id: every table with at most four pieces, embedded in the binary.
pub const BUILT_IN_SET: &str = "builtin";

pub const FAMILIES: [EndgameFamily; 5] = [
    EndgameFamily::KingPawnKing,
    EndgameFamily::QueenPawn,
    EndgameFamily::RookPawn,
    EndgameFamily::BishopKnightMate,
    EndgameFamily::QueenRook,
];

/// The families the catalogue offers, in display order.
pub fn families() -> Vec<EndgameFamily> {
    FAMILIES.to_vec()
}

#[cfg(test)]
pub const TECHNIQUES: [EndgameTechnique; 8] = [
    EndgameTechnique::PawnWin,
    EndgameTechnique::PawnHold,
    EndgameTechnique::QueenPawnWin,
    EndgameTechnique::QueenPawnHold,
    EndgameTechnique::RookPawnWin,
    EndgameTechnique::RookPawnHold,
    EndgameTechnique::BishopKnightMate,
    EndgameTechnique::QueenRookWin,
];

const W: Color = Color::White;
const B: Color = Color::Black;

impl EndgameFamily {
    /// The pieces in their stored order, attacker first.
    pub fn pieces(self) -> &'static [(Color, Role)] {
        match self {
            Self::KingPawnKing => &[(W, Role::King), (W, Role::Pawn), (B, Role::King)],
            Self::QueenPawn => &[
                (W, Role::King),
                (W, Role::Queen),
                (B, Role::King),
                (B, Role::Pawn),
            ],
            Self::RookPawn => &[
                (W, Role::King),
                (W, Role::Rook),
                (B, Role::King),
                (B, Role::Pawn),
            ],
            Self::BishopKnightMate => &[
                (W, Role::King),
                (W, Role::Bishop),
                (W, Role::Knight),
                (B, Role::King),
            ],
            Self::QueenRook => &[
                (W, Role::King),
                (W, Role::Queen),
                (B, Role::King),
                (B, Role::Rook),
            ],
        }
    }

    #[cfg(test)]
    pub fn has_pawn(self) -> bool {
        self.pieces().iter().any(|(_, role)| *role == Role::Pawn)
    }

    pub fn techniques(self) -> &'static [EndgameTechnique] {
        use EndgameTechnique as T;
        match self {
            Self::KingPawnKing => &[T::PawnWin, T::PawnHold],
            Self::QueenPawn => &[T::QueenPawnWin, T::QueenPawnHold],
            Self::RookPawn => &[T::RookPawnWin, T::RookPawnHold],
            Self::BishopKnightMate => &[T::BishopKnightMate],
            Self::QueenRook => &[T::QueenRookWin],
        }
    }

    /// The family whose material, in either colour orientation, is the position's material.
    pub fn of_board(board: &Board) -> Option<(Self, Color)> {
        FAMILIES.into_iter().find_map(|family| {
            [Color::White, Color::Black]
                .into_iter()
                .find(|&attacker| family.material_matches(board, attacker))
                .map(|attacker| (family, attacker))
        })
    }

    fn material_matches(self, board: &Board, attacker: Color) -> bool {
        let mut expected = ByColor::<[u8; 6]>::default();
        for &(color, role) in self.pieces() {
            let color = if attacker == Color::White {
                color
            } else {
                !color
            };
            expected.get_mut(color)[role as usize - 1] += 1;
        }
        Color::ALL.into_iter().all(|color| {
            Role::ALL.into_iter().all(|role| {
                (board.by_piece(Piece { color, role }).count() as u8)
                    == expected.get(color)[role as usize - 1]
            })
        })
    }
}

impl EndgameTechnique {
    pub fn family(self) -> EndgameFamily {
        use EndgameFamily as F;
        match self {
            Self::PawnWin | Self::PawnHold => F::KingPawnKing,
            Self::QueenPawnWin | Self::QueenPawnHold => F::QueenPawn,
            Self::RookPawnWin | Self::RookPawnHold => F::RookPawn,
            Self::BishopKnightMate => F::BishopKnightMate,
            Self::QueenRookWin => F::QueenRook,
        }
    }

    pub fn role(self) -> EndgameRole {
        match self {
            Self::PawnWin
            | Self::QueenPawnWin
            | Self::RookPawnWin
            | Self::BishopKnightMate
            | Self::QueenRookWin => EndgameRole::Attacker,
            Self::PawnHold | Self::QueenPawnHold | Self::RookPawnHold => EndgameRole::Defender,
        }
    }

    /// The stable id written into pool files and file names.
    pub fn id(self) -> &'static str {
        match self {
            Self::PawnWin => "pawn-win",
            Self::PawnHold => "pawn-hold",
            Self::QueenPawnWin => "queen-pawn-win",
            Self::QueenPawnHold => "queen-pawn-hold",
            Self::RookPawnWin => "rook-pawn-win",
            Self::RookPawnHold => "rook-pawn-hold",
            Self::BishopKnightMate => "bishop-knight-mate",
            Self::QueenRookWin => "queen-rook-win",
        }
    }

    #[cfg(test)]
    /// Whether canonical squares (in the family's piece order) satisfy the technique's geometry.
    /// Material, legality and the tablebase result are checked elsewhere.
    pub fn admits(self, squares: &[Square]) -> bool {
        let pieces = self.family().pieces();
        let at = |color: Color, role: Role| {
            pieces
                .iter()
                .position(|&piece| piece == (color, role))
                .map(|index| squares[index])
        };
        match self {
            Self::QueenPawnWin | Self::QueenPawnHold => {
                at(B, Role::Pawn).is_some_and(|pawn| pawn.rank() == Rank::Second)
            }
            Self::PawnWin
            | Self::PawnHold
            | Self::RookPawnWin
            | Self::RookPawnHold
            | Self::BishopKnightMate
            | Self::QueenRookWin => true,
        }
    }
}

/// The canonical trainee colour of a role: the attacker is White.
pub fn canonical_trainee(role: EndgameRole) -> Color {
    match role {
        EndgameRole::Attacker => Color::White,
        EndgameRole::Defender => Color::Black,
    }
}

/// Builds the position for canonical squares, or `None` when it is not a legal position.
pub fn position_from_squares(
    family: EndgameFamily,
    squares: &[Square],
    turn: Color,
) -> Option<Chess> {
    let pieces = family.pieces();
    if squares.len() != pieces.len() {
        return None;
    }
    let mut board = Board::empty();
    let mut occupied = Bitboard::EMPTY;
    for (&(color, role), &square) in pieces.iter().zip(squares) {
        if occupied.contains(square) {
            return None;
        }
        occupied.add(square);
        board.set_piece_at(square, Piece { color, role });
    }
    let setup = Setup {
        board,
        promoted: Bitboard::EMPTY,
        pockets: None,
        turn,
        castling_rights: Bitboard::EMPTY,
        ep_square: None,
        remaining_checks: None,
        halfmoves: 0,
        fullmoves: NonZeroU32::MIN,
    };
    Chess::from_setup(setup, CastlingMode::Standard).ok()
}

#[cfg(test)]
/// The squares of a position in the family's piece order, or `None` if the material differs.
pub fn squares_of(family: EndgameFamily, board: &Board) -> Option<Vec<Square>> {
    let mut squares = Vec::with_capacity(family.pieces().len());
    for &(color, role) in family.pieces() {
        let set = board.by_piece(Piece { color, role });
        if set.count() != 1 {
            return None;
        }
        squares.push(set.first()?);
    }
    (squares.len() as u32 == board.occupied().count() as u32).then_some(squares)
}

#[cfg(test)]
/// The stored form of canonical squares: pawn families keep the pawn on files a to d; pawnless
/// families keep the smaller of the squares and their left-right mirror.
pub fn stored_form(family: EndgameFamily, squares: &[Square]) -> Vec<Square> {
    let mirrored: Vec<Square> = squares
        .iter()
        .map(|square| square.flip_horizontal())
        .collect();
    if family.has_pawn() {
        let pawn = family
            .pieces()
            .iter()
            .position(|(_, role)| *role == Role::Pawn)
            .map(|index| squares[index]);
        if pawn.is_some_and(|pawn| pawn.file() >= File::E) {
            return mirrored;
        }
        return squares.to_vec();
    }
    let key = |squares: &[Square]| {
        squares
            .iter()
            .map(|square| u8::from(*square))
            .collect::<Vec<_>>()
    };
    if key(&mirrored) < key(squares) {
        mirrored
    } else {
        squares.to_vec()
    }
}

/// No catalogue position has castling rights; checked once so a later change cannot slip in.
pub fn has_no_castling(position: &Chess) -> bool {
    position.castles().castling_rights().is_empty()
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::endgame::tables::tests::position;

    /// M6 of the plan: every reference position with its technique (attacker is White).
    pub(crate) const REFERENCES: [(EndgameTechnique, &str); 8] = [
        (EndgameTechnique::PawnWin, "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1"),
        (EndgameTechnique::PawnHold, "8/4k3/8/8/3KP3/8/8/8 b - - 0 1"),
        // The plan's M6 queen-pawn references are trivial under the grade (1.Qc3 forces a
        // promotion into a lost ending; 1...a1=Q is the only move and draws at once), so these
        // pool members replace them.
        (
            EndgameTechnique::QueenPawnWin,
            "8/4Q3/5K2/8/8/8/3p4/2k5 w - - 0 1",
        ),
        (
            EndgameTechnique::QueenPawnHold,
            "8/8/8/6K1/1Q6/4k3/2p5/8 b - - 0 1",
        ),
        (
            EndgameTechnique::RookPawnWin,
            "8/8/K7/2k5/3p4/8/8/6R1 w - - 0 1",
        ),
        (
            EndgameTechnique::RookPawnHold,
            "8/2K5/5R2/2p5/8/8/4k3/8 b - - 0 1",
        ),
        (
            EndgameTechnique::BishopKnightMate,
            "8/8/8/4k3/8/8/8/KBN5 w - - 0 1",
        ),
        (
            EndgameTechnique::QueenRookWin,
            "8/8/8/4k3/4r3/8/8/K6Q w - - 0 1",
        ),
    ];

    #[test]
    fn every_reference_position_satisfies_its_technique_and_role() {
        for (technique, fen) in REFERENCES {
            let position = position(fen);
            let family = technique.family();
            let squares = squares_of(family, position.board()).expect(fen);
            assert!(technique.admits(&squares), "{fen} is not a {technique:?}");
            assert_eq!(
                position.turn(),
                canonical_trainee(technique.role()),
                "{fen}"
            );
            assert_eq!(
                EndgameFamily::of_board(position.board()),
                Some((family, Color::White)),
                "{fen}"
            );
            assert!(family.techniques().contains(&technique));
        }
    }

    #[test]
    fn the_queen_pawn_techniques_need_the_pawn_on_its_seventh_rank() {
        let squares = squares_of(
            EndgameFamily::QueenPawn,
            position("7Q/8/8/8/8/1K2p3/8/3k4 w - - 0 1").board(),
        )
        .unwrap();
        assert!(!EndgameTechnique::QueenPawnWin.admits(&squares));
    }

    #[test]
    fn material_identifies_the_family_in_both_colour_orientations() {
        let flipped = position("8/4p3/8/8/8/8/8/4k2K b - - 0 1");
        assert_eq!(
            EndgameFamily::of_board(flipped.board()),
            Some((EndgameFamily::KingPawnKing, Color::Black))
        );
        assert_eq!(
            EndgameFamily::of_board(position("8/8/8/8/8/8/4PP2/k3K3 w - - 0 1").board()),
            None
        );
    }

    #[test]
    fn the_stored_form_keeps_the_pawn_on_the_queenside() {
        let squares = squares_of(
            EndgameFamily::KingPawnKing,
            position("4k3/8/8/8/8/8/6P1/4K3 w - - 0 1").board(),
        )
        .unwrap();
        let stored = stored_form(EndgameFamily::KingPawnKing, &squares);
        assert_eq!(stored[1], Square::B2);
        assert_eq!(stored_form(EndgameFamily::KingPawnKing, &stored), stored);
        let pawnless = squares_of(
            EndgameFamily::QueenRook,
            position("8/8/8/4k3/4r3/8/8/K6Q w - - 0 1").board(),
        )
        .unwrap();
        let once = stored_form(EndgameFamily::QueenRook, &pawnless);
        let mirrored: Vec<Square> = pawnless
            .iter()
            .map(|square| square.flip_horizontal())
            .collect();
        assert_eq!(stored_form(EndgameFamily::QueenRook, &mirrored), once);
    }

    #[test]
    fn squares_build_only_legal_positions() {
        let family = EndgameFamily::KingPawnKing;
        assert!(
            position_from_squares(family, &[Square::E1, Square::E2, Square::E8], Color::White)
                .is_some()
        );
        // Kings touching.
        assert!(
            position_from_squares(family, &[Square::E1, Square::E4, Square::E2], Color::White)
                .is_none()
        );
        // Pawn on the first rank.
        assert!(
            position_from_squares(family, &[Square::E1, Square::A1, Square::E8], Color::White)
                .is_none()
        );
        // Two pieces on one square.
        assert!(
            position_from_squares(family, &[Square::E1, Square::E1, Square::E8], Color::White)
                .is_none()
        );
    }
}
