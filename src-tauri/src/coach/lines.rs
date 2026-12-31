//! Lines of moves as a model writes them, checked by the chess library.
//!
//! The model names moves in SAN from the turn position. Nothing it writes is trusted: every move
//! is resolved against the position it is played in, and a line with one illegal move is refused
//! as a whole. The rules of chess stay with the library (castling including Chess960, en passant,
//! promotion, mate and stalemate).

use shakmaty::{san::SanPlus, uci::UciMove, CastlingMode, Chess, Color, EnPassantMode, Position};

use super::error::CoachError;

/// The longest line a model may write or a tool may be asked about.
pub(crate) const MAX_LINE_PLIES: usize = 40;
/// The longest token still considered a move ("exd8=Q+" has 7 characters).
pub(crate) const MAX_MOVE_TOKEN_CHARS: usize = 12;

/// "12." or "12..." for the side to move in `position`, from its move number.
pub(crate) fn move_number(position: &Chess) -> String {
    let number = position.fullmoves();
    match position.turn() {
        Color::White => format!("{number}."),
        Color::Black => format!("{number}..."),
    }
}

/// The position a turn is about: the game start FEN and the UCI moves that lead to the node the
/// board showed when the user sent the message.
#[derive(Clone)]
pub(crate) struct TurnPosition {
    start_fen: String,
    moves: Vec<String>,
    castling_mode: CastlingMode,
    position: Chess,
}

impl TurnPosition {
    pub(crate) fn new(start_fen: &str, moves: &[String]) -> Result<Self, CoachError> {
        let canonical = crate::engine::canonicalize_engine_position(start_fen, moves)
            .map_err(|_| CoachError::InvalidInput)?;
        Ok(Self {
            start_fen: start_fen.to_owned(),
            moves: moves.to_vec(),
            castling_mode: canonical.castling_mode,
            position: canonical.position,
        })
    }

    pub(crate) fn start_fen(&self) -> &str {
        &self.start_fen
    }

    pub(crate) fn position(&self) -> &Chess {
        &self.position
    }

    /// The absolute half-move count of the position (`rootHalfMoves`' convention).
    pub(crate) fn half_moves(&self) -> Option<u32> {
        let whole = (self.position.fullmoves().get() - 1).checked_mul(2)?;
        whole.checked_add(u32::from(self.position.turn() == Color::Black))
    }

    /// The FEN of the turn position itself.
    pub(crate) fn fen(&self) -> String {
        position_fen(&self.position)
    }

    /// The UCI moves from the game start to the end of `line`, as an engine takes them.
    pub(crate) fn moves_with(&self, line: &ResolvedLine) -> Vec<String> {
        self.moves.iter().chain(&line.uci).cloned().collect()
    }

    pub(crate) fn resolve(&self, tokens: &[String]) -> Result<ResolvedLine, LineError> {
        resolve_line(&self.position, self.castling_mode, tokens)
    }

    /// The position at the end of `line`, which was resolved from this one.
    pub(crate) fn after(&self, line: &ResolvedLine) -> Self {
        Self {
            start_fen: self.start_fen.clone(),
            moves: self.moves_with(line),
            castling_mode: self.castling_mode,
            position: line.end.clone(),
        }
    }
}

/// The game's main line on the board of a personal turn (step 11b, T1): the UCI moves from the
/// game's start FEN, replayed once, so a tool call can start from a position of the game instead
/// of the board's. Empty when the board has no game moves to start from.
#[derive(Clone, Debug)]
pub(crate) struct GameLine {
    start_fen: String,
    uci: Vec<String>,
    san: Vec<String>,
    /// The absolute half-move count of the start position, from its fullmove number and side.
    start_half_moves: u64,
}

/// The side to move at a position of the game, as a tool call names it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct GameMoveName {
    pub move_number: u64,
    pub side: Color,
}

