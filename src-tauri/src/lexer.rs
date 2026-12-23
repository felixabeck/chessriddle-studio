use pgn_reader::{BufferedReader, Nag, RawHeader, SanPlus, Skip, UnvisitedKind, Visitor};
use serde::Serialize;
use specta::Type;
use tokio_util::sync::CancellationToken;

use crate::{cancellable_read::CancellableRead, error::Error, AppState};

struct Lexer {
    tokens: Vec<Token>,
    cancellation: Option<CancellationToken>,
    cancelled: bool,
}

impl Lexer {
    fn check_cancellation(&mut self) -> bool {
        if self.cancelled {
            return true;
        }
        if let Some(cancellation) = &self.cancellation {
            if cancellation.is_cancelled() {
                self.cancelled = true;
                return true;
            }
        }
        false
    }
}

#[derive(Serialize, Clone, Type, Debug, PartialEq)]
#[serde(tag = "type", content = "value")]
pub enum Token {
    ParenOpen,
    ParenClose,
    Comment(String),
    Unparsed(String),
    San(String),
    Header { tag: String, value: String },
    Nag(String),
    Outcome(String),
}

#[derive(Serialize, Clone, Type, Debug, PartialEq)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum LexedPgnGame {
    Ok { tokens: Vec<Token> },
    Failed { message: String },
}

#[derive(Serialize, Clone, Type, Debug, PartialEq)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum LexPgnGamesOutcome {
    Games { games: Vec<LexedPgnGame> },
    TooManyGames { count: u32 },
}

#[cfg(test)]
pub(crate) struct LexerTestHook {
    pub entered: std::sync::mpsc::SyncSender<()>,
    pub release: std::sync::mpsc::Receiver<()>,
}

#[cfg(test)]
std::thread_local! {
    static TEST_LEXER_HOOK: std::cell::RefCell<Option<LexerTestHook>> = const {
        std::cell::RefCell::new(None)
    };
}

#[cfg(test)]
pub(crate) fn set_test_lexer_hook(hook: Option<LexerTestHook>) {
    TEST_LEXER_HOOK.with(|current| *current.borrow_mut() = hook);
}

#[cfg(test)]
fn trigger_test_lexer_hook() {
    let hook = TEST_LEXER_HOOK.with(|current| current.borrow_mut().take());
    if let Some(hook) = hook {
        let _ = hook.entered.send(());
        let _ = hook.release.recv_timeout(std::time::Duration::from_secs(5));
    }
}

impl Visitor for Lexer {
    type Result = Result<Vec<Token>, Error>;

    fn san(&mut self, san: SanPlus) {
        #[cfg(test)]
        trigger_test_lexer_hook();
        if self.check_cancellation() {
            return;
        }
        self.tokens.push(Token::San(san.to_string()));
    }

    fn header(&mut self, key: &[u8], value: RawHeader<'_>) {
        if self.check_cancellation() {
            return;
        }
        self.tokens.push(Token::Header {
            tag: String::from_utf8_lossy(key).to_string(),
            value: String::from_utf8_lossy(value.as_bytes()).to_string(),
        });
    }

    fn nag(&mut self, nag: Nag) {
        if self.check_cancellation() {
            return;
        }
        self.tokens.push(Token::Nag(nag.to_string()));
    }

    fn begin_variation(&mut self) -> Skip {
        if self.check_cancellation() {
            return Skip(true);
        }
        self.tokens.push(Token::ParenOpen);
        Skip(false)
    }

    fn end_variation(&mut self) {
        if self.check_cancellation() {
            return;
        }
        self.tokens.push(Token::ParenClose);
    }

    fn comment(&mut self, comment: pgn_reader::RawComment<'_>) {
        if self.check_cancellation() {
            return;
        }
        self.tokens.push(Token::Comment(
            String::from_utf8_lossy(comment.as_bytes()).to_string(),
        ));
    }

    fn end_headers(&mut self) -> Skip {
        if self.check_cancellation() {
            Skip(true)
        } else {
            Skip(false)
        }
    }

