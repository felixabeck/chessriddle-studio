//! Reading the moves a chess book gives after one of its diagrams (feedback sheet row 2, plan
//! 2026-12-08-book-pdf O7).
//!
//! One model call through [`run_model_call`] on the window's position-reading slot, asked with the
//! bounded loop [`ask_until_parsed`]: the reply is "no image", "no moves", or the moves as nested
//! JSON (a line of moves, each with the variations that replace it). Every move is replayed here
//! from the confirmed position, which went through the database import policy
//! ([`database_setup_to_chess`], `CastlingMode::detect`): the first move of a line that is not
//! legal or not readable ends that line and stays as an unclear mark on the move before it. The
//! renderer builds the game from the validated answer only.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use shakmaty::{fen::Fen, san::SanPlus, Chess, Color, Move, Position, Role, Square};
use specta::Type;

use super::{
    coach, effort_is_plain,
    error::CoachError,
    lines::{normalize_move_token, position_fen, resolve_move_token, MAX_MOVE_TOKEN_CHARS},
    model_call::{ask_until_parsed, run_model_call, Attempt, CallPrompt, CallTarget, ParseOutcome},
    notebook::MAX_POSITION_FEN_CHARS,
    plain,
    scoresheet_photo::MAX_OUTPUT_JPEG_BYTES,
    MAX_MODEL_CHARS,
};
use crate::{
    book::PageBox,
    credentials::CoachConnectionHandle,
    db::database_setup_to_chess,
    infra::validation::{validate_image_data_url, RasterFormat},
};

/// Moves of one reading, over all lines and variations.
pub(crate) const MAX_BOOK_MOVES: usize = 400;
/// How deep variations nest inside variations.
pub(crate) const MAX_VARIATION_DEPTH: usize = 8;
/// Model rounds of one reading: the first and up to two repairs of a refused reply.
pub(crate) const MAX_BOOK_MOVE_ROUNDS: usize = 3;
/// The page with the diagram and, when its text may go on, the next page.
pub(crate) const MAX_BOOK_PAGES_SENT: usize = 2;
/// Characters of a book move kept in an unclear mark.
const MAX_MARK_CHARS: usize = 16;
/// The mark of a line cut at [`MAX_BOOK_MOVES`] or [`MAX_VARIATION_DEPTH`].
pub(crate) const CUT_MARK: &str = "…";
/// The reservation label of the reading command.
const COMMAND: &str = "coach_read_book_moves";

const SYSTEM_PROMPT: &str = "\
You read the moves a chess book gives after one of its diagrams, and answer with them as JSON.\n\
The first picture is a page of the book. The message names the box of the diagram on it, in \
thousandths of the page's width and height from its top left corner, and the diagram's position as \
a FEN. A second picture, if there is one, is the next page, where the text may go on.\n\
Rules:\n\
- Read the moves the book plays from the diagram's position: its main line and its variations, in \
the order of the text, up to the next diagram or the end of the text about this one.\n\
- Write each move in English SAN: K Q R B N for the pieces, O-O and O-O-O, x for a capture, =Q for a \
promotion, + and #. Turn figurines and other languages' piece letters into these. Leave out move \
numbers, results and evaluation symbols such as ! ? !? += and +-.\n\
- A variation is another move in place of the move it follows in the text, played from the position \
before that move. Put it in that move's \"variations\" as a list of its moves.\n\
- Copy a move you cannot read clearly as you see it. Never put a different move in its place.\n\
- Use status \"no_moves\" when the book gives no moves for this diagram.\n\
- Use status \"no_image\" if you cannot see any attached image.\n\
Answer with exactly one JSON object and nothing else, one of:\n\
{\"status\": \"moves\", \"moves\": [{\"san\": \"Nf3\", \"variations\": [[{\"san\": \"Nc3\"}, {\"san\": \"d5\"}]]}, {\"san\": \"d5\"}]}\n\
{\"status\": \"no_moves\"}\n\
{\"status\": \"no_image\"}";

const RETRY_FORMAT: &str = "Your answer could not be used: it was not one JSON object with \
\"status\" \"moves\", \"no_moves\" or \"no_image\", and for \"moves\" a list of objects with \
\"san\" and optional \"variations\". Look at the page again and answer as described.";

/// What the reading is asked with. Unknown fields are refused.
#[derive(Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct BookMovesInput {
    pub connection: CoachConnectionHandle,
    pub model: String,
    /// Absent sends no effort level: the provider's default applies.
    #[specta(optional)]
    pub effort: Option<String>,
    /// The page with the diagram and, when the text may go on there, the next page: JPEG data
    /// URLs as the book's page reader rendered them.
    pub pages: Vec<String>,
    /// Where the diagram is on the first page, in page units.
    pub diagram: PageBox,
    /// The position the player confirmed for the diagram: side to move, castling and move number
    /// included.
    pub fen: String,
}

