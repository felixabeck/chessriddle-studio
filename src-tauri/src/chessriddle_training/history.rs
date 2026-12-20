//! The account's stored puzzle attempts and Arena answers, for the Coach: the judged ones of a
//! period, and one of them in full.
//!
//! An Arena writes no attempt, so the server lists its answers apart and only once it is over.
//! Both reads describe the past, so they are read tolerantly: an answer this version cannot
//! read is skipped and counted, and what an old one does not hold stays absent. Nothing here
//! reaches the renderer.

use chrono::{DateTime, SecondsFormat, Utc};
use serde::Deserialize;
use serde_json::Value;
use shakmaty::{fen::Fen, san::SanPlus, EnPassantMode};

use super::{
    accepted_evaluations, feedback, game_position, position, puzzle_object, uci, EvaluationVerdict,
    PuzzleWire, TrainingFeedback, TrainingGame, TrainingPuzzleType, TrainingSource,
    TrainingTreeNode, TrainingVerdict, MAX_TRAINING_CHILDREN, SAME_EVALUATION,
};
use crate::chessriddle::AccountError;

pub(crate) const PERIOD_ROUTE: &str = "/users/me/attempts/period";
/// Room for the 5,000 attempts and 5,000 Arena answers the server sends at most, at about 360 and
/// 260 bytes each.
pub(crate) const MAX_PERIOD_RESPONSE_BYTES: usize = 4 * 1024 * 1024;
/// A submitted tree may hold hundreds of moves.
pub(crate) const MAX_REVIEW_RESPONSE_BYTES: usize = 512 * 1024;

/// What the server numbers apart: an attempt, or an answer in an Arena.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum StoredAnswer {
    Attempt(i32),
    Arena(i32),
}

/// The route of one attempt or Arena answer in full.
pub(crate) fn review_route(answer: StoredAnswer) -> String {
    match answer {
        StoredAnswer::Attempt(id) => format!("/users/me/attempts/{id}/review"),
        StoredAnswer::Arena(id) => format!("/users/me/arena-answers/{id}/review"),
    }
}

/// The bounds of a period as the server reads them; `None` for a moment no date has.
pub(crate) fn period_query(from: i64, to: i64) -> Option<[(&'static str, String); 2]> {
    let moment = |ms: i64| {
        DateTime::from_timestamp_millis(ms)
            .map(|time| time.to_rfc3339_opts(SecondsFormat::Millis, true))
    };
    Some([("since", moment(from)?), ("until", moment(to)?)])
}

/// The type behind the server's name, every type of a stored attempt included.
fn attempt_kind(name: &str) -> Option<TrainingPuzzleType> {
    Some(match name {
        "TACTIC" => TrainingPuzzleType::Tactic,
        "POSITIONAL" => TrainingPuzzleType::Positional,
        "PRE_MOVES" => TrainingPuzzleType::PreMoves,
        "PIECELESS" => TrainingPuzzleType::Pieceless,
        "OPENING_BLUNDER" => TrainingPuzzleType::OpeningBlunder,
        "EVALUATION" => TrainingPuzzleType::Evaluation,
        "CONVERSION" => TrainingPuzzleType::Conversion,
        "RESISTANCE" => TrainingPuzzleType::Resistance,
        _ => return None,
    })
}

// ---------------------------------------------------------------------------------------------
// The attempts of a period
// ---------------------------------------------------------------------------------------------

/// Where an attempt was made.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum AttemptPlace {
    Website,
    App,
    /// Studio on any computer, this one included.
    Studio,
    Unknown,
}

/// What an answer was given in. Only a rated Duel writes an attempt, so every Duel here is one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum AnswerMode {
    Training,
    Duel,
    Arena,
}

impl AnswerMode {
    /// The mode of an attempt by what served its puzzle.
    fn of_attempt(origin: Option<&str>) -> Self {
        match origin {
            Some("duel_serve") => Self::Duel,
            _ => Self::Training,
        }
    }
}

