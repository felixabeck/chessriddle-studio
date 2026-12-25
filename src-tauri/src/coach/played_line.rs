//! What the bounded moves of an exercise played over many moves leave out, and how the Coach reads
//! it (f-20261225-36).
//!
//! An attempt keeps its first [`MAX_MOVES_PLAYED`] own moves, and in the endgame trainer a move that
//! threw the result away leaves the line again when it is taken back. This record names how many own
//! moves the line had and the first moves that threw the result away. An attempt that lost neither
//! has none.

use serde::{Deserialize, Serialize};
use specta::Type;

use super::practice_sessions::{valid_fen, valid_san, PracticeSurface, MAX_MOVES_PLAYED};
use crate::endgame::EndgameThrownReason;

/// The most wrong moves one attempt names, first one first; the attempt's `retries` counts them all.
const MAX_MISTAKES: usize = 5;

/// A move of an endgame exercise that threw its result away.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PracticeMistake {
    /// The position the move was played in.
    pub fen: String,
    /// The move, in SAN.
    pub played: String,
    /// A move that keeps the result, in SAN, when the trainer named one.
    #[serde(default)]
    pub correct: Option<String>,
    pub reason: EndgameThrownReason,
}

/// What the bounded moves of an attempt played over many moves leave out.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PracticePlayedLine {
    /// Every own move of the line, the ones past the attempt's bound included.
    pub own_moves: u32,
    #[serde(default)]
    pub mistakes: Vec<PracticeMistake>,
}

/// Whether `line` fits an attempt on `surface` with `kept` stored moves and `retries` wrong ones.
pub(crate) fn valid_line(
    line: &PracticePlayedLine,
    surface: PracticeSurface,
    kept: usize,
    retries: u32,
) -> bool {
    let surface_ok = match surface {
        PracticeSurface::Endgames => true,
        PracticeSurface::OfflinePuzzles => line.mistakes.is_empty(),
        _ => false,
    };
    surface_ok
        && kept == (line.own_moves as usize).min(MAX_MOVES_PLAYED)
        && line.mistakes.len() <= MAX_MISTAKES
        && line.mistakes.len() <= retries as usize
        && line.mistakes.iter().all(|mistake| {
            valid_fen(&mistake.fen)
                && valid_san(&mistake.played)
                && mistake.correct.as_deref().is_none_or(valid_san)
        })
}

/// What follows the `kept` stored moves when the line had more; empty when it had not.
pub(crate) fn cut_text(line: &PracticePlayedLine, kept: usize) -> String {
    if line.own_moves as usize > kept {
        format!(" (the first {kept} of {} own moves)", line.own_moves)
    } else {
        String::new()
    }
}

fn reason_text(reason: EndgameThrownReason) -> &'static str {
    match reason {
        EndgameThrownReason::WinLost => "gave up the win",
        EndgameThrownReason::DrawLost => "lost the draw",
        EndgameThrownReason::Repetition => "repeated the position a third time",
        EndgameThrownReason::AllowsRepetition => {
            "let the opponent repeat the position a third time"
        }
        EndgameThrownReason::FiftyMoves => "reached the fifty-move rule",
    }
}

/// The wrong moves of an attempt that made `total` of them; `None` when the record names none.
pub(crate) fn mistakes_text(line: &PracticePlayedLine, total: u32) -> Option<String> {
    let named = line.mistakes.len();
    if named == 0 {
        return None;
    }
    let mut text = format!("{total} wrong move{}", if total == 1 { "" } else { "s" });
    if total as usize > named {
        text.push_str(&format!(", the first {named}"));
    }
    for (index, mistake) in line.mistakes.iter().enumerate() {
        text.push_str(if index == 0 { ": " } else { ", then " });
        text.push_str(&format!(
            "{} in FEN {} {}",
            mistake.played,
            mistake.fen,
            reason_text(mistake.reason)
        ));
        if let Some(correct) = &mistake.correct {
            text.push_str(&format!(" ({correct} was correct)"));
        }
    }
    Some(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mistake(played: &str, correct: Option<&str>) -> PracticeMistake {
        PracticeMistake {
            fen: "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1".into(),
            played: played.into(),
            correct: correct.map(Into::into),
            reason: EndgameThrownReason::WinLost,
        }
    }

    fn line(own_moves: u32, mistakes: Vec<PracticeMistake>) -> PracticePlayedLine {
        PracticePlayedLine {
            own_moves,
            mistakes,
        }
    }

    #[test]
    fn a_record_that_does_not_fit_its_attempt_is_refused() {
        let endgames = PracticeSurface::Endgames;
        let one = || vec![mistake("e4", Some("Kd2"))];
        assert!(valid_line(&line(14, one()), endgames, 10, 1));
        assert!(valid_line(&line(2, one()), endgames, 2, 3));
        assert!(valid_line(
            &line(14, Vec::new()),
            PracticeSurface::OfflinePuzzles,
            10,
            0
        ));
        // Another number of moves than the attempt holds.
        assert!(!valid_line(&line(14, one()), endgames, 9, 1));
        assert!(!valid_line(&line(2, one()), endgames, 3, 1));
        // More named than counted, or than are kept.
        assert!(!valid_line(&line(2, one()), endgames, 2, 0));
        assert!(!valid_line(
            &line(2, vec![mistake("e4", None); MAX_MISTAKES + 1]),
            endgames,
            2,
            9
        ));
        // Text that is no move or position.
        assert!(!valid_line(
            &line(2, vec![mistake("", None)]),
            endgames,
            2,
            1
        ));
        assert!(!valid_line(
            &line(2, vec![mistake("e4", Some("a move too long"))]),
            endgames,
            2,
            1
        ));
        let nowhere = PracticeMistake {
            fen: "nowhere".into(),
            ..mistake("e4", None)
        };
        assert!(!valid_line(&line(2, vec![nowhere]), endgames, 2, 1));
        // Only the endgame trainer judges move by move; only the tab trainers keep a line.
        assert!(!valid_line(
            &line(2, one()),
            PracticeSurface::OfflinePuzzles,
            2,
            1
        ));
        assert!(!valid_line(
            &line(14, Vec::new()),
            PracticeSurface::Practice,
            10,
            0
        ));
    }

    #[test]
    fn the_text_names_what_was_left_out() {
        assert_eq!(
            cut_text(&line(12, Vec::new()), 10),
            " (the first 10 of 12 own moves)"
        );
        assert_eq!(cut_text(&line(2, Vec::new()), 2), "");
        assert_eq!(mistakes_text(&line(12, Vec::new()), 0), None);
        assert_eq!(
            mistakes_text(&line(1, vec![mistake("e4", Some("Kd2"))]), 1).unwrap(),
            "1 wrong move: e4 in FEN 4k3/8/8/8/8/8/4P3/4K3 w - - 0 1 gave up the win (Kd2 was \
             correct)"
        );
        assert_eq!(
            mistakes_text(&line(1, vec![mistake("e4", None), mistake("e3", None)]), 7).unwrap(),
            "7 wrong moves, the first 2: e4 in FEN 4k3/8/8/8/8/8/4P3/4K3 w - - 0 1 gave up the \
             win, then e3 in FEN 4k3/8/8/8/8/8/4P3/4K3 w - - 0 1 gave up the win"
        );
    }
}