impl BookMovesInput {
    /// The checks before anything is sent: a plain model and effort, one or two JPEG pages within
    /// [`MAX_OUTPUT_JPEG_BYTES`], a valid box, and a position the import policy accepts. Answers
    /// the position to replay from.
    fn validate(&self) -> Result<Chess, CoachError> {
        if !plain(&self.model, MAX_MODEL_CHARS) || !effort_is_plain(self.effort.as_deref()) {
            return Err(CoachError::InvalidInput);
        }
        if self.pages.is_empty() || self.pages.len() > MAX_BOOK_PAGES_SENT {
            return Err(CoachError::InvalidInput);
        }
        for page in &self.pages {
            validate_image_data_url(page, &[RasterFormat::Jpeg], MAX_OUTPUT_JPEG_BYTES)
                .ok_or(CoachError::InvalidInput)?;
        }
        if !self.diagram.is_valid() {
            return Err(CoachError::InvalidInput);
        }
        start_position(&self.fen).ok_or(CoachError::InvalidInput)
    }
}

/// The confirmed FEN as a position, through the import policy, within the lesson bound.
fn start_position(fen: &str) -> Option<Chess> {
    if fen.chars().count() > MAX_POSITION_FEN_CHARS {
        return None;
    }
    let setup = Fen::from_ascii(fen.trim().as_bytes()).ok()?.into_setup();
    database_setup_to_chess(setup).ok()
}

/// One move of the book as read and replayed.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BookMoveNode {
    /// The move in the library's SAN.
    pub san: String,
    /// Book moves after this one that could not be played: its line ends here.
    pub unclear: Vec<String>,
    /// Other moves in place of this one, each a line from the position before it.
    pub variations: Vec<Vec<BookMoveNode>>,
}

/// The book's moves after a diagram, every one legal where it stands.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BookMoves {
    /// The canonical FEN of the diagram's position, where the moves start.
    pub fen: String,
    /// Book moves that could not be played from the diagram's position itself.
    pub unclear_at_start: Vec<String>,
    /// The main line, at least one move.
    pub line: Vec<BookMoveNode>,
}

/// A move as the model wrote it, with its variations.
#[derive(Debug)]
struct ReadMove {
    token: String,
    variations: Vec<Vec<ReadMove>>,
}

/// The model's moves as a tree; `None` when the shape is not the one asked for.
fn read_line(value: &Value) -> Option<Vec<ReadMove>> {
    value.as_array()?.iter().map(read_move).collect()
}

fn read_move(value: &Value) -> Option<ReadMove> {
    let object = value.as_object()?;
    let token = object.get("san")?.as_str()?.to_owned();
    let variations = match object.get("variations") {
        None | Some(Value::Null) => Vec::new(),
        Some(lines) => lines
            .as_array()?
            .iter()
            .map(read_line)
            .collect::<Option<Vec<_>>>()?,
    };
    Some(ReadMove { token, variations })
}

/// A book move as it may stand in a mark: control characters and braces (PGN comment delimiters)
/// removed, at most [`MAX_MARK_CHARS`] characters.
fn mark_text(token: &str) -> String {
    let text: String = token
        .trim()
        .chars()
        .filter(|c| !c.is_control() && *c != '{' && *c != '}')
        .take(MAX_MARK_CHARS)
        .collect();
    if text.is_empty() {
        "?".into()
    } else {
        text
    }
}

/// The book move in the library's SAN after `position`, advancing it, or `None` when it cannot be
/// played there. A token that is only a move number, result or symbol has no move (`Some(None)`).
fn play(position: &mut Chess, token: &str) -> Option<Option<String>> {
    let Some(normalized) = normalize_move_token(token.trim()) else {
        return Some(None);
    };
    if normalized.chars().count() > MAX_MOVE_TOKEN_CHARS {
        return None;
    }
    // The UCI spelling is not used here, so the castling mode only has to be a valid one.
    let mode = shakmaty::CastlingMode::Standard;
    if let Some((san, _uci)) = resolve_move_token(position, mode, &normalized) {
        return Some(Some(san));
    }
    let played = long_algebraic(position, &normalized)?;
    Some(Some(
        SanPlus::from_move_and_play_unchecked(position, &played).to_string(),
    ))
}

