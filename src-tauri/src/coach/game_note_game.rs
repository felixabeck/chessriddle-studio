//! A game as a game note knows it, computed natively (Coach write access, area 1, D).
//!
//! The renderer identifies a game note by the analysis key of the game's tree: SHA-256 of the
//! root FEN and the main line's UCI moves (`reportRootFingerprint` in `src/utils/chess.ts`). When
//! the Coach writes a note for a game it found, the native side derives the same key from the
//! game itself. The parse mirrors the renderer's `parsePgnTokens` on the tokens of the same lexer:
//! the root FEN is the start FEN trimmed with an impossible en-passant square dropped
//! (`normalizeFen`), the main line skips variations, comments and NAGs, and nothing after
//! the first unplayable move or the game's outcome counts. Takeaways are resolved on that main line
//! exactly as the renderer's `resolveProposal` and `buildGameNoteSnapshotFromTree` do.
//! `src/utils/coach/gameNoteKeyCases.json` pins both sides to the same answers.

use sha2::{Digest, Sha256};
use shakmaty::{
    fen::Fen,
    san::{San, SanPlus},
    uci::UciMove,
    CastlingMode, Chess, Color, EnPassantMode, Position,
};

use super::notebook::{
    GameNoteHeader, MAX_GAME_MAINLINE_MOVES, MAX_GAME_META_CHARS, MAX_MOVE_LABEL_CHARS,
    MAX_TAKEAWAY_MOVES_BEFORE,
};
use super::review_cache::ReviewTimeClass;
use crate::{
    db::{
        database_fen_to_chess, time_class::classify_time_control, BoardOrientation, NormalizedGame,
        Outcome,
    },
    lexer::Token,
};

/// The standard start position, as the renderer's `INITIAL_FEN` spells it.
pub(crate) const INITIAL_FEN: &str = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

/// Why a game cannot be a note's game.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum NoteGameError {
    /// The start position is not a legal position.
    InvalidStart,
    /// The game's moves do not lex.
    Unreadable,
    /// A variation before the game's first move: the renderer would take it as the main line;
    /// refused rather than guessed.
    VariationBeforeFirstMove,
    /// The game has no move (a note needs one, G2).
    NoMoves,
}

/// A main-line move a takeaway names, as a game note stores it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct NoteMove {
    pub(crate) moves_before: u32,
    pub(crate) position_fen: String,
    pub(crate) move_san: String,
    pub(crate) move_label: String,
}

/// A game's identity and main line for a game note.
#[derive(Clone, Debug)]
pub(crate) struct NoteGame {
    root_fen: String,
    uci: Vec<String>,
    san: Vec<String>,
    /// The FEN before each main-line move, as a takeaway stores it (legal en-passant only).
    before_fens: Vec<String>,
    /// The half-move count of the root position (`rootHalfMoves`' convention).
    root_half_moves: u64,
}

impl NoteGame {
    /// The game a stored database game is: `fen` is the game's start FEN (empty for the standard
    /// start) and `moves` its movetext, as `NormalizedGame` carries them.
    pub(crate) fn from_stored(fen: &str, moves: &str) -> Result<Self, NoteGameError> {
        let tokens = crate::lexer::lex_pgn_cancellable(moves, None)
            .map_err(|_| NoteGameError::Unreadable)?;
        Self::from_tokens(fen, &tokens)
    }

    /// The game of the lexer's `tokens` from `fen` (empty: the tokens' FEN header, else the
    /// standard start), as the renderer's `parsePgnTokens` reads them.
    fn from_tokens(fen: &str, tokens: &[Token]) -> Result<Self, NoteGameError> {
        let header_fen = tokens.iter().find_map(|token| match token {
            Token::Header { tag, value } if tag.eq_ignore_ascii_case("fen") => Some(value.as_str()),
            _ => None,
        });
        let start = if fen.trim().is_empty() {
            header_fen.unwrap_or("")
        } else {
            fen
        };
        let (root_fen, mut position) = root_position(start)?;
        let mut game = Self::empty(root_fen, &position);
        let mut depth = 0usize;
        let mut ended = false;
        for token in tokens {
            match token {
                Token::ParenOpen => {
                    if depth == 0 && game.uci.is_empty() && !ended {
                        return Err(NoteGameError::VariationBeforeFirstMove);
                    }
                    depth += 1;
                }
                Token::ParenClose => depth = depth.saturating_sub(1),
                Token::Outcome(_) if depth == 0 => ended = true,
                Token::San(text) if depth == 0 && !ended => {
                    match parse_san_or_uci(&position, text) {
                        Some(played) => game.push(&mut position, &played),
                        None => ended = true,
                    }
                }
                _ => {}
            }
        }
        if game.uci.is_empty() {
            return Err(NoteGameError::NoMoves);
        }
        Ok(game)
    }

