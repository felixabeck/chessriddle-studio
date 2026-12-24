//! What a ChessRiddle Training attempt keeps beside its session record, and how the Coach reads it.
//!
//! A [`PracticePuzzle`] holds what was submitted (the whole variation tree) and what the server
//! answered, with the ratings and the requested difficulty around it. `practice_sessions.rs` stores
//! it; here it is checked on the way in, worded for the Coach, summed up per session, and named by
//! the marks of an answer (`[[puzzle:<session>:<attempt>]]`).

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use shakmaty::{fen::Fen, san::SanPlus, uci::UciMove, CastlingMode, Chess, Color, Position};
use specta::Type;
use tokio_util::sync::CancellationToken;

use super::{
    notebook::{NotebookError, NotebookStore},
    personal_game_links::{marked_targets, with_links, LinkingCancelled, PersonalSegment},
    practice_sessions::{
        is_valid_session_id, PracticeAttemptResult, PracticeSessionStore, PracticeStoreError,
        MAX_FEN_BYTES, MAX_SHOWN_PLIES,
    },
    puzzle_notes::kept_puzzle_links,
};
use crate::chessriddle_training::{
    canonical_tree, game_position, history::AccountAttempt, play_san, same_position,
    valid_evaluation_guess, EvaluationVerdict, TrainingFeedback, TrainingGame, TrainingPuzzleType,
    TrainingTreeNode, TrainingVerdict, MAX_EVALUATION, MAX_FEEDBACK_MOVES, MAX_FEEDBACK_SAN_LENGTH,
    MAX_TRAINING_GAME_PLIES, MAX_TRAINING_SUBMISSION_PLIES,
};

/// What a puzzle mark's inside starts with: `[[puzzle:<session>:<attempt>]]`.
pub(crate) const PUZZLE_MARK_PREFIX: &str = "puzzle:";
/// The most puzzle links one answer shows.
pub(crate) const MAX_ANSWER_PUZZLE_LINKS: usize = 12;
/// The most bytes of a submitted tree one attempt's line shows; a longer tree says it was cut.
pub(crate) const MAX_TREE_TEXT_BYTES: usize = 4 * 1024;
const MAX_UCI_BYTES: usize = 5;

/// A ChessRiddle puzzle as it was submitted and judged.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PracticePuzzle {
    pub kind: TrainingPuzzleType,
    /// The type guess of a mixed puzzle.
    pub classified_as: Option<TrainingPuzzleType>,
    /// The requested difficulty as a rating offset; null where none is requested (mistakes).
    pub difficulty: Option<i32>,
    /// The player's rating for this type of puzzle before the attempt; null when unknown.
    pub player_rating_before: Option<f64>,
    /// Everything that was submitted, from the solver's first move.
    pub tree: TrainingTreeNode,
    pub verdict: TrainingVerdict,
    /// How many half-moves were announced before a pre-moves puzzle.
    #[serde(default)]
    pub pre_moves: Option<u8>,
    /// Those half-moves; absent in records from before they were kept.
    #[serde(default)]
    pub announced: Option<PracticeAnnounced>,
    /// The pieces of a pieceless puzzle, or the opening's positions, were shown while solving.
    #[serde(default)]
    pub revealed: bool,
    /// The opening an opening blunder was looked for in, and the answer to it.
    #[serde(default)]
    pub opening: Option<PracticeOpening>,
}

/// The moves a pre-moves puzzle announced, which lead from the position the board showed to the
/// attempt's position.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PracticeAnnounced {
    /// The position the board showed, as a FEN.
    pub from: String,
    /// SAN.
    pub moves: Vec<String>,
}

