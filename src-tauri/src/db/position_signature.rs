//! The irreversible signature of a position: what stays fixed between two irreversible moves.
//!
//! A signature is the pawn placement of both colours plus each colour's knight, bishop, rook and
//! queen counts. Only a pawn move, a capture or a promotion changes it, so every game whose mainline
//! reaches a position passes through that position's signature at the same ply. The search index
//! lists, per signature, the games that pass through it (`search_index` signature segments), and an
//! exact position query replays only those games.
//!
//! The depth orders signatures along a game: it is unchanged by a reversible move and strictly
//! larger after every irreversible one (a pawn push raises the pawn's advance, a capture removes a
//! piece, a captured pawn of advance `a ≤ 5` gives up `a` and adds 6, a promotion trades advance 5
//! for 6). So a game records every signature it passes with depth `≤ K` by replaying until its first
//! depth above `K`, and a query whose depth is `≤ K` finds every game that reaches it.

use shakmaty::{Bitboard, Board, Color, Move, Role};

/// One position's signature key and depth. The key is a 64-bit mix of the signature: two different
/// signatures may share a key, which only adds games to a list that the replay then rejects.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct PositionSignature {
    pub(crate) key: u64,
    pub(crate) depth: u16,
}

const PIECE_ROLES: [Role; 4] = [Role::Knight, Role::Bishop, Role::Rook, Role::Queen];

/// SplitMix64's finaliser, used to fold the signature's three words into one key.
fn mix(state: u64, value: u64) -> u64 {
    let mut z = (state ^ value).wrapping_add(0x9E37_79B9_7F4A_7C15);
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    z ^ (z >> 31)
}

fn count(bitboard: Bitboard) -> i32 {
    // A board has 64 squares, so the count always fits.
    i32::try_from(bitboard.count()).unwrap_or(i32::MAX)
}

/// A pawn move, a capture or a promotion: the moves after which no earlier position can recur,
/// and the only moves that change a signature.
pub(crate) fn is_irreversible(played: &Move) -> bool {
    played.is_capture() || played.role() == Role::Pawn || played.is_promotion()
}

