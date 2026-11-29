//! Finds the header of the game the website named in a rejection, counting games exactly as the
//! website's python-chess reader does (`chess.pgn.read_game`), so "game 65" maps to the game the
//! website meant even when some games have headers and no moves.

use crate::library_sync::LibrarySyncGameHeader;

/// Longest header value kept in the persisted rejection; the dialog shows one short line.
const MAX_HEADER_VALUE_CHARS: usize = 100;

/// Returns the header of the `number`-th game (1-based) of an uploaded PGN, or `None` when the
/// bytes hold fewer games. Bytes that are not UTF-8 are read lossily, as the website falls back
/// to another encoding for them.
pub(crate) fn rejected_game_header(bytes: &[u8], number: u32) -> Option<LibrarySyncGameHeader> {
    if number == 0 {
        return None;
    }
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    let text = String::from_utf8_lossy(bytes);
    let mut lines = text.split_inclusive('\n').peekable();
    let mut current = 0u32;
    loop {
        // Leading blank lines and escape/comment lines before a game are skipped.
        while lines
            .next_if(|line| is_blank(line) || is_line_comment(line))
            .is_some()
        {}
        lines.peek()?;
        current += 1;
        let wanted = current == number;
        let mut header = LibrarySyncGameHeader::default();

        // Header block: tag lines, with at most one blank line between them.
        let mut blank_lines = 0;
        while let Some(line) = lines.peek() {
            if is_line_comment(line) {
                lines.next();
                continue;
            }
            if blank_lines < 1 && is_blank(line) {
                blank_lines += 1;
                lines.next();
                continue;
            }
            if !line.trim_start().starts_with('[') {
                break;
            }
            blank_lines = 0;
            if wanted {
                if let Some((name, value)) = tag_pair(line) {
                    let slot = match name {
                        "White" => Some(&mut header.white),
                        "Black" => Some(&mut header.black),
                        "Event" => Some(&mut header.event),
                        "Date" => Some(&mut header.date),
                        "Round" => Some(&mut header.round),
                        _ => None,
                    };
                    if let Some(slot) = slot {
                        *slot = header_value(value);
                    }
                }
            }
            lines.next();
        }
        if wanted {
            return Some(header);
        }

        // Movetext ends at the first blank line outside a brace comment.
        let mut in_comment = false;
        for line in lines.by_ref() {
            if !in_comment {
                if is_line_comment(line) {
                    continue;
                }
                if is_blank(line) {
                    break;
                }
            }
            in_comment = brace_comment_open_after(line, in_comment);
        }
    }
}

fn is_blank(line: &str) -> bool {
    line.chars().all(char::is_whitespace)
}

fn is_line_comment(line: &str) -> bool {
    line.starts_with('%') || line.starts_with(';')
}

/// Tracks whether a `{` comment is still open at the end of a movetext line; a `;` outside a
/// comment ends the line.
fn brace_comment_open_after(line: &str, mut in_comment: bool) -> bool {
    for character in line.chars() {
        match (in_comment, character) {
            (false, '{') => in_comment = true,
            (true, '}') => in_comment = false,
            (false, ';') => break,
            _ => {}
        }
    }
    in_comment
}

/// Parses `[Name "value"]`, undoing the PGN escapes `\"` and `\\`.
fn tag_pair(line: &str) -> Option<(&str, String)> {
    let inner = line.trim().strip_prefix('[')?.strip_suffix(']')?;
    let (name, rest) = inner.split_once(char::is_whitespace)?;
    let quoted = rest.trim().strip_prefix('"')?.strip_suffix('"')?;
    let mut value = String::with_capacity(quoted.len());
    let mut characters = quoted.chars();
    while let Some(character) = characters.next() {
        if character == '\\' {
            if let Some(escaped) = characters.next() {
                value.push(escaped);
            }
        } else {
            value.push(character);
        }
    }
    Some((name, value))
}

