//! Judging one trainee move. Stateless: the start position and the whole move list are the input,
//! so a take-back is just a shorter list.

use serde::{Deserialize, Serialize};
use shakmaty::{CastlingMode, Chess, Color, Move, Position, Role};
use shakmaty_syzygy::SyzygyError;
use specta::Type;

use super::catalogue::EndgameRole;
use super::grade::{after, changes_material, GradeError, Search, LOOKAHEAD_PLIES};
use super::tables::{Tables, Value};

/// The longest move list a judgement replays.
pub const MAX_JUDGED_PLIES: usize = 1_000;
/// Plies without a capture or pawn move after which the fifty-move rule draws.
const FIFTY_MOVE_PLIES: u32 = 100;
/// Trainee moves after which a held defender exercise is solved (Felix, 2026-12-08, feedback row
/// 64: "a cap of about 40 of your moves").
const DEFENDER_MOVE_LIMIT: usize = 40;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum EndgameThrownReason {
    // The attacker's move gives up the win.
    WinLost,
    // The defender's move loses.
    DrawLost,
    // The move repeats the position for the third time.
    Repetition,
    // The move lets the opponent repeat the position for the third time.
    AllowsRepetition,
    // The move reaches the fifty-move rule.
    FiftyMoves,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum EndgameSecuredReason {
    Checkmate,
    // The material changed and the result is still the expected one.
    MaterialChanged,
    Stalemate,
    InsufficientMaterial,
    Repetition,
    FiftyMoves,
    // The opponent has no reply left that forces a precise move or leaves a losing one.
    NoTestLeft,
    // The defender held the draw for DEFENDER_MOVE_LIMIT moves.
    MoveLimit,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Judgement {
    Thrown {
        reason: EndgameThrownReason,
        correct_move: Option<Move>,
    },
    Secured {
        reason: EndgameSecuredReason,
        reply: Option<Move>,
    },
    Continue {
        reply: Move,
    },
}

#[derive(Debug)]
pub enum JudgeError {
    InvalidInput(String),
    Probe(SyzygyError),
    /// The tables contradict themselves.
    Tables(String),
}

impl From<SyzygyError> for JudgeError {
    fn from(error: SyzygyError) -> Self {
        Self::Probe(error)
    }
}

impl From<GradeError> for JudgeError {
    fn from(error: GradeError) -> Self {
        match error {
            GradeError::Probe(error) => Self::Probe(error),
            // The judge's look-ahead has no budget; an inconsistency is a table failure.
            other => Self::Tables(other.to_string()),
        }
    }
}

fn invalid(message: impl Into<String>) -> JudgeError {
    JudgeError::InvalidInput(message.into())
}

/// Positions since the last zeroing move, for threefold repetition. Endgame positions here have
/// no castling rights and at most one pawn, so board and side to move identify a position.
#[derive(Clone, Default)]
struct History {
    seen: Vec<(shakmaty::Board, Color)>,
}

impl History {
    fn push(&mut self, position: &Chess, zeroing: bool) {
        if zeroing {
            self.seen.clear();
        }
        self.seen.push((position.board().clone(), position.turn()));
    }

    /// How often `position` occurs in the history.
    fn count(&self, position: &Chess) -> usize {
        self.seen
            .iter()
            .filter(|(board, turn)| *turn == position.turn() && board == position.board())
            .count()
    }
}

pub(super) fn uci(chess_move: &Move) -> String {
    chess_move.to_uci(CastlingMode::Standard).to_string()
}

fn expected(role: EndgameRole) -> Value {
    match role {
        EndgameRole::Attacker => Value::Win,
        EndgameRole::Defender => Value::Draw,
    }
}

/// A draw by rule once `position` was reached: its third occurrence, counting itself (`history`
/// already holds it), or the fifty-move rule.
fn draw_by_rule(position: &Chess, history: &History) -> Option<EndgameSecuredReason> {
    if position.is_checkmate() {
        return None;
    }
    if history.count(position) >= 3 {
        return Some(EndgameSecuredReason::Repetition);
    }
    if position.halfmoves() >= FIFTY_MOVE_PLIES {
        return Some(EndgameSecuredReason::FiftyMoves);
    }
    None
}

/// Ascending order is preference.
type CorrectRank = (bool, u8, u32, bool, String);

/// The place of a correct `chess_move` of `role`, whose way to the result has the rank `way`, among
/// the moves the trainee may be shown. An underpromotion is a trick, shown only when it is needed:
/// the attacker's comes after a move with an equal way, the defender's after every other move. Then
/// UCI order decides.
fn correct_rank(role: EndgameRole, way: (u8, u32), chess_move: &Move) -> CorrectRank {
    let underpromotes = chess_move
        .promotion()
        .is_some_and(|piece| piece != Role::Queen);
    let last_resort = underpromotes && role == EndgameRole::Defender;
    (last_resort, way.0, way.1, underpromotes, uci(chess_move))
}

struct Judge<'t> {
    tables: &'t Tables,
    role: EndgameRole,
}

impl Judge<'_> {
    /// Whether the trainee's `chess_move` from `before` is thrown, and why. For the attacker a
    /// draw by rule on the move is named first, then a lost value, then a reply that repeats the
    /// position a third time. A reply reaching the fifty-move rule needs no check of its own: the
    /// clock-aware value already counts such a win as a draw. Where rounded DTZ makes that value
    /// uncertain it counts as a win; across 16,000 pool positions and their colour flips at that
    /// edge, every reply still left a won position (Phase 1 review, 2026-12-07).
    fn thrown(
        &self,
        before: &Chess,
        chess_move: &Move,
        history: &History,
    ) -> Result<Option<EndgameThrownReason>, JudgeError> {
        let position = after(before, chess_move);
        let mut history = history.clone();
        history.push(&position, chess_move.is_zeroing());
        if self.role == EndgameRole::Attacker {
            match draw_by_rule(&position, &history) {
                Some(EndgameSecuredReason::Repetition) => {
                    return Ok(Some(EndgameThrownReason::Repetition))
                }
                Some(_) => return Ok(Some(EndgameThrownReason::FiftyMoves)),
                None => {}
            }
        }
        let value = self
            .tables
            .value(&position, changes_material(chess_move))?
            .negate();
        if value < expected(self.role) {
            return Ok(Some(match self.role {
                EndgameRole::Attacker => EndgameThrownReason::WinLost,
                EndgameRole::Defender => EndgameThrownReason::DrawLost,
            }));
        }
        if self.role == EndgameRole::Defender || position.is_checkmate() {
            return Ok(None);
        }
        for reply in position.legal_moves() {
            let answered = after(&position, &reply);
            if answered.is_checkmate() || reply.is_zeroing() {
                continue;
            }
            if history.count(&answered) >= 2 {
                return Ok(Some(EndgameThrownReason::AllowsRepetition));
            }
        }
        Ok(None)
    }

    /// The first move by [`correct_rank`] from `before` that is not itself thrown. The attacker's way
    /// is mate, then a material change, then the shortest way to the next zeroing move; the
    /// defender's is a move that secures the draw at once, then any other.
    fn correct_move(&self, before: &Chess, history: &History) -> Result<Option<Move>, JudgeError> {
        let mut candidates: Vec<(CorrectRank, Move)> = Vec::new();
        for chess_move in before.legal_moves() {
            if self.thrown(before, &chess_move, history)?.is_some() {
                continue;
            }
            let position = after(before, &chess_move);
            let rank = match self.role {
                EndgameRole::Attacker => {
                    if position.is_checkmate() {
                        (0, 0)
                    } else if changes_material(&chess_move) {
                        (1, 0)
                    } else if chess_move.is_zeroing() {
                        // The pawn move is the next zeroing move itself. The distance after it
                        // counts towards the one after that, and ranking by it lets king moves
                        // win for ever: the shown moves then shuffle into a repetition.
                        (2, 0)
                    } else {
                        (2, self.tables.distance_to_zeroing(&position)?)
                    }
                }
                EndgameRole::Defender => {
                    let secures = changes_material(&chess_move)
                        || position.is_stalemate()
                        || position.is_insufficient_material();
                    (u8::from(!secures), 0)
                }
            };
            candidates.push((correct_rank(self.role, rank, &chess_move), chess_move));
        }
        candidates.sort_by(|left, right| left.0.cmp(&right.0));
        Ok(candidates
            .into_iter()
            .next()
            .map(|(_, chess_move)| chess_move))
    }

    /// The attacker's opponent: the reply that resists longest by distance to the next zeroing
    /// move, then the one leaving the trainee the fewest result-keeping answers, then UCI order.
    /// A reply that changes material ends the exercise and is chosen only when nothing else is
    /// legal.
    fn attacker_reply(&self, position: &Chess) -> Result<Option<Move>, JudgeError> {
        // Ascending order is preference: no material change, longest distance, fewest answers.
        type ReplyRank = (bool, std::cmp::Reverse<u32>, usize, String);
        let mut best: Option<(ReplyRank, Move)> = None;
        for reply in position.legal_moves() {
            let answered = after(position, &reply);
            let material = changes_material(&reply);
            let (distance, answers) = if material {
                (0, 0)
            } else {
                let distance = self.tables.distance_to_zeroing(&answered)?;
                let mut answers = 0usize;
                for answer in answered.legal_moves() {
                    let next = after(&answered, &answer);
                    if self
                        .tables
                        .value(&next, changes_material(&answer))?
                        .negate()
                        == Value::Win
                    {
                        answers += 1;
                    }
                }
                (distance, answers)
            };
            let rank = (material, std::cmp::Reverse(distance), answers, uci(&reply));
            if best.as_ref().is_none_or(|(current, _)| rank < *current) {
                best = Some((rank, reply));
            }
        }
        Ok(best.map(|(_, reply)| reply))
    }
}

