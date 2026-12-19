//! Moves of a game in a personal Coach answer.
//!
//! At the board the model names a move of the game on the board as `[[move:19...hxg5]]`: one
//! move, its number, `.` for White or `...` for Black. A move of another game names that game
//! first, with or without a board: `[[move:<game>:19...hxg5]]` ([`super::answer_games`]). After the
//! answer is final, each mark is checked against the main line of its own game: only when the library reads
//! the move as the game's own move at that number does it become a
//! [`PersonalSegment::GameMove`], labelled by the renderer from the checked SAN and number, never
//! from the model's spelling. Every other mark shows what it names as plain text (`19...hxg5`),
//! so nothing the model wrote is lost and nothing unchecked can be clicked. The answer's text
//! keeps every mark as written.

use shakmaty::Color;

use super::{
    answer_games::{split_game, AnswerGames},
    brackets::Bracket,
    lines::{GameLine, GameMoveName},
    personal_game_links::{rewrite_marks, PersonalSegment},
};

/// What a move mark's inside starts with: `[[move:19...hxg5]]`.
pub(crate) const MOVE_MARK_PREFIX: &str = "move:";

/// The most moves one answer shows as buttons; further marks show as text.
pub(crate) const MAX_ANSWER_GAME_MOVES: usize = 80;

/// The longest move number a mark may carry; a longer one is no move of a game.
const MAX_MOVE_NUMBER_DIGITS: usize = 4;

/// The move a mark names: its number and side, and the move as written.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct MarkedMove<'a> {
    pub(crate) name: GameMoveName,
    pub(crate) token: &'a str,
}

/// Reads a numbered move: digits, then `...` or `…` for Black or `.` for White, then one move.
/// Used for a mark's inside after [`MOVE_MARK_PREFIX`] and for a `from_game` tool argument
/// (`"<number>. <SAN>"` / `"<number>... <SAN>"`). `None` when it is not one numbered move.
pub(crate) fn marked_move(named: &str) -> Option<MarkedMove<'_>> {
    let (name, token) = move_number(named)?;
    // The move itself: no second number, which the token reader would strip; castling written with
    // zeros is still a move.
    let starts_like_a_number =
        token.starts_with(|c: char| c.is_ascii_digit()) && !token.starts_with("0-0");
    if token.is_empty() || starts_like_a_number || token.contains(char::is_whitespace) {
        return None;
    }
    Some(MarkedMove { name, token })
}

/// Reads the number and side `named` starts with, as [`marked_move`] and a line's start
/// (`[[at:25... Qxd4]]`, [`super::answer`]) write them, and returns the rest, trimmed. `None`
/// without a number, or when more dots follow: "5..O-O" would otherwise read as White's move.
pub(crate) fn move_number(named: &str) -> Option<(GameMoveName, &str)> {
    let named = named.trim();
    let digits = named.len() - named.trim_start_matches(|c: char| c.is_ascii_digit()).len();
    if digits == 0 || digits > MAX_MOVE_NUMBER_DIGITS {
        return None;
    }
    let move_number: u64 = named[..digits].parse().ok()?;
    let rest = &named[digits..];
    let (side, rest) = if let Some(rest) = rest.strip_prefix("...") {
        (Color::Black, rest)
    } else if let Some(rest) = rest.strip_prefix('…') {
        (Color::Black, rest)
    } else {
        (Color::White, rest.strip_prefix('.')?)
    };
    let rest = rest.trim();
    if move_number == 0 || rest.starts_with(['.', '…']) {
        return None;
    }
    Some((GameMoveName { move_number, side }, rest))
}