    /// The game of a board: its root FEN and its main line in UCI, as the renderer sends them.
    /// The main line ends at its first illegal move, like the renderer's `replayUciMoves`.
    pub(crate) fn from_line(root_fen: &str, uci: &[String]) -> Result<Self, NoteGameError> {
        let (root_fen, mut position) = root_position(root_fen)?;
        let mut game = Self::empty(root_fen, &position);
        for text in uci {
            let Some(played) = UciMove::from_ascii(text.as_bytes())
                .ok()
                .and_then(|parsed| parsed.to_move(&position).ok())
            else {
                break;
            };
            game.push(&mut position, &played);
        }
        if game.uci.is_empty() {
            return Err(NoteGameError::NoMoves);
        }
        Ok(game)
    }

    fn empty(root_fen: String, root: &Chess) -> Self {
        Self {
            root_fen,
            uci: Vec::new(),
            san: Vec::new(),
            before_fens: Vec::new(),
            root_half_moves: half_moves_of(root),
        }
    }

    /// Plays `played`, noting the position before it, its UCI and SAN. The UCI is in the form the
    /// renderer's `uciNormalize` hashes: chessops' `normalizeMove` writes castling as the king
    /// taking its rook in every game, which is shakmaty's Chess960 spelling (unlike the engine's
    /// `CastlingMode::detect`).
    fn push(&mut self, position: &mut Chess, played: &shakmaty::Move) {
        self.before_fens
            .push(Fen::from_position(position.clone(), EnPassantMode::Legal).to_string());
        self.uci
            .push(UciMove::from_move(played, CastlingMode::Chess960).to_string());
        self.san
            .push(SanPlus::from_move_and_play_unchecked(position, played).to_string());
    }

    /// The root FEN as the renderer's tree holds it.
    pub(crate) fn root_fen(&self) -> &str {
        &self.root_fen
    }

    /// The main line in UCI, Chess960 spelling, as `GameLine` replays it.
    pub(crate) fn uci(&self) -> &[String] {
        &self.uci
    }

    /// The analysis key: SHA-256 (lowercase hex) of `root FEN \0 uci \0 uci …`.
    pub(crate) fn analysis_key(&self) -> String {
        line_key(&self.root_fen, &self.uci)
    }

    /// The main line's length in plies.
    pub(crate) fn plies(&self) -> u32 {
        u32::try_from(self.uci.len()).unwrap_or(u32::MAX)
    }

    /// The main line in SAN as a note stores it: empty above [`MAX_GAME_MAINLINE_MOVES`] plies.
    pub(crate) fn mainline_san(&self) -> Vec<String> {
        if self.san.len() > MAX_GAME_MAINLINE_MOVES {
            Vec::new()
        } else {
            self.san.clone()
        }
    }