/// Replays `moves` from `start` and judges the last one, which must be the trainee's. The trainee
/// is the side to move at `start`.
pub fn judge(
    tables: &Tables,
    start: &Chess,
    role: EndgameRole,
    moves: &[Move],
) -> Result<Judgement, JudgeError> {
    if moves.is_empty() || moves.len() > MAX_JUDGED_PLIES {
        return Err(invalid(format!(
            "an endgame move list holds 1 to {MAX_JUDGED_PLIES} moves"
        )));
    }
    if moves.len().is_multiple_of(2) {
        return Err(invalid("the last move must be the trainee's"));
    }
    let mut history = History::default();
    let mut position = start.clone();
    history.push(&position, true);
    let mut reached_by_material_change = false;
    let last = moves.len() - 1;
    for chess_move in &moves[..last] {
        if !position.is_legal(chess_move) {
            return Err(invalid(format!("illegal move {}", uci(chess_move))));
        }
        reached_by_material_change = changes_material(chess_move);
        position.play_unchecked(chess_move);
        history.push(&position, chess_move.is_zeroing());
    }
    let chess_move = &moves[last];
    if !position.is_legal(chess_move) {
        return Err(invalid(format!("illegal move {}", uci(chess_move))));
    }
    let judge = Judge { tables, role };
    if position.is_game_over()
        || tables.value(&position, reached_by_material_change)? < expected(role)
    {
        return Err(invalid(
            "the position before the last move no longer holds the expected result",
        ));
    }

    if let Some(reason) = judge.thrown(&position, chess_move, &history)? {
        let correct_move = judge.correct_move(&position, &history)?;
        return Ok(Judgement::Thrown {
            reason,
            correct_move,
        });
    }

    let before = position;
    let position = after(&before, chess_move);
    history.push(&position, chess_move.is_zeroing());
    let material = changes_material(chess_move);

    match role {
        EndgameRole::Attacker => {
            if position.is_checkmate() {
                return Ok(secured(EndgameSecuredReason::Checkmate, None));
            }
            if material {
                return Ok(secured(EndgameSecuredReason::MaterialChanged, None));
            }
            let Some(reply) = judge.attacker_reply(&position)? else {
                return Err(invalid("the opponent has no legal reply"));
            };
            if changes_material(&reply) {
                return Ok(secured(EndgameSecuredReason::MaterialChanged, Some(reply)));
            }
            Ok(Judgement::Continue { reply })
        }
        EndgameRole::Defender => {
            if position.is_stalemate() {
                return Ok(secured(EndgameSecuredReason::Stalemate, None));
            }
            if position.is_insufficient_material() {
                return Ok(secured(EndgameSecuredReason::InsufficientMaterial, None));
            }
            if let Some(reason) = draw_by_rule(&position, &history) {
                return Ok(secured(reason, None));
            }
            if material {
                return Ok(secured(EndgameSecuredReason::MaterialChanged, None));
            }
            if moves.len().div_ceil(2) >= DEFENDER_MOVE_LIMIT {
                return Ok(secured(EndgameSecuredReason::MoveLimit, None));
            }
            let mut search = Search::new(tables, &position);
            let Some((reply, features)) = defender_reply(&mut search, &position, &history)? else {
                return Ok(secured(EndgameSecuredReason::NoTestLeft, None));
            };
            if !features.has_pressure() {
                return Ok(secured(EndgameSecuredReason::NoTestLeft, None));
            }
            let answered = after(&position, &reply);
            history.push(&answered, reply.is_zeroing());
            // The testing replies never end the game, so only a draw by rule can follow.
            if let Some(reason) = draw_by_rule(&answered, &history) {
                return Ok(secured(reason, Some(reply)));
            }
            Ok(Judgement::Continue { reply })
        }
    }
}