    fn unvisited(&mut self, kind: UnvisitedKind, text: &[u8]) {
        if self.check_cancellation() {
            return;
        }
        let value = String::from_utf8_lossy(text).into_owned();
        self.tokens.push(match kind {
            UnvisitedKind::LineComment if !text.contains(&b'}') => Token::Comment(value),
            _ => Token::Unparsed(value),
        });
    }

    fn end_game(&mut self) -> Self::Result {
        if self.check_cancellation() {
            return Err(Error::Cancellation);
        }
        Ok(self.tokens.clone())
    }

    fn outcome(&mut self, outcome: Option<shakmaty::Outcome>) {
        if self.check_cancellation() {
            return;
        }
        self.tokens.push(Token::Outcome(
            outcome.map(|o| o.to_string()).unwrap_or("*".to_string()),
        ));
    }
}

pub fn lex_pgn_cancellable(
    pgn: &str,
    cancellation: Option<&CancellationToken>,
) -> Result<Vec<Token>, Error> {
    if let Some(token) = cancellation {
        if token.is_cancelled() {
            return Err(Error::Cancellation);
        }
    }
    let never_cancelled = CancellationToken::new();
    let reader = CancellableRead::new(pgn.as_bytes(), cancellation.unwrap_or(&never_cancelled));
    let mut buffered = BufferedReader::new(reader);
    let mut lexer = Lexer {
        tokens: Vec::new(),
        cancellation: cancellation.cloned(),
        cancelled: false,
    };
    let outcome = crate::pgn::read_one_range_game(&mut buffered, &mut lexer);
    if !matches!(outcome, Ok(crate::pgn::RangeGame::One(_)))
        && (cancellation.is_some_and(|c| c.is_cancelled()) || lexer.cancelled)
    {
        return Err(Error::Cancellation);
    }
    match outcome {
        Ok(crate::pgn::RangeGame::One(result)) => result,
        Ok(crate::pgn::RangeGame::Empty) => Ok(Vec::new()),
        Ok(crate::pgn::RangeGame::Remainder) => {
            Err(Error::InvalidInput(crate::pgn::MORE_THAN_ONE_GAME.into()))
        }
        Err(e) => {
            log::warn!("PGN parse error: {e}");
            Err(Error::InvalidInput(crate::pgn::PGN_NOT_PARSEABLE.into()))
        }
    }
}

#[cfg(test)]
pub fn lex_pgn_sync(pgn: &str) -> Result<Vec<Token>, String> {
    lex_pgn_cancellable(pgn, None).map_err(|e| e.to_string())
}

pub fn validate_pgn_len(pgn: &str) -> Result<(), Error> {
    if pgn.len() > 10 * 1024 * 1024 {
        return Err(Error::InvalidInput("PGN string too large".into()));
    }
    Ok(())
}

pub fn lex_pgn_games_cancellable(
    pgn: &str,
    max_games: u32,
    cancellation: Option<&CancellationToken>,
) -> Result<LexPgnGamesOutcome, Error> {
    if cancellation.is_some_and(|token| token.is_cancelled()) {
        return Err(Error::Cancellation);
    }
    let never_cancelled = CancellationToken::new();
    let cancel = cancellation.unwrap_or(&never_cancelled);
    let ranges = crate::pgn::scan_game_ranges(std::io::Cursor::new(pgn.as_bytes()), cancel)
        .map_err(|error| match error {
            Error::Io(ref source) if source.kind() == std::io::ErrorKind::InvalidData => {
                Error::InvalidInput(crate::pgn::PGN_NOT_PARSEABLE.into())
            }
            other => other,
        })?;
    if cancel.is_cancelled() {
        return Err(Error::Cancellation);
    }
    if ranges.len() as u64 > u64::from(max_games) {
        return Ok(LexPgnGamesOutcome::TooManyGames {
            count: u32::try_from(ranges.len()).unwrap_or(u32::MAX),
        });
    }
    let mut games = Vec::with_capacity(ranges.len());
    for range in ranges {
        if cancel.is_cancelled() {
            return Err(Error::Cancellation);
        }
        let slice = usize::try_from(range.start)
            .ok()
            .zip(usize::try_from(range.end).ok())
            .and_then(|(start, end)| pgn.get(start..end));
        let Some(game_pgn) = slice else {
            games.push(LexedPgnGame::Failed {
                message: crate::pgn::PGN_NOT_PARSEABLE.into(),
            });
            continue;
        };
        match lex_pgn_cancellable(game_pgn, cancellation) {
            Ok(tokens) => games.push(LexedPgnGame::Ok { tokens }),
            Err(Error::Cancellation) => return Err(Error::Cancellation),
            Err(error) => games.push(LexedPgnGame::Failed {
                message: error.to_string(),
            }),
        }
    }
    Ok(LexPgnGamesOutcome::Games { games })
}