    /// The main-line move a takeaway names by move number and side (`proposalMoveIndex`), or
    /// `None` when the main line has no move there (the takeaway is then about the whole game).
    pub(crate) fn resolve_move(&self, move_number: u64, side: Color) -> Option<NoteMove> {
        let half_moves = move_number
            .checked_sub(1)?
            .checked_mul(2)?
            .checked_add(if side == Color::White { 1 } else { 2 })?;
        let index = half_moves
            .checked_sub(self.root_half_moves)?
            .checked_sub(1)?;
        if index > u64::from(MAX_TAKEAWAY_MOVES_BEFORE) {
            return None;
        }
        let index = usize::try_from(index).ok()?;
        let san = self.san.get(index)?;
        // The label is cut like the renderer's `moveOptionFromNode` cuts it.
        let label = format!("{} {san}", move_number_label(half_moves));
        let move_label = label
            .chars()
            .take(MAX_MOVE_LABEL_CHARS)
            .collect::<String>()
            .trim()
            .to_owned();
        Some(NoteMove {
            moves_before: u32::try_from(index).ok()?,
            position_fen: self.before_fens[index].clone(),
            move_san: san.clone(),
            move_label,
        })
    }
}

fn line_key(root_fen: &str, uci: &[String]) -> String {
    let fingerprint = format!("{root_fen}\0{}", uci.join("\0"));
    format!("{:x}", Sha256::digest(fingerprint.as_bytes()))
}

/// The analysis key of a stored game's main line, `uci` in the Chess960 spelling. Unlike a
/// [`NoteGame`], a game without moves has one: the renderer computes it for its board too.
pub(crate) fn stored_line_key(start_fen: &str, uci: &[String]) -> Result<String, NoteGameError> {
    let (root_fen, _) = root_position(start_fen)?;
    Ok(line_key(&root_fen, uci))
}

/// The root FEN text as the renderer's `normalizeFen` spells it (trimmed, an impossible
/// en-passant square dropped, the standard start for none) and its position.
fn root_position(start: &str) -> Result<(String, Chess), NoteGameError> {
    let trimmed = start.trim();
    let text = if trimmed.is_empty() {
        INITIAL_FEN
    } else {
        trimmed
    };
    let fen = Fen::from_ascii(text.as_bytes()).map_err(|_| NoteGameError::InvalidStart)?;
    database_fen_to_chess(fen, text.to_owned())
        .map_err(|_| NoteGameError::InvalidStart)
        .map(|(position, text)| (text, position))
}

/// A move token as the renderer's `parseSanOrUci` reads it: SAN first, then legal UCI.
fn parse_san_or_uci(position: &Chess, text: &str) -> Option<shakmaty::Move> {
    San::from_ascii(text.as_bytes())
        .ok()
        .and_then(|san| san.to_move(position).ok())
        .or_else(|| {
            UciMove::from_ascii(text.as_bytes())
                .ok()
                .and_then(|uci| uci.to_move(position).ok())
        })
}

/// The absolute half-move count of a position (`rootHalfMoves`' convention).
fn half_moves_of(position: &Chess) -> u64 {
    (u64::from(position.fullmoves().get()) - 1) * 2 + u64::from(position.turn() == Color::Black)
}

/// The renderer's `formatMoveNumber`: "12." before White's move, "12..." before Black's.
fn move_number_label(half_moves: u64) -> String {
    let number = half_moves.div_ceil(2);
    if half_moves % 2 == 1 {
        format!("{number}.")
    } else {
        format!("{number}...")
    }
}

/// The renderer's `computeReviewDateKey`: `YYYYMMDD` with an unknown month or day as `00` (a day
/// is unknown whenever the month is), `None` when the date is not `YYYY.MM.DD`-shaped.
pub(crate) fn review_date_key(raw: &str) -> Option<String> {
    let mut parts = raw.trim().split('.');
    let (year, month, day) = (parts.next()?, parts.next()?, parts.next()?);
    if parts.next().is_some() {
        return None;
    }
    if year.len() != 4 || !year.bytes().all(|b| b.is_ascii_digit()) || year == "0000" {
        return None;
    }
    let field = |value: &str, max: u32| -> Option<u32> {
        if value == "?" || value == "??" {
            return Some(0);
        }
        if value.is_empty() || value.len() > 2 || !value.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        let number: u32 = value.parse().ok()?;
        (1..=max).contains(&number).then_some(number)
    };
    let month = field(month, 12)?;
    let day = field(day, 31)?;
    let day = if month == 0 { 0 } else { day };
    Some(format!("{year}{month:02}{day:02}"))
}