/// A move in long algebraic notation as books print it ("Ng1-f3", "e2-e4", "Bc4xf7+", "e7-e8=Q"):
/// the legal move between those squares, of that piece when one is named.
fn long_algebraic(position: &Chess, token: &str) -> Option<Move> {
    let token = token.trim_end_matches(['+', '#']);
    let (role, rest) = match token.chars().next()? {
        'K' => (Some(Role::King), &token[1..]),
        'Q' => (Some(Role::Queen), &token[1..]),
        'R' => (Some(Role::Rook), &token[1..]),
        'B' => (Some(Role::Bishop), &token[1..]),
        'N' => (Some(Role::Knight), &token[1..]),
        _ => (None, token),
    };
    let from: Square = rest.get(0..2)?.parse().ok()?;
    if !matches!(rest.get(2..3)?, "-" | "x" | ":") {
        return None;
    }
    let to: Square = rest.get(3..5)?.parse().ok()?;
    let promotion = match rest.get(5..)?.trim_start_matches('=') {
        "" => None,
        "Q" => Some(Role::Queen),
        "R" => Some(Role::Rook),
        "B" => Some(Role::Bishop),
        "N" => Some(Role::Knight),
        _ => return None,
    };
    let mut legal = position.legal_moves().into_iter().filter(|candidate| {
        candidate.from() == Some(from)
            && candidate.to() == to
            && candidate.promotion() == promotion
            && !candidate.is_castle()
            && role.is_none_or(|role| candidate.role() == role)
    });
    let found = legal.next()?;
    legal.next().is_none().then_some(found)
}

/// Replays the model's lines within the move budget and the depth bound.
struct Replay {
    budget: usize,
}

/// A replayed line and the marks for the move before it (the line could not start).
struct Line {
    nodes: Vec<BookMoveNode>,
    unclear_before: Vec<String>,
}

impl Replay {
    fn line(&mut self, read: &[ReadMove], start: &Chess, depth: usize) -> Line {
        let mut nodes: Vec<BookMoveNode> = Vec::new();
        let mut unclear_before = Vec::new();
        let mut position = start.clone();
        for book_move in read {
            // Marks go to the last move played, or before the line when none was.
            let mark =
                |nodes: &mut Vec<BookMoveNode>, before: &mut Vec<String>, text: String| match nodes
                    .last_mut()
                {
                    Some(last) => last.unclear.push(text),
                    None => before.push(text),
                };
            if self.budget == 0 {
                mark(&mut nodes, &mut unclear_before, CUT_MARK.into());
                break;
            }
            let before = position.clone();
            let mut after = position.clone();
            match play(&mut after, &book_move.token) {
                Some(None) => continue,
                Some(Some(san)) => {
                    self.budget -= 1;
                    let variations = self.variations(&book_move.variations, &before, depth);
                    nodes.push(BookMoveNode {
                        san,
                        unclear: variations.marks,
                        variations: variations.lines,
                    });
                    position = after;
                }
                None => {
                    // The book's move cannot be played here: its line ends. A variation in its
                    // place that can be played carries on, the others stay beside it.
                    mark(&mut nodes, &mut unclear_before, mark_text(&book_move.token));
                    let variations = self.variations(&book_move.variations, &before, depth);
                    let mut lines = variations.lines.into_iter();
                    if let Some(mut carried) = lines.next() {
                        if let Some(first) = carried.first_mut() {
                            first.variations.extend(lines);
                            first.unclear.extend(variations.marks);
                        }
                        nodes.extend(carried);
                    } else {
                        for text in variations.marks {
                            mark(&mut nodes, &mut unclear_before, text);
                        }
                    }
                    break;
                }
            }
        }
        Line {
            nodes,
            unclear_before,
        }
    }

    /// The playable variations of one move from the position before it, and the marks of those
    /// that could not start (they stand on the move the variations belong to).
    fn variations(&mut self, read: &[Vec<ReadMove>], before: &Chess, depth: usize) -> Variations {
        let mut found = Variations::default();
        if read.is_empty() {
            return found;
        }
        if depth >= MAX_VARIATION_DEPTH {
            found.marks.push(CUT_MARK.into());
            return found;
        }
        for line in read {
            let replayed = self.line(line, before, depth + 1);
            found.marks.extend(replayed.unclear_before);
            if !replayed.nodes.is_empty() {
                found.lines.push(replayed.nodes);
            }
        }
        found
    }
}

#[derive(Default)]
struct Variations {
    lines: Vec<Vec<BookMoveNode>>,
    marks: Vec<String>,
}

/// One reply the parser accepted.
#[derive(Debug, PartialEq, Eq)]
enum Reply {
    Moves(BookMoves),
    NoMoves,
    NoImage,
}