impl PracticeAnnounced {
    /// Whether the moves are legal from the shown position and lead to the attempt's.
    fn leads_to(&self, fen: &str) -> bool {
        self.moves.len() <= MAX_TRAINING_GAME_PLIES
            && self.from.len() <= MAX_FEN_BYTES
            && self
                .moves
                .iter()
                .all(|san| san.len() <= MAX_FEEDBACK_SAN_LENGTH && san.is_ascii())
            && position(&self.from)
                .zip(position(fen))
                .is_some_and(|(mut reached, asked)| {
                    self.moves
                        .iter()
                        .all(|san| play_san(&mut reached, san).is_ok())
                        && same_position(&reached, &asked)
                })
    }

    /// The shown position and the moves with their numbers.
    fn text(&self) -> String {
        let Some(shown) = position(&self.from) else {
            return String::new();
        };
        let mut number = shown.fullmoves().get();
        let mut white = shown.turn() == Color::White;
        let mut moves = Vec::new();
        for san in &self.moves {
            moves.push(match (white, moves.is_empty()) {
                (true, _) => format!("{number}.{san}"),
                (false, true) => format!("{number}...{san}"),
                (false, false) => san.clone(),
            });
            number += u32::from(!white);
            white = !white;
        }
        format!(": {} from the shown FEN {}", moves.join(" "), self.from)
    }
}

/// An opening blunder's opening. The attempt's position is the one after `selected_ply`, or after the
/// blunder (`game.ply`) when no move was named.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PracticeOpening {
    pub game: TrainingGame,
    /// The half-move the player named as the blunder, from 1.
    pub selected_ply: Option<u16>,
}

impl PracticeOpening {
    /// The half-move the submitted line starts after.
    fn answered_ply(&self) -> u16 {
        self.selected_ply.unwrap_or(self.game.ply)
    }

    /// Whether both half-moves are in the opening and it leads to the attempt's position.
    fn leads_to(&self, fen: &str) -> bool {
        let moves = &self.game.moves;
        let inside = |ply: u16| (1..=moves.len()).contains(&usize::from(ply));
        moves.len() <= MAX_TRAINING_GAME_PLIES
            && inside(self.game.ply)
            && inside(self.answered_ply())
            && moves
                .iter()
                .all(|san| san.len() <= MAX_FEEDBACK_SAN_LENGTH && san.is_ascii())
            && game_position(moves, usize::from(self.answered_ply()))
                .zip(position(fen))
                .is_some_and(|(reached, asked)| same_position(&reached, &asked))
            && game_position(moves, usize::from(self.game.ply)).is_some()
    }

    /// Half-move `ply` with its number, as `4...Nxe4`.
    fn numbered(&self, ply: u16) -> String {
        let san = usize::from(ply)
            .checked_sub(1)
            .and_then(|index| self.game.moves.get(index))
            .map_or("?", String::as_str);
        let dots = if ply % 2 == 1 { "." } else { "..." };
        format!("{}{dots}{san}", ply.div_ceil(2))
    }

    /// The opening up to its later half-move of interest, as numbered moves.
    fn text(&self) -> String {
        let shown = usize::from(self.answered_ply().max(self.game.ply));
        let moves = self.game.moves.iter().take(shown).enumerate();
        moves
            .map(|(index, san)| {
                if index % 2 == 0 {
                    format!("{}.{san}", index / 2 + 1)
                } else {
                    san.clone()
                }
            })
            .collect::<Vec<_>>()
            .join(" ")
    }
}

/// Whether `puzzle` holds the answer its type takes: an evaluation puzzle a number with its
/// comparison and no moves, every other one a legal tree from `fen`.
fn valid_answer(puzzle: &PracticePuzzle, fen: &str, solution_shown: bool) -> bool {
    let Some(evaluation) = &puzzle.verdict.evaluation else {
        return puzzle.kind != TrainingPuzzleType::Evaluation
            && canonical_tree(&puzzle.tree, fen, solution_shown).is_ok();
    };
    let on_scale = |value: f64| value.abs() <= MAX_EVALUATION;
    puzzle.kind == TrainingPuzzleType::Evaluation
        && puzzle.tree.r#move.is_empty()
        && puzzle.tree.children.is_empty()
        && position(fen).is_some()
        && evaluation.guess.is_none() == solution_shown
        && evaluation.guess.is_none_or(valid_evaluation_guess)
        && evaluation.actual.is_finite()
        && evaluation.uncapped.is_none_or(f64::is_finite)
        && on_scale(evaluation.lower)
        && on_scale(evaluation.upper)
}