/// One judged attempt or Arena answer of the account, without the puzzle and the moves.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct AccountAttempt {
    pub id: i32,
    pub puzzle: i32,
    pub kind: TrainingPuzzleType,
    /// Milliseconds since the epoch, by the server's clock.
    pub at: i64,
    pub correct: bool,
    pub solution_shown: bool,
    /// The change of a settled rated attempt.
    pub rating_change: Option<i32>,
    pub time_ms: i64,
    pub puzzle_rating: Option<i32>,
    pub reject_code: Option<String>,
    /// The half-move of the submitted line that was wrong, from 1.
    pub wrong_half_move: Option<usize>,
    /// Unknown for an Arena answer, whose device the server does not tell.
    pub place: AttemptPlace,
    pub mode: AnswerMode,
}

/// The account's answers in the finished Arenas of a period, oldest first.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct ArenaPeriod {
    pub answers: Vec<AccountAttempt>,
    /// Older answers of the period were left out by the server.
    pub truncated: bool,
    /// Answers this version could not read.
    pub skipped: usize,
}

/// The account's attempts of a period, oldest first, and its Arena answers apart.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct AccountPeriod {
    pub attempts: Vec<AccountAttempt>,
    /// Older attempts of the period were left out by the server.
    pub truncated: bool,
    /// Attempts this version could not read.
    pub skipped: usize,
    /// `None` from a server that does not tell them.
    pub arenas: Option<ArenaPeriod>,
}

fn account_attempt(row: Value) -> Option<AccountAttempt> {
    #[derive(Deserialize)]
    struct Wire {
        id: i32,
        puzzle_id: i32,
        puzzle_type: String,
        created_at: DateTime<Utc>,
        is_correct: bool,
        solution_shown: bool,
        is_rated: bool,
        rating_pending: bool,
        rating_change: i32,
        time_taken_ms: i64,
        puzzle_rating: Option<i32>,
        reject_code: Option<String>,
        wrong_half_move: Option<usize>,
        client_surface: Option<String>,
        #[serde(default)]
        origin: Option<String>,
    }
    let wire: Wire = serde_json::from_value(row).ok()?;
    Some(AccountAttempt {
        id: wire.id,
        puzzle: wire.puzzle_id,
        kind: attempt_kind(&wire.puzzle_type)?,
        at: wire.created_at.timestamp_millis(),
        correct: wire.is_correct,
        solution_shown: wire.solution_shown,
        rating_change: (wire.is_rated && !wire.rating_pending).then_some(wire.rating_change),
        time_ms: wire.time_taken_ms.max(0),
        puzzle_rating: wire.puzzle_rating,
        reject_code: wire.reject_code,
        wrong_half_move: wire.wrong_half_move.filter(|half_move| *half_move > 0),
        place: match wire.client_surface.as_deref() {
            Some("web") => AttemptPlace::Website,
            Some("app") => AttemptPlace::App,
            Some("desktop") => AttemptPlace::Studio,
            _ => AttemptPlace::Unknown,
        },
        mode: AnswerMode::of_attempt(wire.origin.as_deref()),
    })
}

fn arena_answer(row: Value) -> Option<AccountAttempt> {
    #[derive(Deserialize)]
    struct Wire {
        id: i32,
        puzzle_id: i32,
        puzzle_type: String,
        created_at: DateTime<Utc>,
        is_correct: bool,
        time_taken_ms: i64,
        puzzle_rating: i32,
        reject_code: Option<String>,
        wrong_half_move: Option<usize>,
    }
    let wire: Wire = serde_json::from_value(row).ok()?;
    Some(AccountAttempt {
        id: wire.id,
        puzzle: wire.puzzle_id,
        kind: attempt_kind(&wire.puzzle_type)?,
        at: wire.created_at.timestamp_millis(),
        correct: wire.is_correct,
        solution_shown: false,
        rating_change: None,
        time_ms: wire.time_taken_ms.max(0),
        puzzle_rating: Some(wire.puzzle_rating),
        reject_code: wire.reject_code,
        wrong_half_move: wire.wrong_half_move.filter(|half_move| *half_move > 0),
        place: AttemptPlace::Unknown,
        mode: AnswerMode::Arena,
    })
}