/// `segments` with every move mark in their prose replaced: a mark the game's main line confirms
/// becomes a [`PersonalSegment::GameMove`] while the answer holds fewer than
/// [`MAX_ANSWER_GAME_MOVES`] of them; every other mark joins the prose as the move it names. The
/// game is the board's (`board`; `None` without a board part), or the one of `games` the mark
/// names. Without its game no mark is confirmed, and a move whose
/// half-move count does not fit the wire's `u32` is no button. Other brackets stay as written.
pub(crate) fn link_moves(
    segments: Vec<PersonalSegment>,
    board: Option<&GameLine>,
    games: &AnswerGames<'_>,
) -> Vec<PersonalSegment> {
    let mut moves = 0;
    let linked = rewrite_marks(segments, |written| {
        let Some(named) = written.strip_prefix(MOVE_MARK_PREFIX) else {
            return Bracket::AsWritten;
        };
        let (written_game, named) = split_game(named);
        let game = written_game.and_then(|game| games.find(game));
        let line = match written_game {
            Some(_) => game.map(|game| &game.line),
            None => board,
        };
        let checked = line
            .filter(|_| moves < MAX_ANSWER_GAME_MOVES)
            .zip(marked_move(named))
            .and_then(|(line, marked)| line.checked_move(marked.name, marked.token))
            .and_then(|checked| Some((u32::try_from(checked.half_moves).ok()?, checked)));
        match checked {
            Some((half_moves, checked)) => {
                moves += 1;
                Bracket::Segment(PersonalSegment::GameMove {
                    half_moves,
                    san: checked.san,
                    start_fen: Some(checked.start_fen),
                    fen: checked.fen,
                    game: game.map(|game| game.game.clone()),
                })
            }
            None => Bracket::Replaced(named.trim().to_owned()),
        }
    });
    without_emphasis_around_moves(linked)
}

