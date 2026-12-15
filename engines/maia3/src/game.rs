//! A chess position with its history, in the form the network reads.

use crate::net::{HISTORY, MOVES, PLANES, PROMOTION_PIECES, SQUARES};
use shakmaty::{
    fen::Fen, uci::UciMove, CastlingMode, Chess, Color, FromSetup as _, Move, Position as _, Role,
    Square,
};

/// One position as flags per square and piece, seen from its side to move.
type Board = Vec<f32>;

pub struct Game {
    position: Chess,
    /// Oldest first, at most `HISTORY` entries, the last one is `position`.
    boards: Vec<Board>,
}

impl Default for Game {
    fn default() -> Self {
        Self::new(Chess::default())
    }
}

impl Game {
    fn new(position: Chess) -> Self {
        let boards = vec![board(&position)];
        Self { position, boards }
    }

    /// Reads what follows `position` in UCI. Moves after the first illegal one are left out.
    pub fn parse(arguments: &str) -> Option<Self> {
        let (root, moves) = match arguments.split_once("moves") {
            Some((root, moves)) => (root.trim(), moves),
            None => (arguments.trim(), ""),
        };
        let mut game = if root == "startpos" {
            Self::default()
        } else {
            let fen: Fen = root.strip_prefix("fen")?.trim().parse().ok()?;
            let setup = fen.into_setup();
            let mode = CastlingMode::detect(&setup);
            Self::new(match Chess::from_setup(setup, mode) {
                Ok(position) => position,
                Err(error) => error.ignore_too_much_material().ok()?,
            })
        };
        for uci in moves.split_whitespace() {
            let Some(m) = uci
                .parse::<UciMove>()
                .ok()
                .and_then(|uci| uci.to_move(&game.position).ok())
            else {
                break;
            };
            game = game.after(&m);
        }
        Some(game)
    }

    pub fn position(&self) -> &Chess {
        &self.position
    }

    pub fn after(&self, m: &Move) -> Self {
        let mut position = self.position.clone();
        position.play_unchecked(m);
        let skip = (self.boards.len() + 1).saturating_sub(HISTORY);
        let mut boards = self.boards[skip..].to_vec();
        boards.push(board(&position));
        Self { position, boards }
    }

    /// The network input: for each square its flags in every history position, oldest first. A
    /// shorter history repeats its first position.
    pub fn planes(&self) -> Vec<f32> {
        let missing = HISTORY - self.boards.len();
        let mut planes = Vec::with_capacity(SQUARES * PLANES * HISTORY);
        for square in 0..SQUARES {
            for slot in 0..HISTORY {
                let board = &self.boards[slot.saturating_sub(missing)];
                planes.extend_from_slice(&board[square * PLANES..][..PLANES]);
            }
        }
        planes
    }
}

fn board(position: &Chess) -> Board {
    let turn = position.turn();
    let mut flags = vec![0.0; SQUARES * PLANES];
    for (square, piece) in position.board().clone() {
        let plane = piece.role as usize - 1 + if piece.color == turn { 0 } else { PLANES / 2 };
        flags[seen_from(turn, square) * PLANES + plane] = 1.0;
    }
    flags
}

/// The square's index when the board is turned so that `turn` plays up the board.
fn seen_from(turn: Color, square: Square) -> usize {
    turn.fold_wb(square, square.flip_vertical()) as usize
}

/// The entry of the network's move table for a legal move.
pub fn move_index(turn: Color, m: &Move) -> usize {
    // The table knows castling as the king's two-square move.
    let target = match m {
        Move::Castle { king, rook } => {
            let side = if rook > king {
                shakmaty::CastlingSide::KingSide
            } else {
                shakmaty::CastlingSide::QueenSide
            };
            side.king_to(turn)
        }
        _ => m.to(),
    };
    let from = m.from().map_or(0, |from| seen_from(turn, from));
    let to = seen_from(turn, target);
    let index = match m.promotion() {
        Some(role) => {
            let piece = match role {
                Role::Queen => 0,
                Role::Rook => 1,
                Role::Bishop => 2,
                _ => 3,
            };
            SQUARES * SQUARES + ((from % 8) * 8 + to % 8) * PROMOTION_PIECES + piece
        }
        None => from * SQUARES + to,
    };
    debug_assert!(index < MOVES);
    index
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_positions_and_stops_at_an_illegal_move() {
        let game = Game::parse("startpos moves e2e4 e7e5 e4e5 g1f3").unwrap();
        assert_eq!(game.position().fullmoves().get(), 2);
        assert_eq!(game.boards.len(), 3);
        assert!(Game::parse("fen nonsense").is_none());
        assert!(Game::parse("").is_none());
    }

    #[test]
    fn keeps_the_newest_eight_positions() {
        let game =
            Game::parse("startpos moves g1f3 g8f6 f3g1 f6g8 g1f3 g8f6 f3g1 f6g8 e2e4").unwrap();
        assert_eq!(game.boards.len(), HISTORY);
        assert_eq!(game.boards[HISTORY - 1], board(game.position()));
    }

    #[test]
    fn castling_uses_the_kings_target_for_either_spelling() {
        let fen = "fen r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1";
        let game = Game::parse(fen).unwrap();
        for uci in ["e8g8", "e8h8"] {
            let m = uci
                .parse::<UciMove>()
                .unwrap()
                .to_move(game.position())
                .unwrap();
            // Black's e8g8 is e1g1 once the board is turned.
            assert_eq!(move_index(Color::Black, &m), 4 * 64 + 6);
        }
    }
}
