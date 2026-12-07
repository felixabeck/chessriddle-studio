//! The model's final text, split into prose and checked lines.
//!
//! The system prompt asks for every concrete line in double square brackets, in SAN, from the
//! turn position. Each bracket is resolved by the chess library; a line that is not legal is
//! never shown as a line. In a personal turn a game mark (`[[game:<id>]]`) and a move mark
//! (`[[move:19...hxg5]]`) are no lines: they stay in the prose exactly as written, for the personal
//! Coach to resolve ([`GameMarks::Kept`]).

use serde::Serialize;
use specta::Type;

use super::{
    brackets::{self, Bracket},
    lines::{move_tokens, TurnPosition},
    personal_game_moves::MOVE_MARK_PREFIX,
};

/// The most lines one answer may carry as lines; further brackets stay prose.
pub(crate) const MAX_ANSWER_LINES: usize = 40;

/// What a game mark's inside starts with: `[[game:<id>]]` (step 9).
pub(crate) const GAME_MARK_PREFIX: &str = "game:";

/// Whether a bracket whose inside starts with [`GAME_MARK_PREFIX`] or [`MOVE_MARK_PREFIX`] is a line
/// to check.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum GameMarks {
    /// The board Coach's own turn: every bracket is a line, as before step 9.
    AreLines,
    /// A personal turn with a board part: a game mark or a move mark is never a line and stays in
    /// the prose as written, brackets included; it neither counts toward [`MAX_ANSWER_LINES`] nor
    /// fails.
    Kept,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub(crate) enum Segment {
    Text {
        text: String,
    },
    /// A line that is legal from the turn position, in the library's SAN with its engine moves.
    Line {
        san: Vec<String>,
        uci: Vec<String>,
    },
}

/// A bracket whose moves are not legal from the turn position.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct FailedLine {
    /// What the model wrote between the brackets.
    pub written: String,
    pub reason: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Answer {
    pub segments: Vec<Segment>,
    pub failed: Vec<FailedLine>,
}