/// Whether `puzzle` is one the store keeps: an answer of its type and a bounded verdict.
pub(crate) fn valid_puzzle(puzzle: &PracticePuzzle, fen: &str, solution_shown: bool) -> bool {
    let verdict = &puzzle.verdict;
    let token = |token: &String| token.len() <= MAX_UCI_BYTES && token.is_ascii();
    let san = |san: &String| san.len() <= MAX_FEEDBACK_SAN_LENGTH && san.is_ascii();
    valid_answer(puzzle, fen, solution_shown)
        && match &puzzle.opening {
            Some(opening) => {
                puzzle.kind == TrainingPuzzleType::OpeningBlunder && opening.leads_to(fen)
            }
            None => puzzle.kind != TrainingPuzzleType::OpeningBlunder,
        }
        && puzzle.announced.as_ref().is_none_or(|announced| {
            puzzle.kind == TrainingPuzzleType::PreMoves
                && puzzle.pre_moves.map(usize::from) == Some(announced.moves.len())
                && announced.leads_to(fen)
        })
        && puzzle.player_rating_before.is_none_or(f64::is_finite)
        // Up to several thousand characters the record has no use for.
        && verdict.explanation.is_none()
        && verdict.puzzle_rating.is_finite()
        && verdict.rating_change.is_finite()
        && verdict.player_rating.is_none_or(f64::is_finite)
        && verdict.correct_variation.len() <= MAX_SHOWN_PLIES
        && verdict.correct_variation.iter().all(token)
        && verdict.incorrect_move.iter().all(token)
        && verdict.correct_move.iter().all(token)
        && verdict
            .incorrect_move_path
            .as_ref()
            .is_none_or(|path| path.len() < MAX_TRAINING_SUBMISSION_PLIES)
        && match &verdict.feedback {
            TrainingFeedback::PlayerMoveNotBest { san: named }
            | TrainingFeedback::IllegalMove { san: named }
            | TrainingFeedback::WrongPosition { san: named, .. } => san(named),
            TrainingFeedback::Draw { detail } => {
                detail.as_ref().is_none_or(|detail| san(&detail.san))
            }
            TrainingFeedback::OpponentDefenseWeak { sans } => {
                sans.len() <= MAX_FEEDBACK_MOVES && sans.iter().all(san)
            }
            _ => true,
        }
}

/// The number of a puzzle's exercise `<source>#<id>`.
pub(crate) fn puzzle_id(exercise: &str) -> Option<i32> {
    exercise
        .split_once('#')?
        .1
        .parse()
        .ok()
        .filter(|id| *id > 0)
}

/// The puzzle as a change line and the export name it: its number, else its exercise as stored.
pub(crate) fn puzzle_label(exercise: &str) -> String {
    puzzle_id(exercise).map_or_else(|| exercise.to_owned(), |id| format!("#{id}"))
}

// ---------------------------------------------------------------------------------------------
// Why an attempt failed
// ---------------------------------------------------------------------------------------------

/// The half-move of the verdict's wrong move, from 1: the server's path counts from the first
/// submitted move, and `[-1]` is that move itself.
fn wrong_half_move(verdict: &TrainingVerdict) -> Option<usize> {
    verdict.incorrect_move_path.as_ref().map(|path| {
        if path.as_slice() == [-1] {
            1
        } else {
            path.len() + 1
        }
    })
}

/// Why a puzzle was not solved, the one reason the totals count it under.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum PuzzleReason {
    SolutionShown,
    WrongType,
    WrongBlunder,
    WeakDefence,
    MissingReply,
    LineTooShort,
    Draw,
    OwnKingMated,
    WrongFirstMove,
    WrongLaterMove,
    TooGoodForWhite,
    TooGoodForBlack,
    OutsideRange,
    Other,
}

