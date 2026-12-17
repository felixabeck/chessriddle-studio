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
    let mut missed: Vec<(&str, usize)> = Vec::new();
    for square in rounds.iter().flat_map(|round| &round.missed) {
        match missed.iter_mut().find(|(name, _)| name == square) {
            Some((_, count)) => *count += 1,
            None => missed.push((square, 1)),
        }
    }
    missed.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(b.0)));
    if !missed.is_empty() {
        let names: Vec<String> = missed
            .iter()
            .take(MAX_NAMED_SQUARES)
            .map(|(name, count)| format!("{name} ({count})"))
            .collect();
        parts.push(format!(
            "Squares missed in most rounds: {}.",
            names.join(", ")
        ));
    }
    (!parts.is_empty()).then(|| parts.join(" "))
}

#[cfg(test)]
mod tests;
