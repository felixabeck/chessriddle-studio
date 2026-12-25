//! What `read_db_game` answers: the game's headers, then as many whole moves as one tool result
//! holds, and the move number the rest begins at. Only when one move's comments and variations are
//! too long by themselves are they cut, and the moves played there named.

use serde::Serialize;

use super::{
    bound_tool_result, error_result, fits_result, json_text, largest_fitting, GameLine,
    READ_DB_GAME, READ_DB_GAME_RESULT_TAG,
};
use crate::{coach::game_comment_edit::coach_readable_movetext, db::NormalizedGame};

/// The fields stand in the result in this order: the moves last, because they are what is cut.
#[derive(Serialize)]
struct ReadGame<'a> {
    #[serde(flatten)]
    line: &'a GameLine<'a>,
    /// The clock readings in the moves need it to tell the time spent on a move.
    time_control: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    not_shown: Option<String>,
    moves: &'a str,
}

/// A main-line move number with everything up to the next one: both sides' moves, their comments
/// and the variations.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Section {
    number: u32,
    /// Where it begins in the movetext.
    start: usize,
}

/// The words of a movetext's main line (move numbers, moves, the result) with where each begins:
/// everything outside comments and variations.
fn main_line_words(movetext: &str) -> Vec<(usize, &str)> {
    let mut words = Vec::new();
    let mut depth = 0usize;
    let mut in_comment = false;
    let mut word_start = None;
    let ends = movetext.char_indices().chain([(movetext.len(), ' ')]);
    for (index, c) in ends {
        if in_comment {
            in_comment = c != '}';
            continue;
        }
        if !matches!(c, '{' | '(' | ')') && !c.is_whitespace() {
            word_start.get_or_insert(index);
            continue;
        }
        if let Some(start) = word_start.take() {
            if depth == 0 {
                words.push((start, &movetext[start..index]));
            }
        }
        match c {
            '{' => in_comment = true,
            '(' => depth += 1,
            ')' => depth = depth.saturating_sub(1),
            _ => {}
        }
    }
    words
}

/// The sections of a movetext as `decode_game_to_movetext` writes it: White's main-line moves carry
/// `N.`, and Black's `N...` begins one only when it is the game's first move. There is always one,
/// and the first holds what stands before the first move.
fn sections(movetext: &str) -> Vec<Section> {
    let mut found: Vec<Section> = Vec::new();
    for (start, word) in main_line_words(movetext) {
        if let Some(number) = move_number(word, found.is_empty()) {
            let start = if found.is_empty() { 0 } else { start };
            found.push(Section { number, start });
        }
    }
    if found.is_empty() {
        found.push(Section {
            number: 1,
            start: 0,
        });
    }
    found
}

/// The number of `N.`, or of `N...` where Black may begin.
fn move_number(word: &str, black_may_begin: bool) -> Option<u32> {
    let digits = word.trim_end_matches('.');
    let dots = word.len() - digits.len();
    (dots == 1 || (dots == 3 && black_may_begin))
        .then(|| digits.parse().ok())
        .flatten()
}

/// `game` from move `from_move` on (its first move without one), fenced as a tool result.
pub(super) fn read_game_result(
    alias: &str,
    game: &NormalizedGame,
    from_move: Option<u32>,
) -> String {
    // The Coach reads its own comments as `Coach: <text>`, apart from the player's.
    let movetext = coach_readable_movetext(&game.moves);
    let sections = sections(&movetext);
    let first = from_move.map_or(0, |from| {
        sections.partition_point(|section| section.number < from)
    });
    let Some(begin) = sections.get(first) else {
        return error_result(&format!(
            "Invalid arguments: the game's last move is number {}.",
            sections.last().map_or(1, |section| section.number)
        ));
    };
    let line = GameLine::new(alias, game);
    let text = |moves: &str, not_shown: Option<String>| {
        json_text(&ReadGame {
            line: &line,
            time_control: game.time_control.as_deref(),
            not_shown,
            moves: moves.trim_end(),
        })
    };
    let goes_on = |next: &Section| {
        format!(
            "The game goes on. Call {READ_DB_GAME} with from_move {} for the rest.",
            next.number
        )
    };
    let fits = |body: &str| fits_result(READ_DB_GAME_RESULT_TAG, body);

    let page = |count: usize| {
        let next = sections.get(first + count);
        let end = next.map_or(movetext.len(), |next| next.start);
        text(&movetext[begin.start..end], next.map(goes_on))
    };
    let count = largest_fitting(sections.len() - first, |count| fits(&page(count)));
    if count > 0 {
        return bound_tool_result(READ_DB_GAME_RESULT_TAG, &page(count));
    }

    // One move's comments and variations are too long: as many of their words as fit. The game's
    // own moves among them are named, because no other call shows what is cut here.
    let next = sections.get(first + 1);
    let end = next.map_or(movetext.len(), |next| next.start);
    let section = &movetext[begin.start..end];
    let own_moves: Vec<&str> = main_line_words(section)
        .into_iter()
        .map(|(_, word)| word)
        .collect();
    let own_moves = own_moves.join(" ");
    let word_ends: Vec<usize> = section
        .char_indices()
        .filter(|(_, c)| c.is_whitespace())
        .map(|(index, _)| index)
        .collect();
    let cut = |count: usize| {
        let shown = if count == 0 { 0 } else { word_ends[count - 1] };
        let mut not_shown = format!(
            "Move {} has more comments and variations than one result holds; the rest of them is \
             left out here. The moves played in the game there: {own_moves}.",
            begin.number
        );
        if let Some(next) = next {
            not_shown.push(' ');
            not_shown.push_str(&goes_on(next));
        }
        text(&section[..shown], Some(not_shown))
    };
    let count = largest_fitting(word_ends.len(), |count| fits(&cut(count)));
    bound_tool_result(READ_DB_GAME_RESULT_TAG, &cut(count))
}
