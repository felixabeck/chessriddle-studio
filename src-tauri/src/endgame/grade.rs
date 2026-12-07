//! The difficulty grade and the look-ahead the judge shares with it.
//!
//! For a position with the trainee to move:
//!
//! * **Only-move moments** (`narrow`): trainee decisions with exactly one result-keeping move
//!   that the trainee cannot avoid when the opponent picks the most demanding replies and the
//!   trainee the least demanding result-keeping moves. Attacker: until the result is secured,
//!   the trainee's choices limited to result-keeping moves that make progress. Defender: within
//!   [`LOOKAHEAD_PLIES`].
//! * **Distance** (attacker only): trainee moves until the result is secured under the same
//!   search, the trainee minimising and the opponent maximising.
//!
//! The searches probe every position as if its clock were zero (WDL tables only): they start
//! from pool positions with a zero clock and run a bounded number of plies, so the fifty-move
//! rule cannot change a value they see. Results are memoised by position, so one `Search` shared
//! by a whole pool build costs at most the positions of its material.

use std::collections::HashMap;

use shakmaty::{Chess, Color, Move, Position};
use shakmaty_syzygy::SyzygyError;

use super::tables::{Tables, Value};

/// Plies the defender's only-move moments are counted within.
pub const LOOKAHEAD_PLIES: u8 = 8;

#[derive(Debug)]
pub enum GradeError {
    /// The search exceeded its node budget or depth; the position is dropped from its pool.
    #[cfg(test)]
    Budget,
    /// The tables disagree with themselves (a won position without a winning move).
    Inconsistent,
    Probe(SyzygyError),
}

impl From<SyzygyError> for GradeError {
    fn from(error: SyzygyError) -> Self {
        Self::Probe(error)
    }
}

impl std::fmt::Display for GradeError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            #[cfg(test)]
            Self::Budget => formatter.write_str("search budget exceeded"),
            Self::Inconsistent => formatter.write_str("tablebase answers are inconsistent"),
            Self::Probe(error) => write!(formatter, "{error}"),
        }
    }
}

/// A material change: the move that ends a technique's material.
pub fn changes_material(chess_move: &Move) -> bool {
    chess_move.is_capture() || chess_move.is_promotion()
}

pub(super) fn after(position: &Chess, chess_move: &Move) -> Chess {
    let mut child = position.clone();
    child.play_unchecked(chess_move);
    child
}

/// A position key that is exact for at most six pieces: piece and square per occupied square,
/// in square order, plus the side to move. `symmetric` folds the eight board symmetries, which
/// preserve every value when there is no pawn and no castling right.
fn key(position: &Chess, symmetric: bool) -> u64 {
    let board = position.board();
    let mut pieces: [(u8, u8); 6] = [(0, 0); 6];
    let mut count = 0;
    for (square, piece) in board.clone() {
        if count == pieces.len() {
            break;
        }
        let code = (u8::from(piece.color == Color::White) << 3) | u8::from(piece.role);
        pieces[count] = (u8::from(square), code);
        count += 1;
    }
    let turn = u64::from(position.turn() == Color::White);
    let encode = |transform: &dyn Fn(u8) -> u8| {
        let mut transformed = pieces;
        for entry in transformed.iter_mut().take(count) {
            entry.0 = transform(entry.0);
        }
        transformed[..count].sort_unstable();
        transformed[..count]
            .iter()
            .fold(turn, |acc, &(square, code)| {
                (acc << 10) | (u64::from(code) << 6) | u64::from(square)
            })
    };
    if !symmetric {
        return encode(&|square| square);
    }
    let transforms: [&dyn Fn(u8) -> u8; 8] = [
        &|s| s,
        &|s| s ^ 7,
        &|s| s ^ 56,
        &|s| s ^ 63,
        &|s| ((s & 7) << 3) | (s >> 3),
        &|s| (((s & 7) << 3) | (s >> 3)) ^ 7,
        &|s| (((s & 7) << 3) | (s >> 3)) ^ 56,
        &|s| (((s & 7) << 3) | (s >> 3)) ^ 63,
    ];
    transforms
        .iter()
        .map(|transform| encode(*transform))
        .min()
        .unwrap_or(turn)
}

