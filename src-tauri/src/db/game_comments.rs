//! The game list's comment filter: a phrase inside one comment of a game's stored moves.

use super::encoding::{read_comment, skip_nag, COMMENT_MARKER, NAG_MARKER};
use super::name_identity::normalize_name;
use diesel::{
    sql_types::{Binary, Bool, Nullable, Text},
    QueryResult, SqliteConnection,
};

/// `comment` without its `[%…]` commands (clock, eval, arrows), whitespace collapsed; `None` when
/// nothing else remains.
pub(super) fn comment_without_commands(comment: &str) -> Option<String> {
    let mut text = String::with_capacity(comment.len());
    let mut rest = comment;
    while let Some(start) = rest.find("[%") {
        text.push_str(&rest[..start]);
        match rest[start..].find(']') {
            Some(end) => rest = &rest[start + end + 1..],
            None => {
                // An unterminated command is not a command; keep it as text.
                text.push_str(&rest[start..]);
                rest = "";
            }
        }
    }
    text.push_str(rest);
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    (!text.is_empty()).then_some(text)
}

/// `phrase` as the filter compares it: whitespace collapsed, case folded. `None` when blank.
pub(super) fn comment_needle(phrase: &str) -> Option<String> {
    let phrase = phrase.split_whitespace().collect::<Vec<_>>().join(" ");
    (!phrase.is_empty()).then(|| normalize_name(&phrase))
}

/// Whether one comment of the stored move stream, variations included, contains `needle` (a
/// [`comment_needle`]). `[%…]` commands are not searched. A damaged stream answers from the
/// comments before the damage.
fn has_comment(moves: &[u8], needle: &str) -> bool {
    if !moves.contains(&COMMENT_MARKER) {
        return false;
    }
    let mut cursor = 0;
    while let Some(&byte) = moves.get(cursor) {
        cursor += 1;
        match byte {
            COMMENT_MARKER => {
                let Ok(comment) = read_comment(moves, &mut cursor) else {
                    return false;
                };
                if comment_without_commands(&String::from_utf8_lossy(&comment))
                    .is_some_and(|text| normalize_name(&text).contains(needle))
                {
                    return true;
                }
            }
            NAG_MARKER if skip_nag(moves, &mut cursor).is_err() => return false,
            _ => {}
        }
    }
    false
}

diesel::sql_function! {
    /// Whether a game has a comment containing the needle.
    fn game_has_comment(moves: Nullable<Binary>, needle: Text) -> Bool;
}

pub(super) fn register(conn: &mut SqliteConnection) -> QueryResult<()> {
    game_has_comment::register_impl(conn, |moves: Option<Vec<u8>>, needle: String| {
        moves.is_some_and(|moves| has_comment(&moves, &needle))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::encoding::{encode_comment, encode_nag};

    fn stream(comments: &[&str]) -> Vec<u8> {
        let mut moves = vec![12];
        for comment in comments {
            encode_comment(comment, &mut moves);
            moves.push(10);
        }
        moves
    }

    fn found(moves: &[u8], phrase: &str) -> bool {
        has_comment(moves, &comment_needle(phrase).unwrap())
    }

    #[test]
    fn a_phrase_is_found_in_any_case_and_across_line_breaks() {
        let moves = stream(&["first", "The Minority\n  attack, GRÜNFELD style"]);
        for phrase in [
            "minority attack",
            "  MINORITY   ATTACK ",
            "grünfeld",
            "first",
        ] {
            assert!(found(&moves, phrase), "{phrase}");
        }
        assert!(!found(&moves, "minority attacks"));
        assert!(!found(&moves, "grunfeld"));
        assert_eq!(comment_needle(" \n "), None);
    }

    #[test]
    fn a_phrase_does_not_span_two_comments() {
        let moves = stream(&["minority", "attack"]);
        assert!(!found(&moves, "minority attack"));
    }

    #[test]
    fn commands_and_nags_are_not_searched() {
        let mut moves = stream(&["[%cal Ge2e4] good [%clk 1:30:00] move"]);
        encode_nag("146", &mut moves);
        assert!(found(&moves, "good move"));
        for phrase in ["cal", "1:30", "146", "e2e4"] {
            assert!(!found(&moves, phrase), "{phrase}");
        }
        // A NAG payload holding the marker byte is skipped by its length.
        let mut nag = vec![NAG_MARKER, 1, 0, COMMENT_MARKER];
        encode_comment("after", &mut nag);
        assert!(found(&nag, "after"));
    }

    #[test]
    fn text_across_a_chunk_boundary_is_found() {
        let long = format!("{}boundary phrase", "x".repeat(usize::from(u16::MAX) - 4));
        assert!(found(&stream(&[&long]), "boundary phrase"));
    }

    #[test]
    fn a_damaged_stream_answers_from_the_comments_before_the_damage() {
        let mut moves = stream(&["sound"]);
        moves.extend([COMMENT_MARKER, 200, 0, b'l', b'o', b's', b't']);
        assert!(found(&moves, "sound"));
        assert!(!found(&moves, "lost"));
        assert!(!found(&[NAG_MARKER, 9], "x"));
        assert!(!found(&[COMMENT_MARKER], "x"));
    }
}
