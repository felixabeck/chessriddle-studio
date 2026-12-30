//! The model's final text, split into prose and checked lines.
//!
//! The system prompt asks for every concrete line in double square brackets, in SAN. A plain
//! bracket starts from the turn position; `[[at:25... Qxd4 Rxd4]]` starts from the position of the
//! board's game where that side is to move at that number, and `[[at:25... Qxd4 Rxd4 | Bxf4]]`
//! after the moves before the bar, which are checked too. A line of another game names that game
//! first, `[[at:<game>:25... Qxd4]]` ([`super::answer_games`]). Each bracket is resolved by the chess
//! library; a line that is not legal, or whose start the game does not have, is never shown as a
//! line. A game mark (`[[game:<id>]]`), a puzzle mark (`[[puzzle:<session>:<attempt>]]`), a
//! repertoire mark (`[[rep:<code>]]`) and a move mark (`[[move:19...hxg5]]`)
//! are no lines: they stay in the prose exactly as written, for the Coach to resolve, and neither
//! count toward [`MAX_ANSWER_LINES`] nor fail.

use super::{
    answer_games::{split_game, AnswerGames},
    brackets::{self, Bracket},
    lines::{move_tokens, GameLine, GameMoveName, TurnPosition},
    personal_game_moves::{move_number, MOVE_MARK_PREFIX},
    puzzle_records::PUZZLE_MARK_PREFIX,
    repertoire_links::REPERTOIRE_MARK_PREFIX,
    studio_help::STUDIO_MARK_PREFIX,
};

/// The most lines one answer may carry as lines; further brackets stay prose.
pub(crate) const MAX_ANSWER_LINES: usize = 80;

/// What a game mark's inside starts with: `[[game:<id>]]` (step 9).
pub(crate) const GAME_MARK_PREFIX: &str = "game:";

/// What a line's inside starts with when it starts from another position of the board's game, or
/// from one of a game it names.
pub(crate) const START_PREFIX: &str = "at:";

/// Parts the moves that lead to a line's start from the line itself.
const LEAD_END: char = '|';

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Segment {
    Text {
        text: String,
    },
    /// A line that is legal from where it starts, in the library's SAN with its engine moves.
    Line {
        san: Vec<String>,
        uci: Vec<String>,
        /// Where it starts; `None` for the turn position.
        start: Option<LineStart>,
    },
}

/// The start of a line that does not begin at the turn position.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct LineStart {
    /// The position the line starts from, after `lead`.
    pub fen: String,
    /// The game the mark names, as written; `None` for the board's.
    pub game: Option<String>,
    /// The position of that game's main line the mark names.
    pub at: GameMoveName,
    /// Its FEN, before `lead`.
    pub at_fen: String,
    /// The checked moves from there to the line's start, in the library's SAN.
    pub lead: Vec<String>,
}

impl Segment {
    /// The segment as the model writes it: a line in its brackets, with its start.
    pub(crate) fn written(&self) -> String {
        match self {
            Self::Text { text } => text.clone(),
            Self::Line { san, start, .. } => {
                let line = san.join(" ");
                match start {
                    None => format!("[[{line}]]"),
                    Some(LineStart { game, at, lead, .. }) => {
                        let game = game
                            .as_ref()
                            .map_or(String::new(), |game| format!("{game}:"));
                        let lead = if lead.is_empty() {
                            String::new()
                        } else {
                            format!("{} {LEAD_END} ", lead.join(" "))
                        };
                        format!("[[{START_PREFIX}{game}{at} {lead}{line}]]")
                    }
                }
            }
        }
    }
}