/// What makes one of Studio's candidate replies in a defender exercise more or less testing.
#[derive(Debug, Clone, PartialEq, Eq)]
struct ReplyFeatures {
    /// How the reply lets the draw be secured at once: [`WayOut::None`], the trainee has a
    /// draw-keeping move that ends the exercise (a material change, stalemate, insufficient
    /// material, a third occurrence or the fifty-move rule), or the reply itself ends it (a third
    /// occurrence or the fifty-move rule).
    way_out: WayOut,
    /// Only-move moments the reply forces within the look-ahead.
    narrow: u8,
    /// The trainee's legal moves after the reply that lose.
    traps: usize,
    /// Earlier occurrences of the position after the reply.
    occurrences: usize,
    /// How far Studio's pawn has advanced from its own side (rank index 1 to 6, 0 without one).
    progress: u8,
    uci: String,
}

/// Ascending order is preference.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum WayOut {
    None,
    TraineeMayTake,
    ReplyEnds,
}

/// Ascending order is preference: no way out, more only-move moments, more trap moves, a fresher
/// position, more pawn progress, then UCI order.
type ReplyKey<'f> = (
    WayOut,
    std::cmp::Reverse<u8>,
    std::cmp::Reverse<usize>,
    usize,
    std::cmp::Reverse<u8>,
    &'f str,
);

impl ReplyFeatures {
    fn key(&self) -> ReplyKey<'_> {
        (
            self.way_out,
            std::cmp::Reverse(self.narrow),
            std::cmp::Reverse(self.traps),
            self.occurrences,
            std::cmp::Reverse(self.progress),
            &self.uci,
        )
    }

    /// Whether the reply still asks the trainee to find something.
    fn has_pressure(&self) -> bool {
        self.narrow > 0 || self.traps > 0
    }
}

/// How far `colour`'s pawn has advanced from its own side: rank index 1 (its second rank) to 6.
fn pawn_progress(position: &Chess, colour: Color) -> u8 {
    position
        .board()
        .by_piece(shakmaty::Piece {
            color: colour,
            role: shakmaty::Role::Pawn,
        })
        .into_iter()
        .map(|square| {
            let rank = u8::from(square.rank());
            match colour {
                Color::White => rank,
                Color::Black => 7 - rank,
            }
        })
        .max()
        .unwrap_or(0)
}

/// Studio's reply `reply` from `position` (Studio to move) in a defender exercise, described for
/// ranking. `history` holds `position` already.
fn reply_features(
    search: &mut Search,
    position: &Chess,
    reply: &Move,
    answered: &Chess,
    history: &History,
) -> Result<ReplyFeatures, JudgeError> {
    let mut history = history.clone();
    history.push(answered, reply.is_zeroing());
    let occurrences = history.count(answered) - 1;
    let mut way_out = if occurrences + 1 >= 3 || answered.halfmoves() >= FIFTY_MOVE_PLIES {
        WayOut::ReplyEnds
    } else {
        WayOut::None
    };
    let mut traps = 0usize;
    for answer in answered.legal_moves() {
        let next = after(answered, &answer);
        if search.value(&next)?.negate() < Value::Draw {
            traps += 1;
            continue;
        }
        if way_out != WayOut::None {
            continue;
        }
        let repeats = !answer.is_zeroing() && history.count(&next) + 1 >= 3;
        if changes_material(&answer)
            || next.is_stalemate()
            || next.is_insufficient_material()
            || repeats
            || next.halfmoves() >= FIFTY_MOVE_PLIES
        {
            way_out = WayOut::TraineeMayTake;
        }
    }
    let narrow = search.holding_node(answered, LOOKAHEAD_PLIES)?;
    Ok(ReplyFeatures {
        way_out,
        narrow,
        traps,
        occurrences,
        progress: pawn_progress(answered, position.turn()),
        uci: uci(reply),
    })
}

/// Studio's reply in a defender exercise (Studio to move in a drawn position, `history` holding
/// it): the most testing one by [`ReplyFeatures::key`], among the replies that keep the draw
/// without changing material or ending the game. `None` when there is no such reply.
fn defender_reply(
    search: &mut Search,
    position: &Chess,
    history: &History,
) -> Result<Option<(Move, ReplyFeatures)>, JudgeError> {
    let mut best: Option<(Move, ReplyFeatures)> = None;
    for (reply, answered) in search.testing_replies(position)? {
        let features = reply_features(search, position, &reply, &answered, history)?;
        if best
            .as_ref()
            .is_none_or(|(_, current)| features.key() < current.key())
        {
            best = Some((reply, features));
        }
    }
    Ok(best)
}