/// The rows `read` understands, oldest first, and how many it does not.
fn rows(
    rows: Vec<Value>,
    read: impl Fn(Value) -> Option<AccountAttempt>,
) -> (Vec<AccountAttempt>, usize) {
    let sent = rows.len();
    let mut attempts: Vec<AccountAttempt> = rows.into_iter().filter_map(read).collect();
    attempts.sort_by_key(|attempt| (attempt.at, attempt.id));
    let skipped = sent - attempts.len();
    (attempts, skipped)
}

pub(crate) fn period(body: &[u8]) -> Result<AccountPeriod, AccountError> {
    #[derive(Deserialize)]
    struct Wire {
        attempts: Vec<Value>,
        truncated: bool,
        #[serde(default)]
        arena_answers: Option<Vec<Value>>,
        #[serde(default)]
        arena_answers_truncated: bool,
    }
    let wire: Wire = serde_json::from_slice(body).map_err(|_| AccountError::Server)?;
    let (attempts, skipped) = rows(wire.attempts, account_attempt);
    Ok(AccountPeriod {
        attempts,
        truncated: wire.truncated,
        skipped,
        arenas: wire.arena_answers.map(|sent| {
            let (answers, skipped) = rows(sent, arena_answer);
            ArenaPeriod {
                answers,
                truncated: wire.arena_answers_truncated,
                skipped,
            }
        }),
    })
}

// ---------------------------------------------------------------------------------------------
// One attempt or Arena answer in full
// ---------------------------------------------------------------------------------------------

/// One stored attempt or Arena answer with its puzzle, what was submitted and how it was judged.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct AttemptReview {
    pub puzzle: i32,
    pub kind: TrainingPuzzleType,
    /// Milliseconds since the epoch, by the server's clock.
    pub at: i64,
    /// The position the submitted line starts from.
    pub fen: String,
    pub game: Option<TrainingGame>,
    /// The half-move named as the blunder of an opening.
    pub selected_ply: Option<u16>,
    pub classified_as: Option<TrainingPuzzleType>,
    /// What was submitted; the root's move is empty when nothing was.
    pub tree: TrainingTreeNode,
    /// The estimate of an evaluation puzzle.
    pub guess: Option<f64>,
    pub solution_shown: bool,
    pub time_ms: Option<u32>,
    /// The player's rating for this type of puzzle before the attempt.
    pub player_rating_before: Option<f64>,
    pub rating_change: Option<i32>,
    pub verdict: TrainingVerdict,
    /// The moves the verdict names, in SAN.
    pub wrong_move: Option<String>,
    pub right_move: Option<String>,
    pub solution: Vec<String>,
    pub mode: AnswerMode,
}

/// The moves of a UCI line in SAN; empty when one of them is not legal.
fn san_line(start: &shakmaty::Chess, line: &str) -> Vec<String> {
    let mut pos = start.clone();
    line.split_whitespace()
        .map(|token| san(&mut pos, token))
        .collect::<Option<_>>()
        .unwrap_or_default()
}

/// Plays `token` and returns it in SAN.
fn san(pos: &mut shakmaty::Chess, token: &str) -> Option<String> {
    let mv = uci(token).ok()?.to_move(pos).ok()?;
    Some(SanPlus::from_move_and_play_unchecked(pos, &mv).to_string())
}

/// The server's path to a wrong move: `[-1]` is the first submitted move itself, every other step
/// the child to follow.
fn wrong_path(value: &Value) -> Option<Vec<i32>> {
    let path: Vec<i32> = serde_json::from_value(value.clone()).ok()?;
    let step =
        |index: &i32| usize::try_from(*index).is_ok_and(|index| index < MAX_TRAINING_CHILDREN);
    (path == [-1] || (!path.is_empty() && path.iter().all(step))).then_some(path)
}