/// A memoising search over one material. Build one per pool, or one per judging call.
pub struct Search<'t> {
    tables: &'t Tables,
    symmetric: bool,
    values: HashMap<u64, Value>,
    holding: HashMap<(u64, u8), u8>,
    pressing: HashMap<(u64, u8), u8>,
}

impl<'t> Search<'t> {
    /// `position` names the material: pawnless material uses all eight board symmetries.
    pub fn new(tables: &'t Tables, position: &Chess) -> Self {
        Self::with_symmetry(tables, position.board().pawns().is_empty())
    }

    /// `symmetric`: the material has no pawn, so all eight board symmetries fold.
    pub fn with_symmetry(tables: &'t Tables, symmetric: bool) -> Self {
        Self {
            tables,
            symmetric,
            values: HashMap::new(),
            holding: HashMap::new(),
            pressing: HashMap::new(),
        }
    }

    pub(super) fn key(&self, position: &Chess) -> u64 {
        key(position, self.symmetric)
    }

    /// Clock-free value for the side to move.
    pub fn value(&mut self, position: &Chess) -> Result<Value, SyzygyError> {
        let key = self.key(position);
        if let Some(&value) = self.values.get(&key) {
            return Ok(value);
        }
        let value = self.tables.value_ignoring_clock(position)?;
        self.values.insert(key, value);
        Ok(value)
    }

    /// The trainee's result-keeping moves in a drawn position, each with whether it secures the
    /// draw at once (a material change, stalemate or insufficient material).
    fn holding_moves(&mut self, position: &Chess) -> Result<Vec<(Move, Chess, bool)>, GradeError> {
        let mut moves = Vec::new();
        for chess_move in position.legal_moves() {
            let child = after(position, &chess_move);
            if self.value(&child)?.negate() < Value::Draw {
                continue;
            }
            let secures = changes_material(&chess_move)
                || child.is_stalemate()
                || child.is_insufficient_material();
            moves.push((chess_move, child, secures));
        }
        if moves.is_empty() {
            return Err(GradeError::Inconsistent);
        }
        Ok(moves)
    }

    /// Trainee to move in a drawn position with `plies` of look-ahead left.
    fn holding_node(&mut self, position: &Chess, plies: u8) -> Result<u8, GradeError> {
        if plies == 0 {
            return Ok(0);
        }
        let key = self.key(position);
        if let Some(&result) = self.holding.get(&(key, plies)) {
            return Ok(result);
        }
        let moves = self.holding_moves(position)?;
        let narrow = u8::from(moves.len() == 1);
        let mut best = u8::MAX;
        if moves.iter().any(|(_, _, secures)| *secures) {
            best = 0;
        } else {
            for (_, child, _) in moves {
                best = best.min(self.pressing_node(&child, plies - 1)?);
                if best == 0 {
                    break;
                }
            }
        }
        let result = narrow + best;
        self.holding.insert((key, plies), result);
        Ok(result)
    }

    /// The opponent's non-losing replies in a drawn position, in a fixed order, each with the
    /// position after it; replies that change material or end the game are left out, because
    /// they secure the draw.
    fn testing_replies(&mut self, position: &Chess) -> Result<Vec<(Move, Chess)>, GradeError> {
        let mut replies = Vec::new();
        for reply in position.legal_moves() {
            if changes_material(&reply) {
                continue;
            }
            let child = after(position, &reply);
            if child.is_game_over() || self.value(&child)? != Value::Draw {
                continue;
            }
            replies.push((reply, child));
        }
        Ok(replies)
    }

    /// Opponent to move in a drawn position with `plies` of look-ahead left.
    fn pressing_node(&mut self, position: &Chess, plies: u8) -> Result<u8, GradeError> {
        if plies == 0 {
            return Ok(0);
        }
        let key = self.key(position);
        if let Some(&result) = self.pressing.get(&(key, plies)) {
            return Ok(result);
        }
        // The trainee decides at most ceil((plies - 1) / 2) more times.
        let bound = plies / 2;
        let mut worst = 0u8;
        for (_, child) in self.testing_replies(position)? {
            worst = worst.max(self.holding_node(&child, plies - 1)?);
            if worst >= bound {
                break;
            }
        }
        self.pressing.insert((key, plies), worst);
        Ok(worst)
    }