/// Emphasis marks the model put right around a move mark (`**[[move:19...hxg5]]**`): a move button
/// is set apart already, and the marks would show as stray `**` beside it.
fn without_emphasis_around_moves(mut segments: Vec<PersonalSegment>) -> Vec<PersonalSegment> {
    for index in 0..segments.len() {
        if !matches!(segments[index], PersonalSegment::GameMove { .. }) || index == 0 {
            continue;
        }
        let (before, after) = segments.split_at_mut(index);
        let (
            Some(PersonalSegment::Text { text: prior }),
            Some(PersonalSegment::Text { text: next }),
        ) = (before.last_mut(), after.get_mut(1))
        else {
            continue;
        };
        for mark in ["**", "*"] {
            if prior.ends_with(mark) && next.starts_with(mark) {
                prior.truncate(prior.len() - mark.len());
                next.drain(..mark.len());
                break;
            }
        }
    }
    segments
        .retain(|segment| !matches!(segment, PersonalSegment::Text { text } if text.is_empty()));
    segments
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::coach::answer_games::tests::answer_game;

    const START: &str = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

    fn game(start: &str, uci: &[&str]) -> GameLine {
        let uci: Vec<String> = uci.iter().map(|text| (*text).to_owned()).collect();
        GameLine::new(start, &uci).unwrap()
    }

    /// 1.e4 e5 2.Nf3 Nc6 3.Bb5 a6 4.Bxc6 dxc6
    fn ruy() -> GameLine {
        game(
            START,
            &[
                "e2e4", "e7e5", "g1f3", "b8c6", "f1b5", "a7a6", "b5c6", "d7c6",
            ],
        )
    }

    fn text(value: &str) -> PersonalSegment {
        PersonalSegment::Text { text: value.into() }
    }

    fn moved(half_moves: u32, san: &str, start_fen: &str, fen: &str) -> PersonalSegment {
        PersonalSegment::GameMove {
            half_moves,
            san: san.into(),
            start_fen: Some(start_fen.into()),
            fen: fen.into(),
            game: None,
        }
    }

    #[test]
    fn a_tool_argument_allows_a_space_after_the_dots() {
        let black = marked_move("1... c5").unwrap();
        assert_eq!(
            black.name,
            GameMoveName {
                move_number: 1,
                side: Color::Black,
            }
        );
        assert_eq!(black.token, "c5");
        let white = marked_move("2. Nf3").unwrap();
        assert_eq!(white.name.move_number, 2);
        assert_eq!(white.name.side, Color::White);
        assert_eq!(white.token, "Nf3");
        assert!(marked_move("1. e 4").is_none());
    }

    #[test]
    fn a_move_of_the_game_becomes_a_button_with_the_librarys_spelling() {
        let segments = link_moves(
            vec![text(
                "White took on c6 with [[move:4.Bxc6]] and Black [[move:4... dxc6!?]].",
            )],
            Some(&ruy()),
            &AnswerGames::of([]),
        );
        assert_eq!(
            segments,
            [
                text("White took on c6 with "),
                moved(
                    7,
                    "Bxc6",
                    "r1bqkbnr/1ppp1ppp/p1n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 4",
                    "r1bqkbnr/1ppp1ppp/p1B5/4p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 0 4"
                ),
                text(" and Black "),
                moved(
                    8,
                    "dxc6",
                    "r1bqkbnr/1ppp1ppp/p1B5/4p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 0 4",
                    "r1bqkbnr/1pp2ppp/p1p5/4p3/4P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 5"
                ),
                text("."),
            ]
        );
    }

    #[test]
    fn a_move_of_a_named_game_is_checked_against_that_game() {
        let other = "0123456789ab";
        let named = answer_game("c", START, &["d2d4", "d7d5", "c2c4", "e7e6"]);
        let games = AnswerGames::of([(other.to_owned(), named.clone())]);
        for board in [Some(&ruy()), None] {
            let segments = link_moves(
                vec![text(
                    "There [[move:0123456789ab:2...e6]], not [[move:0123456789ab:1.e4]], \
                     [[move:ffffffffffff:2.c4]] or [[move:nothex:2.c4]].",
                )],
                board,
                &games,
            );
            assert_eq!(
                segments,
                [
                    text("There "),
                    PersonalSegment::GameMove {
                        half_moves: 4,
                        san: "e6".into(),
                        start_fen: Some(
                            "rnbqkbnr/ppp1pppp/8/3p4/2PP4/8/PP2PPPP/RNBQKBNR b KQkq - 0 2".into()
                        ),
                        fen: "rnbqkbnr/ppp2ppp/4p3/3p4/2PP4/8/PP2PPPP/RNBQKBNR w KQkq - 0 3".into(),
                        game: Some(named.game.clone()),
                    },
                    text(", not 1.e4, 2.c4 or 2.c4."),
                ]
            );
        }
        // A mark without a game still means the board's.
        let segments = link_moves(vec![text("[[move:1.e4]]")], Some(&ruy()), &games);
        assert!(matches!(
            &segments[..],
            [PersonalSegment::GameMove { game: None, .. }]
        ));
    }

    #[test]
    fn a_unicode_ellipsis_names_black() {
        let segments = link_moves(
            vec![text("[[move:1…e5]]")],
            Some(&ruy()),
            &AnswerGames::of([]),
        );
        assert!(
            matches!(&segments[..], [PersonalSegment::GameMove { half_moves: 2, san, .. }] if san == "e5")
        );
    }

    #[test]
    fn a_move_the_game_did_not_play_there_shows_as_text() {
        let segments = link_moves(
            vec![text(
                "Not [[move:4.Ba4]], not [[move:4...Bxc6]], not [[move:9.O-O]], not [[move:0.e4]].",
            )],
            Some(&ruy()),
            &AnswerGames::of([]),
        );
        assert_eq!(
            segments,
            [text("Not 4.Ba4, not 4...Bxc6, not 9.O-O, not 0.e4.")]
        );
    }

    #[test]
    fn a_legal_move_at_the_wrong_number_or_side_is_not_the_games_move() {
        // 2.Nf3 was played, but "3.Nf3" names another moment, and 2...Nf6, legal for Black
        // there, is not the move Black played.
        let segments = link_moves(
            vec![text("[[move:3.Nf3]] [[move:2...Nf6]]")],
            Some(&ruy()),
            &AnswerGames::of([]),
        );
        assert_eq!(segments, [text("3.Nf3 2...Nf6")]);
    }

    #[test]
    fn without_a_game_every_mark_shows_what_it_names() {
        assert_eq!(
            link_moves(
                vec![text("Here [[move:4.Bxc6]] hurt.")],
                None,
                &AnswerGames::of([])
            ),
            [text("Here 4.Bxc6 hurt.")]
        );
        let empty = game(START, &[]);
        assert_eq!(
            link_moves(
                vec![text("[[move:1.e4]]")],
                Some(&empty),
                &AnswerGames::of([])
            ),
            [text("1.e4")]
        );
    }

    #[test]
    fn marks_that_are_not_one_numbered_move_show_as_text() {
        let segments = link_moves(
            vec![text(
                "[[move:Bxc6]] [[move:4.]] [[move:4.Bxc6 dxc6]] [[move:12345.e4]] [[move:4,Bxc6]]",
            )],
            Some(&ruy()),
            &AnswerGames::of([]),
        );
        assert_eq!(segments, [text("Bxc6 4. 4.Bxc6 dxc6 12345.e4 4,Bxc6")]);
    }

    #[test]
    fn a_doubled_dot_or_a_second_number_is_no_move_even_when_the_game_played_it() {
        // Both sides castled at move 5; a mark with a stray dot must not become White's move.
        let both_castle = game(
            START,
            &[
                "e2e4", "e7e5", "g1f3", "b8c6", "f1c4", "f8c5", "d2d3", "g8f6", "e1g1", "e8g8",
            ],
        );
        let segments = link_moves(
            vec![text(
                "[[move:5..O-O]] [[move:5.…O-O]] [[move:1.2.e4]] [[move:1....e5]]",
            )],
            Some(&both_castle),
            &AnswerGames::of([]),
        );
        assert_eq!(segments, [text("5..O-O 5.…O-O 1.2.e4 1....e5")]);
        // Castling written with zeros is still read, for either side.
        let segments = link_moves(
            vec![text("[[move:5.0-0]] [[move:5...O-O]]")],
            Some(&both_castle),
            &AnswerGames::of([]),
        );
        assert!(matches!(
            &segments[..],
            [
                PersonalSegment::GameMove { half_moves: 9, .. },
                PersonalSegment::Text { .. },
                PersonalSegment::GameMove { half_moves: 10, .. },
            ]
        ));
    }

    #[test]
    fn a_game_from_a_set_up_position_counts_from_its_own_move_number() {
        // Black to move at move 30.
        let start = "6k1/5ppp/8/8/8/8/5PPP/3R2K1 b - - 0 30";
        let late = game(start, &["g8f8", "d1d8"]);
        let segments = link_moves(
            vec![text(
                "[[move:30...Kf8]] then [[move:31.Rd8#]] or [[move:1.Rd8]]",
            )],
            Some(&late),
            &AnswerGames::of([]),
        );
        assert!(matches!(
            &segments[0],
            PersonalSegment::GameMove { half_moves: 60, .. }
        ));
        assert!(
            matches!(&segments[2], PersonalSegment::GameMove { half_moves: 61, san, .. } if san == "Rd8+")
        );
        assert_eq!(segments[3], text(" or 1.Rd8"));
    }

    #[test]
    fn other_brackets_and_other_segments_pass_through() {
        let line = PersonalSegment::Line {
            san: vec!["Nf3".into()],
            uci: vec!["g1f3".into()],
            start_fen: None,
            game: None,
            at_fen: None,
        };
        let segments = link_moves(
            vec![text("See [[game:0123456789ab]] and "), line.clone()],
            Some(&ruy()),
            &AnswerGames::of([]),
        );
        assert_eq!(segments, [text("See [[game:0123456789ab]] and "), line]);
    }

    #[test]
    fn the_answers_buttons_are_bounded_and_further_marks_show_as_text() {
        let many = "[[move:1.e4]] ".repeat(MAX_ANSWER_GAME_MOVES + 2);
        let segments = link_moves(vec![text(&many)], Some(&ruy()), &AnswerGames::of([]));
        let buttons = segments
            .iter()
            .filter(|segment| matches!(segment, PersonalSegment::GameMove { .. }))
            .count();
        assert_eq!(buttons, MAX_ANSWER_GAME_MOVES);
        assert_eq!(segments.last(), Some(&text(" 1.e4 1.e4 ")));
    }

    #[test]
    fn emphasis_right_around_a_move_is_dropped_and_other_emphasis_stays() {
        let segments = link_moves(
            vec![text(
                "**[[move:1.e4]]** and *[[move:1...e5]]* but **2.Nf3 [[move:2.Nf3]] came**",
            )],
            Some(&ruy()),
            &AnswerGames::of([]),
        );
        let shown: Vec<String> = segments
            .iter()
            .map(|segment| match segment {
                PersonalSegment::Text { text } => text.clone(),
                PersonalSegment::GameMove { san, .. } => format!("<{san}>"),
                _ => unreachable!(),
            })
            .collect();
        assert_eq!(
            shown,
            ["<e4>", " and ", "<e5>", " but **2.Nf3 ", "<Nf3>", " came**"]
        );
    }
}