/// Resolves the inside of a line's bracket. `Ok(None)` when it names no moves; the error says in
/// one sentence why the line cannot be shown.
fn line_of(
    written: &str,
    board: Option<AnswerBoard<'_>>,
    games: &AnswerGames<'_>,
) -> Result<Option<Segment>, String> {
    let Some(named) = written.strip_prefix(START_PREFIX) else {
        let Some(AnswerBoard { turn, .. }) = board else {
            return Ok(None);
        };
        let tokens = move_tokens(written);
        if tokens.is_empty() {
            return Ok(None);
        }
        let line = turn.resolve(&tokens).map_err(|error| error.explain())?;
        return Ok(Some(Segment::Line {
            san: line.san,
            uci: line.uci,
            start: None,
        }));
    };
    let (written_game, named) = split_game(named);
    let game = match written_game {
        Some(written) => match games.find(written) {
            Some(game) => &game.line,
            // A game that exists but could not be read is no fault of the line: asking for the
            // answer again would not help, so its moves show as words.
            None if games.unread(written) => return Ok(None),
            None => {
                return Err(format!(
                    "There is no game \"{}\"; name a game by an identifier you were given.",
                    written.trim()
                ))
            }
        },
        None => match board {
            Some(board) => board.game,
            None => return Ok(None),
        },
    };
    let (at, moves) = move_number(named).ok_or_else(|| {
        "The start is not a move number with its side, such as \"at:25...\" for Black or \"at:25.\" \
         for White."
            .to_owned()
    })?;
    let (lead, line) = moves.split_once(LEAD_END).unwrap_or(("", moves));
    let tokens = move_tokens(line);
    if tokens.is_empty() {
        return Ok(None);
    }
    let position = game.position_at(at).map_err(|error| error.explain())?;
    let lead = position
        .turn
        .resolve(&move_tokens(lead))
        .map_err(|error| format!("Before the \"{LEAD_END}\": {}", error.explain()))?;
    let start = position.turn.after(&lead);
    let line = start.resolve(&tokens).map_err(|error| error.explain())?;
    Ok(Some(Segment::Line {
        san: line.san,
        uci: line.uci,
        start: Some(LineStart {
            fen: start.fen(),
            game: written_game.map(|game| game.trim().to_owned()),
            at,
            at_fen: position.turn.fen(),
            lead: lead.san,
        }),
    }))
}

/// A line's bracket as prose: its moves, without the notation of its start.
pub(crate) fn line_words<T>(written: &str) -> Bracket<T> {
    match written.strip_prefix(START_PREFIX) {
        None => Bracket::Inside,
        Some(named) => Bracket::Replaced(
            split_game(named)
                .1
                .split(|c: char| c.is_whitespace() || c == LEAD_END)
                .filter(|word| !word.is_empty())
                .collect::<Vec<_>>()
                .join(" "),
        ),
    }
}

/// A bracket whose start or moves are not legal.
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

/// The board an answer is read against.
#[derive(Clone, Copy)]
pub(crate) struct AnswerBoard<'a> {
    /// The position the question was asked about.
    pub turn: &'a TurnPosition,
    /// The main line of the board's game.
    pub game: &'a GameLine,
}

/// Whether a bracket that is no mark is read as a line: at a board every one, without a board only
/// one that names its game.
fn read_as_line(written: &str, board: Option<AnswerBoard<'_>>) -> bool {
    board.is_some()
        || written
            .strip_prefix(START_PREFIX)
            .is_some_and(|named| split_game(named).0.is_some())
}