impl PuzzleReason {
    fn of(solution_shown: bool, verdict: &TrainingVerdict) -> Self {
        if solution_shown {
            return Self::SolutionShown;
        }
        if let Some(evaluation) = &verdict.evaluation {
            return if evaluation
                .guess
                .is_some_and(|guess| guess > evaluation.actual)
            {
                Self::TooGoodForWhite
            } else {
                Self::TooGoodForBlack
            };
        }
        match &verdict.feedback {
            TrainingFeedback::Misclassified => Self::WrongType,
            TrainingFeedback::WrongPosition { .. } => Self::WrongBlunder,
            TrainingFeedback::OpponentDefenseWeak { .. } => Self::WeakDefence,
            TrainingFeedback::OpponentResponseMissing => Self::MissingReply,
            TrainingFeedback::LineTooShort => Self::LineTooShort,
            TrainingFeedback::Draw { .. } => Self::Draw,
            TrainingFeedback::PlayerMated => Self::OwnKingMated,
            _ => Self::of_half_move(wrong_half_move(verdict)),
        }
    }

    fn of_half_move(half_move: Option<usize>) -> Self {
        match half_move {
            Some(1) => Self::WrongFirstMove,
            Some(half_move) if half_move % 2 == 1 => Self::WrongLaterMove,
            _ => Self::Other,
        }
    }

    /// The reason of an attempt listed by the account, which tells the server's code and the
    /// wrong half-move, and of a missed evaluation not in which direction.
    pub(crate) fn of_account(attempt: &AccountAttempt) -> Self {
        if attempt.solution_shown {
            return Self::SolutionShown;
        }
        if attempt.kind == TrainingPuzzleType::Evaluation {
            return Self::OutsideRange;
        }
        match attempt.reject_code.as_deref() {
            Some("misclassified") => Self::WrongType,
            Some("wrong_position") => Self::WrongBlunder,
            Some("opponent_defense_weak") => Self::WeakDefence,
            Some("opponent_response_missing") => Self::MissingReply,
            Some("line_too_short") => Self::LineTooShort,
            Some("draw") => Self::Draw,
            Some("player_mated") => Self::OwnKingMated,
            _ => Self::of_half_move(attempt.wrong_half_move),
        }
    }

    pub(crate) fn label(self) -> &'static str {
        match self {
            Self::SolutionShown => "solution shown",
            Self::WrongType => "only the puzzle type guessed wrong",
            Self::WrongBlunder => "another move of the opening named as the blunder",
            Self::WeakDefence => "weak opponent defence",
            Self::MissingReply => "an opponent reply missing",
            Self::LineTooShort => "line too short",
            Self::Draw => "line leads to a draw",
            Self::OwnKingMated => "own king mated",
            Self::WrongFirstMove => "own first move wrong",
            Self::WrongLaterMove => "own later move wrong",
            Self::TooGoodForWhite => "position estimated too good for White",
            Self::TooGoodForBlack => "position estimated too good for Black",
            Self::OutsideRange => "estimate outside the accepted range",
            Self::Other => "other",
        }
    }
}

// ---------------------------------------------------------------------------------------------
// The words of one attempt
// ---------------------------------------------------------------------------------------------

fn position(fen: &str) -> Option<Chess> {
    Fen::from_ascii(fen.as_bytes())
        .ok()?
        .into_position(CastlingMode::Standard)
        .ok()
}

fn side_name(side: Color) -> &'static str {
    match side {
        Color::White => "White",
        Color::Black => "Black",
    }
}

/// Writes moves with their numbers and side lines, up to a byte bound.
struct TreeWriter {
    text: String,
    cut: bool,
}