    /// Opponent to move in a drawn position: the reply after which the trainee faces the most
    /// only-move moments within the full look-ahead, with that count. Ties go to the first reply
    /// in UCI order. `None` when no reply tests the trainee.
    pub fn most_testing_reply(
        &mut self,
        position: &Chess,
    ) -> Result<Option<(Move, u8)>, GradeError> {
        let mut replies = self.testing_replies(position)?;
        replies.sort_by_cached_key(|(reply, _)| {
            reply.to_uci(shakmaty::CastlingMode::Standard).to_string()
        });
        let mut best: Option<(Move, u8)> = None;
        for (reply, child) in replies {
            let narrow = self.holding_node(&child, LOOKAHEAD_PLIES)?;
            if narrow > 0 && best.as_ref().is_none_or(|(_, current)| narrow > *current) {
                best = Some((reply, narrow));
            }
        }
        Ok(best)
    }
}

/// Build-time grading: the attacker's distance and only-move moments, the defender's trivial
/// cut, and the pool score. Only the developer pool builder and the tests use it.
#[cfg(test)]
pub mod build {
    use std::collections::HashMap;

    use shakmaty::{Chess, Move, Position, Role};
    use shakmaty_syzygy::SyzygyError;

    use super::{after, changes_material, GradeError, Search, LOOKAHEAD_PLIES};
    use crate::endgame::tables::Value;

    /// An attacker position needs at least this many trainee moves to be worth an exercise.
    pub const MIN_ATTACKER_DISTANCE: u8 = 3;
    /// Weight of one only-move moment against one move of distance in the attacker's score.
    pub const NARROW_WEIGHT: u32 = 2;
    /// New positions one start position's attacker search may visit before it is dropped.
    pub const NODE_BUDGET: u64 = 2_000_000;
    /// Plies an attacker search may run before it is dropped (no position needs more than 100
    /// plies to its next zeroing move under the fifty-move rule; pawn moves restart the count).
    const MAX_SEARCH_PLIES: u32 = 600;

    /// The grade of one start position.
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub struct Grade {
        pub narrow: u8,
        pub distance: u8,
    }

    enum Progress {
        Secured,
        Continue(Chess),
    }

    /// The attacker's search over a shared defender `Search`, with its own memos and budget.
    pub struct AttackerSearch<'s, 't> {
        pub search: &'s mut Search<'t>,
        distances: HashMap<u64, u32>,
        winning: HashMap<u64, (u8, u8)>,
        losing: HashMap<u64, (u8, u8)>,
        nodes: u64,
        budget: u64,
    }

    impl<'s, 't> AttackerSearch<'s, 't> {
        pub fn new(search: &'s mut Search<'t>) -> Self {
            Self {
                search,
                distances: HashMap::new(),
                winning: HashMap::new(),
                losing: HashMap::new(),
                nodes: 0,
                budget: u64::MAX,
            }
        }

        fn key(&self, position: &Chess) -> u64 {
            self.search.key(position)
        }

        fn value(&mut self, position: &Chess) -> Result<Value, SyzygyError> {
            self.search.value(position)
        }

        pub fn memo_entries(&self) -> usize {
            self.winning.len()
                + self.losing.len()
                + self.search.holding.len()
                + self.search.pressing.len()
        }

        fn distance(&mut self, position: &Chess) -> Result<u32, SyzygyError> {
            let key = self.key(position);
            if let Some(&distance) = self.distances.get(&key) {
                return Ok(distance);
            }
            let distance = self.search.tables.distance_to_zeroing(position)?;
            self.distances.insert(key, distance);
            Ok(distance)
        }

        fn admit_node(&mut self) -> Result<(), GradeError> {
            self.nodes += 1;
            if self.nodes > self.budget {
                return Err(GradeError::Budget);
            }
            Ok(())
        }

