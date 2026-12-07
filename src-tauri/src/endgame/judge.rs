//! Judging one trainee move. Stateless: the start position and the whole move list are the input,
//! so a take-back is just a shorter list.

use serde::Serialize;
use shakmaty::{CastlingMode, Chess, Color, Move, Position};
use shakmaty_syzygy::SyzygyError;
use specta::Type;

use super::catalogue::EndgameRole;
use super::grade::{after, changes_material, GradeError, Search};
use super::tables::{Tables, Value};

/// The longest move list a judgement replays.
pub const MAX_JUDGED_PLIES: usize = 1_000;
/// Plies without a capture or pawn move after which the fifty-move rule draws.
const FIFTY_MOVE_PLIES: u32 = 100;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum EndgameThrownReason {
    /// The attacker's move gives up the win.
    WinLost,
    /// The defender's move loses.
    DrawLost,
    /// The move repeats the position for the third time.
    Repetition,
    /// The move lets the opponent repeat the position for the third time.
    AllowsRepetition,
    /// The move reaches the fifty-move rule.
    FiftyMoves,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum EndgameSecuredReason {
    Checkmate,
    /// The material changed and the result is still the expected one.
    MaterialChanged,
    Stalemate,
    InsufficientMaterial,
    Repetition,
    FiftyMoves,
    /// The opponent has no line left that forces a precise move.
    NoTestLeft,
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

    /// A move from `before` that is not itself thrown: the attacker's mate, then a material
    /// change, then the shortest way to the next zeroing move; the defender's move that secures
    /// the draw at once, then the first in UCI order.
    fn correct_move(&self, before: &Chess, history: &History) -> Result<Option<Move>, JudgeError> {
        let mut candidates: Vec<((u8, u32, String), Move)> = Vec::new();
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
            candidates.push(((rank.0, rank.1, uci(&chess_move)), chess_move));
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
            let mut search = Search::new(tables, &position);
            let Some((reply, _)) = search.most_testing_reply(&position)? else {
                return Ok(secured(EndgameSecuredReason::NoTestLeft, None));
            };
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
}