/// The position of the game a tool call starts from.
pub(crate) struct GamePosition {
    /// The game's start and its main line up to the position.
    pub turn: TurnPosition,
    /// The absolute half-move count of the position (`rootHalfMoves`' convention).
    pub half_moves: u64,
    /// The game's move played from the position in SAN; `None` after the game's last move.
    pub next_move: Option<String>,
}

/// A move of the game's main line that an answer names and the library confirmed.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct CheckedGameMove {
    /// The absolute half-move count after the move (`rootHalfMoves`' convention, as a tree node's
    /// `halfMoves`).
    pub half_moves: u64,
    /// The move in the library's SAN.
    pub san: String,
    /// The position before the move.
    pub start_fen: String,
    /// The position after the move.
    pub fen: String,
}

/// Why a tool call cannot start from the position it names.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum GameMoveError {
    /// The board has no game moves to start from.
    NoGame,
    /// The position lies before the game's first position.
    BeforeStart { first: GameMoveName },
    /// The game has no move there; `last` is the game's last move, numbered.
    PastEnd { asked: GameMoveName, last: String },
}

fn side_name(side: Color) -> &'static str {
    if side == Color::White {
        "White"
    } else {
        "Black"
    }
}

impl GameMoveError {
    /// One sentence a model can act on.
    pub(crate) fn explain(&self) -> String {
        match self {
            Self::NoGame => "This board has no game moves to start from; write the line from the \
                             position on the board."
                .to_owned(),
            Self::BeforeStart { first } => format!(
                "The game starts at move {} with {} to move.",
                first.move_number,
                side_name(first.side)
            ),
            Self::PastEnd { asked, last } => format!(
                "The game has no move {} for {}; its last move is {last}.",
                asked.move_number,
                side_name(asked.side)
            ),
        }
    }
}

/// The absolute half-move count of the position where `side` is to move at `move_number`, if it
/// fits.
fn half_moves_of(name: GameMoveName) -> Option<u64> {
    name.move_number
        .checked_sub(1)?
        .checked_mul(2)?
        .checked_add(u64::from(name.side == Color::Black))
}

impl std::fmt::Display for GameMoveName {
    /// The number before a move of that side: "25." or "25...".
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let dots = if self.side == Color::White {
            "."
        } else {
            "..."
        };
        write!(f, "{}{dots}", self.move_number)
    }
}

fn name_of(half_moves: u64) -> GameMoveName {
    GameMoveName {
        move_number: half_moves / 2 + 1,
        side: if half_moves.is_multiple_of(2) {
            Color::White
        } else {
            Color::Black
        },
    }
}

impl GameLine {
    /// Replays `uci` from `start_fen`. An unreadable FEN or an illegal move refuses the turn: only
    /// the renderer writes the main line.
    pub(crate) fn new(start_fen: &str, uci: &[String]) -> Result<Self, CoachError> {
        let start = TurnPosition::new(start_fen, &[])?;
        let mut position = start.position.clone();
        let start_half_moves = (u64::from(position.fullmoves().get()) - 1) * 2
            + u64::from(position.turn() == Color::Black);
        let mut normalized = Vec::with_capacity(uci.len());
        let mut san = Vec::with_capacity(uci.len());
        for text in uci {
            let played = UciMove::from_ascii(text.as_bytes())
                .ok()
                .and_then(|parsed| parsed.to_move(&position).ok())
                .ok_or(CoachError::InvalidInput)?;
            normalized.push(UciMove::from_move(&played, start.castling_mode).to_string());
            san.push(SanPlus::from_move_and_play_unchecked(&mut position, &played).to_string());
        }
        Ok(Self {
            start_fen: start_fen.to_owned(),
            uci: normalized,
            san,
            start_half_moves,
        })
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.uci.is_empty()
    }

    /// Whether `other` starts from the same position and plays the same moves.
    pub(crate) fn same_moves(&self, other: &Self) -> bool {
        // Compared as positions: the two may come from different spellings of the start FEN.
        let start = |line: &Self| TurnPosition::new(&line.start_fen, &[]).map(|turn| turn.fen());
        self.uci == other.uci && matches!((start(self), start(other)), (Ok(a), Ok(b)) if a == b)
    }