#[tauri::command]
#[specta::specta]
pub async fn lex_pgn(
    pgn: String,
    ticket: Option<String>,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<Token>, Error> {
    validate_pgn_len(&pgn)?;

    let operation = crate::native_read_operation(ticket, &window, &state, "lex_pgn")?;
    let cancellation = operation.token();
    crate::infra::operations::run_native_operation(operation, "lex_pgn", async move {
        crate::infra::blocking::BLOCKING_GATEWAY
            .spawn_cancellable(cancellation, move |token| {
                lex_pgn_cancellable(&pgn, Some(token))
            })
            .await
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn lex_pgn_games(
    pgn: String,
    max_games: u32,
    ticket: Option<String>,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<LexPgnGamesOutcome, Error> {
    validate_pgn_len(&pgn)?;

    let operation = crate::native_read_operation(ticket, &window, &state, "lex_pgn_games")?;
    let cancellation = operation.token();
    crate::infra::operations::run_native_operation(operation, "lex_pgn_games", async move {
        crate::infra::blocking::BLOCKING_GATEWAY
            .spawn_cancellable(cancellation, move |token| {
                lex_pgn_games_cancellable(&pgn, max_games, Some(token))
            })
            .await
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn malformed_san_is_reported_in_order_also_inside_variations() {
        for (pgn, variation) in [
            ("1. e4 e5 2. Nf9 Nc6 *", false),
            ("1. e4 (1. e4 e5 2. Nf9 Nc6) *", true),
        ] {
            let mut expected = vec![Token::San("e4".into())];
            if variation {
                expected.extend([Token::ParenOpen, Token::San("e4".into())]);
            }
            expected.extend([
                Token::San("e5".into()),
                Token::Unparsed("Nf9".into()),
                Token::San("Nc6".into()),
            ]);
            if variation {
                expected.push(Token::ParenClose);
            }
            expected.push(Token::Outcome("*".into()));
            assert_eq!(lex_pgn_sync(pgn).unwrap(), expected, "{pgn}");
        }
    }

    #[test]
    fn discarded_movetext_runs_keep_their_text() {
        for text in ["$x", "$256", "$", "+", "#", "12oops", "0oops", "2oops"] {
            let pgn = format!("1. e4 {text} e5 *");
            assert_eq!(
                lex_pgn_sync(&pgn).unwrap(),
                vec![
                    Token::San("e4".into()),
                    Token::Unparsed(text.into()),
                    Token::San("e5".into()),
                    Token::Outcome("*".into()),
                ],
                "{pgn}"
            );
        }
    }

    #[test]
    fn percent_escape_line_inside_movetext_is_reported() {
        for newline in ["\n", "\r\n"] {
            let pgn = format!("1. e4{newline}  %unparsed text{newline}e5 *");
            assert_eq!(
                lex_pgn_sync(&pgn).unwrap(),
                vec![
                    Token::San("e4".into()),
                    Token::Unparsed("%unparsed text".into()),
                    Token::San("e5".into()),
                    Token::Outcome("*".into()),
                ]
            );
        }
    }

    #[test]
    fn semicolon_comments_are_kept_unless_brace_serialization_would_lose_text() {
        for newline in ["", "\n", "\r\n"] {
            assert_eq!(
                lex_pgn_sync(&format!("1. e4 e5 1-0 ;White won on time{newline}")).unwrap(),
                vec![
                    Token::San("e4".into()),
                    Token::San("e5".into()),
                    Token::Outcome("1-0".into()),
                    Token::Comment("White won on time".into()),
                ]
            );
            assert_eq!(
                lex_pgn_sync(&format!("1. e4 * ;use }} to close{newline}")).unwrap(),
                vec![
                    Token::San("e4".into()),
                    Token::Outcome("*".into()),
                    Token::Unparsed("use } to close".into()),
                ]
            );
        }
    }

    #[test]
    fn zero_castling_consumes_its_suffix_without_unparsed_tokens() {
        let fen = "5k2/8/8/8/8/8/8/4K2R w K - 0 1";
        for (notation, san) in [("0-0+", "O-O+"), ("0-0-0#", "O-O-O#")] {
            assert_eq!(
                lex_pgn_sync(&format!("[FEN \"{fen}\"] 1. {notation} *")).unwrap(),
                vec![
                    Token::Header {
                        tag: "FEN".into(),
                        value: fen.into(),
                    },
                    Token::San(san.into()),
                    Token::Outcome("*".into()),
                ]
            );
        }
    }

    #[test]
    fn both_null_move_spellings_lex_to_the_same_move() {
        for notation in ["--", "Z0"] {
            assert_eq!(
                lex_pgn_sync(&format!("1. e4 (1. {notation} d5) *")).unwrap(),
                vec![
                    Token::San("e4".into()),
                    Token::ParenOpen,
                    Token::San("--".into()),
                    Token::San("d5".into()),
                    Token::ParenClose,
                    Token::Outcome("*".into()),
                ],
                "{notation}"
            );
        }
        assert_eq!(
            lex_pgn_sync("1. Z0x *").unwrap(),
            vec![Token::Unparsed("Z0x".into()), Token::Outcome("*".into()),]
        );
    }

    #[test]
    fn ordinary_game_layout_does_not_change_the_token_stream() {
        assert_eq!(
            lex_pgn_sync("[Event \"Layout\"]\r\n\r\n1. Pe4 1... Pe5\r\n2. Nf3 Nc6 *").unwrap(),
            vec![
                Token::Header {
                    tag: "Event".into(),
                    value: "Layout".into(),
                },
                Token::San("e4".into()),
                Token::San("e5".into()),
                Token::San("Nf3".into()),
                Token::San("Nc6".into()),
                Token::Outcome("*".into()),
            ]
        );
    }

    #[test]
    fn unvisited_callback_decodes_lossy_utf8_and_pushes_nothing_after_cancellation() {
        let cancellation = CancellationToken::new();
        let mut lexer = Lexer {
            tokens: Vec::new(),
            cancellation: Some(cancellation.clone()),
            cancelled: false,
        };
        for kind in [UnvisitedKind::LineComment, UnvisitedKind::Discarded] {
            lexer.unvisited(kind, b"text\xff");
        }
        assert_eq!(
            lexer.tokens,
            vec![
                Token::Comment("text\u{fffd}".into()),
                Token::Unparsed("text\u{fffd}".into())
            ]
        );
        lexer.tokens.clear();
        cancellation.cancel();
        lexer.unvisited(UnvisitedKind::LineComment, b"comment");
        lexer.unvisited(UnvisitedKind::LineComment, b"use } to close");
        lexer.unvisited(UnvisitedKind::Discarded, b"Nf9");
        assert!(lexer.tokens.is_empty());
        assert!(matches!(lexer.end_game(), Err(Error::Cancellation)));
    }

    #[test]
    fn long_token_lex_returns_full_comment() {
        let comment = "c".repeat(26_158);
        let tokens = lex_pgn_sync(&format!("1. e4 {{{comment}}} e5 *")).unwrap();
        assert_eq!(tokens[1], Token::Comment(comment));
        assert_eq!(tokens.len(), 4);
    }

    #[test]
    fn long_token_tag_value_parses() {
        let value = "v".repeat(20 * 1024);
        let tokens = lex_pgn_sync(&format!("[Event \"{value}\"]\n\n1. e4 *")).unwrap();
        assert_eq!(
            tokens[0],
            Token::Header {
                tag: "Event".into(),
                value
            }
        );
        assert_eq!(tokens.len(), 3);
    }

    #[test]
    fn long_token_tag_name_parses() {
        let tag = "T".repeat(20 * 1024);
        let tokens = lex_pgn_sync(&format!("[{tag} \"value\"]\n\n1. e4 *")).unwrap();
        assert_eq!(
            tokens[0],
            Token::Header {
                tag,
                value: "value".into()
            }
        );
        assert_eq!(tokens.len(), 3);
    }

    #[test]
    fn long_token_tag_escape_across_read_boundary_parses() {
        struct ShortReads<'a>(&'a [u8]);
        impl std::io::Read for ShortReads<'_> {
            fn read(&mut self, output: &mut [u8]) -> std::io::Result<usize> {
                let size = output.len().min(self.0.len()).min(127);
                output[..size].copy_from_slice(&self.0[..size]);
                self.0 = &self.0[size..];
                Ok(size)
            }
        }
        let value = "a\\\"".repeat(10 * 1024);
        let pgn = format!("[Event \"{value}\"]\n\n1. e4 *");
        let mut lexer = Lexer {
            tokens: Vec::new(),
            cancellation: None,
            cancelled: false,
        };
        let tokens = BufferedReader::new(ShortReads(pgn.as_bytes()))
            .read_game(&mut lexer)
            .unwrap()
            .unwrap()
            .unwrap();
        assert_eq!(
            tokens[0],
            Token::Header {
                tag: "Event".into(),
                value
            }
        );
        assert_eq!(tokens.len(), 3);
    }

    #[test]
    fn test_lex_pgn_sync_representative() {
        let pgn = "[Event \"Test\"]\n\n1. e4 {Best by test} (1. d4) 1... e5 $1 1-0";
        let tokens = lex_pgn_sync(pgn).unwrap();
        assert_eq!(
            tokens,
            vec![
                Token::Header {
                    tag: "Event".to_string(),
                    value: "Test".to_string()
                },
                Token::San("e4".to_string()),
                Token::Comment("Best by test".to_string()),
                Token::ParenOpen,
                Token::San("d4".to_string()),
                Token::ParenClose,
                Token::San("e5".to_string()),
                Token::Nag("$1".to_string()),
                Token::Outcome("1-0".to_string()),
            ]
        );
    }

    #[test]
    fn test_lex_pgn_sync_lossless_nags() {
        let pgn = "1. e4 $8 $8 c6 $11 2. d4! $2 d5 $14 $1 3. Nc3 $220 dxe4?! $146 4. Nxe4 $0 Bf5 $255 5. a3!? *";
        let tokens = lex_pgn_sync(pgn).unwrap();
        assert_eq!(
            tokens,
            vec![
                Token::San("e4".to_string()),
                Token::Nag("$8".to_string()),
                Token::Nag("$8".to_string()),
                Token::San("c6".to_string()),
                Token::Nag("$11".to_string()),
                Token::San("d4".to_string()),
                Token::Nag("$1".to_string()),
                Token::Nag("$2".to_string()),
                Token::San("d5".to_string()),
                Token::Nag("$14".to_string()),
                Token::Nag("$1".to_string()),
                Token::San("Nc3".to_string()),
                Token::Nag("$220".to_string()),
                Token::San("dxe4".to_string()),
                Token::Nag("$6".to_string()),
                Token::Nag("$146".to_string()),
                Token::San("Nxe4".to_string()),
                Token::Nag("$0".to_string()),
                Token::San("Bf5".to_string()),
                Token::Nag("$255".to_string()),
                Token::San("a3".to_string()),
                Token::Nag("$5".to_string()),
                Token::Outcome("*".to_string()),
            ]
        );
    }

    #[test]
    fn test_lex_pgn_sync_empty() {
        let tokens = lex_pgn_sync("").unwrap();
        assert_eq!(tokens, vec![]);
    }

    #[test]
    fn test_lex_pgn_sync_malformed() {
        // pgn-reader tolerates malformed movetext and parses it deterministically
        let tokens = lex_pgn_sync("1. e4e5").unwrap();
        assert_eq!(tokens, vec![Token::San("e4e5".to_string())]);
    }

    #[test]
    fn unclosed_comment_returns_a_fixed_parse_error() {
        let error = lex_pgn_sync("1. e4 { no close").unwrap_err();
        assert_eq!(
            error,
            format!("Invalid input: {}", crate::pgn::PGN_NOT_PARSEABLE)
        );
        assert!(!error.contains("Kind("));
        assert!(!error.contains("InvalidData"));
    }

    #[test]
    fn test_lex_pgn_limit() {
        let pgn = " ".repeat(10 * 1024 * 1024 + 1);
        let result = validate_pgn_len(&pgn);
        assert!(
            matches!(result, Err(Error::InvalidInput(ref msg)) if msg == "PGN string too large")
        );
    }

    #[test]
    fn test_lex_pgn_cancels_with_checkpoints() {
        let pgn = "[Event \"Test\"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 1-0";
        let token = CancellationToken::new();
        token.cancel();
        let result = lex_pgn_cancellable(pgn, Some(&token));
        assert!(matches!(result, Err(Error::Cancellation)));
    }

    struct LexerHookGuard;

    impl Drop for LexerHookGuard {
        fn drop(&mut self) {
            set_test_lexer_hook(None);
        }
    }

    fn install_test_lexer_hook(hook: LexerTestHook) -> LexerHookGuard {
        set_test_lexer_hook(Some(hook));
        LexerHookGuard
    }

    #[test]
    fn test_lex_pgn_cancels_while_running_mid_parse() {
        let pgn = "[Event \"Test\"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 1-0";
        let token = CancellationToken::new();
        let (entered_tx, entered_rx) = std::sync::mpsc::sync_channel(1);
        let (release_tx, release_rx) = std::sync::mpsc::sync_channel(1);

        let thread_token = token.clone();
        let pgn_str = pgn.to_string();
        let worker = std::thread::spawn(move || {
            // Install the ONE-SHOT thread-local hook INSIDE the actual worker thread
            let _hook_guard = install_test_lexer_hook(LexerTestHook {
                entered: entered_tx,
                release: release_rx,
            });
            lex_pgn_cancellable(&pgn_str, Some(&thread_token))
        });

        // 1. Await entered hook: bounded by recv_timeout
        entered_rx
            .recv_timeout(std::time::Duration::from_secs(5))
            .expect("worker must enter parser and reach SAN callback");

        // 2. Cancel the token while lexer is actively running
        token.cancel();

        // 3. Release the worker
        let _ = release_tx.send(());

        let result = worker.join().expect("worker thread must complete");
        assert!(matches!(result, Err(Error::Cancellation)));
    }

    #[test]
    fn test_lex_visitor_cancels_at_first_san_without_reader_error() {
        let pgn = "[Event \"Test\"]\n\n1. e4 e5 2. Nf3 Nc6 *";
        let token = CancellationToken::new();
        let (entered_tx, entered_rx) = std::sync::mpsc::sync_channel(1);
        let (release_tx, release_rx) = std::sync::mpsc::sync_channel(1);
        let thread_token = token.clone();
        let pgn_owned = pgn.to_string();
        let worker = std::thread::spawn(move || {
            let _hook_guard = install_test_lexer_hook(LexerTestHook {
                entered: entered_tx,
                release: release_rx,
            });
            let mut lexer = Lexer {
                tokens: Vec::new(),
                cancellation: Some(thread_token),
                cancelled: false,
            };
            // Plain reader: CancellableRead would return Interrupted after cancel, and
            // lex_pgn_cancellable would map that to Cancellation even if check_cancellation
            // were constantly false.
            let parsed = BufferedReader::new(pgn_owned.as_bytes()).read_game(&mut lexer);
            (parsed, lexer.tokens)
        });

        entered_rx
            .recv_timeout(std::time::Duration::from_secs(5))
            .expect("worker must reach the first SAN callback");
        token.cancel();
        let _ = release_tx.send(());

        let (parsed, tokens) = worker.join().expect("worker thread must complete");
        assert!(
            matches!(parsed, Ok(Some(Err(Error::Cancellation)))),
            "visitor end_game must return Cancellation without a reader error, got {parsed:?}"
        );
        assert_eq!(
            tokens,
            vec![Token::Header {
                tag: "Event".to_string(),
                value: "Test".to_string(),
            }]
        );
    }

    #[test]
    fn lex_pgn_games_splits_two_games_into_two_token_lists() {
        let pgn = "\u{feff}[Event \"One\"]\r\n\r\n1. e4 e5 *\r\n\r\n[Event \"Two\"]\r\n\r\n1. d4 d5 1-0\r\n";
        let outcome = lex_pgn_games_cancellable(pgn, 2, None).unwrap();
        assert_eq!(
            outcome,
            LexPgnGamesOutcome::Games {
                games: vec![
                    LexedPgnGame::Ok {
                        tokens: vec![
                            Token::Header {
                                tag: "Event".into(),
                                value: "One".into(),
                            },
                            Token::San("e4".into()),
                            Token::San("e5".into()),
                            Token::Outcome("*".into()),
                        ],
                    },
                    LexedPgnGame::Ok {
                        tokens: vec![
                            Token::Header {
                                tag: "Event".into(),
                                value: "Two".into(),
                            },
                            Token::San("d4".into()),
                            Token::San("d5".into()),
                            Token::Outcome("1-0".into()),
                        ],
                    },
                ],
            }
        );
    }

    #[test]
    fn lex_pgn_games_keeps_line_start_bracket_inside_comment_in_one_game() {
        let pgn = "[Event \"Commented\"]\n\n1. e4 { line one\n[FakeTag \"still inside comment\"]\n} 1... e5 *\n";
        let LexPgnGamesOutcome::Games { games } = lex_pgn_games_cancellable(pgn, 10, None).unwrap()
        else {
            panic!("expected Games outcome");
        };
        assert_eq!(games.len(), 1);
        assert_eq!(
            games[0],
            LexedPgnGame::Ok {
                tokens: vec![
                    Token::Header {
                        tag: "Event".into(),
                        value: "Commented".into(),
                    },
                    Token::San("e4".into()),
                    Token::Comment(" line one\n[FakeTag \"still inside comment\"]\n".into()),
                    Token::San("e5".into()),
                    Token::Outcome("*".into()),
                ],
            }
        );
    }

    #[test]
    fn lex_pgn_games_reports_one_malformed_range_while_others_lex() {
        let pgn = "[Event \"First\"]\n\n1. e4 e5 *\n\n[Event \"Broken\"]\n\n1. c4 *\n\n1. Nf3 *\n\n[Event \"Third\"]\n\n1. d4 d5 *\n";
        let LexPgnGamesOutcome::Games { games } = lex_pgn_games_cancellable(pgn, 10, None).unwrap()
        else {
            panic!("expected Games outcome");
        };
        assert_eq!(games.len(), 3);
        assert!(
            matches!(games[0], LexedPgnGame::Ok { ref tokens } if tokens.contains(&Token::San("e4".into())))
        );
        assert!(
            matches!(
                games[1],
                LexedPgnGame::Failed { ref message } if message.contains(crate::pgn::MORE_THAN_ONE_GAME)
            ),
            "expected middle range to fail, got {games:?}"
        );
        assert!(
            matches!(games[2], LexedPgnGame::Ok { ref tokens } if tokens.contains(&Token::San("d4".into())))
        );
    }

    #[test]
    fn lex_pgn_games_refuses_above_max_games_before_lexing() {
        let pgn =
            "[Event \"1\"]\n\n1. e4 *\n\n[Event \"2\"]\n\n1. d4 *\n\n[Event \"3\"]\n\n1. c4 *\n";
        let (entered_tx, entered_rx) = std::sync::mpsc::sync_channel(1);
        let (_release_tx, release_rx) = std::sync::mpsc::sync_channel(1);
        let _hook_guard = install_test_lexer_hook(LexerTestHook {
            entered: entered_tx,
            release: release_rx,
        });

        let result = lex_pgn_games_cancellable(pgn, 2, None);
        assert_eq!(
            result.unwrap(),
            LexPgnGamesOutcome::TooManyGames { count: 3 }
        );
        assert!(
            entered_rx.try_recv().is_err(),
            "lexer must not be invoked when range count exceeds max_games"
        );
    }

    #[test]
    fn lex_pgn_games_empty_text_yields_zero_games() {
        assert_eq!(
            lex_pgn_games_cancellable("", 10, None).unwrap(),
            LexPgnGamesOutcome::Games { games: vec![] }
        );
        assert_eq!(
            lex_pgn_games_cancellable("   \r\n\t  \n", 10, None).unwrap(),
            LexPgnGamesOutcome::Games { games: vec![] }
        );
    }

    #[test]
    fn lex_pgn_games_unclosed_comment_at_eof_returns_invalid_input() {
        let pgn = "[Event \"Unclosed\"]\n\n1. e4 { no close\n";
        let result = lex_pgn_games_cancellable(pgn, 10, None);
        assert!(
            matches!(
                result,
                Err(Error::InvalidInput(ref message)) if message == crate::pgn::PGN_NOT_PARSEABLE
            ),
            "expected InvalidInput for unclosed comment at EOF, got {result:?}"
        );
    }

    fn lex_games_cancelled_mid_lex(pgn: &str) -> Result<LexPgnGamesOutcome, Error> {
        let token = CancellationToken::new();
        let (entered_tx, entered_rx) = std::sync::mpsc::sync_channel(1);
        let (release_tx, release_rx) = std::sync::mpsc::sync_channel(1);
        let thread_token = token.clone();
        let pgn_owned = pgn.to_string();
        let worker = std::thread::spawn(move || {
            let _hook_guard = install_test_lexer_hook(LexerTestHook {
                entered: entered_tx,
                release: release_rx,
            });
            lex_pgn_games_cancellable(&pgn_owned, 10, Some(&thread_token))
        });

        entered_rx
            .recv_timeout(std::time::Duration::from_secs(5))
            .expect("worker must enter lexer");
        token.cancel();
        let _ = release_tx.send(());

        worker.join().expect("worker thread must complete")
    }

    #[test]
    fn lex_pgn_games_cancels_before_and_during_lexing() {
        let pgn = "[Event \"1\"]\n\n1. e4 e5 *\n\n[Event \"2\"]\n\n1. d4 d5 *\n";
        let pre_cancelled = CancellationToken::new();
        pre_cancelled.cancel();
        assert!(matches!(
            lex_pgn_games_cancellable(pgn, 10, Some(&pre_cancelled)),
            Err(Error::Cancellation)
        ));

        let result = lex_games_cancelled_mid_lex(pgn);
        assert!(matches!(result, Err(Error::Cancellation)));
    }

    #[test]
    fn lex_pgn_games_cancels_mid_lex_on_single_game() {
        let pgn = "[Event \"Only\"]\n\n1. e4 e5 2. Nf3 Nc6 *";
        let result = lex_games_cancelled_mid_lex(pgn);
        assert!(
            matches!(result, Err(Error::Cancellation)),
            "single-game mid-lex cancellation must return Err(Cancellation), got {result:?}"
        );
    }
}
