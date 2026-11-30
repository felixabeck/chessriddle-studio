//! Paste a game or position from the system clipboard.
//!
//! The clipboard is read and classified here, natively, so only a legal FEN or the tokens of a
//! game that reads as chess (nothing unread, a legal first move or a legal `[FEN]`) ever reach the
//! renderer, which checks every later move before the game is pasted. A password, token or prose
//! on the clipboard is answered with `notChess` and never crosses IPC. Clipboard text is never
//! logged.

use serde::Serialize;
use shakmaty::{fen::Fen, san::SanPlus, CastlingMode, Chess};
use specta::Type;
use tokio_util::sync::CancellationToken;

use crate::{
    infra::{
        blocking::BLOCKING_GATEWAY,
        clipboard::{self, ClipboardReadError},
    },
    lexer::{lex_pgn_cancellable, validate_pgn_len, Token},
};

/// What the clipboard held, as far as pasting a game is concerned.
#[derive(Serialize, Clone, Type, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ClipboardGame {
    /// No text, only whitespace, or content that is not text.
    Empty,
    /// More text than the 10 MiB PGN bound.
    TooLarge,
    /// The clipboard could not be read.
    Unavailable,
    /// Text that is neither a legal FEN nor a chess game.
    NotChess,
    /// A legal position.
    Fen { fen: String },
    /// The first game's tokens and how many games the text holds.
    Pgn {
        tokens: Vec<Token>,
        #[serde(rename = "gameCount")]
        game_count: u32,
    },
}

/// Reads the clipboard and classifies its text. Never fails: every outcome is a variant.
#[tauri::command]
#[specta::specta]
pub async fn read_clipboard_game() -> ClipboardGame {
    read_clipboard_game_with(clipboard::read_text).await
}

async fn read_clipboard_game_with<R>(read: R) -> ClipboardGame
where
    R: FnOnce() -> Result<String, ClipboardReadError> + Send + 'static,
{
    // Off the UI thread (a Linux clipboard read there can deadlock) and off the Tokio workers.
    match BLOCKING_GATEWAY
        .spawn(move || Ok(classify_read(read())))
        .await
    {
        Ok(game) => game,
        Err(error) => {
            log::warn!("clipboard game read could not run: {error}");
            ClipboardGame::Unavailable
        }
    }
}

fn classify_read(read: Result<String, ClipboardReadError>) -> ClipboardGame {
    match read {
        Ok(text) => classify(&text),
        Err(ClipboardReadError::Empty | ClipboardReadError::NotConvertible) => ClipboardGame::Empty,
        Err(ClipboardReadError::Unavailable) => ClipboardGame::Unavailable,
    }
}

fn classify(text: &str) -> ClipboardGame {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return ClipboardGame::Empty;
    }
    if validate_pgn_len(text).is_err() {
        return ClipboardGame::TooLarge;
    }
    if !trimmed.contains(['\n', '\r']) {
        if let Some(fen) = legal_fen(trimmed) {
            return ClipboardGame::Fen { fen };
        }
    }
    classify_pgn(text)
}

/// The position of `fen` if it parses and is legal, as standard chess or Chess960.
fn legal_position(fen: &str) -> Option<(Fen, Chess)> {
    let parsed = Fen::from_ascii(fen.as_bytes()).ok()?;
    let position = parsed
        .clone()
        .into_position::<Chess>(CastlingMode::Standard)
        .ok()
        .or_else(|| {
            parsed
                .clone()
                .into_position::<Chess>(CastlingMode::Chess960)
                .ok()
        })?;
    Some((parsed, position))
}

fn legal_fen(fen: &str) -> Option<String> {
    legal_position(fen).map(|(parsed, _)| parsed.to_string())
}