        /// Grades an attacker start position (trainee to move, won).
        pub fn grade_attacker(&mut self, position: &Chess) -> Result<Grade, GradeError> {
            self.nodes = 0;
            self.budget = NODE_BUDGET;
            let result = self
                .winning_node(position, 0)
                .map(|(narrow, distance)| Grade { narrow, distance });
            self.budget = u64::MAX;
            result
        }

        /// Trainee to move in a won position: (only-move moments, distance) under the search.
        fn winning_node(&mut self, position: &Chess, plies: u32) -> Result<(u8, u8), GradeError> {
            let key = self.key(position);
            if let Some(&result) = self.winning.get(&key) {
                return Ok(result);
            }
            self.admit_node()?;
            if plies > MAX_SEARCH_PLIES {
                return Err(GradeError::Budget);
            }
            let parent = self.distance(position)?;
            let mut keeping = 0usize;
            let mut progress = Vec::new();
            let mut fallback: Vec<(u32, Chess)> = Vec::new();
            for chess_move in position.legal_moves() {
                let child = after(position, &chess_move);
                if self.value(&child)? != Value::Loss {
                    continue;
                }
                keeping += 1;
                if child.is_checkmate() || changes_material(&chess_move) {
                    progress.push(Progress::Secured);
                } else if chess_move.role() == Role::Pawn {
                    progress.push(Progress::Continue(child));
                } else {
                    let distance = self.distance(&child)?;
                    if distance < parent {
                        progress.push(Progress::Continue(child));
                    } else {
                        fallback.push((distance, child));
                    }
                }
            }
            if keeping == 0 {
                return Err(GradeError::Inconsistent);
            }
            if progress.is_empty() {
                // DTZ can be rounded by one, so a won position may show no strictly shorter move.
                let shortest = fallback
                    .iter()
                    .map(|(distance, _)| *distance)
                    .min()
                    .unwrap_or(0);
                progress.extend(
                    fallback
                        .into_iter()
                        .filter(|(distance, _)| *distance == shortest)
                        .map(|(_, child)| Progress::Continue(child)),
                );
            }
            progress.sort_by_key(|step| matches!(step, Progress::Continue(_)));
            let mut best = (u8::MAX, u8::MAX);
            for step in progress {
                let (narrow, distance) = match step {
                    Progress::Secured => (0, 0),
                    Progress::Continue(child) => self.losing_node(&child, plies + 1)?,
                };
                best = (best.0.min(narrow), best.1.min(distance));
                if best == (0, 0) {
                    break;
                }
            }
            let result = (
                u8::from(keeping == 1).saturating_add(best.0),
                best.1.saturating_add(1),
            );
            self.winning.insert(key, result);
            Ok(result)
        }

        /// Opponent to move in a lost position: the reply that demands most, per number.
        fn losing_node(&mut self, position: &Chess, plies: u32) -> Result<(u8, u8), GradeError> {
            let key = self.key(position);
            if let Some(&result) = self.losing.get(&key) {
                return Ok(result);
            }
            let mut worst = (0u8, 0u8);
            for reply in position.legal_moves() {
                if changes_material(&reply) {
                    continue;
                }
                let child = after(position, &reply);
                if child.is_game_over() {
                    continue;
                }
                let (narrow, distance) = self.winning_node(&child, plies + 1)?;
                worst = (worst.0.max(narrow), worst.1.max(distance));
            }
            self.losing.insert(key, worst);
            Ok(worst)
        }
    }

    impl Search<'_> {
        /// The defender's only-move moments within the look-ahead.
        pub fn grade_defender(&mut self, position: &Chess) -> Result<Grade, GradeError> {
            self.holding_node(position, LOOKAHEAD_PLIES)
                .map(|narrow| Grade {
                    narrow,
                    distance: 0,
                })
        }

        /// Whether the defender's move `chess_move` from `position` secures the draw at once: it
        /// changes material, stalemates, leaves insufficient material, or leaves the opponent no
        /// reply that tests the trainee within the look-ahead.
        pub fn defender_move_secures(
            &mut self,
            position: &Chess,
            chess_move: &Move,
        ) -> Result<bool, GradeError> {
            let child = after(position, chess_move);
            if changes_material(chess_move)
                || child.is_stalemate()
                || child.is_insufficient_material()
            {
                return Ok(true);
            }
            Ok(self.most_testing_reply(&child)?.is_none())
        }

