//! What a finished round of the coordinates trainer keeps, and how the Coach reads it.
//!
//! A round is one attempt of a `coordinates` session in `practice_sessions.rs`. It has no right or
//! wrong answer of its own, so everything it says is here: the score, the mistakes, the squares
//! missed and what the board showed. Aborted rounds are not recorded.

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::chessriddle_training::{CoordinatesMode, TrainingSide};

/// The squares of a board: the most different ones a round can miss.
const BOARD_SQUARES: usize = 64;
/// The length of the website's rounds; only these have comparable scores.
const STANDARD_ROUND_SECONDS: u32 = 30;
/// A generous bound: the website's training plans use at most two minutes.
const MAX_ROUND_SECONDS: u32 = 3600;
/// The most squares the totals name.
const MAX_NAMED_SQUARES: usize = 10;

/// One round played to its end.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PracticeCoordinatesRound {
    pub mode: CoordinatesMode,
    /// The side the board was seen from.
    pub side: TrainingSide,
    /// The round's fixed length; null for a round without a time limit, which the player stopped.
    pub seconds: Option<u32>,
    pub show_coordinates: bool,
    pub show_pieces: bool,
    /// Squares answered right.
    pub score: u32,
    /// Wrong answers; a square can take more than one.
    pub mistakes: u32,
    /// The different squares with a wrong answer, in the order they were missed.
    pub missed: Vec<String>,
}

fn is_square(name: &str) -> bool {
    name.parse::<shakmaty::Square>().is_ok()
}

pub(crate) fn valid_round(round: &PracticeCoordinatesRound) -> bool {
    round.missed.len() <= BOARD_SQUARES
        && round.missed.iter().all(|square| is_square(square))
        && round.missed.len() as u64 <= u64::from(round.mistakes)
        && round
            .seconds
            .is_none_or(|seconds| (1..=MAX_ROUND_SECONDS).contains(&seconds))
}

fn mode_text(mode: CoordinatesMode) -> &'static str {
    match mode {
        CoordinatesMode::FindSquare => "Find (the name is given, the player clicks the square)",
        CoordinatesMode::NameSquare => {
            "Name (the square is marked, the player picks its name from six)"
        }
    }
}

/// One round as a line of its session.
pub(crate) fn round_text(round: &PracticeCoordinatesRound, played_ms: u32) -> String {
    let length = match round.seconds {
        Some(seconds) => format!("{seconds} s"),
        None => format!("no time limit, stopped after {} s", played_ms / 1000),
    };
    let side = match round.side {
        TrainingSide::White => "White",
        TrainingSide::Black => "Black",
    };
    let shown = |shown: bool| if shown { "shown" } else { "hidden" };
    let mut text = format!(
        "{}, {length}, from {side}'s side, coordinates {}, pieces {}: {} right, {} wrong answers",
        mode_text(round.mode),
        shown(round.show_coordinates),
        shown(round.show_pieces),
        round.score,
        round.mistakes
    );
    if !round.missed.is_empty() {
        text.push_str(&format!("; missed {}", round.missed.join(" ")));
    }
    text
}

/// The totals of a session's rounds, for its head; `None` without a readable round.
pub(crate) fn rounds_text(rounds: &[PracticeCoordinatesRound]) -> Option<String> {
    if rounds.is_empty() {
        return None;
    }
    let mut parts = Vec::new();
    for mode in [CoordinatesMode::FindSquare, CoordinatesMode::NameSquare] {
        let scores: Vec<u32> = rounds
            .iter()
            .filter(|round| round.mode == mode && round.seconds == Some(STANDARD_ROUND_SECONDS))
            .map(|round| round.score)
            .collect();
        if let Some(best) = scores.iter().max() {
            let average = scores.iter().copied().map(f64::from).sum::<f64>() / scores.len() as f64;
            parts.push(format!(
                "{STANDARD_ROUND_SECONDS}-second rounds of {}: {}, best score {best}, average \
                 {average:.1}.",
                match mode {
                    CoordinatesMode::FindSquare => "Find",
                    CoordinatesMode::NameSquare => "Name",
                },
                scores.len()
            ));
        }
    }
    let missed = rounds
        .iter()
        .flat_map(|round| round.missed.iter().map(|square| square.as_ref()));
    if let Some(names) = most_frequent(missed, MAX_NAMED_SQUARES) {
        parts.push(format!("Squares missed in most rounds: {names}."));
    }
    (!parts.is_empty()).then(|| parts.join(" "))
}

/// The at most `limit` most frequent of `names` with their counts, equally frequent ones by name;
/// `None` without a name.
pub(crate) fn most_frequent<'a>(
    names: impl Iterator<Item = &'a str>,
    limit: usize,
) -> Option<String> {
    let mut counted: Vec<(&str, usize)> = Vec::new();
    for name in names {
        match counted.iter_mut().find(|(known, _)| *known == name) {
            Some((_, count)) => *count += 1,
            None => counted.push((name, 1)),
        }
    }
    counted.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(b.0)));
    let listed: Vec<String> = counted
        .iter()
        .take(limit)
        .map(|(name, count)| format!("{name} ({count})"))
        .collect();
    (!listed.is_empty()).then(|| listed.join(", "))
}

#[cfg(test)]
mod tests;
