//! Native mirror of `computeGameContentId` in `src/utils/coach/reviewDocuments.ts`.
//!
//! SHA-256 of a compact JSON array of the same eight fields, encoded as `JSON.stringify` encodes
//! them (quote, backslash and C0 controls escaped; U+2028 and U+2029 left as themselves).

use sha2::{Digest, Sha256};

use crate::db::{NormalizedGame, Outcome};

/// Shared fixture strings for the native and renderer content-id tests (quote, backslash, a C0
/// control, non-ASCII, U+2028, U+2029).
#[cfg(test)]
pub(crate) const CONTENT_ID_FIXTURE_WHITE: &str = "O'Brien \"quote\" \u{0001} café\u{2028}\u{2029}";
#[cfg(test)]
pub(crate) const CONTENT_ID_FIXTURE_BLACK: &str = "backslash\\end";
#[cfg(test)]
pub(crate) const CONTENT_ID_FIXTURE_DATE: &str = "2024.12.12";
#[cfg(test)]
pub(crate) const CONTENT_ID_FIXTURE_RESULT: &str = "1-0";
#[cfg(test)]
pub(crate) const CONTENT_ID_FIXTURE_FEN: &str =
    "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
#[cfg(test)]
pub(crate) const CONTENT_ID_FIXTURE_MOVES: &str = "1. e4 e5";
/// SHA-256 (lowercase hex) of `JSON.stringify` of the fixture array.
#[cfg(test)]
pub(crate) const CONTENT_ID_FIXTURE_DIGEST: &str =
    "b8073d7eac01d94bb5b6176949b4e18ef9f9ceb1c8a81e670da4580d1341d7d2";

/// SHA-256 of the listed game fields, independent of row number (`id`).
pub(crate) fn game_content_id(game: &NormalizedGame) -> String {
    game_content_id_fields(GameContentIdFields {
        white: &game.white,
        black: &game.black,
        date: game.date.as_deref(),
        time: game.time.as_deref(),
        result: outcome_json(&game.result),
        time_control: game.time_control.as_deref(),
        fen: &game.fen,
        moves: &game.moves,
    })
}

pub(crate) struct GameContentIdFields<'a> {
    pub white: &'a str,
    pub black: &'a str,
    pub date: Option<&'a str>,
    pub time: Option<&'a str>,
    pub result: &'a str,
    pub time_control: Option<&'a str>,
    pub fen: &'a str,
    pub moves: &'a str,
}

pub(crate) fn game_content_id_fields(fields: GameContentIdFields<'_>) -> String {
    hex_sha256(stringify_content_id_array(&fields).as_bytes())
}

fn outcome_json(outcome: &Outcome) -> &'static str {
    match outcome {
        Outcome::WhiteWin => "1-0",
        Outcome::BlackWin => "0-1",
        Outcome::Draw => "1/2-1/2",
        Outcome::Unknown => "*",
    }
}

fn stringify_content_id_array(fields: &GameContentIdFields<'_>) -> String {
    let mut out = String::from("[");
    append_json_string(&mut out, fields.white);
    out.push(',');
    append_json_string(&mut out, fields.black);
    out.push(',');
    append_json_nullable(&mut out, fields.date);
    out.push(',');
    append_json_nullable(&mut out, fields.time);
    out.push(',');
    append_json_string(&mut out, fields.result);
    out.push(',');
    append_json_nullable(&mut out, fields.time_control);
    out.push(',');
    append_json_string(&mut out, fields.fen);
    out.push(',');
    append_json_string(&mut out, fields.moves);
    out.push(']');
    out
}

fn append_json_nullable(out: &mut String, value: Option<&str>) {
    match value {
        None => out.push_str("null"),
        Some(value) => append_json_string(out, value),
    }
}

/// `JSON.stringify` of a string: `"`, `\`, and U+0000–U+001F escaped; U+2028/U+2029 unescaped.
fn append_json_string(out: &mut String, value: &str) {
    out.push('"');
    for ch in value.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{08}' => out.push_str("\\b"),
            '\u{0c}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                out.push_str(&format!("\\u{:04x}", c as u32));
            }
            c => out.push(c),
        }
    }
    out.push('"');
}

pub(crate) fn hex_sha256(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut hex = String::with_capacity(64);
    for byte in digest {
        hex.push_str(&format!("{byte:02x}"));
    }
    hex
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fixture_digest_matches_json_stringify_sha256() {
        let digest = game_content_id_fields(fixture_fields());
        assert_eq!(digest.len(), 64);
        assert!(digest
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')));
        assert_eq!(digest, CONTENT_ID_FIXTURE_DIGEST);
    }

    #[test]
    fn payload_leaves_line_separators_unescaped() {
        let payload = stringify_content_id_array(&fixture_fields());
        assert!(payload.contains('\u{2028}'));
        assert!(payload.contains('\u{2029}'));
        assert!(payload.contains("\\\"quote\\\""));
        assert!(payload.contains("backslash\\\\end"));
        assert!(payload.contains("\\u0001"));
    }

    fn fixture_fields() -> GameContentIdFields<'static> {
        GameContentIdFields {
            white: CONTENT_ID_FIXTURE_WHITE,
            black: CONTENT_ID_FIXTURE_BLACK,
            date: Some(CONTENT_ID_FIXTURE_DATE),
            time: None,
            result: CONTENT_ID_FIXTURE_RESULT,
            time_control: None,
            fen: CONTENT_ID_FIXTURE_FEN,
            moves: CONTENT_ID_FIXTURE_MOVES,
        }
    }
}