fn classify_pgn(text: &str) -> ClipboardGame {
    let never_cancelled = CancellationToken::new();
    // A line over 1 MiB, or anything else the scanner refuses, is not a game we paste.
    let Ok(ranges) =
        crate::pgn::scan_game_ranges(std::io::Cursor::new(text.as_bytes()), &never_cancelled)
    else {
        return ClipboardGame::NotChess;
    };
    let Some(first) = ranges.first() else {
        return ClipboardGame::NotChess;
    };
    let first_game = usize::try_from(first.start)
        .ok()
        .zip(usize::try_from(first.end).ok())
        .and_then(|(start, end)| text.get(start..end));
    let Some(first_game) = first_game else {
        return ClipboardGame::NotChess;
    };
    let Ok(tokens) = lex_pgn_cancellable(first_game, None) else {
        return ClipboardGame::NotChess;
    };
    if !is_chess_game(&tokens) {
        return ClipboardGame::NotChess;
    }
    ClipboardGame::Pgn {
        tokens,
        game_count: u32::try_from(ranges.len()).unwrap_or(u32::MAX),
    }
}

/// A game is accepted only when nothing in it went unread, and either its first mainline move
/// is legal from its start position, or it has no moves and a legal `[FEN]` tag. Arbitrary
/// text fails this: it lexes as unread text or as a "move" that is not legal.
fn is_chess_game(tokens: &[Token]) -> bool {
    if tokens
        .iter()
        .any(|token| matches!(token, Token::Unparsed(_)))
    {
        return false;
    }
    let fen_tag = tokens.iter().find_map(|token| match token {
        // Exactly the tag the renderer reads as the start position (`getPgnHeaders`).
        Token::Header { tag, value } if tag == "FEN" => Some(value.as_str()),
        _ => None,
    });
    let start = match fen_tag {
        Some(fen) => match legal_position(fen) {
            Some((_, position)) => position,
            None => return false,
        },
        None => Chess::default(),
    };
    let first_move = tokens.iter().find_map(|token| match token {
        Token::San(san) => Some(san.as_str()),
        _ => None,
    });
    match first_move {
        Some(san) => SanPlus::from_ascii(san.as_bytes())
            .ok()
            .is_some_and(|san| san.san.to_move(&start).is_ok()),
        None => fen_tag.is_some(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const KINGS_ONLY: &str = "4k3/8/8/8/8/8/8/4K3 w - - 0 1";

    fn game_count(game: &ClipboardGame) -> Option<u32> {
        match game {
            ClipboardGame::Pgn { game_count, .. } => Some(*game_count),
            _ => None,
        }
    }

    #[test]
    fn empty_and_whitespace_text_is_empty() {
        assert_eq!(classify(""), ClipboardGame::Empty);
        assert_eq!(classify("  \n\t "), ClipboardGame::Empty);
    }

    #[test]
    fn read_failures_map_to_empty_and_unavailable() {
        assert_eq!(
            classify_read(Err(ClipboardReadError::Empty)),
            ClipboardGame::Empty
        );
        assert_eq!(
            classify_read(Err(ClipboardReadError::NotConvertible)),
            ClipboardGame::Empty
        );
        assert_eq!(
            classify_read(Err(ClipboardReadError::Unavailable)),
            ClipboardGame::Unavailable
        );
    }

    #[test]
    fn text_over_the_pgn_bound_is_too_large() {
        let text = format!("1. e4 {{{}}}", "a".repeat(10 * 1024 * 1024));
        assert_eq!(classify(&text), ClipboardGame::TooLarge);
    }

    #[test]
    fn a_single_line_over_one_mebibyte_is_not_chess() {
        let text = "x".repeat(2 * 1024 * 1024);
        assert_eq!(classify(&text), ClipboardGame::NotChess);
    }

    #[test]
    fn a_legal_fen_is_a_position() {
        assert_eq!(
            classify(&format!("  {KINGS_ONLY}\n")),
            ClipboardGame::Fen {
                fen: KINGS_ONLY.to_string()
            }
        );
    }

    #[test]
    fn an_illegal_or_malformed_fen_is_not_chess() {
        assert_eq!(
            classify("8/8/8/8/8/8/8/8 w - - 0 1"),
            ClipboardGame::NotChess
        );
        assert_eq!(
            classify("4k3/8/8/8/8/8/4Q3/4K3 w - - 0 1"),
            ClipboardGame::NotChess
        );
        assert_eq!(classify("rnbqkbnr/pppp w"), ClipboardGame::NotChess);
    }

    #[test]
    fn passwords_tokens_and_prose_are_not_chess() {
        for text in [
            "s3cr3tP@ssw0rd!",
            "Bearer eyJhbGciOiJIUzI1NiJ9.e30.abc",
            "{secret}",
            "hello world, see you tomorrow",
            "[Event \"X\"]\nhello world",
            "; a line comment only",
        ] {
            assert_eq!(classify(text), ClipboardGame::NotChess, "{text}");
        }
    }

    #[test]
    fn an_illegal_first_move_is_not_chess() {
        assert_eq!(classify("1. e5 e4"), ClipboardGame::NotChess);
        assert_eq!(classify("1. Nf9"), ClipboardGame::NotChess);
    }

    #[test]
    fn a_single_game_is_accepted_with_its_tokens() {
        let game = classify("[White \"A\"]\n[Black \"B\"]\n\n1. e4 e5 {good} 2. Nf3 1-0\n");
        let ClipboardGame::Pgn { tokens, game_count } = game else {
            panic!("expected a game");
        };
        assert_eq!(game_count, 1);
        assert!(tokens.contains(&Token::San("Nf3".into())));
        assert!(tokens.contains(&Token::Comment("good".into())));
    }

    #[test]
    fn a_game_from_a_legal_fen_tag_checks_its_first_move_there() {
        let text = format!("[FEN \"{KINGS_ONLY}\"]\n[SetUp \"1\"]\n\n1. Kd2 *");
        assert_eq!(game_count(&classify(&text)), Some(1));
        let illegal = format!("[FEN \"{KINGS_ONLY}\"]\n\n1. e4 *");
        assert_eq!(classify(&illegal), ClipboardGame::NotChess);
    }

    #[test]
    fn a_legal_first_move_with_unread_text_after_it_is_not_chess() {
        assert_eq!(classify("1. e4 leftover-secret"), ClipboardGame::NotChess);
    }

    #[test]
    fn only_an_exact_fen_tag_sets_the_start_position() {
        // The renderer reads only `FEN`, so a `fen` tag leaves the standard start, where Kd2 is
        // not legal.
        let text = format!("[fen \"{KINGS_ONLY}\"]\n\n1. Kd2 *");
        assert_eq!(classify(&text), ClipboardGame::NotChess);
    }

    #[test]
    fn a_moveless_game_needs_a_legal_fen_tag() {
        let with_fen = format!("[FEN \"{KINGS_ONLY}\"]\n\n*");
        assert_eq!(game_count(&classify(&with_fen)), Some(1));
        assert_eq!(classify("[Event \"Secret\"]\n\n*"), ClipboardGame::NotChess);
        assert_eq!(
            classify("[FEN \"8/8/8/8/8/8/8/8 w - - 0 1\"]\n\n*"),
            ClipboardGame::NotChess
        );
        assert_eq!(
            classify("[FEN \"invalid-fen\"]\n\n1. e4 *"),
            ClipboardGame::NotChess
        );
    }

    #[test]
    fn several_games_report_their_count_and_the_first_games_tokens() {
        let text = "[White \"A\"]\n\n1. e4 e5 1-0\n\n[White \"C\"]\n\n1. d4 d5 0-1\n\n[White \"E\"]\n\n1. c4 *\n";
        let ClipboardGame::Pgn { tokens, game_count } = classify(text) else {
            panic!("expected a game");
        };
        assert_eq!(game_count, 3);
        assert!(tokens.contains(&Token::San("e4".into())));
        assert!(!tokens.contains(&Token::San("d4".into())));
    }

    #[test]
    fn the_command_reads_through_the_gateway_and_maps_backend_failure() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("test runtime");
        let pasted = runtime.block_on(read_clipboard_game_with(|| Ok("1. e4 *".to_string())));
        assert_eq!(game_count(&pasted), Some(1));
        let unavailable = runtime.block_on(read_clipboard_game_with(|| {
            Err(ClipboardReadError::Unavailable)
        }));
        assert_eq!(unavailable, ClipboardGame::Unavailable);
        // A read that cannot finish on the gateway (here: it panics) is an unreadable clipboard.
        let failed = runtime.block_on(read_clipboard_game_with(|| -> Result<String, _> {
            panic!("clipboard backend crashed")
        }));
        assert_eq!(failed, ClipboardGame::Unavailable);
    }
}