fn secured(reason: EndgameSecuredReason, reply: Option<Move>) -> Judgement {
    Judgement::Secured { reason, reply }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::endgame::service::{built_in_set, built_in_tables};
    use crate::endgame::tables::tests::position;
    use crate::endgame::tables::{LoadedSet, SetBytes};
    use shakmaty::uci::UciMove;

    pub(crate) fn moves(start: &Chess, list: &[&str]) -> Vec<Move> {
        let mut position = start.clone();
        list.iter()
            .map(|text| {
                let chess_move = text
                    .parse::<UciMove>()
                    .unwrap()
                    .to_move(&position)
                    .unwrap_or_else(|_| panic!("{text} illegal"));
                position.play_unchecked(&chess_move);
                chess_move
            })
            .collect()
    }

    fn run(fen: &str, role: EndgameRole, list: &[&str]) -> Result<Judgement, JudgeError> {
        let tables = built_in_tables().unwrap();
        let start = position(fen);
        let list = moves(&start, list);
        judge(&tables, &start, role, &list)
    }

    const PAWN_WIN: &str = "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1";
    /// A held queen-against-pawn defence that the move-limit test plays to its end without a
    /// capture or pawn move.
    const DEFENDER_LIMIT_START: &str = "8/8/8/8/8/8/k1p3K1/7Q b - - 0 1";

    #[test]
    fn a_move_that_keeps_the_win_gets_a_reply() {
        let judgement = run(PAWN_WIN, EndgameRole::Attacker, &["e1d2"]).unwrap();
        assert!(
            matches!(judgement, Judgement::Continue { .. }),
            "{judgement:?}"
        );
    }

    #[test]
    fn a_move_that_throws_the_win_names_a_correct_move_that_keeps_it() {
        // 1.e4? draws (the black king takes the opposition); Kd2 and Kf2 win.
        let judgement = run(PAWN_WIN, EndgameRole::Attacker, &["e2e4"]).unwrap();
        let Judgement::Thrown {
            reason,
            correct_move,
        } = judgement
        else {
            panic!("{judgement:?}")
        };
        assert_eq!(reason, EndgameThrownReason::WinLost);
        let correct = uci(&correct_move.expect("a correct move exists"));
        assert!(["e1d2", "e1f2"].contains(&correct.as_str()), "{correct}");
        let again = run(PAWN_WIN, EndgameRole::Attacker, &[correct.as_str()]).unwrap();
        assert!(!matches!(again, Judgement::Thrown { .. }), "{again:?}");
    }

    #[test]
    fn the_shown_move_is_the_winning_pawn_push_not_another_king_move() {
        let start = "8/3k4/5K2/8/7P/8/8/8 w - - 0 1";
        assert_eq!(
            run(start, EndgameRole::Attacker, &["f6f5"]).unwrap(),
            Judgement::Thrown {
                reason: EndgameThrownReason::WinLost,
                correct_move: Some(moves(&position(start), &["h4h5"])[0].clone()),
            }
        );
    }

    /// The move the judge shows in `fen`.
    fn shown(fen: &str, role: EndgameRole) -> String {
        let tables = built_in_tables().unwrap();
        let start = position(fen);
        let mut history = History::default();
        history.push(&start, true);
        let judge = Judge {
            tables: &tables,
            role,
        };
        uci(&judge
            .correct_move(&start, &history)
            .unwrap()
            .expect("a correct move"))
    }

    #[test]
    fn an_underpromotion_is_shown_only_when_it_is_needed() {
        // c8=Q is stalemate, the rook wins.
        assert_eq!(
            shown("8/k1P5/2K5/8/8/8/8/8 w - - 0 1", EndgameRole::Attacker),
            "c7c8r"
        );
        // A bishop on c1 holds against the rook as the queen does, and comes first in UCI order.
        let bishop_holds = "8/8/8/8/8/6K1/2pk4/R7 b - - 0 1";
        assert!(!matches!(
            run(bishop_holds, EndgameRole::Defender, &["c2c1b"]).unwrap(),
            Judgement::Thrown { .. }
        ));
        assert_eq!(shown(bishop_holds, EndgameRole::Defender), "c2c1q");
    }

    #[test]
    fn an_underpromotion_ranks_after_its_equals_or_for_the_defender_after_every_move() {
        let start = position("8/k1P5/2K5/8/8/8/8/8 w - - 0 1");
        let of = |text: &str| moves(&start, &[text])[0].clone();
        let rank = |role, way, text| correct_rank(role, way, &of(text));
        let (attacker, defender) = (EndgameRole::Attacker, EndgameRole::Defender);
        // The bishop comes before the queen in UCI order only.
        assert!(rank(attacker, (1, 0), "c7c8q") < rank(attacker, (1, 0), "c7c8b"));
        // The attacker's faster way counts more than the piece; the defender's does not.
        assert!(rank(attacker, (1, 0), "c7c8r") < rank(attacker, (2, 4), "c6b5"));
        assert!(rank(defender, (1, 0), "c6b5") < rank(defender, (0, 0), "c7c8n"));
        assert!(rank(defender, (0, 0), "c7c8q") < rank(defender, (1, 0), "c6b5"));
    }

    #[test]
    fn shown_moves_followed_one_after_another_solve_the_exercise_without_repeating() {
        let tables = built_in_tables().unwrap();
        let judge = Judge {
            tables: &tables,
            role: EndgameRole::Attacker,
        };
        for fen in [
            PAWN_WIN,
            "8/3k4/6K1/8/7P/8/8/8 w - - 0 1",
            "6k1/4K3/8/8/8/6P1/8/8 w - - 0 1",
            "8/8/6k1/8/8/3P4/2K5/8 w - - 0 1",
        ] {
            let start = position(fen);
            let mut current = start.clone();
            let mut history = History::default();
            history.push(&current, true);
            let mut line = Vec::new();
            loop {
                assert!(line.len() < 80, "{fen} was not solved");
                let shown = judge
                    .correct_move(&current, &history)
                    .unwrap()
                    .unwrap_or_else(|| panic!("{fen}: no shown move after {} plies", line.len()));
                line.push(shown.clone());
                let reply =
                    match super::judge(&tables, &start, EndgameRole::Attacker, &line).unwrap() {
                        Judgement::Continue { reply } => reply,
                        Judgement::Secured { .. } => break,
                        thrown => panic!("{fen}: {thrown:?}"),
                    };
                for played in [shown, reply.clone()] {
                    current.play_unchecked(&played);
                    assert!(
                        played.is_zeroing() || history.count(&current) == 0,
                        "{fen} repeated a position after {} plies",
                        line.len()
                    );
                    history.push(&current, played.is_zeroing());
                }
                line.push(reply);
            }
        }
    }

    #[test]
    fn a_shortened_list_is_judged_like_a_fresh_one() {
        let first = run(PAWN_WIN, EndgameRole::Attacker, &["e1d2"]).unwrap();
        let Judgement::Continue { reply } = first else {
            panic!("{first:?}")
        };
        let reply = uci(&reply);
        let longer = run(
            PAWN_WIN,
            EndgameRole::Attacker,
            &["e1d2", reply.as_str(), "d2d3"],
        );
        assert!(longer.is_ok());
        // Taking back the last two plies gives exactly the first answer again.
        let again = run(PAWN_WIN, EndgameRole::Attacker, &["e1d2"]).unwrap();
        assert_eq!(
            again,
            Judgement::Continue {
                reply: moves(&position(PAWN_WIN), &["e1d2", reply.as_str()])[1].clone()
            }
        );
    }

    #[test]
    fn checkmate_and_material_change_secure_the_attacker() {
        let mate = run(
            "7k/8/6K1/8/8/8/8/5Q2 w - - 0 1",
            EndgameRole::Attacker,
            &["f1f8"],
        )
        .unwrap();
        assert_eq!(mate, secured(EndgameSecuredReason::Checkmate, None));
        let promotion = run(
            "8/4P1k1/8/4K3/8/8/8/8 w - - 0 1",
            EndgameRole::Attacker,
            &["e7e8q"],
        )
        .unwrap();
        assert_eq!(
            promotion,
            secured(EndgameSecuredReason::MaterialChanged, None)
        );
    }

    #[test]
    fn the_defender_is_secured_by_every_reason_it_can_meet() {
        // The king takes the last pawn: insufficient material.
        let capture = run(
            "8/8/8/8/8/3k4/3P4/7K b - - 0 1",
            EndgameRole::Defender,
            &["d3d2"],
        )
        .unwrap();
        assert_eq!(
            capture,
            secured(EndgameSecuredReason::InsufficientMaterial, None)
        );
        // ...Kc7 leaves White's king and rook pawn without a move.
        let stalemate = run(
            "K7/P7/2k5/8/8/8/8/8 b - - 0 1",
            EndgameRole::Defender,
            &["c6c7"],
        )
        .unwrap();
        assert_eq!(stalemate, secured(EndgameSecuredReason::Stalemate, None));
        // Promoting beside the king: Qxa1+ Kxa1 is a draw, so the material change secures it.
        let promotion = run(
            "6KQ/8/8/8/8/8/p7/1k6 b - - 0 1",
            EndgameRole::Defender,
            &["a2a1q"],
        )
        .unwrap();
        assert_eq!(
            promotion,
            secured(EndgameSecuredReason::MaterialChanged, None)
        );
        // The king blocks the lone pawn with White's king far away: nothing tests it any more.
        let quiet = run(
            "8/8/8/3k4/8/3P4/8/7K b - - 0 1",
            EndgameRole::Defender,
            &["d5d4"],
        )
        .unwrap();
        assert_eq!(quiet, secured(EndgameSecuredReason::NoTestLeft, None));
    }

    #[test]
    fn the_defender_reaches_the_fifty_move_rule_and_a_third_repetition() {
        let tables = built_in_tables().unwrap();
        let start = position("8/4k3/8/8/3KP3/8/8/8 b - - 99 80");
        let kept = start
            .legal_moves()
            .into_iter()
            .find(|candidate| {
                let child = after(&start, candidate);
                tables.value(&child, false).unwrap() != Value::Win
            })
            .expect("a drawing king move");
        assert_eq!(
            judge(&tables, &start, EndgameRole::Defender, &[kept]).unwrap(),
            secured(EndgameSecuredReason::FiftyMoves, None)
        );

        // The king in the rook pawn's corner shuffles; every prefix keeps the draw and the third
        // return secures it.
        let cycle = [
            "a8b8", "a1b1", "b8a8", "b1a1", "a8b8", "a1b1", "b8a8", "b1a1", "a8b8",
        ];
        let start = "k7/8/8/8/8/8/P7/K7 b - - 0 1";
        for length in (1..cycle.len()).step_by(2) {
            let judgement = run(start, EndgameRole::Defender, &cycle[..length]).unwrap();
            assert!(
                !matches!(judgement, Judgement::Thrown { .. }),
                "{length}: {judgement:?}"
            );
        }
        assert_eq!(
            run(start, EndgameRole::Defender, &cycle).unwrap(),
            secured(EndgameSecuredReason::Repetition, None)
        );
    }

    #[test]
    fn a_losing_defender_move_is_thrown_with_a_drawing_move() {
        let tables = built_in_tables().unwrap();
        let start = position("8/4k3/8/8/3KP3/8/8/8 b - - 0 1");
        let losing = start
            .legal_moves()
            .into_iter()
            .find(|candidate| tables.value(&after(&start, candidate), false).unwrap() == Value::Win)
            .expect("a losing move");
        let Judgement::Thrown {
            reason,
            correct_move,
        } = judge(
            &tables,
            &start,
            EndgameRole::Defender,
            std::slice::from_ref(&losing),
        )
        .unwrap()
        else {
            panic!("not thrown")
        };
        assert_eq!(reason, EndgameThrownReason::DrawLost);
        let correct = correct_move.expect("a drawing move exists");
        assert_ne!(correct, losing);
        assert!(!matches!(
            judge(&tables, &start, EndgameRole::Defender, &[correct]).unwrap(),
            Judgement::Thrown { .. }
        ));
    }

    #[test]
    fn the_attacker_is_thrown_by_repetition_and_shown_a_different_move() {
        // Qh4/Qh3 against Ka7/Ka8: the seventh ply lets Black repeat a third time, the ninth
        // repeats itself.
        let start = "k7/8/8/8/8/7Q/8/K7 w - - 0 1";
        let line = [
            "h3h4", "a8a7", "h4h3", "a7a8", "h3h4", "a8a7", "h4h3", "a7a8", "h3h4",
        ];
        let allows = run(start, EndgameRole::Attacker, &line[..7]).unwrap();
        let Judgement::Thrown {
            reason,
            correct_move,
        } = allows
        else {
            panic!("{allows:?}")
        };
        assert_eq!(reason, EndgameThrownReason::AllowsRepetition);
        assert_ne!(correct_move.as_ref().map(uci).as_deref(), Some("h4h3"));

        let repeats = run(start, EndgameRole::Attacker, &line).unwrap();
        let Judgement::Thrown {
            reason,
            correct_move,
        } = repeats
        else {
            panic!("{repeats:?}")
        };
        assert_eq!(reason, EndgameThrownReason::Repetition);
        let correct = uci(&correct_move.expect("another winning move"));
        assert_ne!(correct, "h3h4");
        let mut fixed: Vec<&str> = line[..8].to_vec();
        fixed.push(&correct);
        assert!(!matches!(
            run(start, EndgameRole::Attacker, &fixed).unwrap(),
            Judgement::Thrown { .. }
        ));
    }

    #[test]
    fn a_move_reaching_the_fifty_move_rule_throws_the_win_with_that_reason() {
        // Mate in one with 99 plies on the clock: Qg8# wins, a quiet queen move reaches the rule.
        let start = "k7/8/1K6/8/8/8/8/6Q1 w - - 99 80";
        assert_eq!(
            run(start, EndgameRole::Attacker, &["g1g2"]).unwrap(),
            Judgement::Thrown {
                reason: EndgameThrownReason::FiftyMoves,
                correct_move: Some(moves(&position(start), &["g1g8"])[0].clone()),
            }
        );
    }

    #[test]
    fn the_opponents_reply_reaching_the_fifty_move_rule_secures_the_defender() {
        // ...Kb1 makes 99 plies; Studio's testing queen move makes the hundredth.
        let start = "8/8/8/8/8/8/2p5/2k2KQ1 b - - 98 1";
        let judged = run(start, EndgameRole::Defender, &["c1b1"]).unwrap();
        let Judgement::Secured {
            reason: EndgameSecuredReason::FiftyMoves,
            reply: Some(reply),
        } = judged
        else {
            panic!("{judged:?}")
        };
        assert!(!reply.is_zeroing());
        let played = moves(&position(start), &["c1b1"]);
        assert_eq!(
            after(&after(&position(start), &played[0]), &reply).halfmoves(),
            100
        );
    }

    #[test]
    fn a_quiet_move_is_judged_with_the_clock() {
        // Qf6+ forces Kh7 and Qg7# follows: a win at a fresh clock, but with 98 plies on the
        // clock the mate would come after ply 100, so only Qh6# or Qxa1 keep the win.
        let fresh = "7k/5K2/Q7/8/8/8/8/r7 w - - 0 50";
        assert!(!matches!(
            run(fresh, EndgameRole::Attacker, &["a6f6"]).unwrap(),
            Judgement::Thrown { .. }
        ));
        let late = "7k/5K2/Q7/8/8/8/8/r7 w - - 98 50";
        let Judgement::Thrown {
            reason,
            correct_move,
        } = run(late, EndgameRole::Attacker, &["a6f6"]).unwrap()
        else {
            panic!("not thrown")
        };
        assert_eq!(reason, EndgameThrownReason::WinLost);
        let correct = uci(&correct_move.expect("a move that keeps the win"));
        assert!(["a6h6", "a6a1"].contains(&correct.as_str()), "{correct}");
    }

    #[test]
    fn an_attacker_reply_that_changes_material_secures_with_the_reply() {
        // Qc3 boxes the king, so Black must promote, and White still wins.
        let judgement = run(
            "7Q/8/8/8/8/1K6/4p3/3k4 w - - 0 1",
            EndgameRole::Attacker,
            &["h8c3"],
        )
        .unwrap();
        let Judgement::Secured { reason, reply } = judgement else {
            panic!("{judgement:?}")
        };
        assert_eq!(reason, EndgameSecuredReason::MaterialChanged);
        assert!(reply.expect("the promotion is played").is_promotion());
    }

    #[test]
    fn a_probe_failure_in_the_look_ahead_is_an_error_not_a_secured_exercise() {
        // Tables for the material and its captures, without the promotion table KQvKQ the
        // look-ahead needs when it weighs the pawn's promotion.
        let full = built_in_set().unwrap();
        let wanted = [
            "KQvKP.rtbw",
            "KQvKP.rtbz",
            "KQvK.rtbw",
            "KQvK.rtbz",
            "KPvK.rtbw",
            "KPvK.rtbz",
        ];
        let bytes = crate::endgame::table_set::encode(
            wanted
                .iter()
                .map(|name| ((*name).to_owned(), full.table_bytes(name).unwrap().to_vec()))
                .collect(),
        );
        let tables = Tables::new(vec![LoadedSet::parse(
            "partial",
            SetBytes::Owned(bytes.into()),
        )
        .unwrap()])
        .unwrap();
        let start = position("8/8/8/6K1/1Q6/4k3/2p5/8 b - - 0 1");
        let full_tables = built_in_tables().unwrap();
        let king_move = start
            .legal_moves()
            .into_iter()
            .find(|candidate| {
                candidate.role() == shakmaty::Role::King
                    && full_tables.value(&after(&start, candidate), false).unwrap() == Value::Draw
            })
            .expect("a drawing king move");
        // With every table the move is judged normally.
        let judged = judge(
            &full_tables,
            &start,
            EndgameRole::Defender,
            std::slice::from_ref(&king_move),
        )
        .unwrap();
        assert!(!matches!(judged, Judgement::Thrown { .. }), "{judged:?}");
        assert!(matches!(
            judge(&tables, &start, EndgameRole::Defender, &[king_move]),
            Err(JudgeError::Probe(_))
        ));
    }

    #[test]
    #[ignore = "needs the rook table set: ENDGAME_ROOK_SET=<file>"]
    fn endgame_rook_judging_carries_the_lucena_through_its_promotion() {
        let tables = crate::endgame::service::tests::tables_with_rook_set();
        let start = position("3K4/3P2k1/8/8/8/8/r7/5R2 w - - 0 1");
        let mut played: Vec<Move> = Vec::new();
        for _ in 0..60 {
            let mut position = start.clone();
            for chess_move in &played {
                position.play_unchecked(chess_move);
            }
            // The winning move that makes the most progress toward the promotion: the promotion
            // itself, then the shortest way to the next zeroing move, a capture last (it would
            // end the exercise before the pawn queens).
            let (_, chess_move, judgement) = position
                .legal_moves()
                .into_iter()
                .filter_map(|candidate| {
                    let mut line = played.clone();
                    line.push(candidate.clone());
                    let judgement = judge(&tables, &start, EndgameRole::Attacker, &line).unwrap();
                    if matches!(judgement, Judgement::Thrown { .. }) {
                        return None;
                    }
                    let rank = if candidate.is_promotion() {
                        0
                    } else if candidate.is_capture() {
                        u32::MAX
                    } else {
                        1 + tables
                            .distance_to_zeroing(&after(&position, &candidate))
                            .unwrap()
                    };
                    Some(((rank, uci(&candidate)), candidate, judgement))
                })
                .min_by(|left, right| left.0.cmp(&right.0))
                .expect("a winning move exists in a won position");
            played.push(chess_move);
            match judgement {
                Judgement::Continue { reply } => played.push(reply),
                Judgement::Secured { reason, reply } => {
                    played.extend(reply);
                    let line: Vec<String> = played.iter().map(uci).collect();
                    println!("Lucena secured by {reason:?}: {}", line.join(" "));
                    assert!(
                        matches!(
                            reason,
                            EndgameSecuredReason::MaterialChanged | EndgameSecuredReason::Checkmate
                        ),
                        "{reason:?}"
                    );
                    assert!(played.iter().any(Move::is_promotion), "{line:?}");
                    return;
                }
                Judgement::Thrown { .. } => unreachable!(),
            }
        }
        panic!("the Lucena was not secured within 60 moves");
    }

    #[test]
    fn invalid_lists_are_refused() {
        let tables = built_in_tables().unwrap();
        let start = position(PAWN_WIN);
        assert!(matches!(
            judge(&tables, &start, EndgameRole::Attacker, &[]),
            Err(JudgeError::InvalidInput(_))
        ));
        let two = moves(&start, &["e1d2", "e8d7"]);
        assert!(matches!(
            judge(&tables, &start, EndgameRole::Attacker, &two),
            Err(JudgeError::InvalidInput(_))
        ));
        let long = vec![two[0].clone(); MAX_JUDGED_PLIES + 1];
        assert!(matches!(
            judge(&tables, &start, EndgameRole::Attacker, &long),
            Err(JudgeError::InvalidInput(_))
        ));
        // A move legal elsewhere but not here.
        let elsewhere = moves(&position("4k3/8/8/8/8/8/3KP3/8 w - - 0 1"), &["d2d3"]);
        assert!(matches!(
            judge(&tables, &start, EndgameRole::Attacker, &elsewhere),
            Err(JudgeError::InvalidInput(_))
        ));
        // After 1.e4 the position no longer holds the win: judging a later move is refused.
        let after_mistake = moves(&start, &["e2e4", "e8e7", "e1d2"]);
        assert!(matches!(
            judge(&tables, &start, EndgameRole::Attacker, &after_mistake),
            Err(JudgeError::InvalidInput(_))
        ));
    }

    /// Plays `list` from `start` and returns the position reached, with its history.
    fn replay(start: &Chess, list: &[Move]) -> (Chess, History) {
        let mut history = History::default();
        let mut position = start.clone();
        history.push(&position, true);
        for chess_move in list {
            position.play_unchecked(chess_move);
            history.push(&position, chess_move.is_zeroing());
        }
        (position, history)
    }

    /// Whether the trainee, to move in `position`, has a draw-keeping move that changes material.
    fn trainee_can_trade(search: &mut Search, position: &Chess) -> bool {
        position.legal_moves().iter().any(|answer| {
            changes_material(answer)
                && search.value(&after(position, answer)).unwrap().negate() >= Value::Draw
        })
    }

    #[test]
    fn studio_does_not_offer_the_defender_a_trade_it_can_avoid() {
        let tables = built_in_tables().unwrap();
        let start = position("8/8/8/8/8/8/k1p3K1/7Q b - - 0 1");
        let list = moves(&start, &["a2b2"]);
        let (studio, _) = replay(&start, &list);
        let mut search = Search::new(&tables, &studio);
        // The former choice let the defender change material at once.
        let (old, _) = search.most_testing_reply(&studio).unwrap().unwrap();
        assert_eq!(uci(&old), "g2f2");
        assert!(trainee_can_trade(&mut search, &after(&studio, &old)));
        let Judgement::Continue { reply } =
            judge(&tables, &start, EndgameRole::Defender, &list).unwrap()
        else {
            panic!("the defender's move keeps the exercise going");
        };
        assert!(
            !trainee_can_trade(&mut search, &after(&studio, &reply)),
            "{}",
            uci(&reply)
        );
    }

    #[test]
    fn studio_avoids_a_third_occurrence_while_another_reply_exists() {
        let tables = built_in_tables().unwrap();
        let start = position("8/8/8/8/8/8/k1p3K1/7Q b - - 0 1");
        let (studio, history) = replay(&start, &moves(&start, &["a2b2"]));
        let mut search = Search::new(&tables, &studio);
        let (fresh, features) = defender_reply(&mut search, &studio, &history)
            .unwrap()
            .unwrap();
        assert_eq!(features.occurrences, 0);
        // The same position after that reply was already seen twice: the reply would be a third
        // occurrence, so another one is chosen.
        let mut seen = history.clone();
        let repeated = after(&studio, &fresh);
        seen.push(&repeated, false);
        seen.push(&repeated, false);
        let (other, features) = defender_reply(&mut search, &studio, &seen)
            .unwrap()
            .unwrap();
        assert_ne!(uci(&other), uci(&fresh));
        assert_ne!(features.way_out, WayOut::ReplyEnds, "{features:?}");
    }

    #[test]
    fn a_defender_with_moves_that_lose_is_tested_on_instead_of_released() {
        let tables = built_in_tables().unwrap();
        let start = position("8/8/8/8/8/1R1p4/8/K2k4 b - - 0 1");
        let list = moves(&start, &["d3d2", "a1b1", "d1e2"]);
        let (studio, _) = replay(&start, &list);
        // Nothing forces an only-move within the look-ahead, which used to end the exercise.
        let mut search = Search::new(&tables, &studio);
        assert!(search.most_testing_reply(&studio).unwrap().is_none());
        let judgement = judge(&tables, &start, EndgameRole::Defender, &list).unwrap();
        assert!(
            matches!(judgement, Judgement::Continue { .. }),
            "{judgement:?}"
        );
    }

    /// A defender's draw-keeping move in `position`: one that keeps the material first, then one
    /// that does not zero the clock, then the fewest earlier occurrences, then UCI order.
    fn defender_move(tables: &Tables, position: &Chess, history: &History) -> Move {
        position
            .legal_moves()
            .into_iter()
            .filter(|candidate| {
                tables
                    .value(&after(position, candidate), changes_material(candidate))
                    .unwrap()
                    .negate()
                    >= Value::Draw
            })
            .min_by_key(|candidate| {
                (
                    changes_material(candidate),
                    candidate.is_zeroing(),
                    history.count(&after(position, candidate)),
                    uci(candidate),
                )
            })
            .expect("a draw-keeping move")
    }

    /// Plays a defender exercise with [`defender_move`] against Studio's judged replies for at
    /// most `trainee_moves` moves. Returns the moves and every judgement, the last one the first
    /// that is not `Continue`.
    fn play_defender(start: &Chess, trainee_moves: usize) -> (Vec<Move>, Vec<Judgement>) {
        let tables = built_in_tables().unwrap();
        let mut list: Vec<Move> = Vec::new();
        let mut judgements = Vec::new();
        for _ in 0..trainee_moves {
            let (position, history) = replay(start, &list);
            list.push(defender_move(&tables, &position, &history));
            let judgement = judge(&tables, start, EndgameRole::Defender, &list).unwrap();
            judgements.push(judgement.clone());
            match judgement {
                Judgement::Continue { reply } => list.push(reply),
                _ => break,
            }
        }
        (list, judgements)
    }

    #[test]
    fn a_held_defender_exercise_ends_after_the_move_limit() {
        let start = position(DEFENDER_LIMIT_START);
        let (list, judgements) = play_defender(&start, DEFENDER_MOVE_LIMIT);
        assert_eq!(
            judgements.len(),
            DEFENDER_MOVE_LIMIT,
            "{:?}",
            judgements.last()
        );
        for judgement in &judgements[..DEFENDER_MOVE_LIMIT - 1] {
            assert!(
                matches!(judgement, Judgement::Continue { .. }),
                "{judgement:?}"
            );
        }
        assert_eq!(list.len(), 2 * DEFENDER_MOVE_LIMIT - 1);
        assert_eq!(
            judgements[DEFENDER_MOVE_LIMIT - 1],
            secured(EndgameSecuredReason::MoveLimit, None)
        );

        // A rule that ends the game on that same move comes first: with the clock started where
        // the last move reaches the fifty-move rule, the result is the rule's.
        assert!(list.iter().all(|chess_move| !chess_move.is_zeroing()));
        let tables = built_in_tables().unwrap();
        let clocked = position(&DEFENDER_LIMIT_START.replace(" 0 1", " 21 1"));
        assert_eq!(
            judge(&tables, &clocked, EndgameRole::Defender, &list).unwrap(),
            secured(EndgameSecuredReason::FiftyMoves, None)
        );
    }

    #[test]
    fn replies_rank_by_way_out_then_pressure_then_freshness_then_progress() {
        let base = ReplyFeatures {
            way_out: WayOut::None,
            narrow: 1,
            traps: 5,
            occurrences: 1,
            progress: 3,
            uci: "b1b2".into(),
        };
        let worse_candidates = [
            ReplyFeatures {
                way_out: WayOut::TraineeMayTake,
                narrow: 9,
                traps: 99,
                occurrences: 0,
                progress: 6,
                uci: "a1a2".into(),
            },
            ReplyFeatures {
                narrow: 0,
                traps: 99,
                occurrences: 0,
                progress: 6,
                uci: "a1a2".into(),
                ..base.clone()
            },
            ReplyFeatures {
                traps: 4,
                occurrences: 0,
                progress: 6,
                uci: "a1a2".into(),
                ..base.clone()
            },
            ReplyFeatures {
                occurrences: 2,
                progress: 6,
                uci: "a1a2".into(),
                ..base.clone()
            },
            ReplyFeatures {
                progress: 2,
                uci: "a1a2".into(),
                ..base.clone()
            },
            ReplyFeatures {
                uci: "c1c2".into(),
                ..base.clone()
            },
        ];
        // Each candidate differs from `base` first in one field and ranks behind it.
        for worse in &worse_candidates {
            assert!(base.key() < worse.key(), "{worse:?}");
        }
        // A reply that ends the game itself ranks behind one the trainee only may use.
        let ends = ReplyFeatures {
            way_out: WayOut::ReplyEnds,
            narrow: 9,
            ..worse_candidates[0].clone()
        };
        assert!(worse_candidates[0].key() < ends.key());
        assert!(base.has_pressure());
        let quiet = ReplyFeatures {
            narrow: 0,
            traps: 0,
            ..base.clone()
        };
        assert!(!quiet.has_pressure());
    }

    #[test]
    fn reply_features_read_pawn_progress_from_studios_side_and_count_occurrences() {
        let white = position("k7/8/8/4P3/8/8/8/K7 w - - 0 1");
        assert_eq!(pawn_progress(&white, Color::White), 4);
        assert_eq!(pawn_progress(&white, Color::Black), 0);
        let black = crate::endgame::select::flip_colours(&white);
        assert_eq!(pawn_progress(&black, Color::Black), 4);
        let advanced = position("k7/8/4P3/8/8/8/8/K7 w - - 0 1");
        assert_eq!(pawn_progress(&advanced, Color::White), 5);

        let tables = built_in_tables().unwrap();
        let start = position("8/8/8/8/8/8/k1p3K1/7Q b - - 0 1");
        let (studio, history) = replay(&start, &moves(&start, &["a2b2"]));
        let mut search = Search::new(&tables, &studio);
        let reply = moves(&studio, &["h1h8"]).remove(0);
        let answered = after(&studio, &reply);
        let fresh = reply_features(&mut search, &studio, &reply, &answered, &history).unwrap();
        assert_eq!(fresh.occurrences, 0);
        let mut seen = history.clone();
        seen.push(&answered, false);
        let once = reply_features(&mut search, &studio, &reply, &answered, &seen).unwrap();
        assert_eq!(once.occurrences, 1);
    }

    #[test]
    fn every_way_the_trainee_could_end_the_exercise_marks_the_reply() {
        let tables = built_in_tables().unwrap();
        // ...Kc7 stalemates White after 1.Ka8: the only way out.
        let before = position("1K6/P7/2k5/8/8/8/8/8 w - - 0 1");
        let (_, history) = replay(&before, &[]);
        let mut search = Search::new(&tables, &before);
        let reply = moves(&before, &["b8a8"]).remove(0);
        let answered = after(&before, &reply);
        let stalemate = reply_features(&mut search, &before, &reply, &answered, &history).unwrap();
        assert_eq!(stalemate.way_out, WayOut::TraineeMayTake);

        let start = position(DEFENDER_LIMIT_START);
        let (studio, history) = replay(&start, &moves(&start, &["a2b2"]));
        let mut search = Search::new(&tables, &studio);
        let reply = moves(&studio, &["h1h8"]).remove(0);
        let answered = after(&studio, &reply);
        let quiet = reply_features(&mut search, &studio, &reply, &answered, &history).unwrap();
        assert_eq!(quiet.way_out, WayOut::None);
        // A trainee answer that would be a third occurrence.
        let answer = defender_move(&tables, &answered, &history);
        let mut seen = history.clone();
        seen.push(&after(&answered, &answer), false);
        seen.push(&after(&answered, &answer), false);
        let repeats = reply_features(&mut search, &studio, &reply, &answered, &seen).unwrap();
        assert_eq!(repeats.way_out, WayOut::TraineeMayTake);
        // A trainee answer that reaches the fifty-move rule, and a reply that reaches it itself.
        for (clock, expected) in [(97, WayOut::TraineeMayTake), (98, WayOut::ReplyEnds)] {
            let clocked = position(&DEFENDER_LIMIT_START.replace(" 0 1", &format!(" {clock} 1")));
            let (studio, history) = replay(&clocked, &moves(&clocked, &["a2b2"]));
            let answered = after(&studio, &reply);
            let features =
                reply_features(&mut search, &studio, &reply, &answered, &history).unwrap();
            assert_eq!(features.way_out, expected, "clock {clock}");
        }
    }

    /// The trainee's legal moves after `answered` that lose.
    fn losing_answers(search: &mut Search, answered: &Chess) -> usize {
        answered
            .legal_moves()
            .iter()
            .filter(|answer| search.value(&after(answered, answer)).unwrap().negate() < Value::Draw)
            .count()
    }

    #[test]
    fn reply_features_count_every_losing_answer_and_studios_pawn_from_either_colour() {
        let tables = built_in_tables().unwrap();
        let before = position("1K6/P7/2k5/8/8/8/8/8 w - - 0 1");
        let flipped = crate::endgame::select::flip_colours(&before);
        for (position, reply) in [(before, "b8a8"), (flipped, "b1a1")] {
            let (_, history) = replay(&position, &[]);
            let mut search = Search::new(&tables, &position);
            let reply = moves(&position, &[reply]).remove(0);
            let answered = after(&position, &reply);
            let features =
                reply_features(&mut search, &position, &reply, &answered, &history).unwrap();
            assert_eq!(features.progress, 6, "{features:?}");
            assert_eq!(features.traps, losing_answers(&mut search, &answered));
        }
        let start = position(DEFENDER_LIMIT_START);
        let (studio, history) = replay(&start, &moves(&start, &["a2b2"]));
        let mut search = Search::new(&tables, &studio);
        let reply = moves(&studio, &["h1h8"]).remove(0);
        let answered = after(&studio, &reply);
        let features = reply_features(&mut search, &studio, &reply, &answered, &history).unwrap();
        let losing = losing_answers(&mut search, &answered);
        assert!(losing > 1, "{losing}");
        assert_eq!(features.traps, losing);
        assert_eq!(features.progress, 0);

        // Progress is read after the reply: a pawn advance in a drawn position counts its new rank.
        let pawn = position("8/4k3/8/4P3/8/8/8/K7 w - - 0 1");
        let (_, history) = replay(&pawn, &[]);
        let mut search = Search::new(&tables, &pawn);
        let advance = moves(&pawn, &["e5e6"]).remove(0);
        let answered = after(&pawn, &advance);
        let features = reply_features(&mut search, &pawn, &advance, &answered, &history).unwrap();
        assert_eq!(features.progress, 5);
    }

    /// One start per rook defence: the first position of each pool's hardest level.
    #[test]
    #[ignore = "needs the rook table set: ENDGAME_ROOK_SET=<file>; time it in a release build"]
    fn endgame_rook_defences_are_tested_for_ten_moves_within_the_budget() {
        use crate::endgame::catalogue::EndgameTechnique;
        use crate::endgame::pool::{embedded, Pool};
        let tables = crate::endgame::service::tests::tables_with_rook_set();
        for technique in [
            EndgameTechnique::Philidor,
            EndgameTechnique::Vancura,
            EndgameTechnique::ShortSide,
        ] {
            let pool = Pool::decode(technique, embedded(technique)).unwrap();
            let hardest = pool.counts().len() as u8 - 1;
            let index = pool.level_range(hardest).unwrap().start;
            let (start, _) = pool.position(index).unwrap();
            let mut list: Vec<Move> = Vec::new();
            for move_number in 1..=10 {
                let (position, history) = replay(&start, &list);
                list.push(defender_move(&tables, &position, &history));
                let began = std::time::Instant::now();
                let judgement = judge(&tables, &start, EndgameRole::Defender, &list).unwrap();
                let took = began.elapsed();
                println!(
                    "{} move {move_number}: {:?} in {took:?}",
                    technique.id(),
                    judgement
                );
                assert!(
                    took.as_secs_f64() < 1.5,
                    "{} move {move_number}",
                    technique.id()
                );
                let Judgement::Continue { reply } = judgement else {
                    panic!(
                        "{} ended at move {move_number}: {judgement:?}",
                        technique.id()
                    );
                };
                list.push(reply);
            }
        }
    }
}