/// The renderer's `cutGameMetaField`: control characters become one space, the text is trimmed
/// and cut to `max_chars` characters (trimmed again after a cut).
pub(crate) fn cut_game_meta_field(raw: &str, max_chars: usize) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut last_was_space = false;
    for ch in raw.chars() {
        if ch.is_control() {
            if !last_was_space {
                out.push(' ');
                last_was_space = true;
            }
        } else {
            out.push(ch);
            last_was_space = false;
        }
    }
    let trimmed = out.trim();
    if trimmed.chars().count() <= max_chars {
        trimmed.to_owned()
    } else {
        trimmed
            .chars()
            .take(max_chars)
            .collect::<String>()
            .trim()
            .to_owned()
    }
}

/// Why a found game cannot get a note.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum NoteGameRefusal {
    /// The game is not a note's game ([`NoteGameError`]).
    Game(NoteGameError),
    /// The game's key differs from the key it was found or sent under: the game changed since it
    /// was reviewed, or the board's game is not the one the key names. Nothing is written.
    KeyMismatch,
}

/// A game's header fields as the renderer's tree headers carry them.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct NoteGameFields {
    pub(crate) white: String,
    pub(crate) black: String,
    pub(crate) date: Option<String>,
    pub(crate) result: String,
    pub(crate) event: String,
    /// The class of the game's time control, if it states one.
    pub(crate) time_class: Option<ReviewTimeClass>,
}

impl NoteGameFields {
    /// The header fields of a stored database game.
    pub(crate) fn of_stored(game: &NormalizedGame) -> Self {
        let result = match game.result {
            Outcome::WhiteWin => "1-0",
            Outcome::BlackWin => "0-1",
            Outcome::Draw => "1/2-1/2",
            Outcome::Unknown => "*",
        };
        Self {
            white: game.white.clone(),
            black: game.black.clone(),
            date: game.date.clone(),
            result: result.to_owned(),
            event: game.event.clone(),
            time_class: game.time_control.as_deref().and_then(classify_time_control),
        }
    }
}

/// The note header of a game, as the renderer's `buildGameNoteSnapshotFromTree` builds it from
/// the game's tree: the players ("?" for none), date, date key, result ("*" for none) and event
/// cut to 200 characters, the main line's plies and SAN (none above 600 plies), the root FEN, the
/// player's side and the analysis key.
fn note_header(game: &NoteGame, fields: &NoteGameFields, side: BoardOrientation) -> GameNoteHeader {
    let or = |value: &str, fallback: &str| {
        if value.is_empty() {
            fallback.to_owned()
        } else {
            value.to_owned()
        }
    };
    let date = fields.date.clone().unwrap_or_default();
    GameNoteHeader {
        analysis_key: game.analysis_key(),
        white: cut_game_meta_field(&or(&fields.white, "?"), MAX_GAME_META_CHARS),
        black: cut_game_meta_field(&or(&fields.black, "?"), MAX_GAME_META_CHARS),
        date: cut_game_meta_field(&date, MAX_GAME_META_CHARS),
        date_key: review_date_key(&date),
        result: cut_game_meta_field(&or(&fields.result, "*"), MAX_GAME_META_CHARS),
        event: cut_game_meta_field(&fields.event, MAX_GAME_META_CHARS),
        mainline_plies: game.plies(),
        start_fen: game.root_fen().to_owned(),
        orientation: side,
        mainline_san: game.mainline_san(),
        time_class: fields.time_class,
    }
}

/// A stored game as a note's game: its header and main line. With `expected_key` (the key a
/// reviewed game was found under) the game's own key must equal it, otherwise the game changed
/// since it was reviewed and nothing is written.
pub(crate) fn stored_note_game(
    game: &NormalizedGame,
    side: BoardOrientation,
    expected_key: Option<&str>,
) -> Result<(GameNoteHeader, NoteGame), NoteGameRefusal> {
    let note_game = NoteGame::from_stored(&game.fen, &game.moves).map_err(NoteGameRefusal::Game)?;
    if expected_key.is_some_and(|key| key != note_game.analysis_key()) {
        return Err(NoteGameRefusal::KeyMismatch);
    }
    let header = note_header(&note_game, &NoteGameFields::of_stored(game), side);
    Ok((header, note_game))
}