/// "12." or "12..." for the side to move at the diagram, from the FEN's move number.
fn move_number(position: &Chess) -> String {
    let number = position.fullmoves();
    match position.turn() {
        Color::White => format!("{number}."),
        Color::Black => format!("{number}..."),
    }
}

fn retry_first_move(token: &str, start: &Chess) -> String {
    format!(
        "Your answer could not be used: its first move \"{}\" cannot be played in the diagram's \
         position ({}, {} {} to move). Look at the page again, check that the moves you read \
         belong to this diagram, and answer as described.",
        mark_text(token),
        position_fen(start),
        move_number(start),
        match start.turn() {
            Color::White => "White",
            Color::Black => "Black",
        }
    )
}

fn parse_reply(json: Option<&str>, start: &Chess) -> Attempt<Reply> {
    let Some(object) = json
        .and_then(|text| serde_json::from_str::<Value>(text).ok())
        .and_then(|value| match value {
            Value::Object(map) => Some(map),
            _ => None,
        })
    else {
        return Attempt::Refuse(RETRY_FORMAT.into());
    };
    match object.get("status").and_then(Value::as_str) {
        Some("no_moves") => Attempt::Accept(Reply::NoMoves),
        Some("no_image") => Attempt::Accept(Reply::NoImage),
        Some("moves") => {
            let Some(read) = object.get("moves").and_then(read_line) else {
                return Attempt::Refuse(RETRY_FORMAT.into());
            };
            let mut replay = Replay {
                budget: MAX_BOOK_MOVES,
            };
            let line = replay.line(&read, start, 0);
            if line.nodes.is_empty() {
                // The first move that could not be played, past any move number or symbol.
                let first = line.unclear_before.first().map_or("", String::as_str);
                return Attempt::Refuse(retry_first_move(first, start));
            }
            Attempt::Accept(Reply::Moves(BookMoves {
                fen: position_fen(start),
                unclear_at_start: line.unclear_before,
                line: line.nodes,
            }))
        }
        _ => Attempt::Refuse(RETRY_FORMAT.into()),
    }
}

fn reading_prompt(pages: Vec<String>, diagram: PageBox, start: &Chess) -> CallPrompt {
    let next = if pages.len() > 1 {
        " The second picture is the next page."
    } else {
        ""
    };
    CallPrompt {
        system: SYSTEM_PROMPT,
        user_text: format!(
            "Read the book's moves after the diagram in the box x {}–{}, y {}–{} of the first \
             picture. Its position is {}: {} {} to move.{next}",
            diagram.x0,
            diagram.x1,
            diagram.y0,
            diagram.y1,
            position_fen(start),
            move_number(start),
            match start.turn() {
                Color::White => "White",
                Color::Black => "Black",
            },
        ),
        images: pages,
    }
}

/// Maps the bounded loop's end to the command's answer.
fn finish(outcome: ParseOutcome<Reply>) -> Result<BookMoves, CoachError> {
    match outcome {
        ParseOutcome::Accepted(Reply::Moves(moves)) => Ok(moves),
        ParseOutcome::Accepted(Reply::NoImage) => Err(CoachError::ImagesUnsupported),
        ParseOutcome::Accepted(Reply::NoMoves) | ParseOutcome::Exhausted => {
            Err(CoachError::BookMovesUnreadable)
        }
    }
}

/// Reads the book's moves after one diagram for the calling window.
pub(crate) async fn read_book_moves(
    input: BookMovesInput,
    ticket: Option<String>,
    state: &crate::StudioState,
    window: &str,
) -> Result<BookMoves, CoachError> {
    // The Coach check and the ticket answer before a bad input does, as in the position read.
    coach(state)?;
    if ticket
        .as_deref()
        .is_none_or(|value| value.trim().is_empty())
    {
        return Err(CoachError::InvalidInput);
    }
    let start = input.validate()?;
    let BookMovesInput {
        connection,
        model,
        effort,
        pages,
        diagram,
        fen: _,
    } = input;
    let prompt = reading_prompt(pages, diagram, &start);
    run_model_call(
        state,
        window,
        ticket,
        COMMAND,
        |coach| &coach.position_reads,
        CallTarget {
            connection,
            model,
            effort,
        },
        prompt,
        move |rounds, messages| {
            Box::pin(async move {
                finish(
                    ask_until_parsed(&rounds, messages, MAX_BOOK_MOVE_ROUNDS, |json| {
                        parse_reply(json, &start)
                    })
                    .await?,
                )
            })
        },
    )
    .await
}

#[cfg(test)]
mod tests;