impl TreeWriter {
    /// Writes `siblings`, the first as the line and the others in parentheses behind its first
    /// move, then the line's continuation. `numbered` is false only right after White's move.
    fn line(&mut self, before: &Chess, siblings: &[TrainingTreeNode], numbered: bool) {
        let Some((first, others)) = siblings.split_first() else {
            return;
        };
        if self.text.len() >= MAX_TREE_TEXT_BYTES {
            self.cut = true;
            return;
        }
        let mut after = before.clone();
        let Some(mv) = first
            .r#move
            .parse::<UciMove>()
            .ok()
            .and_then(|uci| uci.to_move(before).ok())
        else {
            return;
        };
        if !(self.text.is_empty() || self.text.ends_with('(')) {
            self.text.push(' ');
        }
        match before.turn() {
            Color::White => self.text.push_str(&format!("{}.", before.fullmoves())),
            Color::Black if numbered => {
                self.text.push_str(&format!("{}...", before.fullmoves()));
            }
            Color::Black => {}
        }
        let san = SanPlus::from_move_and_play_unchecked(&mut after, &mv);
        self.text.push_str(&san.to_string());
        for other in others {
            // With room for the parenthesis itself, so that a cut never leaves an empty one.
            if self.text.len() + 2 >= MAX_TREE_TEXT_BYTES {
                self.cut = true;
                break;
            }
            self.text.push_str(" (");
            self.line(before, std::slice::from_ref(other), true);
            self.text.push(')');
        }
        self.line(&after, &first.children, !others.is_empty());
    }
}

/// The submitted tree as numbered moves from `fen`, side lines in parentheses; empty when nothing
/// was entered.
pub(crate) fn tree_text(fen: &str, tree: &TrainingTreeNode) -> String {
    let Some(start) = position(fen) else {
        return String::new();
    };
    if tree.r#move.is_empty() {
        return String::new();
    }
    let mut writer = TreeWriter {
        text: String::new(),
        cut: false,
    };
    writer.line(&start, std::slice::from_ref(tree), true);
    if writer.cut {
        writer
            .text
            .push_str(" … (the tree is longer and was cut here)");
    }
    writer.text
}

/// A type of puzzle with what it asks for.
pub(crate) fn kind_text(kind: TrainingPuzzleType) -> &'static str {
    match kind {
        TrainingPuzzleType::Tactic => "tactical",
        TrainingPuzzleType::Positional => "positional",
        TrainingPuzzleType::PreMoves => "pre-moves (moves announced, not shown on the board)",
        TrainingPuzzleType::Pieceless => "pieceless (solved from a list of the pieces)",
        TrainingPuzzleType::OpeningBlunder => {
            "opening blunder (find the mistake in an opening and refute it)"
        }
        TrainingPuzzleType::Evaluation => "evaluation (estimate the engine's evaluation)",
        TrainingPuzzleType::Conversion => {
            "conversion (one move that keeps a clearly better position clearly better)"
        }
        TrainingPuzzleType::Resistance => {
            "resistance (the one move that resists most in a worse position)"
        }
    }
}

/// What was asked: type, guess, ratings and difficulty. `fen` is the position the line starts from.
pub(crate) fn facts_text(puzzle: &PracticePuzzle, fen: &str) -> String {
    let mut text = kind_text(puzzle.kind).to_owned();
    if let Some(count) = puzzle.pre_moves {
        text.push_str(&format!(", {count} half-moves announced"));
        if let Some(announced) = &puzzle.announced {
            text.push_str(&announced.text());
        }
    }
    if puzzle.kind == TrainingPuzzleType::Pieceless {
        if let Some(position) = position(fen) {
            let pieces = position.board().occupied().count();
            text.push_str(&format!(", {pieces} pieces"));
        }
    }
    if let Some(opening) = &puzzle.opening {
        text.push_str(&format!(", opening {}", opening.text()));
    }
    if puzzle.revealed {
        text.push_str(match puzzle.kind {
            TrainingPuzzleType::OpeningBlunder => ", with the opening shown on the board",
            _ => ", with the pieces shown on the board",
        });
    }
    if let Some(guess) = puzzle.classified_as {
        text.push_str(&format!(" (player guessed {})", kind_text(guess)));
    }
    text.push_str(&format!(
        ", puzzle rating {}",
        puzzle.verdict.puzzle_rating.round()
    ));
    if let Some(rating) = puzzle.player_rating_before {
        text.push_str(&format!(", player's rating before {}", rating.round()));
    }
    if let Some(difficulty) = puzzle.difficulty {
        text.push_str(&format!(", requested difficulty {difficulty:+}"));
    }
    text.push_str(if puzzle.verdict.rated {
        ", rated"
    } else {
        ", unrated"
    });
    text
}