/// The board's game as a note's game: the renderer sends its tree's root FEN, main line, header
/// fields and analysis key; the key computed here must equal the key sent.
pub(crate) fn board_note_game(
    root_fen: &str,
    uci: &[String],
    fields: &NoteGameFields,
    side: BoardOrientation,
    analysis_key: &str,
) -> Result<(GameNoteHeader, NoteGame), NoteGameRefusal> {
    let note_game = NoteGame::from_line(root_fen, uci).map_err(NoteGameRefusal::Game)?;
    if note_game.analysis_key() != analysis_key {
        return Err(NoteGameRefusal::KeyMismatch);
    }
    Ok((note_header(&note_game, fields, side), note_game))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct KeyCase {
        name: String,
        fen: String,
        moves: String,
        tokens: Vec<serde_json::Value>,
        date: String,
        date_key: Option<String>,
        analysis_key: Option<String>,
        root_fen: Option<String>,
        plies: u32,
        /// The native side refuses a game whose key it does not reproduce safely.
        native_refuses: bool,
        takeaways: Vec<TakeawayCase>,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct TakeawayCase {
        move_number: u64,
        side: String,
        resolved: Option<ResolvedCase>,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct ResolvedCase {
        moves_before: u32,
        position_fen: String,
        move_san: String,
        move_label: String,
    }

    /// `reviewDocuments.test.ts` pins the same key for the renderer.
    #[test]
    fn a_game_without_moves_has_a_line_key() {
        assert_eq!(
            stored_line_key("", &[]).unwrap(),
            "47f10bf6f726852c09c119b1fa849ab3d69f30d4f4061d3475e822895c094a51"
        );
        assert!(stored_line_key("not a position", &[]).is_err());
    }

    /// The shared cases (`src/utils/coach/gameNoteKeyCases.json`): the renderer's test computes
    /// the same answers through its own parse.
    #[test]
    fn the_native_game_identity_matches_the_renderers_cases() {
        let cases: Vec<KeyCase> = serde_json::from_str(include_str!(
            "../../../src/utils/coach/gameNoteKeyCases.json"
        ))
        .unwrap();
        assert!(cases.len() >= 10);
        for case in cases {
            assert_eq!(review_date_key(&case.date), case.date_key, "{}", case.name);
            // The renderer's half of the cases parses these tokens: they are this lexer's.
            let tokens = crate::lexer::lex_pgn_cancellable(&case.moves, None).unwrap();
            assert_eq!(
                serde_json::to_value(&tokens).unwrap(),
                serde_json::Value::Array(case.tokens.clone()),
                "{}",
                case.name
            );
            let game = NoteGame::from_stored(&case.fen, &case.moves);
            if case.native_refuses {
                assert!(game.is_err(), "{} must be refused", case.name);
                continue;
            }
            let key = case
                .analysis_key
                .expect("a case the native side takes has a key");
            let game = game.unwrap_or_else(|err| panic!("{}: {err:?}", case.name));
            assert_eq!(game.analysis_key(), key, "{}", case.name);
            assert_eq!(
                Some(game.root_fen().to_owned()),
                case.root_fen,
                "{}",
                case.name
            );
            assert_eq!(game.plies(), case.plies, "{}", case.name);
            for takeaway in case.takeaways {
                let side = if takeaway.side == "white" {
                    Color::White
                } else {
                    Color::Black
                };
                let resolved = game.resolve_move(takeaway.move_number, side);
                assert_eq!(
                    resolved,
                    takeaway.resolved.map(|r| NoteMove {
                        moves_before: r.moves_before,
                        position_fen: r.position_fen,
                        move_san: r.move_san,
                        move_label: r.move_label,
                    }),
                    "{} move {} {}",
                    case.name,
                    takeaway.move_number,
                    takeaway.side
                );
            }
        }
    }

    #[test]
    fn a_board_line_gives_the_same_key_as_the_stored_game() {
        let stored = NoteGame::from_stored("", "1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. O-O *").unwrap();
        let line: Vec<String> = ["e2e4", "e7e5", "g1f3", "b8c6", "f1b5", "a7a6", "e1h1"]
            .iter()
            .map(|s| (*s).to_owned())
            .collect();
        let board = NoteGame::from_line(INITIAL_FEN, &line).unwrap();
        assert_eq!(board.analysis_key(), stored.analysis_key());
    }

    /// Movetext of `plies` knight moves back and forth from the start, ended by `outcome`.
    fn knight_shuffle(plies: usize, outcome: &str) -> String {
        let shuffle = ["Nf3", "Nf6", "Ng1", "Ng8"];
        let mut moves = String::new();
        for ply in 0..plies {
            if ply % 2 == 0 {
                moves.push_str(&format!("{}. ", ply / 2 + 1));
            }
            moves.push_str(shuffle[ply % 4]);
            moves.push(' ');
        }
        moves.push_str(outcome);
        moves
    }

    #[test]
    fn a_game_above_600_plies_keeps_its_plies_and_key_without_san() {
        let game = NoteGame::from_stored("", &knight_shuffle(604, "1/2-1/2")).unwrap();
        assert_eq!(game.plies(), 604);
        assert!(game.mainline_san().is_empty());
        assert_eq!(game.analysis_key().len(), 64);
    }

    #[test]
    fn a_takeaway_resolves_up_to_the_renderers_bound_and_its_label_is_cut() {
        let game = NoteGame::from_stored("", &knight_shuffle(5_004, "*")).unwrap();
        // 5,000 moves before (move 2501 for White) is the last a takeaway names.
        assert_eq!(
            game.resolve_move(2501, Color::White)
                .map(|m| m.moves_before),
            Some(5_000)
        );
        assert_eq!(game.resolve_move(2501, Color::Black), None);
        let late = NoteGame::from_stored("4k3/8/8/8/8/8/8/4K2Q b - - 0 999999", "999999... Kd7 *")
            .unwrap();
        assert_eq!(
            late.resolve_move(999_999, Color::Black).unwrap().move_label,
            "999999... Kd7"
        );
        let later = NoteGame::from_stored(
            "4k3/8/8/8/8/8/8/4K2Q b - - 0 1234567890",
            "1234567890... Kd7 *",
        )
        .unwrap();
        // "1234567890... Kd7" has 17 characters; the label keeps 16.
        assert_eq!(
            later
                .resolve_move(1_234_567_890, Color::Black)
                .unwrap()
                .move_label,
            "1234567890... Kd"
        );
    }

    #[test]
    fn the_tokens_fen_header_starts_the_game_and_nothing_after_the_outcome_counts() {
        let fen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
        let san = |value: &str| Token::San(value.to_owned());
        let tokens = vec![
            Token::Header {
                tag: "FEN".into(),
                value: fen.into(),
            },
            san("e5"),
            Token::Outcome("*".into()),
            san("Nf3"),
        ];
        let game = NoteGame::from_tokens("", &tokens).unwrap();
        assert_eq!(game.root_fen(), fen);
        assert_eq!(game.plies(), 1, "the move after the outcome does not count");
        let given = "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1";
        assert_eq!(
            NoteGame::from_tokens(given, &tokens).unwrap().root_fen(),
            given
        );
        assert_eq!(
            NoteGame::from_stored("", "1. e4 e5 1-0 2. Nf3").map(|game| game.plies()),
            Ok(2),
            "the lexer ends the game at its outcome"
        );
    }

    #[test]
    fn a_board_line_ends_at_its_first_illegal_move() {
        let line = |moves: &[&str]| moves.iter().map(|m| (*m).to_owned()).collect::<Vec<_>>();
        let game = NoteGame::from_line(INITIAL_FEN, &line(&["e2e4", "e2e4", "e7e5"])).unwrap();
        assert_eq!(game.plies(), 1);
        assert_eq!(
            NoteGame::from_line(INITIAL_FEN, &line(&["e2e5"])).unwrap_err(),
            NoteGameError::NoMoves
        );
        assert_eq!(
            NoteGame::from_line("not a fen", &line(&["e2e4"])).unwrap_err(),
            NoteGameError::InvalidStart
        );
    }

    #[test]
    fn a_game_without_moves_and_an_illegal_start_are_refused() {
        assert_eq!(
            NoteGame::from_stored("", "*").unwrap_err(),
            NoteGameError::NoMoves
        );
        assert_eq!(
            NoteGame::from_stored("8/8/8/8/8/8/8/8 w - - 0 1", "1. e4 *").unwrap_err(),
            NoteGameError::InvalidStart
        );
        assert_eq!(
            NoteGame::from_stored("", "( 1. d4 ) 1. e4 *").unwrap_err(),
            NoteGameError::VariationBeforeFirstMove
        );
    }

    fn stored(fen: &str, moves: &str) -> NormalizedGame {
        NormalizedGame {
            orientation: None,
            annotator: None,
            white_fide_id: None,
            black_fide_id: None,
            scoresheet_photos: None,
            stamp: None,
            linked: None,
            id: 7,
            fen: fen.into(),
            event: "Club".into(),
            event_id: 0,
            site: String::new(),
            site_id: 0,
            date: Some("2026.10.29".into()),
            time: None,
            round: None,
            white: "Beck, Felix".into(),
            white_id: 0,
            white_elo: None,
            black: String::new(),
            black_id: 0,
            black_elo: None,
            result: Outcome::Draw,
            time_control: None,
            eco: None,
            ply_count: None,
            moves: moves.into(),
        }
    }

    #[test]
    fn a_stored_game_gives_the_header_the_renderer_builds_and_refuses_a_changed_game() {
        let game = stored("", "1. e4 e5 2. Nf3 *");
        let key = NoteGame::from_stored("", "1. e4 e5 2. Nf3 *")
            .unwrap()
            .analysis_key();
        let (header, _) = stored_note_game(&game, BoardOrientation::White, Some(&key)).unwrap();
        assert_eq!(header.analysis_key, key);
        assert_eq!(header.white, "Beck, Felix");
        assert_eq!(header.black, "?", "a missing name reads as ?");
        assert_eq!(header.result, "1/2-1/2");
        assert_eq!(header.date_key.as_deref(), Some("20261029"));
        assert_eq!(header.mainline_plies, 3);
        assert_eq!(header.mainline_san, vec!["e4", "e5", "Nf3"]);
        assert_eq!(header.start_fen, INITIAL_FEN);
        let reviewed_before = "0".repeat(64);
        assert_eq!(
            stored_note_game(&game, BoardOrientation::White, Some(&reviewed_before)).unwrap_err(),
            NoteGameRefusal::KeyMismatch
        );
        assert!(stored_note_game(&game, BoardOrientation::Black, None).is_ok());
    }

    #[test]
    fn the_board_game_needs_the_key_it_was_sent_with() {
        let uci: Vec<String> = ["e2e4", "e7e5"].iter().map(|s| (*s).to_owned()).collect();
        let fields = NoteGameFields {
            white: "A".into(),
            black: "B".into(),
            date: None,
            result: String::new(),
            event: String::new(),
            time_class: None,
        };
        let key = NoteGame::from_line(INITIAL_FEN, &uci)
            .unwrap()
            .analysis_key();
        let (header, _) =
            board_note_game(INITIAL_FEN, &uci, &fields, BoardOrientation::Black, &key).unwrap();
        assert_eq!(header.result, "*");
        assert_eq!(header.date, "");
        assert_eq!(header.date_key, None);
        assert_eq!(header.orientation, BoardOrientation::Black);
        assert_eq!(
            board_note_game(
                INITIAL_FEN,
                &uci[..1],
                &fields,
                BoardOrientation::Black,
                &key
            )
            .unwrap_err(),
            NoteGameRefusal::KeyMismatch
        );
    }

    #[test]
    fn a_meta_field_is_cut_like_the_renderer() {
        assert_eq!(cut_game_meta_field("  A\u{1}\u{2}B  ", 200), "A B");
        assert_eq!(cut_game_meta_field("abcdef", 3), "abc");
    }
}