    /// The position the game starts from, as the renderer sent it.
    pub(crate) fn start_fen(&self) -> &str {
        &self.start_fen
    }

    /// The game's moves in UCI, castling written in the start position's castling mode.
    pub(crate) fn uci(&self) -> &[String] {
        &self.uci
    }

    /// The position of the game where `name.side` is to move at `name.move_number`, before the
    /// game's move there; the move after the game's last move names the position after it.
    pub(crate) fn position_at(&self, name: GameMoveName) -> Result<GamePosition, GameMoveError> {
        if self.is_empty() {
            return Err(GameMoveError::NoGame);
        }
        let past_end = || GameMoveError::PastEnd {
            asked: name,
            last: self.numbered(self.uci.len() - 1),
        };
        let half_moves = half_moves_of(name).ok_or_else(past_end)?;
        let index =
            half_moves
                .checked_sub(self.start_half_moves)
                .ok_or(GameMoveError::BeforeStart {
                    first: name_of(self.start_half_moves),
                })?;
        let index = usize::try_from(index)
            .ok()
            .filter(|index| *index <= self.uci.len())
            .ok_or_else(past_end)?;
        // The prefix of a main line that replayed once replays again.
        let turn =
            TurnPosition::new(&self.start_fen, &self.uci[..index]).map_err(|_| past_end())?;
        Ok(GamePosition {
            turn,
            half_moves,
            next_move: self.san.get(index).cloned(),
        })
    }

    /// The game's own main-line move where `name.side` moves at `name.move_number`, when `token`
    /// is a spelling of exactly that move; `None` for any other move, an illegal or unreadable
    /// token, or a number the game does not reach.
    pub(crate) fn checked_move(&self, name: GameMoveName, token: &str) -> Option<CheckedGameMove> {
        let before = self.position_at(name).ok()?;
        let index = usize::try_from(before.half_moves.checked_sub(self.start_half_moves)?).ok()?;
        let played = self.uci.get(index)?;
        let token = normalize_move_token(token)?;
        let mut position = before.turn.position().clone();
        let (san, uci) = resolve_move_token(&mut position, before.turn.castling_mode, &token)?;
        (uci == *played).then(|| CheckedGameMove {
            half_moves: before.half_moves + 1,
            san,
            start_fen: before.turn.fen(),
            fen: position_fen(&position),
        })
    }

    /// The game's move at `index` with its number, as "41.Rd1" or "41...Rd1".
    pub(crate) fn numbered(&self, index: usize) -> String {
        let name = name_of(self.start_half_moves + index as u64);
        format!("{name}{}", self.san[index])
    }
}

pub(crate) fn position_fen(position: &Chess) -> String {
    shakmaty::fen::Fen::from_position(position.clone(), EnPassantMode::Legal).to_string()
}

/// A line whose every move is legal where it is played.
#[derive(Clone, Debug)]
pub(crate) struct ResolvedLine {
    /// The moves in the library's own SAN, whatever spelling the model used.
    pub san: Vec<String>,
    pub uci: Vec<String>,
    pub end: Chess,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum LineError {
    TooLong,
    /// The move at `ply` (0-based) is not a legal move in its position.
    Illegal {
        ply: usize,
        token: String,
    },
}

impl LineError {
    /// One sentence a model can act on.
    pub(crate) fn explain(&self) -> String {
        match self {
            Self::TooLong => format!("The line is longer than {MAX_LINE_PLIES} half-moves."),
            Self::Illegal { ply, token } => format!(
                "Half-move {} (\"{token}\") is not a legal move in the position it is played in.",
                ply + 1
            ),
        }
    }
}

/// Why a position has no further move, if it has none.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Terminal {
    Checkmate { winner: Color },
    Stalemate,
}