pub(crate) fn signature(board: &Board) -> PositionSignature {
    let white_pawns = board.pawns() & board.white();
    let black_pawns = board.pawns() & board.black();
    let mut counts = 0_u64;
    for color in [Color::White, Color::Black] {
        for role in PIECE_ROLES {
            // A count of 16 or more cannot occur on a legal board; masking keeps the word defined.
            counts = (counts << 5) | (board.by_piece(role.of(color)).count() as u64 & 0x1F);
        }
    }
    let key = mix(mix(mix(0, white_pawns.0), black_pawns.0), counts);

    let advance = white_pawns
        .into_iter()
        .map(|square| i32::from(square.rank() as u8) - 1)
        .chain(
            black_pawns
                .into_iter()
                .map(|square| 6 - i32::from(square.rank() as u8)),
        )
        .sum::<i32>();
    let pawns = count(board.pawns());
    let pieces = count(board.occupied());
    let depth = (32 - pieces) + advance + 6 * (16 - pawns);
    PositionSignature {
        key,
        // Only a custom start position can leave this range. Clamped depths still never decrease
        // along a game, and a clamped depth exceeds a bound exactly when the raw one does.
        depth: u16::try_from(depth.max(0)).unwrap_or(u16::MAX),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use shakmaty::{fen::Fen, Chess, Position};

    fn position(fen: &str) -> Chess {
        let setup = Fen::from_ascii(fen.as_bytes()).unwrap().into_setup();
        crate::db::encoding::database_setup_to_chess(setup).unwrap()
    }

    /// Every legal move from `chess` keeps the signature when it is reversible and raises the depth
    /// when it is not.
    fn check_every_move(chess: &Chess) {
        let before = signature(chess.board());
        for m in chess.legal_moves() {
            let mut next = chess.clone();
            next.play_unchecked(&m);
            let after = signature(next.board());
            let irreversible = m.is_capture() || m.role() == Role::Pawn || m.is_promotion();
            if irreversible {
                assert!(
                    after.depth > before.depth,
                    "{m:?} from {before:?} to {after:?}"
                );
                assert_ne!(after.key, before.key, "{m:?}");
            } else {
                assert_eq!(after, before, "{m:?}");
            }
        }
    }

    #[test]
    fn the_start_position_has_depth_zero() {
        assert_eq!(signature(Chess::default().board()).depth, 0);
    }

    #[test]
    fn reversible_moves_keep_and_irreversible_moves_raise_the_signature() {
        for fen in [
            "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
            // Castling both ways for both sides, captures of pieces and pawns.
            "r3k2r/ppp2ppp/2n1bn2/3pp3/2B1P1b1/2NP1N2/PPP2PPP/R3K2R w KQkq - 0 8",
            // En passant.
            "rnbqkbnr/ppp1p1pp/8/3pPp2/8/8/PPPP1PPP/RNBQKBNR w KQkq f6 0 3",
            // Promotion with and without capture, under-promotion.
            "r3k3/1P6/8/8/8/8/6p1/4K2R w Kq - 0 1",
            "r3k3/1P6/8/8/8/8/6p1/4K2R b Kq - 0 1",
            // Chess960 castling: king and rook moves stay reversible.
            "bqnb1rkr/pp3ppp/3ppn2/2p5/5P2/P2P4/NPP1P1PP/BQ1BNRKR w HFhf - 2 9",
            // A custom start with unusual material.
            "4k3/8/8/8/8/8/QQQQ4/4K3 w - - 0 1",
        ] {
            check_every_move(&position(fen));
        }
    }

    #[test]
    fn random_games_raise_the_depth_on_every_irreversible_move() {
        // A fixed linear congruential sequence picks the moves, so the test is reproducible.
        let mut state = 0x2545_F491_4F6C_DD1D_u64;
        for _ in 0..200 {
            let mut chess = Chess::default();
            for _ in 0..200 {
                let moves = chess.legal_moves();
                if moves.is_empty() {
                    break;
                }
                check_every_move(&chess);
                state = state
                    .wrapping_mul(6_364_136_223_846_793_005)
                    .wrapping_add(1_442_695_040_888_963_407);
                let m = moves[(state >> 33) as usize % moves.len()].clone();
                chess.play_unchecked(&m);
            }
        }
    }

    #[test]
    fn positions_with_different_pawns_or_material_have_different_keys() {
        let start = signature(Chess::default().board());
        let e4 = signature(
            position("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1").board(),
        );
        let d4 = signature(
            position("rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1").board(),
        );
        let knight_moved = signature(
            position("rnbqkbnr/pppppppp/8/8/8/5N2/PPPPPPPP/RNBQKB1R b KQkq - 1 1").board(),
        );
        assert_ne!(start.key, e4.key);
        assert_ne!(e4.key, d4.key);
        assert_eq!(start, knight_moved);
        assert_eq!(e4.depth, 2);
    }

    /// Same pawns, different pieces: only the piece counts tell the signatures apart.
    #[test]
    fn positions_with_the_same_pawns_and_different_pieces_have_different_keys() {
        let keys = [
            "4k3/pppppppp/8/8/8/8/PPPPPPPP/4K3 w - - 0 1",
            "4k3/pppppppp/8/8/8/8/PPPPPPPP/3QK3 w - - 0 1",
            "4k3/pppppppp/8/8/8/8/PPPPPPPP/3RK3 w - - 0 1",
            "4k3/pppppppp/8/8/8/8/PPPPPPPP/3NK3 w - - 0 1",
            "4k3/pppppppp/8/8/8/8/PPPPPPPP/3BK3 w - - 0 1",
            "3qk3/pppppppp/8/8/8/8/PPPPPPPP/4K3 w - - 0 1",
        ]
        .map(|fen| signature(position(fen).board()).key);
        for (i, a) in keys.iter().enumerate() {
            for b in &keys[i + 1..] {
                assert_ne!(a, b);
            }
        }
    }
}