/// The estimate of an evaluation puzzle beside the engine's value, in pawns from White's side.
pub(crate) fn evaluation_text(evaluation: &EvaluationVerdict) -> String {
    let estimate = evaluation.guess.map_or_else(
        || "no estimate submitted".to_owned(),
        |guess| format!("estimated {guess:+.1}"),
    );
    let engine = match evaluation.uncapped {
        Some(real) => format!(
            "{real:+.1}, graded as {:+.1}, the end of the scale",
            evaluation.actual
        ),
        None => format!("{:+.1}", evaluation.actual),
    };
    let depth = evaluation
        .depth
        .map_or_else(String::new, |depth| format!(" at depth {depth}"));
    format!(
        "{estimate}, Stockfish{depth} {engine} (pawns, + is better for White; accepted {:+.1} to \
         {:+.1})",
        evaluation.lower, evaluation.upper
    )
}

/// Why the attempt failed, with what the server names, and which move of the tree was wrong.
/// `wrong_san` is that move in SAN.
pub(crate) fn reason_text(
    fen: &str,
    puzzle: &PracticePuzzle,
    solution_shown: bool,
    wrong_san: Option<&str>,
) -> String {
    let verdict = &puzzle.verdict;
    let mut text = format!(
        "reason: {}",
        PuzzleReason::of(solution_shown, verdict).label()
    );
    if let (TrainingFeedback::WrongPosition { .. }, Some(opening)) =
        (&verdict.feedback, &puzzle.opening)
    {
        text.push_str(&format!(
            " (named {}, the blunder was {})",
            opening.numbered(opening.answered_ply()),
            opening.numbered(opening.game.ply)
        ));
    }
    match &verdict.feedback {
        TrainingFeedback::OpponentDefenseWeak { sans } => {
            text.push_str(&format!(" ({})", sans.join(", ")));
        }
        TrainingFeedback::Draw {
            detail: Some(detail),
        } => text.push_str(&format!(" ({})", detail.san)),
        _ => {}
    }
    if let (Some(half_move), Some(start)) = (wrong_half_move(verdict), position(fen)) {
        let solver = half_move % 2 == 1;
        let side = if solver { start.turn() } else { !start.turn() };
        // The move number grows with every move of Black.
        let black_moves = match start.turn() {
            Color::White => (half_move - 1) / 2,
            Color::Black => half_move / 2,
        };
        let number = u32::from(start.fullmoves()) as usize + black_moves;
        let dots = if side == Color::White { "." } else { "..." };
        text.push_str(&format!(
            ", wrong move {number}{dots}{} (half-move {half_move}, {}, played for {})",
            wrong_san.unwrap_or("?"),
            side_name(side),
            if solver { "the player" } else { "the opponent" },
        ));
    }
    text
}

// ---------------------------------------------------------------------------------------------
// The totals of a session
// ---------------------------------------------------------------------------------------------

/// One recorded puzzle row, as the totals read it.
pub(crate) struct PuzzleRow {
    pub exercise: String,
    pub result: PracticeAttemptResult,
    pub solution_shown: bool,
    pub puzzle: PracticePuzzle,
}

/// What recorded puzzles add up to.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct PuzzleTotals {
    right_at_first: u32,
    right_after_short: u32,
    reasons: BTreeMap<PuzzleReason, u32>,
    average_rating: i64,
    average_difference: Option<i64>,
    guesses: u32,
    wrong_guesses: u32,
    estimates: Option<EstimateTotals>,
}