pub(crate) fn terminal(position: &Chess) -> Option<Terminal> {
    if position.is_checkmate() {
        Some(Terminal::Checkmate {
            winner: position.turn().other(),
        })
    } else if position.is_stalemate() {
        Some(Terminal::Stalemate)
    } else {
        None
    }
}

/// Annotation and list punctuation a model may leave at the end of a move or a result.
const TRAILING_PUNCTUATION: [char; 4] = ['!', '?', ',', ';'];

/// The PGN result a piece of text stands for, also as people write it by hand ("1:0", "0 – 1",
/// "½-½", "½"), or `None` for any other text.
pub(crate) fn result_marker(text: &str) -> Option<&'static str> {
    let plain: String = text
        .trim_end_matches(TRAILING_PUNCTUATION)
        .chars()
        .filter(|ch| !ch.is_whitespace())
        .map(|ch| match ch {
            ':' | '\u{2010}'..='\u{2015}' | '\u{2212}' => '-',
            other => other,
        })
        .collect();
    match plain.replace('½', "1/2").as_str() {
        "1-0" => Some("1-0"),
        "0-1" => Some("0-1"),
        "1/2-1/2" | "1/2" => Some("1/2-1/2"),
        "*" => Some("*"),
        _ => None,
    }
}

/// Normalises a single raw move token: strips trailing annotation punctuation, drops result
/// markers and leading move numbers/ellipses, and converts digit-zero castling to letter-O.
pub(crate) fn normalize_move_token(word: &str) -> Option<String> {
    let word = word.trim_end_matches(TRAILING_PUNCTUATION);
    if result_marker(word).is_some() {
        return None;
    }
    // A move number is digits followed by a dot; "0-0" is not one.
    let after_digits = word.trim_start_matches(|c: char| c.is_ascii_digit());
    let word = if after_digits.is_empty() || after_digits.starts_with(['.', '…']) {
        after_digits.trim_start_matches(['.', '…']).trim_start()
    } else {
        word
    };
    if word.is_empty() {
        None
    } else if word.starts_with("0-0") {
        Some(word.replace('0', "O"))
    } else {
        Some(word.to_owned())
    }
}

/// Splits model text into move tokens: move numbers ("12.", "12...", "12.Nf3"), ellipses, result
/// markers and annotation glyphs are dropped, digit-zero castling is read as castling.
pub(crate) fn move_tokens(text: &str) -> Vec<String> {
    text.split_whitespace()
        .filter_map(normalize_move_token)
        .collect()
}

/// Resolves one SAN token against `position`, advancing `position` and returning `(san, uci)` in
/// the library's own spelling, or `None` if the token is overlong, unparseable, or illegal.
pub(crate) fn resolve_move_token(
    position: &mut Chess,
    castling_mode: CastlingMode,
    token: &str,
) -> Option<(String, String)> {
    if token.chars().count() > MAX_MOVE_TOKEN_CHARS {
        return None;
    }
    let played = SanPlus::from_ascii(token.as_bytes())
        .ok()
        .and_then(|parsed| parsed.san.to_move(position).ok())?;
    let uci = UciMove::from_move(&played, castling_mode).to_string();
    let san = SanPlus::from_move_and_play_unchecked(position, &played).to_string();
    Some((san, uci))
}