        /// Defender trivial cut: whether some result-keeping move secures the draw at once.
        pub fn defender_can_secure_at_once(
            &mut self,
            position: &Chess,
        ) -> Result<bool, GradeError> {
            for (chess_move, _, secures) in self.holding_moves(position)? {
                if secures || self.defender_move_secures(position, &chess_move)? {
                    return Ok(true);
                }
            }
            Ok(false)
        }
    }

    /// The pool score: `distance + 2 × narrow` for the attacker, `narrow` for the defender.
    pub fn score(grade: Grade, attacker: bool) -> u32 {
        if attacker {
            u32::from(grade.distance) + NARROW_WEIGHT * u32::from(grade.narrow)
        } else {
            u32::from(grade.narrow)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::build::{score, Grade};
    use super::*;
    use crate::endgame::tables::tests::position;

    #[test]
    fn the_key_is_exact_and_folds_symmetries_only_when_asked() {
        let a = position("8/8/8/4k3/4r3/8/8/K6Q w - - 0 1");
        let mirrored = position("8/8/8/3k4/3r4/8/8/Q6K w - - 0 1");
        let flipped = position("k6q/8/8/4R3/4K3/8/8/8 b - - 0 1");
        assert_ne!(key(&a, false), key(&mirrored, false));
        assert_eq!(key(&a, true), key(&mirrored, true));
        // Colour flip is not a board symmetry: it must stay distinct.
        assert_ne!(key(&a, true), key(&flipped, true));
        let black_to_move = position("8/8/8/4k3/4r3/8/8/K6Q b - - 0 1");
        assert_ne!(key(&a, true), key(&black_to_move, true));
    }

    #[test]
    fn scores_weigh_only_move_moments_for_the_attacker_only() {
        let grade = Grade {
            narrow: 2,
            distance: 5,
        };
        assert_eq!(score(grade, true), 9);
        assert_eq!(score(grade, false), 2);
    }

    /// Grades from the built-in tables, as the pool builder computes them.
    mod built_in {
        use super::super::build::{AttackerSearch, MIN_ATTACKER_DISTANCE};
        use super::super::Search;
        use crate::endgame::service::built_in_tables;
        use crate::endgame::tables::tests::position;

        #[test]
        fn the_pawn_reference_is_long_and_narrow_and_a_forced_promotion_is_trivial() {
            let tables = built_in_tables().unwrap();
            let reference = position("4k3/8/8/8/8/8/4P3/4K3 w - - 0 1");
            let mut shared = Search::new(&tables, &reference);
            let grade = AttackerSearch::new(&mut shared)
                .grade_attacker(&reference)
                .unwrap();
            assert_eq!((grade.narrow, grade.distance), (4, 15));

            // 1.Qc3 leaves Black only promotions, after which White still wins: one move.
            let boxed = position("7Q/8/8/8/8/1K6/4p3/3k4 w - - 0 1");
            let mut shared = Search::new(&tables, &boxed);
            let grade = AttackerSearch::new(&mut shared)
                .grade_attacker(&boxed)
                .unwrap();
            assert!(grade.distance < MIN_ATTACKER_DISTANCE, "{grade:?}");
        }

        #[test]
        fn a_defender_whose_only_move_draws_at_once_is_trivial() {
            let tables = built_in_tables().unwrap();
            let promotes = position("6KQ/8/8/8/8/8/p7/1k6 b - - 0 1");
            let mut search = Search::new(&tables, &promotes);
            assert_eq!(search.grade_defender(&promotes).unwrap().narrow, 1);
            assert!(search.defender_can_secure_at_once(&promotes).unwrap());

            let reference = position("8/8/8/6K1/1Q6/4k3/2p5/8 b - - 0 1");
            assert_eq!(search.grade_defender(&reference).unwrap().narrow, 4);
            assert!(!search.defender_can_secure_at_once(&reference).unwrap());
        }
    }
}