/// Drops empty values and PGN placeholders made only of `?`, `.` and `-` (`?`, `????.??.??`,
/// Round `-`), and bounds what is kept.
fn header_value(value: String) -> Option<String> {
    let trimmed = value.trim();
    if trimmed.chars().all(|c| matches!(c, '?' | '.' | '-')) {
        return None;
    }
    Some(trimmed.chars().take(MAX_HEADER_VALUE_CHARS).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn header(
        white: &str,
        black: &str,
        event: Option<&str>,
        date: Option<&str>,
        round: Option<&str>,
    ) -> LibrarySyncGameHeader {
        LibrarySyncGameHeader {
            white: Some(white.into()),
            black: Some(black.into()),
            event: event.map(Into::into),
            date: date.map(Into::into),
            round: round.map(Into::into),
        }
    }

    #[test]
    fn counts_header_only_games_like_the_website() {
        // A forfeit written with a result line, and an entered-but-unplayed game without one,
        // between two played games. The website numbers these four games 1 to 4.
        let pgn = concat!(
            "[White \"A\"]\n[Black \"B\"]\n\n1. e4 e5 *\n\n",
            "[White \"C\"]\n[Black \"D\"]\n[Result \"1-0\"]\n\n1-0\n\n",
            "[White \"E\"]\n[Black \"F\"]\n\n\n",
            "[White \"G\"]\n[Black \"H\"]\n[Event \"Club\"]\n[Date \"2026.10.12\"]\n[Round \"3\"]\n\n1. d4 d5 *\n",
        );
        assert_eq!(
            rejected_game_header(pgn.as_bytes(), 2),
            Some(header("C", "D", None, None, None))
        );
        assert_eq!(
            rejected_game_header(pgn.as_bytes(), 3),
            Some(header("E", "F", None, None, None))
        );
        assert_eq!(
            rejected_game_header(pgn.as_bytes(), 4),
            Some(header(
                "G",
                "H",
                Some("Club"),
                Some("2026.10.12"),
                Some("3")
            ))
        );
        assert_eq!(rejected_game_header(pgn.as_bytes(), 5), None);
        assert_eq!(rejected_game_header(pgn.as_bytes(), 0), None);
    }

    #[test]
    fn blank_lines_inside_a_comment_do_not_end_the_game() {
        let pgn = "[White \"A\"]\n\n1. e4 {long\n\nnote} e5 *\n\n[White \"B\"]\n\n1. d4 *\n";
        assert_eq!(
            rejected_game_header(pgn.as_bytes(), 2).and_then(|h| h.white),
            Some("B".into())
        );
    }

    #[test]
    fn headerless_games_split_on_blank_lines_and_crlf_and_bom_are_read() {
        let pgn = "\u{feff}1. e4 *\r\n\r\n1. d4 *\r\n\r\n[White \"C\"]\r\n[Black \"D \\\"Jr\\\"\"]\r\n\r\n1. c4 *\r\n";
        assert_eq!(
            rejected_game_header(pgn.as_bytes(), 1),
            Some(LibrarySyncGameHeader::default())
        );
        assert_eq!(
            rejected_game_header(pgn.as_bytes(), 3),
            Some(header("C", "D \"Jr\"", None, None, None))
        );
    }

    #[test]
    fn placeholders_are_absent_and_values_are_bounded() {
        let long = "x".repeat(MAX_HEADER_VALUE_CHARS + 20);
        let pgn = format!(
            "[White \"?\"]\n[Black \"{long}\"]\n[Date \"????.??.??\"]\n[Round \"-\"]\n\n1. e4 *\n"
        );
        let found = rejected_game_header(pgn.as_bytes(), 1).unwrap();
        assert_eq!(found.white, None);
        assert_eq!(found.date, None);
        assert_eq!(found.round, None);
        assert_eq!(
            found.black.map(|b| b.chars().count()),
            Some(MAX_HEADER_VALUE_CHARS)
        );
    }

    #[test]
    fn non_utf8_names_are_read_lossily() {
        let mut pgn = b"[White \"M".to_vec();
        pgn.push(0xFC); // cp1252 'ü'
        pgn.extend_from_slice(b"ller\"]\n\n1. e4 *\n");
        let white = rejected_game_header(&pgn, 1).and_then(|h| h.white).unwrap();
        assert!(white.starts_with('M') && white.ends_with("ller"));
    }
}