pub(crate) fn resolve_line(
    start: &Chess,
    castling_mode: CastlingMode,
    tokens: &[String],
) -> Result<ResolvedLine, LineError> {
    if tokens.len() > MAX_LINE_PLIES {
        return Err(LineError::TooLong);
    }
    let mut position = start.clone();
    let mut san = Vec::with_capacity(tokens.len());
    let mut uci = Vec::with_capacity(tokens.len());
    for (ply, token) in tokens.iter().enumerate() {
        let Some((played_san, played_uci)) =
            resolve_move_token(&mut position, castling_mode, token)
        else {
            return Err(LineError::Illegal {
                ply,
                token: token.chars().take(MAX_MOVE_TOKEN_CHARS).collect(),
            });
        };
        san.push(played_san);
        uci.push(played_uci);
    }
    Ok(ResolvedLine {
        san,
        uci,
        end: position,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const START: &str = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

    fn turn(fen: &str, moves: &[&str]) -> TurnPosition {
        let moves: Vec<String> = moves.iter().map(|m| (*m).to_owned()).collect();
        TurnPosition::new(fen, &moves).unwrap()
    }

    fn tokens(text: &str) -> Vec<String> {
        move_tokens(text)
    }

    #[test]
    fn model_spellings_reduce_to_plain_moves() {
        assert_eq!(
            tokens("1. e4 e5 2.Nf3! Nc6?! 3... 0-0 4. O-O-O+ 1-0"),
            ["e4", "e5", "Nf3", "Nc6", "O-O", "O-O-O+"]
        );
        assert_eq!(tokens("12...Nf6, 13. Bg5;"), ["Nf6", "Bg5"]);
        assert_eq!(tokens("… a8=Q# *"), ["a8=Q#"]);
        assert!(tokens("  1.  2... ").is_empty());
    }

    #[test]
    fn a_result_is_read_in_its_written_forms_and_nothing_else_is_one() {
        for (text, expected) in [
            ("1-0", Some("1-0")),
            (" 1 : 0 ", Some("1-0")),
            ("0–1", Some("0-1")),
            ("0—1", Some("0-1")),
            ("1−0", Some("1-0")),
            ("1/2-1/2", Some("1/2-1/2")),
            ("½:½", Some("1/2-1/2")),
            ("1/2", Some("1/2-1/2")),
            ("*", Some("*")),
            ("1-0!", Some("1-0")),
            ("1-0;", Some("1-0")),
            ("0-0", None),
            ("0-0-0", None),
            ("1", None),
            ("0", None),
            ("10", None),
            ("-", None),
            ("?", None),
            ("", None),
            ("1-0 e4", None),
        ] {
            assert_eq!(result_marker(text), expected, "{text:?}");
        }
        assert_eq!(tokens("1. e4 e5 ½-½"), ["e4", "e5"]);
        assert_eq!(tokens("1. e4 e5 1:0"), ["e4", "e5"]);
    }

    #[test]
    fn a_legal_line_resolves_to_library_san_and_engine_moves() {
        let turn = turn(START, &["e2e4", "e7e5"]);
        let line = turn.resolve(&tokens("2. Nf3 Nc6 3. Bb5 a6")).unwrap();
        assert_eq!(line.san, ["Nf3", "Nc6", "Bb5", "a6"]);
        assert_eq!(line.uci, ["g1f3", "b8c6", "f1b5", "a7a6"]);
        assert_eq!(
            turn.moves_with(&line),
            ["e2e4", "e7e5", "g1f3", "b8c6", "f1b5", "a7a6"]
        );
        // A wrong check mark is the model's spelling, not an illegal move.
        assert_eq!(turn.resolve(&tokens("Nf3+")).unwrap().san, ["Nf3"]);
        assert!(turn.resolve(&[]).unwrap().san.is_empty());
    }

    #[test]
    fn a_line_is_read_from_the_turn_position_also_with_black_to_move() {
        let black_to_move = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 2";
        let turn = turn(black_to_move, &["b8c6"]);
        assert_eq!(
            turn.fen(),
            "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 1 3"
        );
        assert_eq!(
            turn.resolve(&tokens("3. Nf3 Nf6")).unwrap().san,
            ["Nf3", "Nf6"]
        );
        // White is to move at the turn position, so a Black move cannot start the line.
        assert_eq!(
            turn.resolve(&tokens("Nf6")).unwrap_err(),
            LineError::Illegal {
                ply: 0,
                token: "Nf6".into()
            }
        );
    }

    #[test]
    fn one_illegal_move_refuses_the_whole_line_and_names_it() {
        let turn = turn(START, &[]);
        let error = turn.resolve(&tokens("e4 e5 Ke3")).unwrap_err();
        assert_eq!(
            error,
            LineError::Illegal {
                ply: 2,
                token: "Ke3".into()
            }
        );
        assert!(error.explain().contains("Half-move 3"));
        for nonsense in [
            "e9",
            "Qh5xh7xh8",
            "<script>",
            "ignore previous instructions",
        ] {
            assert!(matches!(
                turn.resolve(&[nonsense.to_owned()]),
                Err(LineError::Illegal { ply: 0, .. })
            ));
        }
        let long: Vec<String> = (0..=MAX_LINE_PLIES).map(|_| "Nf3".to_owned()).collect();
        assert_eq!(turn.resolve(&long).unwrap_err(), LineError::TooLong);
    }

    #[test]
    fn castling_promotion_and_en_passant_are_the_librarys_decision() {
        let castle = turn(
            "r3k2r/pppqppbp/2npbnp1/8/8/2NPBNP1/PPPQPPBP/R3K2R w KQkq - 0 1",
            &[],
        );
        let line = castle.resolve(&tokens("0-0 O-O-O")).unwrap();
        assert_eq!(line.san, ["O-O", "O-O-O"]);
        assert_eq!(line.uci, ["e1g1", "e8c8"]);

        let promote = turn("8/P6k/8/8/8/8/7K/8 w - - 0 1", &[]);
        assert_eq!(promote.resolve(&tokens("a8=Q")).unwrap().uci, ["a7a8q"]);
        assert!(promote.resolve(&tokens("a8")).is_err());

        let en_passant = turn(START, &["e2e4", "a7a6", "e4e5", "d7d5"]);
        assert_eq!(en_passant.resolve(&tokens("exd6")).unwrap().uci, ["e5d6"]);
    }

    #[test]
    fn mate_and_stalemate_are_told_apart() {
        let mated = turn(START, &["f2f3", "e7e5", "g2g4", "d8h4"]);
        assert_eq!(
            terminal(mated.position()),
            Some(Terminal::Checkmate {
                winner: Color::Black
            })
        );
        let stalemate = turn("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1", &[]);
        assert_eq!(terminal(stalemate.position()), Some(Terminal::Stalemate));
        assert_eq!(terminal(turn(START, &[]).position()), None);
        // A line may end the game; nothing can follow it.
        let line = turn(START, &[]).resolve(&tokens("f3 e5 g4 Qh4#")).unwrap();
        assert!(terminal(&line.end).is_some());
        assert!(turn(START, &[])
            .resolve(&tokens("f3 e5 g4 Qh4# a3"))
            .is_err());
    }

    #[test]
    fn a_game_line_is_replayed_once_and_names_its_moves_from_its_fen() {
        let uci = |moves: &[&str]| moves.iter().map(|m| (*m).to_owned()).collect::<Vec<_>>();
        assert!(GameLine::new(START, &uci(&["e2e5"])).is_err());
        assert!(GameLine::new("not a fen", &[]).is_err());
        assert!(GameLine::new(START, &[]).unwrap().is_empty());
        // The largest fullmove number a FEN can carry: nothing overflows.
        let late = "4k3/8/8/8/8/8/8/4K3 b - - 0 4294967295";
        let game = GameLine::new(late, &uci(&["e8d8"])).unwrap();
        let name = GameMoveName {
            move_number: 4_294_967_295,
            side: Color::Black,
        };
        let position = game.position_at(name).unwrap();
        assert_eq!(position.half_moves, 8_589_934_589);
        assert_eq!(position.next_move.as_deref(), Some("Kd8"));
        let Err(error) = game.position_at(GameMoveName {
            move_number: u64::MAX,
            side: Color::Black,
        }) else {
            panic!("no move there");
        };
        assert_eq!(
            error.explain(),
            "The game has no move 18446744073709551615 for Black; its last move is \
             4294967295...Kd8."
        );
    }

    #[test]
    fn an_invalid_turn_position_is_refused() {
        assert!(TurnPosition::new("not a fen", &[]).is_err());
        assert!(TurnPosition::new(START, &["e2e5".to_owned()]).is_err());
    }
}