impl Answer {
    /// Reads `text` against the board's turn position and main line, and against the `games` its
    /// marks name. Without a board a bracket that names no game stays as written. A failed line
    /// stays in the answer as prose without its brackets, so nothing the model wrote is lost and
    /// nothing unchecked is offered as a move.
    pub(crate) fn parse(
        text: &str,
        board: Option<AnswerBoard<'_>>,
        games: &AnswerGames<'_>,
    ) -> Self {
        let mut failed = Vec::new();
        let mut lines = 0;
        let segments = brackets::split_segments(
            text,
            |text| Segment::Text { text },
            |written| {
                if [
                    GAME_MARK_PREFIX,
                    MOVE_MARK_PREFIX,
                    PUZZLE_MARK_PREFIX,
                    REPERTOIRE_MARK_PREFIX,
                    STUDIO_MARK_PREFIX,
                ]
                .iter()
                .any(|prefix| written.starts_with(prefix))
                    || !read_as_line(written, board)
                {
                    return Bracket::AsWritten;
                }
                if lines == MAX_ANSWER_LINES {
                    return line_words(written);
                }
                match line_of(written, board, games) {
                    Ok(Some(line)) => {
                        lines += 1;
                        Bracket::Segment(line)
                    }
                    Ok(None) => line_words(written),
                    Err(reason) => {
                        failed.push(FailedLine {
                            written: written.trim().to_owned(),
                            reason,
                        });
                        line_words(written)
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
    use crate::coach::answer_games::tests::answer_game;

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
            start: None,
        }
    }

    fn owned(moves: &[&str]) -> Vec<String> {
        moves.iter().map(|m| (*m).to_owned()).collect()
    }

    /// 1.e4 e5 2.Nf3 Nc6 3.Bb5 a6; the board stands after 1...e5.
    fn game() -> GameLine {
        GameLine::new(
            START,
            &owned(&["e2e4", "e7e5", "g1f3", "b8c6", "f1b5", "a7a6"]),
        )
        .unwrap()
    }

    fn read(text: &str, turn: &TurnPosition, game: &GameLine, games: &AnswerGames) -> Answer {
        Answer::parse(text, Some(AnswerBoard { turn, game }), games)
    }

    /// 1.d4 d5 2.c4 e6, named by [`OTHER`].
    fn other_game() -> AnswerGames<'static> {
        AnswerGames::of([(
            OTHER.to_owned(),
            answer_game("c", START, &["d2d4", "d7d5", "c2c4", "e7e6"]),
        )])
    }

    const OTHER: &str = "0123456789ab";

    #[test]
    fn a_studio_mark_at_the_board_is_no_line() {
        let written = "Open [[studio:setting:board-image]] first.";
        let answer = read(written, &turn(), &game(), &other_game());
        assert!(answer.failed.is_empty(), "{:?}", answer.failed);
        assert_eq!(answer.segments, [text(written)]);
    }

    #[test]
    fn a_line_starts_in_the_game_it_names_and_not_in_the_boards() {
        for board in [
            Some(AnswerBoard {
                turn: &turn(),
                game: &game(),
            }),
            None,
        ] {
            let answer = Answer::parse(
                "Better [[at:0123456789ab:2... dxc4 3. e4 | Nf6]].",
                board,
                &other_game(),
            );
            assert!(answer.failed.is_empty(), "{:?}", answer.failed);
            let Segment::Line {
                san,
                start: Some(start),
                ..
            } = &answer.segments[1]
            else {
                panic!("no line: {:?}", answer.segments);
            };
            assert_eq!(san, &["Nf6"]);
            assert_eq!(start.game.as_deref(), Some(OTHER));
            assert_eq!(
                start.at_fen,
                "rnbqkbnr/ppp1pppp/8/3p4/2PP4/8/PP2PPPP/RNBQKBNR b KQkq - 0 2"
            );
            assert_ne!(start.fen, start.at_fen);
            assert_eq!(
                answer.segments[1].written(),
                "[[at:0123456789ab:2... dxc4 e4 | Nf6]]"
            );
        }
    }

    #[test]
    fn a_line_of_a_game_that_is_not_there_fails_without_its_identifier() {
        let answer = Answer::parse("Try [[at:ffffffffffff:2... Nf6]].", None, &other_game());
        assert_eq!(answer.segments, [text("Try 2... Nf6.")]);
        assert!(answer.failed[0].reason.contains("no game \"ffffffffffff\""));
        // Legal in the board's game, but not in the one it names.
        let answer = read(
            "[[at:0123456789ab:3. Bb5]]",
            &turn(),
            &game(),
            &other_game(),
        );
        assert_eq!(answer.segments, [text("3. Bb5")]);
        assert_eq!(answer.failed.len(), 1);
    }

    #[test]
    fn without_a_board_a_bracket_that_names_no_game_stays_as_written() {
        let written = "Play [[Nf3]] or [[at:2. Nc3]], as in [[move:1.e4]].";
        let answer = Answer::parse(written, None, &other_game());
        assert_eq!(answer.segments, [text(written)]);
        assert!(answer.failed.is_empty());
    }

    fn parse(text: &str, turn: &TurnPosition) -> Answer {
        read(text, turn, &game(), &AnswerGames::of([]))
    }

    /// The one line of an answer: its moves, its start's FEN and what it is written back as.
    fn only_line(answer: &Answer) -> (Vec<String>, Option<String>, String) {
        assert!(answer.failed.is_empty(), "{:?}", answer.failed);
        let [segment @ Segment::Line { san, start, .. }] = &answer.segments[..] else {
            panic!("not one line: {:?}", answer.segments);
        };
        (
            san.clone(),
            start.as_ref().map(|start| start.fen.clone()),
            segment.written(),
        )
    }

    #[test]
    fn a_line_starts_from_a_position_of_the_game_before_or_after_the_board() {
        // After the board's position: Black to move at move 3, before 3...a6.
        let (san, fen, written) = only_line(&parse("[[at:3... Nf6 4.0-0 Nxe4]]", &turn()));
        assert_eq!(san, ["Nf6", "O-O", "Nxe4"]);
        assert_eq!(
            fen.as_deref(),
            Some("r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3")
        );
        assert_eq!(written, "[[at:3... Nf6 O-O Nxe4]]");
        // Before it, with the other spellings of a start.
        for mark in ["[[at:1... c5]]", "[[at: 1…c5]]"] {
            let (san, fen, written) = only_line(&parse(mark, &turn()));
            assert_eq!(san, ["c5"]);
            assert_eq!(
                fen.as_deref(),
                Some("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1")
            );
            assert_eq!(written, "[[at:1... c5]]");
        }
        // After the game's last move.
        let (san, _, written) = only_line(&parse("[[at:4. Ba4 Nf6]]", &turn()));
        assert_eq!(san, ["Ba4", "Nf6"]);
        assert_eq!(written, "[[at:4. Ba4 Nf6]]");
    }

    #[test]
    fn moves_before_the_bar_lead_to_the_start_and_are_not_part_of_the_line() {
        let (san, fen, written) =
            only_line(&parse("[[at:3... Nf6 4. O-O | 4... Nxe4 5. d4]]", &turn()));
        assert_eq!(san, ["Nxe4", "d4"]);
        assert_eq!(
            fen.as_deref(),
            Some("r1bqkb1r/pppp1ppp/2n2n2/1B2p3/4P3/5N2/PPPP1PPP/RNBQ1RK1 b kq - 5 4")
        );
        assert_eq!(written, "[[at:3... Nf6 O-O | Nxe4 d4]]");
        // What is written back is read as the same line.
        assert_eq!(
            parse(&written, &turn()).segments,
            parse("[[at:3... Nf6 O-O|Nxe4 d4]]", &turn()).segments
        );
    }

    #[test]
    fn a_game_from_a_set_up_position_counts_from_its_own_number() {
        let start = "6k1/5ppp/8/8/8/8/5PPP/3R2K1 b - - 0 30";
        let game = GameLine::new(start, &owned(&["g8f8", "d1d8"])).unwrap();
        let board = TurnPosition::new(start, &[]).unwrap();
        let answer = read("[[at:31. Rd7 Ke8]]", &board, &game, &AnswerGames::of([]));
        let (san, _, written) = only_line(&answer);
        assert_eq!(san, ["Rd7", "Ke8"]);
        assert_eq!(written, "[[at:31. Rd7 Ke8]]");
        let before = read("[[at:1. Rd7]]", &board, &game, &AnswerGames::of([]));
        assert_eq!(before.segments, [text("1. Rd7")]);
        assert!(before.failed[0].reason.contains("starts at move 30"));
    }

    #[test]
    fn a_start_or_line_that_does_not_resolve_is_prose_and_reported() {
        for (mark, shown, reason) in [
            ("at:9. Nf3", "9. Nf3", "The game has no move 9 for White"),
            ("at:3... Ke3", "3... Ke3", "Half-move 1"),
            (
                "at:3... Ke3 | Nf6",
                "3... Ke3 Nf6",
                "Before the \"|\": Half-move 1",
            ),
            ("at:3... Nf6 | O-O Ke3", "3... Nf6 O-O Ke3", "Half-move 2"),
            ("at:Nf6 O-O", "Nf6 O-O", "not a move number"),
            // More dots must not turn Black's move into one of White.
            ("at:3. ... a6", "3. ... a6", "not a move number"),
        ] {
            let answer = parse(&format!("See [[{mark}]]."), &turn());
            assert_eq!(answer.segments, [text(&format!("See {shown}."))]);
            assert_eq!(answer.failed.len(), 1, "{mark}");
            assert_eq!(answer.failed[0].written, mark);
            assert!(
                answer.failed[0].reason.contains(reason),
                "{mark}: {}",
                answer.failed[0].reason
            );
        }
        // A start without a line names no moves: prose, nothing to repair.
        let answer = parse("[[at:3...]] [[at:3... Nf6 |]]", &turn());
        assert_eq!(answer.segments, [text("3... 3... Nf6")]);
        assert!(answer.failed.is_empty());
        // A board without game moves has no other position to start from.
        let empty = GameLine::new(START, &[]).unwrap();
        let answer = read("[[at:1. e4]]", &turn(), &empty, &AnswerGames::of([]));
        assert_eq!(answer.segments, [text("1. e4")]);
        assert!(answer.failed[0].reason.contains("no game moves"));
    }

    #[test]
    fn prose_and_legal_lines_alternate_in_order() {
        let answer = parse(
            "Develop with [[2. Nf3 Nc6 3. Bb5]] or play [[Bc4]].\nBoth are fine.",
            &turn(),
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
        let answer = parse("Try [[Nf3 Nc6 Ke3]] and [[d4]].", &turn());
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
            parse("Just a plan.", &turn()).segments,
            [text("Just a plan.")]
        );
        assert_eq!(
            parse("Open [[Nf3 and never closed", &turn()).segments,
            [text("Open [[Nf3 and never closed")]
        );
        assert_eq!(
            parse("Empty [[ ]] and [[1.]] here", &turn()).segments,
            [text("Empty   and 1. here")]
        );
        assert!(parse("", &turn()).segments.is_empty());
    }

    #[test]
    fn markup_inside_a_bracket_never_becomes_a_line() {
        let answer = parse("[[<img src=x onerror=alert(1)>]]", &turn());
        assert_eq!(answer.segments, [text("<img src=x onerror=alert(1)>")]);
        assert_eq!(answer.failed.len(), 1);
    }

    #[test]
    fn lines_beyond_the_bound_stay_prose() {
        // Whatever a line starts from counts.
        let many = format!(
            "{}{}",
            "[[at:2. Nc3]] ".repeat(MAX_ANSWER_LINES / 2),
            "[[Nf3]] ".repeat(MAX_ANSWER_LINES / 2 + 1) + "[[at:2. Nf3]] "
        );
        let answer = parse(&many, &turn());
        let lines = answer
            .segments
            .iter()
            .filter(|segment| matches!(segment, Segment::Line { .. }))
            .count();
        assert_eq!(lines, MAX_ANSWER_LINES);
        assert!(answer.failed.is_empty());
        assert!(
            matches!(answer.segments.last(), Some(Segment::Text { text }) if text == " Nf3 2. Nf3 ")
        );
    }

    #[test]
    fn a_game_mark_is_kept_as_written_and_is_no_line() {
        let written = "You lost to Elena [[game:0123456789ab]], so play [[Nf3]].";
        let kept = parse(written, &turn());
        assert_eq!(
            kept.segments,
            [
                text("You lost to Elena [[game:0123456789ab]], so play "),
                line(&["Nf3"], &["g1f3"]),
                text("."),
            ]
        );
        assert!(kept.failed.is_empty());
    }

    #[test]
    fn a_puzzle_mark_is_kept_as_written_and_is_no_line() {
        let written = "Look at puzzle #7 [[puzzle:run-1:4]] again, then play [[Nf3]].";
        let kept = parse(written, &turn());
        assert_eq!(
            kept.segments,
            [
                text("Look at puzzle #7 [[puzzle:run-1:4]] again, then play "),
                line(&["Nf3"], &["g1f3"]),
                text("."),
            ]
        );
        assert!(kept.failed.is_empty());
    }

    #[test]
    fn a_repertoire_mark_is_kept_as_written_and_is_no_line() {
        let written = "Your chapter [[rep:k3f9:5:17:x7q2]] has [[Nf3]].";
        let kept = parse(written, &turn());
        assert_eq!(
            kept.segments,
            [
                text("Your chapter [[rep:k3f9:5:17:x7q2]] has "),
                line(&["Nf3"], &["g1f3"]),
                text("."),
            ]
        );
        assert!(kept.failed.is_empty());
    }

    #[test]
    fn a_move_mark_is_kept_as_written() {
        let written = "Your [[move:19...hxg5]] was the turning point; now play [[Nf3]].";
        let kept = parse(written, &turn());
        assert_eq!(
            kept.segments,
            [
                text("Your [[move:19...hxg5]] was the turning point; now play "),
                line(&["Nf3"], &["g1f3"]),
                text("."),
            ]
        );
        assert!(kept.failed.is_empty());
    }

    #[test]
    fn kept_game_marks_do_not_count_toward_the_line_bound() {
        let many = format!(
            "{}{}",
            "[[game:0123456789ab]] ".repeat(MAX_ANSWER_LINES + 2),
            "[[Nf3]] ".repeat(MAX_ANSWER_LINES)
        );
        let answer = parse(&many, &turn());
        let lines = answer
            .segments
            .iter()
            .filter(|segment| matches!(segment, Segment::Line { .. }))
            .count();
        assert_eq!(lines, MAX_ANSWER_LINES);
        assert!(answer.failed.is_empty());
    }
}