/// How the estimates of a session's evaluation puzzles missed, in hundredths of a pawn.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct EstimateTotals {
    count: usize,
    average_distance: i64,
    /// Above zero where the positions were on average estimated too good for White.
    average_error: i64,
}

/// The totals over the rows of one session, or of a period, in their order; `None` without a judged puzzle.
pub(crate) fn puzzle_totals(rows: &[PuzzleRow]) -> Option<PuzzleTotals> {
    let mut totals = PuzzleTotals::default();
    let mut short: HashSet<&str> = HashSet::new();
    let (mut ratings, mut differences, mut errors) = (Vec::new(), Vec::new(), Vec::new());
    for row in rows {
        let after_short = match row.result {
            PracticeAttemptResult::TooShort => {
                short.insert(&row.exercise);
                continue;
            }
            _ => short.remove(row.exercise.as_str()),
        };
        let puzzle = &row.puzzle;
        match (row.result, after_short) {
            (PracticeAttemptResult::Right, false) => totals.right_at_first += 1,
            (PracticeAttemptResult::Right, true) => totals.right_after_short += 1,
            _ => {
                *totals
                    .reasons
                    .entry(PuzzleReason::of(row.solution_shown, &puzzle.verdict))
                    .or_default() += 1;
            }
        }
        if let Some(guess) = puzzle.classified_as {
            totals.guesses += 1;
            totals.wrong_guesses += u32::from(guess != puzzle.kind);
        }
        if let Some(evaluation) = &puzzle.verdict.evaluation {
            errors.extend(
                evaluation
                    .guess
                    .map(|guess| (guess - evaluation.actual) * 100.0),
            );
        }
        ratings.push(puzzle.verdict.puzzle_rating);
        if let Some(before) = puzzle.player_rating_before {
            differences.push(puzzle.verdict.puzzle_rating - before);
        }
    }
    let average =
        |values: &[f64]| (values.iter().sum::<f64>() / values.len() as f64).round() as i64;
    if ratings.is_empty() {
        return None;
    }
    totals.average_rating = average(&ratings);
    totals.average_difference = (!differences.is_empty()).then(|| average(&differences));
    totals.estimates = (!errors.is_empty()).then(|| EstimateTotals {
        count: errors.len(),
        average_distance: average(&errors.iter().map(|error| error.abs()).collect::<Vec<_>>()),
        average_error: average(&errors),
    });
    Some(totals)
}

/// How often each reason is in `reasons`; `None` for none.
pub(crate) fn reason_counts(reasons: impl IntoIterator<Item = PuzzleReason>) -> Option<String> {
    let mut counts = BTreeMap::new();
    for reason in reasons {
        *counts.entry(reason).or_default() += 1;
    }
    counted(&counts)
}

fn counted(reasons: &BTreeMap<PuzzleReason, u32>) -> Option<String> {
    let reasons: Vec<String> = reasons
        .iter()
        .map(|(reason, count)| format!("{count} {}", reason.label()))
        .collect();
    (!reasons.is_empty()).then(|| reasons.join(", "))
}

impl PuzzleTotals {
    pub(crate) fn text(&self) -> String {
        let mut text = format!(
            "Puzzles: {} right at the first submission, {} right after one that was too short",
            self.right_at_first, self.right_after_short
        );
        if let Some(reasons) = counted(&self.reasons) {
            text.push_str(&format!("; not right: {reasons}"));
        }
        text.push_str(&format!("; average puzzle rating {}", self.average_rating));
        if let Some(difference) = self.average_difference {
            text.push_str(&format!(
                " ({difference:+} against the player's rating before)"
            ));
        }
        if self.guesses > 0 {
            text.push_str(&format!(
                "; puzzle type guessed wrong {} of {} times",
                self.wrong_guesses, self.guesses
            ));
        }
        if let Some(estimates) = self.estimates {
            let pawns = |hundredths: i64| hundredths as f64 / 100.0;
            text.push_str(&format!(
                "; {} positions estimated, on average {:.2} pawns off, with a mean error of {:+.2} \
                 (+ is too good for White)",
                estimates.count,
                pawns(estimates.average_distance),
                pawns(estimates.average_error)
            ));
        }
        text.push('.');
        text
    }
}