/// The position in which the move at `path` of `tree` was played, and that move.
fn wrong_spot(
    start: &shakmaty::Chess,
    tree: &TrainingTreeNode,
    path: &[i32],
) -> Option<(shakmaty::Chess, String)> {
    let mut pos = start.clone();
    let mut node = tree;
    if path != [-1] {
        for step in path {
            san(&mut pos, &node.r#move)?;
            node = node.children.get(usize::try_from(*step).ok()?)?;
        }
    }
    Some((pos, node.r#move.clone()))
}

/// A submitted tree; the server's own spelling, so that a field added later does not hide it.
fn submitted_tree(value: &Value) -> Option<TrainingTreeNode> {
    Some(TrainingTreeNode {
        r#move: value.get("move")?.as_str()?.to_owned(),
        children: value
            .get("children")?
            .as_array()?
            .iter()
            .map(submitted_tree)
            .collect::<Option<_>>()?,
    })
}

fn evaluation(result: &Value, guess: Option<f64>) -> Option<EvaluationVerdict> {
    let actual = result.get("actual_eval")?.as_f64()?;
    let (lower, upper) = accepted_evaluations(actual);
    Some(EvaluationVerdict {
        guess,
        actual,
        uncapped: result
            .get("uncapped_eval")
            .and_then(Value::as_f64)
            .filter(|value| (value - actual).abs() > SAME_EVALUATION),
        lower,
        upper,
        depth: result
            .get("engine_depth")
            .and_then(Value::as_u64)
            .and_then(|depth| u32::try_from(depth).ok()),
    })
}

/// What both answers of the server say about one puzzle the player answered.
struct AnswerWire {
    at: DateTime<Utc>,
    is_correct: bool,
    is_rated: bool,
    rating_change: i32,
    solution_shown: bool,
    time_ms: Option<u64>,
    mode: AnswerMode,
    puzzle: PuzzleWire,
    solution: Value,
    submission: Value,
    result: Value,
}

fn attempt_wire(body: &[u8]) -> serde_json::Result<AnswerWire> {
    #[derive(Deserialize)]
    struct Wire {
        created_at: DateTime<Utc>,
        is_correct: bool,
        is_rated: bool,
        rating_change: i32,
        solution_shown: bool,
        #[serde(default)]
        origin: Option<String>,
        puzzle: PuzzleWire,
        #[serde(default)]
        solution: Value,
        #[serde(default)]
        submission: Value,
        #[serde(default)]
        result: Value,
    }
    let wire: Wire = serde_json::from_slice(body)?;
    Ok(AnswerWire {
        at: wire.created_at,
        is_correct: wire.is_correct,
        is_rated: wire.is_rated,
        rating_change: wire.rating_change,
        solution_shown: wire.solution_shown,
        time_ms: wire.result.get("time_ms").and_then(Value::as_u64),
        mode: AnswerMode::of_attempt(wire.origin.as_deref()),
        puzzle: wire.puzzle,
        solution: wire.solution,
        submission: wire.submission,
        result: wire.result,
    })
}

/// An Arena changes no rating and shows no solution before the answer.
fn arena_wire(body: &[u8]) -> serde_json::Result<AnswerWire> {
    #[derive(Deserialize)]
    struct Verdict {
        is_correct: bool,
    }
    #[derive(Deserialize)]
    struct Wire {
        answered_at: DateTime<Utc>,
        time_ms: Option<u64>,
        puzzle: PuzzleWire,
        #[serde(default)]
        solution: Value,
        #[serde(default)]
        submission: Value,
        result: Value,
    }
    let wire: Wire = serde_json::from_slice(body)?;
    Ok(AnswerWire {
        at: wire.answered_at,
        is_correct: Verdict::deserialize(&wire.result)?.is_correct,
        is_rated: false,
        rating_change: 0,
        solution_shown: false,
        time_ms: wire.time_ms,
        mode: AnswerMode::Arena,
        puzzle: wire.puzzle,
        solution: wire.solution,
        submission: wire.submission,
        result: wire.result,
    })
}

/// Reads the server's answer about `answer`.
pub(crate) fn review(answer: StoredAnswer, body: &[u8]) -> Result<AttemptReview, AccountError> {
    let wire = match answer {
        StoredAnswer::Attempt(_) => attempt_wire(body),
        StoredAnswer::Arena(_) => arena_wire(body),
    }
    .map_err(|_| AccountError::Server)?;
    // The mistakes, too, are stored puzzles of every type; the source itself is not read here.
    let puzzle = puzzle_object(wire.puzzle, TrainingSource::Mistakes, false)?;
    let kind = puzzle.kind.ok_or(AccountError::Server)?;
    let (result, submission) = (&wire.result, &wire.submission);
    let solution_start = position(&puzzle.decision_fen)?;
    let selected_ply = submission
        .get("selected_ply")
        .and_then(Value::as_u64)
        .and_then(|ply| u16::try_from(ply).ok())
        .filter(|_| puzzle.game.is_some());
    // An opening blunder is answered after the move the player named, every other puzzle at its
    // own position.
    let start = match (&puzzle.game, selected_ply) {
        (Some(game), Some(ply)) if kind == TrainingPuzzleType::OpeningBlunder => {
            game_position(&game.moves, usize::from(ply)).ok_or(AccountError::Server)?
        }
        _ => solution_start.clone(),
    };
    let tree = submission
        .get("variation_tree")
        .and_then(submitted_tree)
        .unwrap_or(TrainingTreeNode {
            r#move: String::new(),
            children: Vec::new(),
        });
    // With a shown solution the number is only where the slider stood.
    let guess = submission
        .get("eval_guess")
        .and_then(Value::as_f64)
        .filter(|_| !wire.solution_shown);
    let descriptor = result.get("feedback_descriptor").unwrap_or(&Value::Null);
    let feedback = descriptor
        .get("code")
        .and_then(Value::as_str)
        .and_then(|code| feedback(code, descriptor.get("params"), descriptor.get("detail")))
        .unwrap_or(if wire.is_correct {
            TrainingFeedback::Correct
        } else {
            TrainingFeedback::Incorrect
        });
    let path = result.get("incorrect_move_path").and_then(wrong_path);
    let spot = path
        .as_deref()
        .and_then(|path| wrong_spot(&start, &tree, path));
    let wrong_move = spot
        .clone()
        .and_then(|(mut pos, token)| san(&mut pos, &token));
    let right_token = result.get("correct_move_uci").and_then(Value::as_str);
    let right_move = spot
        .zip(right_token)
        .and_then(|((mut pos, _), token)| san(&mut pos, token));
    let line = [result, &wire.solution]
        .into_iter()
        .find_map(|part| part.get("correct_variation").and_then(Value::as_str))
        .unwrap_or_default();
    let rating_pending = result
        .get("rating_pending")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let rating_change = (wire.is_rated && !rating_pending).then_some(wire.rating_change);
    let player_rating = result.get("player_rating").and_then(Value::as_f64);
    let puzzle_rating = result
        .get("puzzle_rating")
        .and_then(Value::as_f64)
        .or(puzzle.puzzle_rating)
        .ok_or(AccountError::Server)?;
    Ok(AttemptReview {
        puzzle: puzzle.id,
        kind,
        at: wire.at.timestamp_millis(),
        fen: Fen::from_position(start, EnPassantMode::Legal).to_string(),
        game: puzzle.game,
        selected_ply,
        classified_as: submission
            .get("classified_as")
            .and_then(Value::as_str)
            .and_then(attempt_kind),
        tree,
        guess,
        solution_shown: wire.solution_shown,
        time_ms: wire.time_ms.and_then(|time| u32::try_from(time).ok()),
        player_rating_before: player_rating
            .zip(rating_change)
            .map(|(after, change)| after - f64::from(change)),
        rating_change,
        verdict: TrainingVerdict {
            is_correct: wire.is_correct,
            // A stored attempt is always the final answer.
            too_short: false,
            rating_change: f64::from(wire.rating_change),
            player_rating,
            puzzle_rating,
            rated: wire.is_rated,
            rating_pending,
            feedback,
            correct_variation: Vec::new(),
            incorrect_move: None,
            correct_move: None,
            incorrect_move_path: path,
            evaluation: (kind == TrainingPuzzleType::Evaluation)
                .then(|| evaluation(result, guess))
                .flatten(),
            explanation: None,
        },
        wrong_move,
        right_move,
        solution: san_line(&solution_start, line),
        mode: wire.mode,
    })
}

#[cfg(test)]
pub(crate) mod tests;