impl Answer {
    /// Reads `text` against the turn position. A failed line stays in the answer as prose without
    /// its brackets, so nothing the model wrote is lost and nothing unchecked is offered as a move.
    pub(crate) fn parse(text: &str, turn: &TurnPosition, game_marks: GameMarks) -> Self {
        let mut failed = Vec::new();
        let mut lines = 0;
        let segments = brackets::split_segments(
            text,
            |text| Segment::Text { text },
            |written| {
                if game_marks == GameMarks::Kept
                    && (written.starts_with(GAME_MARK_PREFIX)
                        || written.starts_with(MOVE_MARK_PREFIX))
                {
                    return Bracket::AsWritten;
                }
                let tokens = move_tokens(written);
                if tokens.is_empty() || lines == MAX_ANSWER_LINES {
                    return Bracket::Inside;
                }
                match turn.resolve(&tokens) {
                    Ok(line) => {
                        lines += 1;
                        Bracket::Segment(Segment::Line {
                            san: line.san,
                            uci: line.uci,
                        })
                    }
                    Err(error) => {
                        failed.push(FailedLine {
                            written: written.trim().to_owned(),
                            reason: error.explain(),
                        });
                        Bracket::Inside
                    }
                }
            },
        );
        Self { segments, failed }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const START: &str = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

    fn turn() -> TurnPosition {
        TurnPosition::new(START, &["e2e4".to_owned(), "e7e5".to_owned()]).unwrap()
    }

    fn text(value: &str) -> Segment {
        Segment::Text { text: value.into() }
    }

    fn line(san: &[&str], uci: &[&str]) -> Segment {
        Segment::Line {
            san: san.iter().map(|m| (*m).to_owned()).collect(),
            uci: uci.iter().map(|m| (*m).to_owned()).collect(),
        }
    }

    #[test]
    fn prose_and_legal_lines_alternate_in_order() {
        let answer = Answer::parse(
            "Develop with [[2. Nf3 Nc6 3. Bb5]] or play [[Bc4]].\nBoth are fine.",
            &turn(),
            GameMarks::AreLines,
        );
        assert_eq!(
            answer.segments,
            [
                text("Develop with "),
                line(&["Nf3", "Nc6", "Bb5"], &["g1f3", "b8c6", "f1b5"]),
                text(" or play "),
                line(&["Bc4"], &["f1c4"]),
                text(".\nBoth are fine."),
            ]
        );
        assert!(answer.failed.is_empty());
    }

    #[test]
    fn an_illegal_line_becomes_prose_without_brackets_and_is_reported() {
        let answer = Answer::parse(
            "Try [[Nf3 Nc6 Ke3]] and [[d4]].",
            &turn(),
            GameMarks::AreLines,
        );
        assert_eq!(
            answer.segments,
            [
                text("Try Nf3 Nc6 Ke3 and "),
                line(&["d4"], &["d2d4"]),
                text(".")
            ]
        );
        assert_eq!(answer.failed.len(), 1);
        assert_eq!(answer.failed[0].written, "Nf3 Nc6 Ke3");
        assert!(answer.failed[0].reason.contains("Half-move 3"));
    }

    #[test]
    fn text_without_lines_and_unbalanced_brackets_stay_prose() {
        assert_eq!(
            Answer::parse("Just a plan.", &turn(), GameMarks::AreLines).segments,
            [text("Just a plan.")]
        );
        assert_eq!(
            Answer::parse("Open [[Nf3 and never closed", &turn(), GameMarks::AreLines).segments,
            [text("Open [[Nf3 and never closed")]
        );
        assert_eq!(
            Answer::parse("Empty [[ ]] and [[1.]] here", &turn(), GameMarks::AreLines).segments,
            [text("Empty   and 1. here")]
        );
        assert!(Answer::parse("", &turn(), GameMarks::AreLines)
            .segments
            .is_empty());
    }

    #[test]
    fn markup_inside_a_bracket_never_becomes_a_line() {
        let answer = Answer::parse(
            "[[<img src=x onerror=alert(1)>]]",
            &turn(),
            GameMarks::AreLines,
        );
        assert_eq!(answer.segments, [text("<img src=x onerror=alert(1)>")]);
        assert_eq!(answer.failed.len(), 1);
    }

    #[test]
    fn lines_beyond_the_bound_stay_prose() {
        let many = "[[Nf3]] ".repeat(MAX_ANSWER_LINES + 2);
        let answer = Answer::parse(&many, &turn(), GameMarks::AreLines);
        let lines = answer
            .segments
            .iter()
            .filter(|segment| matches!(segment, Segment::Line { .. }))
            .count();
        assert_eq!(lines, MAX_ANSWER_LINES);
        assert!(answer.failed.is_empty());
        assert!(
            matches!(answer.segments.last(), Some(Segment::Text { text }) if text.contains("Nf3"))
        );
    }

    #[test]
    fn a_game_mark_is_a_line_to_check_only_when_game_marks_are_lines() {
        let written = "You lost to Elena [[game:0123456789ab]], so play [[Nf3]].";
        let kept = Answer::parse(written, &turn(), GameMarks::Kept);
        assert_eq!(
            kept.segments,
            [
                text("You lost to Elena [[game:0123456789ab]], so play "),
                line(&["Nf3"], &["g1f3"]),
                text("."),
            ]
        );
        assert!(kept.failed.is_empty());

        // The board Coach's own turn treats it as before: a failed line without brackets.
        let as_lines = Answer::parse(written, &turn(), GameMarks::AreLines);
        assert_eq!(as_lines.failed.len(), 1);
        assert_eq!(as_lines.failed[0].written, "game:0123456789ab");
        assert_eq!(
            as_lines.segments[0],
            text("You lost to Elena game:0123456789ab, so play ")
        );
    }

    #[test]
    fn a_move_mark_is_kept_as_written_only_in_a_personal_turn() {
        let written = "Your [[move:19...hxg5]] was the turning point; now play [[Nf3]].";
        let kept = Answer::parse(written, &turn(), GameMarks::Kept);
        assert_eq!(
            kept.segments,
            [
                text("Your [[move:19...hxg5]] was the turning point; now play "),
                line(&["Nf3"], &["g1f3"]),
                text("."),
            ]
        );
        assert!(kept.failed.is_empty());

        let as_lines = Answer::parse(written, &turn(), GameMarks::AreLines);
        assert_eq!(as_lines.failed.len(), 1);
        assert_eq!(as_lines.failed[0].written, "move:19...hxg5");
    }

    #[test]
    fn kept_game_marks_do_not_count_toward_the_line_bound() {
        let many = format!(
            "{}{}",
            "[[game:0123456789ab]] ".repeat(MAX_ANSWER_LINES + 2),
            "[[Nf3]] ".repeat(MAX_ANSWER_LINES)
        );
        let answer = Answer::parse(&many, &turn(), GameMarks::Kept);
        let lines = answer
            .segments
            .iter()
            .filter(|segment| matches!(segment, Segment::Line { .. }))
            .count();
        assert_eq!(lines, MAX_ANSWER_LINES);
        assert!(answer.failed.is_empty());
    }
}