// ---------------------------------------------------------------------------------------------
// The links of an answer
// ---------------------------------------------------------------------------------------------

/// A recorded puzzle an answer links to.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PersonalPuzzleLink {
    pub session: String,
    /// The attempt's number in its session, from 1.
    pub attempt: u32,
    /// ChessRiddle's number of the puzzle.
    pub puzzle_id: i32,
}

/// The attempt a puzzle mark names, or `None` when the bracket is no valid puzzle mark.
fn marked_puzzle(written: &str) -> Option<(String, u32)> {
    let (session, attempt) = written.strip_prefix(PUZZLE_MARK_PREFIX)?.split_once(':')?;
    let session = session.trim();
    let attempt = attempt.trim().parse().ok().filter(|attempt| *attempt > 0)?;
    is_valid_session_id(session).then(|| (session.to_owned(), attempt))
}

/// Resolves the puzzle marks of a final answer's `segments` against the stored sessions, then the
/// notes that keep their puzzle, as [`super::personal_game_links::link_games`] does for games: a mark that names no
/// recorded puzzle is dropped, so is every mark when the store cannot be read (logged once), and
/// only a cancellation ends the turn.
pub(crate) async fn link_puzzles(
    segments: Vec<PersonalSegment>,
    store: Option<&Arc<PracticeSessionStore>>,
    notebook: &Arc<NotebookStore>,
    turn_id: &str,
    cancellation: &CancellationToken,
) -> Result<Vec<PersonalSegment>, LinkingCancelled> {
    let marked = marked_targets(&segments, MAX_ANSWER_PUZZLE_LINKS, marked_puzzle);
    let mut targets = HashMap::new();
    let mut readable = true;
    if !marked.is_empty() {
        let found = match store {
            Some(store) => store.puzzle_links(marked.clone(), cancellation).await,
            None => Err(PracticeStoreError::Unavailable),
        };
        match found {
            Ok(found) => targets.extend(
                found
                    .into_iter()
                    .map(|link| ((link.session.clone(), link.attempt), link)),
            ),
            Err(PracticeStoreError::Cancelled) => return Err(LinkingCancelled),
            Err(error) => {
                readable = false;
                log::warn!(
                    "personal_coach: puzzle links not resolved (turn_id={turn_id}): {error:?}"
                );
            }
        }
    }
    // The puzzle of a session that is no longer stored is kept by its note. A practice store that
    // could not be read may still hold the attempt a mark means, so its marks are dropped.
    let gone: Vec<_> = marked
        .into_iter()
        .filter(|mark| readable && !targets.contains_key(mark))
        .collect();
    if !gone.is_empty() {
        let kept = kept_puzzle_links(notebook, gone).await;
        if cancellation.is_cancelled() {
            return Err(LinkingCancelled);
        }
        match kept {
            Ok(kept) => targets.extend(
                kept.into_iter()
                    .map(|link| ((link.session.clone(), link.attempt), link)),
            ),
            Err(NotebookError::Cancelled) => return Err(LinkingCancelled),
            Err(error) => {
                log::warn!("personal_coach: noted puzzles not linked (turn_id={turn_id}): {error}");
            }
        }
    }
    Ok(with_links(
        segments,
        PUZZLE_MARK_PREFIX,
        MAX_ANSWER_PUZZLE_LINKS,
        marked_puzzle,
        &targets,
        |puzzle| PersonalSegment::Puzzle {
            puzzle: puzzle.clone(),
        },
    ))
}

#[cfg(test)]
pub(crate) mod tests;
