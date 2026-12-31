//! The Coach's edits to the annotations of a stored game (Coach write access, area 2).
//!
//! The Coach may rewrite, add to or delete any comment, any variation and any move symbol of a
//! game, the player's included; it never changes the moves played (the main line), and only a
//! line added to a repertoire's chapter from its start may go on past their end. Each move
//! holds two kinds of comment: the player's (plain text around any embedded commands) and the
//! Coach's, stored as the Studio command `[%crcoach <encoded text>]`
//! (`src/utils/coach/coachCommentCases.json` pins the encoding); a variation the Coach adds
//! carries `[%crcoachline]` on its first move. Any move is reachable, inside variations too.
//!
//! The editor works on the stored move stream (`Games.Moves`) through the one raw parser in
//! `db::encoding`: it refuses a stream it cannot write back byte for byte, keeps every embedded
//! command of a comment (clock times, arrows, evaluations, position names, the diagram marker,
//! the other kind of comment) when it replaces one kind, and applies a batch of operations all or
//! nothing.

use shakmaty::{san::San, Chess, Color, Move, Position};
use tokio_util::sync::CancellationToken;

use crate::{
    db::encoding::{
        decode_move, encode_move, encode_raw_nodes, iter_mainline_move_bytes, parse_raw_game,
        RawGameNode,
    },
    error::Error,
};

/// The command a Coach comment carries its text in.
pub(crate) const COACH_COMMENT_COMMAND: &str = "crcoach";
/// The bare command on the first move of a variation the Coach added.
pub(crate) const COACH_LINE_COMMAND: &str = "crcoachline";
/// On a repertoire move whose training is paused, with everything after it (`PAUSE_COMMAND` in
/// `treeReducer.ts`).
const PAUSE_COMMAND: &str = "crpause";
/// The diagram marker a comment may carry, kept like a command.
const DIAGRAM_MARKER: &str = "[#]";
/// Longest comment text, in UTF-8 bytes of its normalised text.
pub(crate) const MAX_COMMENT_BYTES: usize = 2048;
/// Comment and symbol operations one game write takes at most.
pub const MAX_COMMENT_OPERATIONS: usize = 40;
/// Variation operations one game write takes at most.
pub const MAX_VARIATION_OPERATIONS: usize = 8;
/// Longest variation, in plies.
pub const MAX_VARIATION_PLIES: usize = 40;
/// Most symbols on one move.
pub const MAX_SYMBOLS: usize = 3;
/// Lines of a fork that start with the same move, as a refusal lists them at most.
const MAX_LISTED_LINES: usize = 6;
/// Moves a refusal shows of each such line, its first included.
const MAX_LISTED_PLIES: usize = 12;

/// The move symbols the Coach names, with the NAG each is stored as (the renderer's `NAG_INFO`).
const SYMBOLS: &[(&str, u8)] = &[
    ("!", 1),
    ("?", 2),
    ("!!", 3),
    ("??", 4),
    ("!?", 5),
    ("?!", 6),
    ("□", 7),
    ("=", 10),
    ("∞", 13),
    ("⩲", 14),
    ("+=", 14),
    ("⩱", 15),
    ("=+", 15),
    ("±", 16),
    ("+/-", 16),
    ("∓", 17),
    ("-/+", 17),
    ("+-", 18),
    ("-+", 19),
    ("⨀", 22),
    ("↑↑", 32),
    ("↑", 36),
    ("→", 40),
    ("=∞", 44),
    ("⇆", 132),
    ("⊕", 138),
    ("∆", 140),
    ("N", 146),
];

/// Characters a Coach comment's command body cannot carry as they are.
fn is_escaped(character: char) -> bool {
    matches!(character, '%' | '[' | ']' | '{' | '}') || character.is_control()
}

/// Line breaks as LF, every line trimmed, runs of spaces (and of tabs too when `tabs`) collapsed
/// to one space, blank lines at either end dropped.
fn collapse(text: &str, tabs: bool) -> String {
    let unified = text.replace("\r\n", "\n").replace('\r', "\n");
    let lines: Vec<String> = unified
        .split('\n')
        .map(|line| {
            let mut collapsed = String::with_capacity(line.len());
            let mut previous_space = false;
            for character in line.trim().chars() {
                let space = character == ' ' || (tabs && character == '\t');
                if !space {
                    collapsed.push(character);
                } else if !previous_space {
                    collapsed.push(' ');
                }
                previous_space = space;
            }
            collapsed
        })
        .collect();
    lines.join("\n").trim_matches('\n').to_owned()
}

fn tidy(text: &str) -> String {
    collapse(text, true)
}

/// A Coach comment's text as stored. `None` when nothing is left or it is longer than
/// [`MAX_COMMENT_BYTES`].
pub(crate) fn normalize_coach_comment(text: &str) -> Option<String> {
    let normalized = collapse(text, false);
    (!normalized.is_empty() && normalized.len() <= MAX_COMMENT_BYTES).then_some(normalized)
}

/// The command body of a Coach comment: `%`, brackets, braces and control characters
/// percent-encoded (upper-case hex), everything else as it is.
pub(crate) fn encode_coach_comment(text: &str) -> String {
    let mut body = String::with_capacity(text.len());
    let mut buffer = [0u8; 4];
    for character in text.chars() {
        if is_escaped(character) {
            for byte in character.encode_utf8(&mut buffer).bytes() {
                body.push_str(&format!("%{byte:02X}"));
            }
        } else {
            body.push(character);
        }
    }
    body
}

/// Reverses [`encode_coach_comment`]. `None` unless `body` is exactly the encoding of a valid
/// normalised comment.
pub(crate) fn decode_coach_comment(body: &str) -> Option<String> {
    let bytes = body.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            let hex = body.get(index + 1..index + 3)?;
            if !hex
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'A'..=b'F').contains(&b))
            {
                return None;
            }
            decoded.push(u8::from_str_radix(hex, 16).ok()?);
            index += 3;
        } else {
            decoded.push(bytes[index]);
            index += 1;
        }
    }
    let text = String::from_utf8(decoded).ok()?;
    let valid = normalize_coach_comment(&text).as_deref() == Some(text.as_str())
        && encode_coach_comment(&text) == body;
    valid.then_some(text)
}

/// A comment text the player's comment takes: tidied, at most [`MAX_COMMENT_BYTES`], and free of
/// what a PGN comment cannot hold as text (braces) or would read as markup (`[%`, `[#]`).
fn comment_from(text: &str) -> Option<String> {
    let text = tidy(text);
    let valid = !text.is_empty()
        && text.len() <= MAX_COMMENT_BYTES
        && !text.contains(['{', '}'])
        && !text.contains("[%")
        && !text.contains(DIAGRAM_MARKER);
    valid.then_some(text)
}

/// One `[%name body]` command inside a comment, with its byte range. The grammar is the
/// renderer's `PGN_COMMENT_COMMAND`: a name of letters, digits and `_`, then either `]` or one
/// whitespace character and a body without `]`.
struct CommentCommand<'a> {
    start: usize,
    end: usize,
    name: &'a str,
    /// Everything between the name and `]`, its leading whitespace included.
    tail: &'a str,
}

fn comment_commands(comment: &str) -> Vec<CommentCommand<'_>> {
    let mut commands = Vec::new();
    let mut search = 0;
    while let Some(offset) = comment[search..].find("[%") {
        let start = search + offset;
        let name_start = start + 2;
        let name_len = comment[name_start..]
            .bytes()
            .take_while(|b| b.is_ascii_alphanumeric() || *b == b'_')
            .count();
        let name_end = name_start + name_len;
        let rest = &comment[name_end..];
        let parsed = if name_len == 0 {
            None
        } else if rest.starts_with(']') {
            Some(name_end + 1)
        } else if rest.chars().next().is_some_and(char::is_whitespace) {
            rest.find(']').map(|close| name_end + close + 1)
        } else {
            None
        };
        match parsed {
            Some(end) => {
                commands.push(CommentCommand {
                    start,
                    end,
                    name: &comment[name_start..name_end],
                    tail: &comment[name_end..end - 1],
                });
                search = end;
            }
            None => search = start + 2,
        }
    }
    commands
}

/// The Coach comment a command carries, when it is a valid one.
fn coach_comment_of(command: &CommentCommand<'_>) -> Option<String> {
    (command.name == COACH_COMMENT_COMMAND)
        .then(|| command.tail.strip_prefix(' '))
        .flatten()
        .and_then(decode_coach_comment)
}

/// A comment split into the markup a rewrite of the player's text keeps (every command, the
/// Coach's included, and diagram markers, in order), the player's text, and the first Coach
/// comment.
struct SplitComment {
    markup: Vec<String>,
    text: String,
    coach: Option<String>,
}

fn split_comment(comment: &str) -> SplitComment {
    fn plain(part: &str, markup: &mut Vec<String>, text: &mut String) {
        let mut pieces = part.split(DIAGRAM_MARKER);
        if let Some(first) = pieces.next() {
            text.push_str(first);
        }
        for piece in pieces {
            markup.push(DIAGRAM_MARKER.to_owned());
            text.push(' ');
            text.push_str(piece);
        }
    }
    let mut markup = Vec::new();
    let mut text = String::new();
    let mut coach = None;
    let mut cursor = 0;
    for command in comment_commands(comment) {
        plain(&comment[cursor..command.start], &mut markup, &mut text);
        text.push(' ');
        if coach.is_none() {
            coach = coach_comment_of(&command);
        }
        markup.push(comment[command.start..command.end].to_owned());
        cursor = command.end;
    }
    plain(&comment[cursor..], &mut markup, &mut text);
    SplitComment {
        markup,
        text: tidy(&text),
        coach,
    }
}

/// `comment` without the bytes `start..end` and the spaces next to them, one space kept between
/// what stays on either side.
fn remove_range(comment: &str, start: usize, end: usize) -> String {
    let before = comment[..start].trim_end_matches(' ');
    let after = comment[end..].trim_start_matches(' ');
    if before.is_empty() || after.is_empty() {
        format!("{before}{after}")
    } else {
        format!("{before} {after}")
    }
}

/// How the Coach reads a stored comment: its commands other than the Coach marks, the player's
/// text, then the Coach's as `Coach: <text>` (without `}`, which would end the comment).
pub(crate) fn coach_readable_comment(comment: &str) -> String {
    let split = split_comment(comment);
    let mut parts: Vec<String> = split
        .markup
        .into_iter()
        .filter(|markup| {
            !markup.starts_with(&format!("[%{COACH_COMMENT_COMMAND} "))
                && *markup != format!("[%{COACH_LINE_COMMAND}]")
        })
        .collect();
    if !split.text.is_empty() {
        parts.push(split.text);
    }
    if let Some(coach) = split.coach {
        parts.push(format!("Coach: {}", coach.replace('}', "")));
    }
    parts.join(" ")
}

/// A movetext (as `decode_game_to_movetext` writes it) with every comment in its Coach-readable
/// form; a comment left empty goes with one of the spaces around it.
pub fn coach_readable_movetext(movetext: &str) -> String {
    let mut out = String::with_capacity(movetext.len());
    let mut rest = movetext;
    while let Some(open) = rest.find('{') {
        out.push_str(&rest[..open]);
        let after = &rest[open + 1..];
        let Some(close) = after.find('}') else {
            out.push_str(&rest[open..]);
            rest = "";
            break;
        };
        let readable = coach_readable_comment(&after[..close]);
        rest = &after[close + 1..];
        if readable.is_empty() {
            if out.ends_with(' ') && (rest.is_empty() || rest.starts_with([' ', ')'])) {
                out.pop();
            }
        } else {
            out.push('{');
            out.push_str(&readable);
            out.push('}');
        }
    }
    out.push_str(rest);
    out
}

/// Whose comment, or whose variation.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Author {
    Player,
    Coach,
}

/// A move the Coach names: the main-line move (number and side, anchored to the game's start
/// position, and its SAN, which must name the stored move), then `line`, the SAN moves from the
/// position before that main-line move through the game's lines to the move meant (empty for the
/// main-line move itself). Where several lines of a fork start with the same move, the step
/// carries its number among them, from 1 in the order of the game's text: `Nxb5[2]`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MoveRef {
    pub move_number: u32,
    pub side: Color,
    pub san: String,
    pub line: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CommentOperation {
    /// Replaces one kind of comment after a move, keeping every command of the other kind.
    SetComment {
        at: MoveRef,
        author: Author,
        text: String,
    },
    /// Deletes one kind of comment after a move.
    RemoveComment { at: MoveRef, author: Author },
    /// Replaces the player's comment before the game's first move; `None` deletes its text.
    SetGameComment { text: Option<String> },
    /// Replaces the player's comment before a variation's first move; `None` deletes its text.
    SetCommentBefore { at: MoveRef, text: Option<String> },
    /// Replaces the move's symbols (NAGs); an empty list deletes them.
    SetSymbols { at: MoveRef, symbols: Vec<String> },
    /// Pauses the training from a repertoire move on, or takes that move's own pause off.
    SetTrainingPause { at: MoveRef, paused: bool },
    /// Several of these at once, all or nothing, without a place to read back: what Studio decided
    /// for a whole chapter (`train_one_move`). Its caller bounds them.
    SetTrainingPauses { moves: Vec<(MoveRef, bool)> },
    /// Adds a variation as an alternative to a move. `comments` go after variation moves, by
    /// index into `moves`, as the author's comments; a Coach line carries the line mark.
    /// `comment_before` is the player's comment before its first move.
    AddVariation {
        at: MoveRef,
        author: Author,
        comment_before: Option<String>,
        moves: Vec<String>,
        comments: Vec<(usize, String)>,
    },
    /// Appends moves to the variation that ends with the move named.
    ContinueVariation {
        at: MoveRef,
        author: Author,
        moves: Vec<String>,
        comments: Vec<(usize, String)>,
    },
    /// Deletes the whole variation whose first move is the move named.
    RemoveVariation { at: MoveRef },
    /// Adds a line from the game's start: the moves the game has already are followed, and the
    /// rest becomes a variation beside the move where the line parts from them, or goes on at
    /// the end of a line, the main line included. Only repertoire writes use it. `comments` go
    /// after moves that are new, by index into `moves`. A move that is followed may carry a number
    /// like a step of [`MoveRef::line`]. `number` is the line's place in its call
    /// (from 1), which a refusal names.
    AddLine {
        number: Option<usize>,
        author: Author,
        moves: Vec<String>,
        comments: Vec<(usize, String)>,
    },
}

impl CommentOperation {
    fn counts_as_comment(&self) -> bool {
        !matches!(
            self,
            Self::AddVariation { .. }
                | Self::ContinueVariation { .. }
                | Self::RemoveVariation { .. }
                | Self::AddLine { .. }
                | Self::SetTrainingPauses { .. }
        )
    }

    /// Whether a step naming its place carries a number ([`MoveRef::line`]).
    fn has_numbered_step(&self) -> bool {
        let numbered = |line: &[String]| line.iter().any(|step| numbered_step(step).1.is_some());
        match self {
            Self::SetGameComment { .. } => false,
            Self::SetComment { at, .. }
            | Self::RemoveComment { at, .. }
            | Self::SetCommentBefore { at, .. }
            | Self::SetSymbols { at, .. }
            | Self::SetTrainingPause { at, .. }
            | Self::AddVariation { at, .. }
            | Self::ContinueVariation { at, .. }
            | Self::RemoveVariation { at } => numbered(&at.line),
            Self::SetTrainingPauses { moves } => moves.iter().any(|(at, _)| numbered(&at.line)),
            Self::AddLine { moves, .. } => numbered(moves),
        }
    }

    /// Whether the operation's caller bounds it: neither [`MAX_COMMENT_OPERATIONS`] nor
    /// [`MAX_VARIATION_OPERATIONS`] counts it. Never one that `counts_as_comment`.
    fn bounded_by_caller(&self) -> bool {
        matches!(self, Self::AddLine { .. } | Self::SetTrainingPauses { .. })
    }
}

/// Why a game write was refused, in words the Coach can act on.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum EditRefusal {
    /// The stored game cannot be written back exactly.
    NotEditable,
    TooManyOperations,
    MoveNotFound {
        label: String,
    },
    SanMismatch {
        label: String,
        stored: String,
    },
    /// A step of a line matches several lines of the game.
    Ambiguous {
        label: String,
        /// The first [`MAX_LISTED_LINES`] of them, each starting with its numbered step, and an
        /// ellipsis when there are more.
        lines: Vec<String>,
    },
    /// A step's number is not one of the lines there that start with its move.
    NoSuchLine {
        label: String,
        count: usize,
    },
    /// A numbered step and a deleted variation in one write: the deletion changes the numbers.
    NumberedWithDeletion,
    InvalidText {
        label: String,
    },
    InvalidSymbol {
        label: String,
        symbol: String,
    },
    IllegalMove {
        label: String,
        index: usize,
        san: String,
    },
    /// A line starting with that move is already there (the move played included).
    Collision {
        label: String,
        san: String,
    },
    VariationTooLong {
        label: String,
    },
    CommentIndex {
        label: String,
        index: usize,
    },
    NoComment {
        label: String,
    },
    /// The move carries no training pause of its own.
    NotPaused {
        label: String,
    },
    /// The operation needs a move inside a variation; the move named is on the main line.
    MainLine {
        label: String,
    },
    /// The move named is followed by more moves of its line.
    NotLineEnd {
        label: String,
    },
    /// A variation is deleted by naming its first move.
    NotLineStart {
        label: String,
        first: String,
    },
    /// Only a variation's first move has a comment before it.
    NoCommentBefore {
        label: String,
    },
    /// Move `index` of a line from the start is not legal there.
    IllegalLineMove {
        index: usize,
        san: String,
    },
    /// A line from the start was refused, one of several of its call.
    InLine {
        number: usize,
        refusal: Box<EditRefusal>,
    },
    /// A comment of a line names a move the game has already.
    KnownMoveComment {
        index: usize,
    },
}

/// Why line `number` of a `write_repertoire` call was refused.
pub fn in_line_text(number: usize, reason: &str) -> String {
    format!("Line {number} of add_lines: {reason}")
}

impl EditRefusal {
    pub fn text(&self) -> String {
        match self {
            Self::NotEditable => {
                "This game cannot be written safely; nothing was changed.".to_owned()
            }
            Self::TooManyOperations => format!(
                "Give at most {MAX_COMMENT_OPERATIONS} comments and symbols and \
                 {MAX_VARIATION_OPERATIONS} variations per game."
            ),
            Self::InLine { number, refusal } => in_line_text(*number, &refusal.text()),
            Self::MoveNotFound { label } => format!("The game has no move {label}."),
            Self::SanMismatch { label, stored } => {
                format!("Move {label} of the game is {stored}, not the move named.")
            }
            Self::Ambiguous { label, lines } => format!(
                "{label} matches several lines of the game that start with the same move; nothing \
                 was changed. Name the one you mean by its number, in the order of the game's \
                 text, written after the move in that step: {}.",
                lines.join("; ")
            ),
            Self::NoSuchLine { label, count } => format!(
                "{label}: the number after the move names none of the lines there; the lines that \
                 start with that move: {count}. Nothing was changed."
            ),
            Self::NumberedWithDeletion => "Deleting a variation changes the numbers of the lines \
                 that start with the same move: delete it in a call of its own when a step \
                 carries a number. Nothing was changed."
                .to_owned(),
            Self::InvalidText { label } => format!(
                "The comment at {label} is empty, longer than {MAX_COMMENT_BYTES} bytes, or (for \
                 the player's comment) holds braces or [% or [#] markup."
            ),
            Self::InvalidSymbol { label, symbol } => format!(
                "'{symbol}' at {label} is not a move symbol, or there are more than \
                 {MAX_SYMBOLS}. Use symbols such as ! ? !! ?? !? ?! = ± ∓ +- -+ ∞."
            ),
            Self::IllegalMove { label, index, san } => format!(
                "Move {} of the variation at {label} ({san}) is not legal there.",
                index + 1
            ),
            Self::Collision { label, san } => format!(
                "At {label} a line starting with {san} is already there; edit it or delete it \
                 first. The moves played are never changed."
            ),
            Self::VariationTooLong { label } => format!(
                "The variation at {label} is empty or longer than {MAX_VARIATION_PLIES} moves."
            ),
            Self::CommentIndex { label, index } => format!(
                "The variation at {label} has no move {} for a comment.",
                index + 1
            ),
            Self::NoComment { label } => format!("There is no such comment at {label}."),
            Self::NotPaused { label } => format!(
                "Training is not paused at {label} itself. A pause covers everything after its \
                 move: name the move that carries [%{PAUSE_COMMAND}]."
            ),
            Self::MainLine { label } => {
                format!("{label} is a move played; only a variation can be continued or deleted.")
            }
            Self::NotLineEnd { label } => {
                format!("The line goes on after {label}; continue it at its last move.")
            }
            Self::NotLineStart { label, first } => format!(
                "{label} is inside a variation; delete the variation by naming its first move, \
                 {first}."
            ),
            Self::NoCommentBefore { label } => format!(
                "{label} does not start a variation, so it has no comment before it. Use \
                 player_comment for the comment after a move and game_comment for the one before \
                 the game's first move."
            ),
            Self::IllegalLineMove { index, san } => format!(
                "Move {} of the line ({san}) is not legal there; nothing was added.",
                index + 1
            ),
            Self::KnownMoveComment { index } => format!(
                "Move {} of the line is there already; comment it as a move of the chapter \
                 instead. Nothing was added.",
                index + 1
            ),
        }
    }
}

/// The annotations of one place the write touched, read back from the edited game.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MoveAnnotations {
    /// The main-line move ("12... Nd7"), or "start" for the comment before the first move.
    pub label: String,
    /// The moves from the position before that main-line move to the place, empty for the
    /// main-line move itself.
    pub line: Vec<String>,
    /// The player's comment before the move, for a variation's first move only (empty without
    /// one).
    pub comment_before: Option<String>,
    /// The player's comment text.
    pub comment: String,
    pub coach_comment: Option<String>,
    pub symbols: Vec<String>,
    /// The move's own training pause.
    pub training_paused: bool,
    /// Each variation stored at the move, in SAN.
    pub variations: Vec<String>,
    /// For a move inside a variation: the moves of its line after it, in SAN.
    pub continues: String,
}

#[derive(Debug, PartialEq, Eq)]
pub struct EditedGame {
    pub moves: Vec<u8>,
    pub changed: bool,
    /// The annotations of every place the operations touched, once each.
    pub touched: Vec<MoveAnnotations>,
}

/// One main-line move of the parsed stream.
struct MainMove {
    /// Index of the move in the root token list.
    index: usize,
    /// The position before the move.
    before: Chess,
    mv: Move,
    san: String,
    label: String,
}

fn move_label(number: u32, side: Color, san: &str) -> String {
    if side == Color::White {
        format!("{number}. {san}")
    } else {
        format!("{number}... {san}")
    }
}

fn ref_label(at: &MoveRef) -> String {
    line_label(&move_label(at.move_number, at.side, &at.san), &at.line)
}

fn line_label(main: &str, line: &[String]) -> String {
    if line.is_empty() {
        main.to_owned()
    } else {
        format!("{main}, line {}", line.join(" "))
    }
}

const START_LABEL: &str = "start";

fn main_moves(nodes: &[RawGameNode], start: &Chess) -> Result<Vec<MainMove>, Error> {
    let mut position = start.clone();
    let mut moves = Vec::new();
    for (index, node) in nodes.iter().enumerate() {
        let RawGameNode::Move { byte, san } = node else {
            continue;
        };
        let mv = decode_move(*byte, &position).ok_or(Error::StaleGame)?;
        let side = position.turn();
        let number = position.fullmoves().get();
        moves.push(MainMove {
            index,
            before: position.clone(),
            mv: mv.clone(),
            san: san.clone(),
            label: move_label(number, side, san),
        });
        position.play_unchecked(&mv);
    }
    Ok(moves)
}

/// The main line of a stored move stream in UCI, castling written as the king taking its rook
/// (the spelling the analysis key hashes, as `NoteGame` writes it).
pub fn mainline_uci(moves: &[u8], start: &Chess) -> Result<Vec<String>, Error> {
    let mut position = start.clone();
    let mut uci = Vec::new();
    for byte in iter_mainline_move_bytes(moves) {
        let mv = decode_move(byte, &position).ok_or(Error::StaleGame)?;
        uci.push(
            shakmaty::uci::UciMove::from_move(&mv, shakmaty::CastlingMode::Chess960).to_string(),
        );
        position.play_unchecked(&mv);
    }
    Ok(uci)
}

/// A step of a line as its SAN and its number among the lines that start with the same move.
fn numbered_step(step: &str) -> (&str, Option<usize>) {
    step.trim()
        .strip_suffix(']')
        .and_then(|step| step.rsplit_once('['))
        .and_then(|(san, number)| Some((san, Some(number.parse().ok()?))))
        .unwrap_or((step, None))
}

/// The legal move a SAN names in `position`.
fn parse_san(position: &Chess, san: &str) -> Option<Move> {
    San::from_ascii(san.trim().trim_end_matches(['+', '#', '!', '?']).as_bytes())
        .ok()?
        .to_move(position)
        .ok()
}

/// The token range after a move up to the next move of its list: its annotations and the
/// variations that are alternatives to it.
fn region(nodes: &[RawGameNode], index: usize) -> std::ops::Range<usize> {
    let end = nodes[index + 1..]
        .iter()
        .position(|node| matches!(node, RawGameNode::Move { .. }))
        .map_or(nodes.len(), |offset| index + 1 + offset);
    index + 1..end
}

/// The token range before the first move of the game or of a variation.
fn start_region(nodes: &[RawGameNode]) -> std::ops::Range<usize> {
    0..first_move(nodes).unwrap_or(nodes.len())
}

fn first_move(nodes: &[RawGameNode]) -> Option<usize> {
    nodes
        .iter()
        .position(|node| matches!(node, RawGameNode::Move { .. }))
}

fn next_move(nodes: &[RawGameNode], index: usize) -> Option<usize> {
    nodes[index + 1..]
        .iter()
        .position(|node| matches!(node, RawGameNode::Move { .. }))
        .map(|offset| index + 1 + offset)
}

fn comment_text(payload: &[u8]) -> Option<&str> {
    std::str::from_utf8(payload).ok()
}

/// The token list a path of variation indices leads to from the root.
fn list_at<'a>(nodes: &'a [RawGameNode], path: &[usize]) -> Option<&'a [RawGameNode]> {
    let mut list = nodes;
    for &index in path {
        match list.get(index)? {
            RawGameNode::Variation(children) => list = children,
            _ => return None,
        }
    }
    Some(list)
}

fn list_at_mut<'a>(
    nodes: &'a mut Vec<RawGameNode>,
    path: &[usize],
) -> Option<&'a mut Vec<RawGameNode>> {
    let mut list = nodes;
    for &index in path {
        match list.get_mut(index)? {
            RawGameNode::Variation(children) => list = children,
            _ => return None,
        }
    }
    Some(list)
}

/// The moves of a fork: the move at `index` of the list at `path`, then the first move of each
/// variation stored after it, which are its alternatives, and, the same way, every variation stored
/// after such a first move (a PGN may nest an alternative there), in the order of the game's text.
fn fork_moves(list: &[RawGameNode], path: &[usize], index: usize) -> Vec<(Vec<usize>, usize)> {
    let mut moves = vec![(path.to_vec(), index)];
    let mut pending = vec![(list, path.to_vec(), index)];
    while let Some((list, path, index)) = pending.pop() {
        for position in region(list, index) {
            if let RawGameNode::Variation(children) = &list[position] {
                if let Some(first) = first_move(children) {
                    let mut inner = path.clone();
                    inner.push(position);
                    moves.push((inner.clone(), first));
                    pending.push((children, inner, first));
                }
            }
        }
    }
    // A list's path comes before those nested in it, which come before its later neighbours'.
    moves.sort();
    moves
}

/// A move found in the token tree.
struct Located {
    path: Vec<usize>,
    index: usize,
    before: Chess,
    mv: Move,
    /// The stored SAN of each step of the line, numbered where the move alone is ambiguous.
    line: Vec<String>,
    main_label: String,
    /// The fork this move is one of: the list and index of its continuation move, and the ref
    /// naming that move.
    fork_path: Vec<usize>,
    fork_index: usize,
    fork_ref: MoveRef,
}

impl Located {
    fn label(&self) -> String {
        line_label(&self.main_label, &self.line)
    }

    /// Whether the move is the first move of a variation.
    fn is_line_start(&self) -> bool {
        self.path != self.fork_path || self.index != self.fork_index
    }
}

fn locate(
    nodes: &[RawGameNode],
    start: &Chess,
    at: &MoveRef,
) -> Result<Result<Located, EditRefusal>, Error> {
    let main = main_moves(nodes, start)?;
    let target = match find_move(&main, at) {
        Ok(target) => target,
        Err(refusal) => return Ok(Err(refusal)),
    };
    let main_ref = MoveRef {
        move_number: at.move_number,
        side: at.side,
        san: target.san.clone(),
        line: Vec::new(),
    };
    let mut current = Located {
        path: Vec::new(),
        index: target.index,
        before: target.before.clone(),
        mv: target.mv.clone(),
        line: Vec::new(),
        main_label: target.label.clone(),
        fork_path: Vec::new(),
        fork_index: target.index,
        fork_ref: main_ref.clone(),
    };
    for (step, san) in at.line.iter().enumerate() {
        let not_found = || EditRefusal::MoveNotFound {
            label: line_label(&target.label, &at.line[..=step]),
        };
        // The first step chooses among the named move and its alternatives; each later one among
        // the next move of the current line and its alternatives.
        let (fork_path, fork_index, position) = if step == 0 {
            (Vec::new(), target.index, target.before.clone())
        } else {
            let list = list_at(nodes, &current.path).ok_or(Error::StaleGame)?;
            let mut after = current.before.clone();
            after.play_unchecked(&current.mv);
            match next_move(list, current.index) {
                Some(next) => (current.path.clone(), next, after),
                None => return Ok(Err(not_found())),
            }
        };
        let (san, number) = numbered_step(san);
        let Some(wanted) = parse_san(&position, san) else {
            return Ok(Err(not_found()));
        };
        let (found, continuation) =
            fork_matches(nodes, &fork_path, fork_index, &position, &wanted)?;
        let label = || line_label(&target.label, &at.line[..=step]);
        let (path, index, mv, stored) = match choose_line(nodes, found, number, label)? {
            Ok(Some(chosen)) => chosen,
            Ok(None) => return Ok(Err(not_found())),
            Err(refusal) => return Ok(Err(refusal)),
        };
        let fork_ref = if step == 0 {
            main_ref.clone()
        } else {
            let mut line = current.line.clone();
            line.push(continuation);
            MoveRef {
                line,
                ..main_ref.clone()
            }
        };
        current.line.push(stored);
        current = Located {
            path,
            index,
            before: position,
            mv,
            line: current.line,
            main_label: target.label.clone(),
            fork_path,
            fork_index,
            fork_ref,
        };
    }
    Ok(Ok(current))
}

/// A move of a fork that is the move wanted: its list, index, move and step, which is its stored
/// SAN, numbered when several match.
type ForkMatch = (Vec<usize>, usize, Move, String);

/// The moves of the fork of the move at `index` of the list at `path` that are `wanted` in
/// `position`, in the order of the game's text, and the step naming the fork's continuation move.
fn fork_matches(
    nodes: &[RawGameNode],
    path: &[usize],
    index: usize,
    position: &Chess,
    wanted: &Move,
) -> Result<(Vec<ForkMatch>, String), Error> {
    let fork_list = list_at(nodes, path).ok_or(Error::StaleGame)?;
    let mut moves = Vec::new();
    for (path, index) in fork_moves(fork_list, path, index) {
        let list = list_at(nodes, &path).ok_or(Error::StaleGame)?;
        let RawGameNode::Move { byte, san: stored } = &list[index] else {
            return Err(Error::StaleGame);
        };
        let mv = decode_move(*byte, position).ok_or(Error::StaleGame)?;
        moves.push((path, index, mv, stored.clone()));
    }
    let (_, _, continuation_move, continuation_san) = moves.first().ok_or(Error::StaleGame)?;
    let continuation = if moves[1..]
        .iter()
        .any(|(_, _, mv, _)| mv == continuation_move)
    {
        format!("{continuation_san}[1]")
    } else {
        continuation_san.clone()
    };
    let mut found: Vec<ForkMatch> = moves
        .into_iter()
        .filter(|(_, _, mv, _)| mv == wanted)
        .collect();
    if found.len() > 1 {
        for (number, (_, _, _, step)) in found.iter_mut().enumerate() {
            *step = format!("{step}[{}]", number + 1);
        }
    }
    Ok((found, continuation))
}

/// The match a step means: the only one, or the one its `number` names. `None` without a match.
fn choose_line(
    nodes: &[RawGameNode],
    mut found: Vec<ForkMatch>,
    number: Option<usize>,
    label: impl Fn() -> String,
) -> Result<Result<Option<ForkMatch>, EditRefusal>, Error> {
    match number {
        _ if found.is_empty() => Ok(Ok(None)),
        Some(number) if (1..=found.len()).contains(&number) => {
            Ok(Ok(Some(found.swap_remove(number - 1))))
        }
        Some(_) => Ok(Err(EditRefusal::NoSuchLine {
            label: label(),
            count: found.len(),
        })),
        None if found.len() == 1 => Ok(Ok(found.pop())),
        None => {
            let mut lines = Vec::new();
            for (path, index, _, step) in found.iter().take(MAX_LISTED_LINES) {
                let list = list_at(nodes, path).ok_or(Error::StaleGame)?;
                let rest = line_text(list, index + 1);
                let mut moves = rest.split(' ').filter(|san| !san.is_empty());
                let mut line = step.clone();
                for san in moves.by_ref().take(MAX_LISTED_PLIES - 1) {
                    line.push(' ');
                    line.push_str(san);
                }
                if moves.next().is_some() {
                    line.push_str(" …");
                }
                lines.push(line);
            }
            if found.len() > MAX_LISTED_LINES {
                lines.push("…".to_owned());
            }
            Ok(Err(EditRefusal::Ambiguous {
                label: label(),
                lines,
            }))
        }
    }
}

fn find_move<'a>(main: &'a [MainMove], at: &MoveRef) -> Result<&'a MainMove, EditRefusal> {
    let found = main.iter().find(|candidate| {
        candidate.before.turn() == at.side && candidate.before.fullmoves().get() == at.move_number
    });
    let Some(found) = found else {
        return Err(EditRefusal::MoveNotFound {
            label: ref_label(at),
        });
    };
    if parse_san(&found.before, &at.san).as_ref() != Some(&found.mv) {
        return Err(EditRefusal::SanMismatch {
            label: move_label(at.move_number, at.side, &found.san),
            stored: found.san.clone(),
        });
    }
    Ok(found)
}

/// The NAG a symbol names: one of [`SYMBOLS`], or `$<n>` with `n` from 1 to 255.
fn nag_of(symbol: &str) -> Option<u8> {
    let symbol = symbol.trim();
    if let Some(number) = symbol.strip_prefix('$') {
        return number.parse::<u8>().ok().filter(|nag| *nag > 0);
    }
    SYMBOLS
        .iter()
        .find(|(name, _)| *name == symbol)
        .map(|(_, nag)| *nag)
}

/// How a stored NAG payload reads: its symbol when it has one, else as stored.
fn symbol_of(payload: &[u8]) -> String {
    let stored = String::from_utf8_lossy(payload).into_owned();
    stored
        .strip_prefix('$')
        .and_then(|number| number.parse::<u8>().ok())
        .and_then(|nag| SYMBOLS.iter().find(|(_, code)| *code == nag))
        .map_or(stored, |(name, _)| (*name).to_owned())
}

/// A place an operation touched, resolved again in the edited game.
#[derive(Clone)]
enum Place {
    Start,
    At(MoveRef),
    /// Nothing is read back.
    Unread,
}

/// Applies `operations` to a stored move stream starting at `start`. `Ok(Err(_))` is a refusal
/// (nothing applies); `Err(_)` only for cancellation.
pub fn edit_game(
    moves: &[u8],
    start: &Chess,
    operations: &[CommentOperation],
    cancellation: &CancellationToken,
) -> Result<Result<EditedGame, EditRefusal>, Error> {
    let comments = operations
        .iter()
        .filter(|op| op.counts_as_comment())
        .count();
    let bounded = operations
        .iter()
        .filter(|op| op.bounded_by_caller())
        .count();
    if comments > MAX_COMMENT_OPERATIONS
        || operations.len() - comments - bounded > MAX_VARIATION_OPERATIONS
    {
        return Ok(Err(EditRefusal::TooManyOperations));
    }
    // The numbers count the lines the caller has read, and the places are read back after the last
    // operation: a deletion beside them would move both to another line.
    if operations.len() > 1
        && operations
            .iter()
            .any(|op| matches!(op, CommentOperation::RemoveVariation { .. }))
        && operations.iter().any(CommentOperation::has_numbered_step)
    {
        return Ok(Err(EditRefusal::NumberedWithDeletion));
    }
    let mut nodes = match parse_raw_game(moves, start.clone(), cancellation) {
        Ok(nodes) => nodes,
        Err(Error::Cancellation) => return Err(Error::Cancellation),
        Err(_) => return Ok(Err(EditRefusal::NotEditable)),
    };
    let mut reencoded = Vec::with_capacity(moves.len());
    encode_raw_nodes(&nodes, &mut reencoded);
    if reencoded != moves {
        return Ok(Err(EditRefusal::NotEditable));
    }
    let mut places = Vec::new();
    for operation in operations {
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        match apply(&mut nodes, start, operation, cancellation)? {
            Ok(place) => places.push(place),
            Err(refusal) => {
                return Ok(Err(match operation {
                    CommentOperation::AddLine {
                        number: Some(number),
                        ..
                    } => EditRefusal::InLine {
                        number: *number,
                        refusal: Box::new(refusal),
                    },
                    _ => refusal,
                }))
            }
        }
    }
    let mut edited = Vec::with_capacity(moves.len() + 256);
    encode_raw_nodes(&nodes, &mut edited);
    // The moves played are never changed or cut: ply count, material, pawn home and the
    // analysis key derived from them stay valid. Only a line added from the start (a
    // repertoire's chapter, which records no game played) may go on past their end.
    let lengthens = operations
        .iter()
        .any(|operation| matches!(operation, CommentOperation::AddLine { .. }));
    let kept = if lengthens {
        let old: Vec<_> = iter_mainline_move_bytes(moves).collect();
        let new: Vec<_> = iter_mainline_move_bytes(&edited).collect();
        new.starts_with(&old)
    } else {
        iter_mainline_move_bytes(&edited).eq(iter_mainline_move_bytes(moves))
    };
    if !kept {
        return Ok(Err(EditRefusal::NotEditable));
    }
    let touched = annotations_of(&nodes, start, &places)?;
    Ok(Ok(EditedGame {
        changed: edited != moves,
        moves: edited,
        touched,
    }))
}

/// Applies one operation; `Ok(Ok(place))` names the place to read back.
fn apply(
    nodes: &mut Vec<RawGameNode>,
    start: &Chess,
    operation: &CommentOperation,
    cancellation: &CancellationToken,
) -> Result<Result<Place, EditRefusal>, Error> {
    let at = match operation {
        CommentOperation::SetGameComment { text } => {
            return Ok(
                set_comment_before(nodes, text.as_deref(), START_LABEL.to_owned())
                    .map(|()| Place::Start),
            );
        }
        CommentOperation::SetComment { at, .. }
        | CommentOperation::RemoveComment { at, .. }
        | CommentOperation::SetCommentBefore { at, .. }
        | CommentOperation::SetSymbols { at, .. }
        | CommentOperation::SetTrainingPause { at, .. }
        | CommentOperation::AddVariation { at, .. }
        | CommentOperation::ContinueVariation { at, .. }
        | CommentOperation::RemoveVariation { at } => at,
        CommentOperation::AddLine {
            author,
            moves,
            comments,
            ..
        } => return add_line(nodes, start, *author, moves, comments),
        CommentOperation::SetTrainingPauses { moves } => {
            for (at, paused) in moves {
                if cancellation.is_cancelled() {
                    return Err(Error::Cancellation);
                }
                let one = CommentOperation::SetTrainingPause {
                    at: at.clone(),
                    paused: *paused,
                };
                if let Err(refusal) = apply(nodes, start, &one, cancellation)? {
                    return Ok(Err(refusal));
                }
            }
            return Ok(Ok(Place::Unread));
        }
    };
    let target = match locate(nodes, start, at)? {
        Ok(target) => target,
        Err(refusal) => return Ok(Err(refusal)),
    };
    let label = target.label();
    let here = Place::At(at.clone());
    // The variation changes that reach beyond the move's own list come first.
    match operation {
        CommentOperation::AddVariation {
            author,
            comment_before,
            moves,
            comments,
            ..
        } => {
            return Ok(add_variation(
                nodes,
                &target,
                *author,
                comment_before.as_deref(),
                moves,
                comments,
            )
            .map(|()| Place::At(target.fork_ref.clone())));
        }
        CommentOperation::RemoveVariation { .. } if !target.path.is_empty() => {
            if !target.is_line_start() {
                let first = list_at(nodes, &target.path)
                    .and_then(|list| {
                        first_move(list).and_then(|first| match &list[first] {
                            RawGameNode::Move { san, .. } => Some(san.clone()),
                            _ => None,
                        })
                    })
                    .unwrap_or_default();
                return Ok(Err(EditRefusal::NotLineStart { label, first }));
            }
            let (variation, parent) = target.path.split_last().ok_or(Error::StaleGame)?;
            let parent = list_at_mut(nodes, parent).ok_or(Error::StaleGame)?;
            // Alternatives a PGN nests at the line's first move belong to the same fork: they stay,
            // in the deleted line's place.
            let mut kept = Vec::new();
            if let RawGameNode::Variation(mut children) = parent.remove(*variation) {
                if let Some(first) = first_move(&children) {
                    let nested: Vec<usize> = region(&children, first)
                        .filter(|&index| matches!(children[index], RawGameNode::Variation(_)))
                        .collect();
                    for index in nested.into_iter().rev() {
                        kept.push(children.remove(index));
                    }
                }
            }
            for node in kept {
                parent.insert(*variation, node);
            }
            return Ok(Ok(Place::At(target.fork_ref.clone())));
        }
        _ => {}
    }
    let list = list_at_mut(nodes, &target.path).ok_or(Error::StaleGame)?;
    let range = region(list, target.index);
    let applied = match operation {
        CommentOperation::SetComment { author, text, .. } => {
            let text = match author {
                Author::Player => comment_from(text),
                Author::Coach => normalize_coach_comment(text),
            };
            match text {
                Some(text) => {
                    match author {
                        Author::Player => set_player_comment(list, range, Some(&text)),
                        Author::Coach => set_coach_comment(list, range, Some(&text)),
                    };
                    Ok(here)
                }
                None => Err(EditRefusal::InvalidText { label }),
            }
        }
        CommentOperation::RemoveComment { author, .. } => {
            let had = match author {
                Author::Player => set_player_comment(list, range, None),
                Author::Coach => set_coach_comment(list, range, None),
            };
            if had {
                Ok(here)
            } else {
                Err(EditRefusal::NoComment { label })
            }
        }
        CommentOperation::SetCommentBefore { text, .. } => {
            if target.is_line_start() {
                set_comment_before(list, text.as_deref(), label).map(|()| here)
            } else {
                Err(EditRefusal::NoCommentBefore { label })
            }
        }
        CommentOperation::SetSymbols { symbols, .. } => {
            set_symbols(list, range, symbols, &label).map(|()| here)
        }
        CommentOperation::SetTrainingPause { paused, .. } => {
            // A move paused already keeps its comment as it is.
            if *paused == is_training_paused(&list[range.clone()]) {
                if *paused {
                    Ok(here)
                } else {
                    Err(EditRefusal::NotPaused { label })
                }
            } else {
                let command = paused.then(|| format!("[%{PAUSE_COMMAND}]"));
                replace_command(list, range, is_pause_command, command);
                Ok(here)
            }
        }
        CommentOperation::ContinueVariation {
            author,
            moves,
            comments,
            ..
        } => {
            if target.path.is_empty() {
                Err(EditRefusal::MainLine { label })
            } else if next_move(list, target.index).is_some() {
                Err(EditRefusal::NotLineEnd { label })
            } else {
                let mut after = target.before.clone();
                after.play_unchecked(&target.mv);
                build_line(&after, moves, comments, *author, false, &label).map(|(children, _)| {
                    list.extend(children);
                    here
                })
            }
        }
        // A main-line move: the moves played are never deleted.
        CommentOperation::RemoveVariation { .. } => Err(EditRefusal::MainLine { label }),
        // Answered above.
        CommentOperation::AddVariation { .. }
        | CommentOperation::SetGameComment { .. }
        | CommentOperation::AddLine { .. }
        | CommentOperation::SetTrainingPauses { .. } => Ok(here),
    };
    Ok(applied)
}

/// Gives the player's comment text of `range` to `text` (`None` deletes it). The first readable
/// comment takes the new text after its markup; every other comment of the range loses its text
/// and keeps its markup; a comment left empty goes. Returns whether the range had text.
fn set_player_comment(
    nodes: &mut Vec<RawGameNode>,
    range: std::ops::Range<usize>,
    text: Option<&str>,
) -> bool {
    let mut had_text = false;
    let mut placed = false;
    let mut emptied = Vec::new();
    for index in range.clone() {
        let RawGameNode::Comment(payload) = &nodes[index] else {
            continue;
        };
        let Some(comment) = comment_text(payload) else {
            continue;
        };
        let split = split_comment(comment);
        had_text |= !split.text.is_empty();
        let mut parts = split.markup;
        if !placed {
            if let Some(text) = text {
                parts.push(text.to_owned());
                placed = true;
            }
        }
        let rewritten = parts.join(" ");
        if rewritten == comment {
            continue;
        }
        if rewritten.is_empty() {
            emptied.push(index);
        } else {
            nodes[index] = RawGameNode::Comment(rewritten.into_bytes());
        }
    }
    for index in emptied.into_iter().rev() {
        nodes.remove(index);
    }
    if let (Some(text), false) = (text, placed) {
        insert_comment(nodes, range, text.to_owned());
    }
    had_text
}

/// Gives the player's comment before the first move of `list`, the game's moves or a variation's,
/// to `text` (`None` deletes it).
fn set_comment_before(
    list: &mut Vec<RawGameNode>,
    text: Option<&str>,
    label: String,
) -> Result<(), EditRefusal> {
    let range = start_region(list);
    match text {
        Some(text) => match comment_from(text) {
            Some(text) => {
                set_player_comment(list, range, Some(&text));
                Ok(())
            }
            None => Err(EditRefusal::InvalidText { label }),
        },
        None if set_player_comment(list, range, None) => Ok(()),
        None => Err(EditRefusal::NoComment { label }),
    }
}

/// A new comment goes after the move's symbols and comments, before its variations.
fn insert_comment(nodes: &mut Vec<RawGameNode>, range: std::ops::Range<usize>, comment: String) {
    let insert_at = range
        .clone()
        .find(|&index| matches!(nodes[index], RawGameNode::Variation(_)))
        .unwrap_or(range.end);
    nodes.insert(insert_at, RawGameNode::Comment(comment.into_bytes()));
}

fn coach_command(text: &str) -> String {
    format!("[%{COACH_COMMENT_COMMAND} {}]", encode_coach_comment(text))
}

/// Gives the Coach comment of `range` to `text` (`None` deletes it), keeping everything else of
/// the comments. Returns whether the range had a Coach comment.
fn set_coach_comment(
    nodes: &mut Vec<RawGameNode>,
    range: std::ops::Range<usize>,
    text: Option<&str>,
) -> bool {
    replace_command(
        nodes,
        range,
        |command| coach_comment_of(command).is_some(),
        text.map(coach_command),
    )
}

/// The bare training pause; one with an argument is not Studio's.
fn is_pause_command(command: &CommentCommand<'_>) -> bool {
    command.name == PAUSE_COMMAND && command.tail.is_empty()
}

/// Whether a move's tokens carry the training pause.
fn is_training_paused(nodes: &[RawGameNode]) -> bool {
    nodes.iter().any(|node| match node {
        RawGameNode::Comment(payload) => comment_text(payload)
            .is_some_and(|comment| comment_commands(comment).iter().any(is_pause_command)),
        _ => false,
    })
}

/// Takes every command `matches` names out of the comments of `range` and writes `replacement`
/// before the range's first readable comment, or in a new comment; everything else of the
/// comments stays. Returns whether the range had such a command.
fn replace_command(
    nodes: &mut Vec<RawGameNode>,
    range: std::ops::Range<usize>,
    matches: impl Fn(&CommentCommand<'_>) -> bool,
    mut replacement: Option<String>,
) -> bool {
    let mut had = false;
    let mut emptied = Vec::new();
    for index in range.clone() {
        let RawGameNode::Comment(payload) = &nodes[index] else {
            continue;
        };
        let Some(comment) = comment_text(payload) else {
            continue;
        };
        let mut rewritten = comment.to_owned();
        for command in comment_commands(comment).iter().rev() {
            if matches(command) {
                had = true;
                rewritten = remove_range(&rewritten, command.start, command.end);
            }
        }
        if let Some(command) = replacement.take() {
            rewritten = if rewritten.is_empty() {
                command
            } else {
                format!("{command} {rewritten}")
            };
        }
        if rewritten == comment {
            continue;
        }
        if rewritten.is_empty() {
            emptied.push(index);
        } else {
            nodes[index] = RawGameNode::Comment(rewritten.into_bytes());
        }
    }
    for index in emptied.into_iter().rev() {
        nodes.remove(index);
    }
    // Still here: the range has no readable comment, so nothing was removed from it either.
    if let Some(command) = replacement {
        insert_comment(nodes, range, command);
    }
    had
}

/// Replaces the NAGs of `range` with `symbols`, right after the move, in the order given.
fn set_symbols(
    nodes: &mut Vec<RawGameNode>,
    range: std::ops::Range<usize>,
    symbols: &[String],
    label: &str,
) -> Result<(), EditRefusal> {
    let invalid = |symbol: &str| EditRefusal::InvalidSymbol {
        label: label.to_owned(),
        symbol: symbol.to_owned(),
    };
    if symbols.len() > MAX_SYMBOLS {
        return Err(invalid(&symbols[MAX_SYMBOLS]));
    }
    let mut nags = Vec::with_capacity(symbols.len());
    for symbol in symbols {
        let nag = nag_of(symbol).ok_or_else(|| invalid(symbol))?;
        if !nags.contains(&nag) {
            nags.push(nag);
        }
    }
    let mut kept: Vec<RawGameNode> = Vec::with_capacity(range.len());
    for node in nodes.drain(range.clone()) {
        if !matches!(node, RawGameNode::Nag(_)) {
            kept.push(node);
        }
    }
    let mut replacement: Vec<RawGameNode> = nags
        .into_iter()
        .map(|nag| RawGameNode::Nag(format!("${nag}").into_bytes()))
        .collect();
    replacement.extend(kept);
    nodes.splice(range.start..range.start, replacement);
    Ok(())
}

/// The tokens of a line of `moves` from `position`, with the author's comments after the moves
/// `comments` index; a Coach line (`line_mark`) carries the line mark on its first move. Returns
/// the tokens and the first move.
fn build_line(
    position: &Chess,
    moves: &[String],
    comments: &[(usize, String)],
    author: Author,
    line_mark: bool,
    label: &str,
) -> Result<(Vec<RawGameNode>, Move), EditRefusal> {
    let label = label.to_owned();
    if moves.is_empty() || moves.len() > MAX_VARIATION_PLIES {
        return Err(EditRefusal::VariationTooLong { label });
    }
    let mut texts: Vec<Option<String>> = vec![None; moves.len()];
    for (index, text) in comments {
        let Some(slot) = texts.get_mut(*index) else {
            return Err(EditRefusal::CommentIndex {
                label,
                index: *index,
            });
        };
        let text = match author {
            Author::Player => comment_from(text),
            Author::Coach => normalize_coach_comment(text).map(|text| coach_command(&text)),
        };
        let Some(text) = text else {
            return Err(EditRefusal::InvalidText { label });
        };
        *slot = Some(text);
    }
    if line_mark {
        let mark = format!("[%{COACH_LINE_COMMAND}]");
        texts[0] = Some(match texts[0].take() {
            Some(text) => format!("{mark} {text}"),
            None => mark,
        });
    }
    let mut position = position.clone();
    let mut children = Vec::with_capacity(moves.len() * 2);
    let mut first = None;
    for (index, san) in moves.iter().enumerate() {
        let illegal = || EditRefusal::IllegalMove {
            label: label.clone(),
            index,
            san: san.clone(),
        };
        let mv = parse_san(&position, san).ok_or_else(illegal)?;
        let byte = encode_move(&mv, &position).map_err(|_| illegal())?;
        first.get_or_insert_with(|| mv.clone());
        let stored_san =
            shakmaty::san::SanPlus::from_move_and_play_unchecked(&mut position, &mv).to_string();
        children.push(RawGameNode::Move {
            byte,
            san: stored_san,
        });
        if let Some(text) = &texts[index] {
            children.push(RawGameNode::Comment(text.as_bytes().to_vec()));
        }
    }
    let first = first.ok_or(EditRefusal::VariationTooLong {
        label: label.clone(),
    })?;
    Ok((children, first))
}

/// Adds a variation to the fork of the move named: beside the alternatives stored after the
/// fork's continuation move, never inside the line named.
fn add_variation(
    nodes: &mut Vec<RawGameNode>,
    target: &Located,
    author: Author,
    comment_before: Option<&str>,
    moves: &[String],
    comments: &[(usize, String)],
) -> Result<(), EditRefusal> {
    let label = target.label();
    let (mut children, first) = build_line(
        &target.before,
        moves,
        comments,
        author,
        author == Author::Coach,
        &label,
    )?;
    if comment_before.is_some() {
        set_comment_before(&mut children, comment_before, label.clone())?;
    }
    let Some(list) = list_at(nodes, &target.fork_path) else {
        return Err(EditRefusal::NotEditable);
    };
    for (path, index) in fork_moves(list, &target.fork_path, target.fork_index) {
        let taken = list_at(nodes, &path).and_then(|list| match &list[index] {
            RawGameNode::Move { byte, .. } => decode_move(*byte, &target.before),
            _ => None,
        });
        if taken.as_ref() == Some(&first) {
            return Err(EditRefusal::Collision {
                label,
                san: moves[0].clone(),
            });
        }
    }
    let Some(list) = list_at_mut(nodes, &target.fork_path) else {
        return Err(EditRefusal::NotEditable);
    };
    insert_variation(list, target.fork_index, children);
    Ok(())
}

/// Puts a new variation into the fork of the move at `index`, after its existing variations.
fn insert_variation(list: &mut Vec<RawGameNode>, index: usize, children: Vec<RawGameNode>) {
    let range = region(list, index);
    let insert_at = range
        .clone()
        .rev()
        .find(|&at| matches!(list[at], RawGameNode::Variation(_)))
        .map_or(range.end, |at| at + 1);
    list.insert(insert_at, RawGameNode::Variation(children));
}

/// Adds a line from the game's start (see [`CommentOperation::AddLine`]).
fn add_line(
    nodes: &mut Vec<RawGameNode>,
    start: &Chess,
    author: Author,
    moves: &[String],
    comments: &[(usize, String)],
) -> Result<Result<Place, EditRefusal>, Error> {
    let label = line_label(START_LABEL, moves);
    let mut position = start.clone();
    let mut wanted = Vec::with_capacity(moves.len());
    for (index, san) in moves.iter().enumerate() {
        let Some(mv) = parse_san(&position, numbered_step(san).0) else {
            return Ok(Err(EditRefusal::IllegalLineMove {
                index,
                san: san.clone(),
            }));
        };
        position.play_unchecked(&mv);
        wanted.push(mv);
    }
    if let Some((index, _)) = comments.iter().find(|(index, _)| *index >= moves.len()) {
        return Ok(Err(EditRefusal::CommentIndex {
            label,
            index: *index,
        }));
    }
    // Follow the stored moves: from the first move of the game, then from the next move of the
    // line last followed, each time among that move and its alternatives.
    let mut position = start.clone();
    let mut current: Option<(Vec<usize>, usize)> = None;
    let mut fork = None;
    let mut followed = 0;
    while followed < wanted.len() {
        let next = match &current {
            None => first_move(nodes).map(|index| (Vec::new(), index)),
            Some((path, index)) => {
                let list = list_at(nodes, path).ok_or(Error::StaleGame)?;
                next_move(list, *index).map(|next| (path.clone(), next))
            }
        };
        let Some((path, index)) = next else {
            break;
        };
        let (found, _) = fork_matches(nodes, &path, index, &position, &wanted[followed])?;
        let number = numbered_step(&moves[followed]).1;
        let label = || line_label(START_LABEL, &moves[..=followed]);
        let (step_path, step_index) = match choose_line(nodes, found, number, label)? {
            Ok(Some((path, index, ..))) => (path, index),
            Ok(None) => {
                fork = Some((path, index));
                break;
            }
            Err(refusal) => return Ok(Err(refusal)),
        };
        position.play_unchecked(&wanted[followed]);
        current = Some((step_path, step_index));
        followed += 1;
    }
    if let Some((index, _)) = comments.iter().find(|(index, _)| *index < followed) {
        return Ok(Err(EditRefusal::KnownMoveComment { index: *index }));
    }
    // Only a move that is there has a number.
    if let Some(index) =
        (followed..moves.len()).find(|&index| numbered_step(&moves[index]).1.is_some())
    {
        return Ok(Err(EditRefusal::NoSuchLine {
            label: line_label(START_LABEL, &moves[..=index]),
            count: 0,
        }));
    }
    if followed == wanted.len() {
        return Ok(Ok(Place::Unread));
    }
    let new_comments: Vec<(usize, String)> = comments
        .iter()
        .map(|(index, text)| (index - followed, text.clone()))
        .collect();
    // A Coach line that opens a variation carries the line mark; one that goes on does not.
    let line_mark = fork.is_some() && author == Author::Coach;
    let built = build_line(
        &position,
        &moves[followed..],
        &new_comments,
        author,
        line_mark,
        &label,
    );
    let (children, _) = match built {
        Ok(built) => built,
        Err(refusal) => return Ok(Err(refusal)),
    };
    match fork {
        Some((path, index)) => {
            let list = list_at_mut(nodes, &path).ok_or(Error::StaleGame)?;
            insert_variation(list, index, children);
        }
        None => {
            let list = match &current {
                None => nodes,
                Some((path, _)) => list_at_mut(nodes, path).ok_or(Error::StaleGame)?,
            };
            list.extend(children);
        }
    }
    Ok(Ok(Place::Unread))
}

/// The player's comment texts among `nodes`, one per line.
fn player_text(nodes: &[RawGameNode]) -> String {
    nodes
        .iter()
        .filter_map(|node| match node {
            RawGameNode::Comment(payload) => comment_text(payload),
            _ => None,
        })
        .map(|comment| split_comment(comment).text)
        .filter(|text| !text.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

/// The annotations in `range` of `list` (a move's region), as the Coach reads them back, with the
/// fork's other lines given as `variations`.
fn annotations_in(
    list: &[RawGameNode],
    range: std::ops::Range<usize>,
    label: String,
    line: Vec<String>,
    comment_before: Option<String>,
    variations: Vec<String>,
    continues: String,
) -> MoveAnnotations {
    let mut coach_comment = None;
    let mut symbols = Vec::new();
    for node in &list[range.clone()] {
        match node {
            RawGameNode::Comment(payload) => {
                if coach_comment.is_none() {
                    coach_comment =
                        comment_text(payload).and_then(|text| split_comment(text).coach);
                }
            }
            RawGameNode::Nag(payload) => symbols.push(symbol_of(payload)),
            RawGameNode::Variation(_) | RawGameNode::Move { .. } => {}
        }
    }
    MoveAnnotations {
        training_paused: is_training_paused(&list[range.clone()]),
        label,
        line,
        comment_before,
        comment: player_text(&list[range]),
        coach_comment,
        symbols,
        variations,
        continues,
    }
}

/// The moves of a token list from `from` on, in SAN.
fn line_text(list: &[RawGameNode], from: usize) -> String {
    list[from..]
        .iter()
        .filter_map(|node| match node {
            RawGameNode::Move { san, .. } => Some(san.as_str()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// The annotations of every place, once each, resolved in the edited game; a place a later
/// operation deleted is left out.
fn annotations_of(
    nodes: &[RawGameNode],
    start: &Chess,
    places: &[Place],
) -> Result<Vec<MoveAnnotations>, Error> {
    let mut touched = Vec::new();
    let mut seen: Vec<Option<(Vec<usize>, usize)>> = Vec::new();
    for place in places {
        match place {
            Place::Start => {
                if seen.contains(&None) {
                    continue;
                }
                seen.push(None);
                touched.push(annotations_in(
                    nodes,
                    start_region(nodes),
                    START_LABEL.to_owned(),
                    Vec::new(),
                    None,
                    Vec::new(),
                    String::new(),
                ));
            }
            Place::Unread => {}
            Place::At(at) => {
                let Ok(found) = locate(nodes, start, at)? else {
                    continue;
                };
                let key = Some((found.path.clone(), found.index));
                if seen.contains(&key) {
                    continue;
                }
                seen.push(key);
                let list = list_at(nodes, &found.path).ok_or(Error::StaleGame)?;
                let continues = if found.path.is_empty() {
                    String::new()
                } else {
                    line_text(list, found.index + 1)
                };
                // The lines stored after the move: its alternatives, nested ones included.
                let mut variations = Vec::new();
                for (path, first) in fork_moves(list, &found.path, found.index)
                    .into_iter()
                    .skip(1)
                {
                    let line = list_at(nodes, &path).ok_or(Error::StaleGame)?;
                    variations.push(line_text(line, first));
                }
                touched.push(annotations_in(
                    list,
                    region(list, found.index),
                    found.main_label.clone(),
                    found.line.clone(),
                    found
                        .is_line_start()
                        .then(|| player_text(&list[start_region(list)])),
                    variations,
                    continues,
                ));
            }
        }
    }
    Ok(touched)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::encoding::{decode_game_to_movetext, encode_comment};
    use shakmaty::{fen::Fen, CastlingMode};

    /// Encodes movetext the way the importer does (moves, comments, NAGs, variations).
    fn stream(start: &Chess, tokens: &[&str]) -> Vec<u8> {
        let mut out = Vec::new();
        let mut stack = vec![(start.clone(), None::<Chess>)];
        for token in tokens {
            match *token {
                "(" => {
                    let (current, previous) = stack.last().unwrap().clone();
                    out.push(crate::db::encoding::VARIATION_START_MARKER);
                    stack.push((previous.unwrap_or(current), None));
                }
                ")" => {
                    out.push(crate::db::encoding::VARIATION_END_MARKER);
                    stack.pop();
                }
                t if t.starts_with('{') => encode_comment(&t[1..t.len() - 1], &mut out),
                t if t.starts_with('$') => crate::db::encoding::encode_nag(t, &mut out),
                san => {
                    let (position, previous) = stack.last_mut().unwrap();
                    let mv = parse_san(position, san).unwrap();
                    out.push(encode_move(&mv, position).unwrap());
                    *previous = Some(position.clone());
                    position.play_unchecked(&mv);
                }
            }
        }
        out
    }

    fn at(number: u32, side: Color, san: &str) -> MoveRef {
        MoveRef {
            move_number: number,
            side,
            san: san.to_owned(),
            line: Vec::new(),
        }
    }

    fn at_line(number: u32, side: Color, san: &str, line: &[&str]) -> MoveRef {
        MoveRef {
            line: line.iter().map(|san| (*san).to_owned()).collect(),
            ..at(number, side, san)
        }
    }

    fn render(start_fen: &str, bytes: &[u8]) -> String {
        decode_game_to_movetext(bytes, start_fen.parse::<Fen>().unwrap()).unwrap()
    }

    fn edit(
        start: &Chess,
        bytes: &[u8],
        ops: &[CommentOperation],
    ) -> Result<EditedGame, EditRefusal> {
        edit_game(bytes, start, ops, &CancellationToken::new()).unwrap()
    }

    fn player(at: MoveRef, text: &str) -> CommentOperation {
        CommentOperation::SetComment {
            at,
            author: Author::Player,
            text: text.to_owned(),
        }
    }

    fn coach(at: MoveRef, text: &str) -> CommentOperation {
        CommentOperation::SetComment {
            at,
            author: Author::Coach,
            text: text.to_owned(),
        }
    }

    fn add(at: MoveRef, author: Author, moves: &[&str]) -> CommentOperation {
        CommentOperation::AddVariation {
            at,
            author,
            comment_before: None,
            moves: moves.iter().map(|san| (*san).to_owned()).collect(),
            comments: Vec::new(),
        }
    }

    fn before(at: MoveRef, text: Option<&str>) -> CommentOperation {
        CommentOperation::SetCommentBefore {
            at,
            text: text.map(str::to_owned),
        }
    }

    const START: &str = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

    #[derive(serde::Deserialize)]
    struct Cases {
        valid: Vec<ValidCase>,
        invalid: Vec<String>,
    }
    #[derive(serde::Deserialize)]
    struct ValidCase {
        text: String,
        normalized: String,
        body: String,
    }

    /// The shared cases (`src/utils/coach/coachCommentCases.json`) of the Coach comment encoding.
    #[test]
    fn the_coach_comment_codec_matches_the_shared_cases() {
        let cases: Cases = serde_json::from_str(include_str!(
            "../../../src/utils/coach/coachCommentCases.json"
        ))
        .unwrap();
        for case in cases.valid {
            let normalized = normalize_coach_comment(&case.text).unwrap();
            assert_eq!(normalized, case.normalized, "{}", case.text);
            assert_eq!(encode_coach_comment(&normalized), case.body);
            assert_eq!(
                decode_coach_comment(&case.body).as_deref(),
                Some(case.normalized.as_str())
            );
        }
        for body in cases.invalid {
            assert_eq!(decode_coach_comment(&body), None, "{body}");
        }
    }

    #[test]
    fn the_players_comment_is_rewritten_keeping_its_commands_and_the_coachs_comment() {
        let start = Chess::default();
        let bytes = stream(
            &start,
            &[
                "e4",
                "$1",
                "{mine [%crcoach Old%5B1%5D.] [%clk 0:01:00]}",
                "(",
                "d4",
                ")",
                "e5",
            ],
        );
        let e4 = || at(1, Color::White, "e4");
        let edited = edit(&start, &bytes, &[player(e4(), "mine.  And\r\nmore!")]).unwrap();
        assert!(edited.changed);
        assert_eq!(
            render(START, &edited.moves),
            "1. e4! {[%crcoach Old%5B1%5D.] [%clk 0:01:00] mine. And\nmore!} (1. d4) 1... e5"
        );
        assert_eq!(
            edited.touched,
            vec![MoveAnnotations {
                label: "1. e4".into(),
                line: vec![],
                comment_before: None,
                comment: "mine. And\nmore!".into(),
                coach_comment: Some("Old[1].".into()),
                symbols: vec!["!".into()],
                training_paused: false,
                variations: vec!["d4".into()],
                continues: String::new(),
            }]
        );
        let removed = edit(
            &start,
            &edited.moves,
            &[CommentOperation::RemoveComment {
                at: e4(),
                author: Author::Player,
            }],
        )
        .unwrap();
        assert_eq!(
            render(START, &removed.moves),
            "1. e4! {[%crcoach Old%5B1%5D.] [%clk 0:01:00]} (1. d4) 1... e5"
        );
        assert_eq!(
            edit(
                &start,
                &removed.moves,
                &[CommentOperation::RemoveComment {
                    at: e4(),
                    author: Author::Player,
                }]
            ),
            Err(EditRefusal::NoComment {
                label: "1. e4".into()
            })
        );
        // A comment that held only text goes; writing on a bare move adds one before the
        // variations; writing the same text again changes nothing.
        let plain = stream(&start, &["e4", "{only text}", "(", "d4", ")", "e5"]);
        let cleared = edit(
            &start,
            &plain,
            &[CommentOperation::RemoveComment {
                at: e4(),
                author: Author::Player,
            }],
        )
        .unwrap();
        assert_eq!(render(START, &cleared.moves), "1. e4 (1. d4) 1... e5");
        let added = edit(&start, &cleared.moves, &[player(e4(), "New.")]).unwrap();
        assert_eq!(render(START, &added.moves), "1. e4 {New.} (1. d4) 1... e5");
        assert!(
            !edit(&start, &added.moves, &[player(e4(), "New.")])
                .unwrap()
                .changed
        );
    }

    #[test]
    fn the_coachs_comment_is_written_replaced_and_deleted_keeping_the_players() {
        let start = Chess::default();
        let e4 = || at(1, Color::White, "e4");
        let bare = stream(&start, &["e4", "(", "d4", ")", "e5"]);
        let written = edit(&start, &bare, &[coach(e4(), "Takes the centre {now}.")]).unwrap();
        assert_eq!(
            render(START, &written.moves),
            "1. e4 {[%crcoach Takes the centre %7Bnow%7D.]} (1. d4) 1... e5"
        );
        let with_mine = stream(
            &start,
            &[
                "e4",
                "{mine [%clk 0:01:00]}",
                "{[%crcoach Old.] second}",
                "e5",
            ],
        );
        let replaced = edit(&start, &with_mine, &[coach(e4(), "New.")]).unwrap();
        assert_eq!(
            render(START, &replaced.moves),
            "1. e4 {[%crcoach New.] mine [%clk 0:01:00]} {second} e5"
        );
        assert_eq!(replaced.touched[0].comment, "mine\nsecond");
        assert_eq!(replaced.touched[0].coach_comment.as_deref(), Some("New."));
        let removed = edit(
            &start,
            &replaced.moves,
            &[CommentOperation::RemoveComment {
                at: e4(),
                author: Author::Coach,
            }],
        )
        .unwrap();
        assert_eq!(
            render(START, &removed.moves),
            "1. e4 {mine [%clk 0:01:00]} {second} e5"
        );
        let only = edit(
            &start,
            &written.moves,
            &[CommentOperation::RemoveComment {
                at: e4(),
                author: Author::Coach,
            }],
        )
        .unwrap();
        assert_eq!(render(START, &only.moves), "1. e4 (1. d4) 1... e5");
        assert_eq!(
            edit(
                &start,
                &only.moves,
                &[CommentOperation::RemoveComment {
                    at: e4(),
                    author: Author::Coach,
                }]
            ),
            Err(EditRefusal::NoComment {
                label: "1. e4".into()
            })
        );
    }

    #[test]
    fn the_comment_before_the_first_move_is_the_players() {
        let start = Chess::default();
        let bytes = stream(&start, &["{[%evp 0,1] old}", "e4", "e5"]);
        let edited = edit(
            &start,
            &bytes,
            &[CommentOperation::SetGameComment {
                text: Some("A sharp game.".into()),
            }],
        )
        .unwrap();
        assert_eq!(
            render(START, &edited.moves),
            "{[%evp 0,1] A sharp game.} 1. e4 e5"
        );
        assert_eq!(edited.touched[0].label, "start");
        let removed = edit(
            &start,
            &edited.moves,
            &[CommentOperation::SetGameComment { text: None }],
        )
        .unwrap();
        assert_eq!(render(START, &removed.moves), "{[%evp 0,1]} 1. e4 e5");
    }

    #[test]
    fn the_comment_before_a_variation_is_edited_apart_from_the_one_after_its_first_move() {
        let start = Chess::default();
        let bytes = stream(
            &start,
            &[
                "e4",
                "e5",
                "(",
                "{spez. Vorb}",
                "c5",
                "$5",
                "{[%crpause] [%cal Gc7c5] [%eval 0.30] sharp [%crcoach Good.]}",
                "Nf3",
                "(",
                "{quiet}",
                "Nc3",
                ")",
                ")",
                "Nf3",
            ],
        );
        let c5 = || at_line(1, Color::Black, "e5", &["c5"]);
        let edited = edit(
            &start,
            &bytes,
            &[before(c5(), Some("Specific preparation:"))],
        )
        .unwrap();
        // Only the label differs: the game reads as it did with the old label put back.
        let written = render(START, &edited.moves);
        assert!(written.contains("({Specific preparation:} 1... c5"));
        assert_eq!(
            written.replace("Specific preparation:", "spez. Vorb"),
            render(START, &bytes)
        );
        let place = &edited.touched[0];
        assert_eq!(edited.touched.len(), 1);
        assert_eq!(
            place.comment_before.as_deref(),
            Some("Specific preparation:")
        );
        assert_eq!(place.comment, "sharp");
        assert_eq!(place.coach_comment.as_deref(), Some("Good."));
        assert!(place.training_paused);
        // The comment after the move leaves the one before it alone.
        let after = edit(&start, &bytes, &[player(c5(), "scharf")]).unwrap();
        assert_eq!(
            render(START, &after.moves).replace("scharf", "sharp"),
            render(
                START,
                &edit(&start, &bytes, &[player(c5(), "sharp")])
                    .unwrap()
                    .moves
            )
        );
        assert_eq!(
            after.touched[0].comment_before.as_deref(),
            Some("spez. Vorb")
        );
        // A variation inside the variation has its own.
        let nested = edit(
            &start,
            &bytes,
            &[before(
                at_line(1, Color::Black, "e5", &["c5", "Nc3"]),
                Some("Closed:"),
            )],
        )
        .unwrap();
        assert_eq!(
            render(START, &nested.moves).replace("Closed:", "quiet"),
            render(START, &bytes)
        );
        // Deleting takes the comment away; there is none to delete twice.
        let deleted = edit(&start, &bytes, &[before(c5(), None)]).unwrap();
        assert_eq!(
            render(START, &deleted.moves),
            render(START, &bytes).replace("{spez. Vorb} ", "")
        );
        assert_eq!(deleted.touched[0].comment_before.as_deref(), Some(""));
        assert_eq!(
            edit(&start, &deleted.moves, &[before(c5(), None)]),
            Err(EditRefusal::NoComment {
                label: "1... e5, line c5".into()
            })
        );
        // Written again on the bare variation, it is back in its place.
        let again = edit(&start, &deleted.moves, &[before(c5(), Some("spez. Vorb"))]).unwrap();
        assert_eq!(again.moves, bytes);
    }

    #[test]
    fn a_rewritten_comment_before_a_variation_keeps_its_markup_and_only_its_first_move_has_one() {
        let start = Chess::default();
        let bytes = stream(
            &start,
            &["e4", "(", "{[%evp 0,1] [#] old}", "d4", "d5", ")", "e5"],
        );
        let edited = edit(
            &start,
            &bytes,
            &[before(at_line(1, Color::White, "e4", &["d4"]), Some("new"))],
        )
        .unwrap();
        assert_eq!(
            render(START, &edited.moves),
            "1. e4 ({[%evp 0,1] [#] new} 1. d4 d5) 1... e5"
        );
        for not_first in [
            at(1, Color::White, "e4"),
            at(1, Color::Black, "e5"),
            at_line(1, Color::White, "e4", &["d4", "d5"]),
        ] {
            assert!(matches!(
                edit(&start, &bytes, &[before(not_first, Some("x"))]),
                Err(EditRefusal::NoCommentBefore { .. })
            ));
        }
        assert!(matches!(
            edit(
                &start,
                &bytes,
                &[before(
                    at_line(1, Color::White, "e4", &["d4"]),
                    Some("a } b")
                )]
            ),
            Err(EditRefusal::InvalidText { .. })
        ));
    }

    #[test]
    fn a_variation_is_added_with_a_comment_before_it() {
        let start = Chess::default();
        let bytes = stream(&start, &["e4", "e5"]);
        let with = |text: &str| CommentOperation::AddVariation {
            at: at(1, Color::White, "e4"),
            author: Author::Player,
            comment_before: Some(text.into()),
            moves: vec!["d4".into(), "d5".into()],
            comments: vec![(0, "solid".into())],
        };
        let added = edit(&start, &bytes, &[with("Quieter:")]).unwrap();
        assert_eq!(
            render(START, &added.moves),
            "1. e4 ({Quieter:} 1. d4 {solid} d5) 1... e5"
        );
        assert!(matches!(
            edit(&start, &bytes, &[with("a [%clk 0:01:00]")]),
            Err(EditRefusal::InvalidText { .. })
        ));
    }

    #[test]
    fn a_training_pause_is_written_and_taken_off_keeping_the_rest_of_the_comments() {
        let start = Chess::default();
        let pause = |at: MoveRef, paused| CommentOperation::SetTrainingPause { at, paused };
        let nf3 = || at_line(1, Color::Black, "e5", &["c5", "Nf3"]);
        let game = stream(
            &start,
            &[
                "e4",
                "e5",
                "(",
                "c5",
                "Nf3",
                "{[%crname Old] Mine [%crcoach Fine.]}",
                "d6",
                ")",
            ],
        );
        let edited = edit(&start, &game, &[pause(nf3(), true)]).unwrap();
        assert!(edited.changed && edited.touched[0].training_paused);
        assert_eq!(edited.touched[0].comment, "Mine");
        let text = render(START, &edited.moves);
        assert!(
            text.contains("2. Nf3 {[%crpause] [%crname Old] Mine [%crcoach Fine.]}"),
            "{text}"
        );
        // Paused already: nothing changes. The move below carries no pause of its own.
        assert!(
            !edit(&start, &edited.moves, &[pause(nf3(), true)])
                .unwrap()
                .changed
        );
        let below = at_line(1, Color::Black, "e5", &["c5", "Nf3", "d6"]);
        let refusal = edit(&start, &edited.moves, &[pause(below, false)]).unwrap_err();
        assert!(refusal
            .text()
            .contains("name the move that carries [%crpause]"));
        let resumed = edit(&start, &edited.moves, &[pause(nf3(), false)]).unwrap();
        assert_eq!(resumed.moves, game);
        assert!(!resumed.touched[0].training_paused);

        // A move without a comment gets one of its own, which goes again with the pause.
        let bare = edit(&start, &game, &[pause(at(1, Color::White, "e4"), true)]).unwrap();
        assert!(render(START, &bare.moves).starts_with("1. e4 {[%crpause]}"));
        let back = edit(
            &start,
            &bare.moves,
            &[pause(at(1, Color::White, "e4"), false)],
        )
        .unwrap();
        assert_eq!(back.moves, game);

        // Only the bare command is a pause; one with an argument is kept as it is.
        let other = stream(&start, &["e4", "{[%crpause x]}", "e5"]);
        let e4 = || at(1, Color::White, "e4");
        assert!(edit(&start, &other, &[pause(e4(), false)]).is_err());
        let both = edit(&start, &other, &[pause(e4(), true)]).unwrap();
        assert!(render(START, &both.moves).contains("{[%crpause] [%crpause x]}"));
        let kept = edit(&start, &both.moves, &[pause(e4(), false)]).unwrap();
        assert_eq!(kept.moves, other);
    }

    #[test]
    fn symbols_are_replaced_and_cleared() {
        let start = Chess::default();
        let bytes = stream(&start, &["e4", "$2", "$14", "e5"]);
        let set = |symbols: &[&str]| CommentOperation::SetSymbols {
            at: at(1, Color::White, "e4"),
            symbols: symbols.iter().map(|s| (*s).to_owned()).collect(),
        };
        let edited = edit(&start, &bytes, &[set(&["!?", "$18", "!?"])]).unwrap();
        assert_eq!(edited.touched[0].symbols, vec!["!?", "+-"]);
        let cleared = edit(&start, &edited.moves, &[set(&[])]).unwrap();
        assert_eq!(render(START, &cleared.moves), "1. e4 e5");
        assert!(matches!(
            edit(&start, &bytes, &[set(&["?!?"])]),
            Err(EditRefusal::InvalidSymbol { .. })
        ));
    }

    #[test]
    fn a_move_inside_a_variation_is_reached_by_its_line_and_reads_back_apart_from_the_main_line() {
        let start = Chess::default();
        let bytes = stream(
            &start,
            &[
                "e4", "e5", "(", "c5", "Nf3", "(", "Nc3", ")", "d6", ")", "Nf3", "Nc6",
            ],
        );
        let e5 = |line: &[&str]| at_line(1, Color::Black, "e5", line);
        let edited = edit(
            &start,
            &bytes,
            &[
                player(at(2, Color::White, "Nf3"), "Main."),
                coach(e5(&["c5", "Nf3"]), "In the line."),
                player(e5(&["c5", "Nc3"]), "Deeper."),
            ],
        )
        .unwrap();
        assert_eq!(
            render(START, &edited.moves),
            "1. e4 e5 (1... c5 2. Nf3 {[%crcoach In the line.]} (2. Nc3 {Deeper.}) 2... d6) \
             2. Nf3 {Main.} Nc6"
        );
        let labels: Vec<_> = edited
            .touched
            .iter()
            .map(|place| {
                (
                    place.label.clone(),
                    place.line.clone(),
                    place.continues.clone(),
                )
            })
            .collect();
        assert_eq!(
            labels,
            vec![
                ("2. Nf3".into(), vec![], String::new()),
                (
                    "1... e5".into(),
                    vec!["c5".to_owned(), "Nf3".to_owned()],
                    "d6".into()
                ),
                (
                    "1... e5".into(),
                    vec!["c5".to_owned(), "Nc3".to_owned()],
                    String::new()
                ),
            ]
        );
        // The line may start with the move played and walk on through the main line.
        let through = edit(
            &start,
            &bytes,
            &[player(e5(&["e5", "Nf3"]), "Same as 2. Nf3.")],
        )
        .unwrap();
        assert!(render(START, &through.moves).contains("2. Nf3 {Same as 2. Nf3.} Nc6"));
        assert_eq!(
            edit(&start, &bytes, &[player(e5(&["c5", "Nf3", "e6"]), "x")]),
            Err(EditRefusal::MoveNotFound {
                label: "1... e5, line c5 Nf3 e6".into()
            })
        );
    }

    #[test]
    fn a_line_matching_two_variations_is_refused_with_their_numbered_lines() {
        let start = Chess::default();
        let bytes = stream(
            &start,
            &["e4", "e5", "(", "c5", ")", "(", "c5", "Nf3", ")", "Nf3"],
        );
        assert_eq!(
            edit(
                &start,
                &bytes,
                &[player(at_line(1, Color::Black, "e5", &["c5"]), "x")]
            ),
            Err(EditRefusal::Ambiguous {
                label: "1... e5, line c5".into(),
                lines: vec!["c5[1]".into(), "c5[2] Nf3".into()],
            })
        );
        let long = [
            "e4", "e5", "(", "c5", ")", "(", "c5", "Nf3", "d6", "d4", "cxd4", "Nxd4", "Nf6", "Nc3",
            "a6", "Be2", "e5", "Nb3", "Be7", ")",
        ];
        let refusal = edit(
            &start,
            &stream(&start, &long),
            &[player(at_line(1, Color::Black, "e5", &["c5", "Nf3"]), "x")],
        )
        .unwrap_err()
        .text();
        assert!(
            refusal.contains("c5[1]; c5[2] Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6 Be2 e5 Nb3 …."),
            "{refusal}"
        );
    }

    #[test]
    fn a_refusal_lists_the_first_same_lines_and_says_that_there_are_more() {
        let start = Chess::default();
        let listed = |count: usize| {
            let mut tokens = vec!["e4", "e5"];
            for _ in 0..count {
                tokens.extend(["(", "c5", ")"]);
            }
            match edit(
                &start,
                &stream(&start, &tokens),
                &[player(at_line(1, Color::Black, "e5", &["c5"]), "x")],
            ) {
                Err(EditRefusal::Ambiguous { lines, .. }) => lines,
                other => panic!("{other:?}"),
            }
        };
        let six = ["c5[1]", "c5[2]", "c5[3]", "c5[4]", "c5[5]", "c5[6]"];
        assert_eq!(listed(6), six);
        assert_eq!(listed(7), [&six[..], &["…"]].concat());
    }

    /// The fork of the reported game in small: a line, one nested in it, and a third, all with the
    /// same first move.
    const SAME_MOVES: [&str; 17] = [
        "e4", "e5", "(", "c5", "(", "c5", "Nc3", ")", "Nf3", ")", "(", "c5", "Nf3", "d6", ")",
        "Nf3", "Nc6",
    ];

    #[test]
    fn a_numbered_step_names_one_of_the_lines_that_start_with_the_same_move() {
        let start = Chess::default();
        let bytes = stream(&start, &SAME_MOVES);
        let place = |line: &[&str]| at_line(1, Color::Black, "e5", line);
        // The numbers go by the text: the line nested in the first one is the second.
        let original = render(START, &bytes);
        let starts: Vec<usize> = original
            .match_indices("1... c5")
            .map(|(at, _)| at)
            .collect();
        assert_eq!(starts.len(), 3, "{original}");
        for (step, at) in ["c5[1]", "c5[2]", "c5[3]"].into_iter().zip(starts) {
            let edited = edit(&start, &bytes, &[before(place(&[step]), Some("Here:"))]).unwrap();
            let mut expected = original.clone();
            expected.insert_str(at, "{Here:} ");
            assert_eq!(render(START, &edited.moves), expected);
            // It reads back at the line it was written to, under the same name.
            assert_eq!(edited.touched.len(), 1);
            assert_eq!(edited.touched[0].line, [step]);
            assert_eq!(edited.touched[0].comment_before.as_deref(), Some("Here:"));
        }
        // Deeper moves are reached through the numbered step, and every kind of edit follows it.
        let edited = edit(
            &start,
            &bytes,
            &[
                player(place(&["c5[3]", "Nf3", "d6"]), "Third."),
                CommentOperation::ContinueVariation {
                    at: place(&["c5[2]", "Nc3"]),
                    author: Author::Player,
                    moves: vec!["Nc6".into()],
                    comments: Vec::new(),
                },
            ],
        )
        .unwrap();
        let lines: Vec<_> = edited.touched.iter().map(|at| at.line.join(" ")).collect();
        assert_eq!(lines, ["c5[3] Nf3 d6", "c5[2] Nc3"]);
        assert_eq!(edited.touched[0].comment, "Third.");
        assert_eq!(edited.touched[1].continues, "Nc6");
    }

    #[test]
    fn a_number_without_its_line_is_refused_and_a_single_line_takes_the_number_one() {
        let start = Chess::default();
        let bytes = stream(&start, &SAME_MOVES);
        let write = |line: &[&str]| {
            edit(
                &start,
                &bytes,
                &[player(at_line(1, Color::Black, "e5", line), "x")],
            )
        };
        for step in ["c5[0]", "c5[4]"] {
            assert_eq!(
                write(&[step]),
                Err(EditRefusal::NoSuchLine {
                    label: format!("1... e5, line {step}"),
                    count: 3
                })
            );
        }
        for step in ["d5[1]", "c5[x]", "c5[]"] {
            assert!(
                matches!(write(&[step]), Err(EditRefusal::MoveNotFound { .. })),
                "{step}"
            );
        }
        assert_eq!(
            write(&["c5[3]", "Nf3[1]"]).unwrap().touched[0].line,
            ["c5[3]", "Nf3"]
        );
    }

    #[test]
    fn one_of_two_same_lines_is_deleted_only_in_a_write_of_its_own() {
        let start = Chess::default();
        let bytes = stream(&start, &SAME_MOVES);
        let place = |line: &[&str]| at_line(1, Color::Black, "e5", line);
        let remove = |line: &[&str]| CommentOperation::RemoveVariation { at: place(line) };
        let edited = edit(&start, &bytes, &[remove(&["c5[3]"])]).unwrap();
        assert_eq!(edited.touched[0].variations, ["c5 Nf3", "c5 Nc3"]);
        for batch in [
            vec![remove(&["c5[1]"]), remove(&["c5[2]"])],
            vec![player(place(&["c5[2]"]), "x"), remove(&["c5[1]"])],
            // The number may stand on the other edit alone.
            vec![player(place(&["c5[2]"]), "x"), remove(&["d5"])],
        ] {
            assert_eq!(
                edit(&start, &bytes, &batch),
                Err(EditRefusal::NumberedWithDeletion)
            );
        }
    }

    /// A variation that repeats the line's own next move: that move is the first of them.
    #[test]
    fn a_variation_beside_a_repeated_continuation_reads_back() {
        let start = Chess::default();
        let bytes = stream(
            &start,
            &[
                "e4", "e5", "(", "c5", "Nf3", "(", "Nf3", "d6", ")", "e6", ")",
            ],
        );
        let at = at_line(1, Color::Black, "e5", &["c5", "Nf3[2]"]);
        let edited = edit(&start, &bytes, &[add(at, Author::Player, &["Nc3"])]).unwrap();
        assert_eq!(edited.touched[0].line, ["c5", "Nf3[1]"]);
        assert_eq!(edited.touched[0].variations, ["Nf3 d6", "Nc3"]);
    }

    #[test]
    fn a_variation_is_added_to_its_fork_marked_by_its_author_and_never_overwrites() {
        let start = Chess::default();
        let bytes = stream(&start, &["e4", "e5", "(", "c5", "Nf3", ")", "Nf3"]);
        let e5 = |line: &[&str]| at_line(1, Color::Black, "e5", line);
        let coach_line = CommentOperation::AddVariation {
            at: e5(&[]),
            author: Author::Coach,
            comment_before: None,
            moves: vec!["e6".into(), "d4".into()],
            comments: vec![(0, "The French.".into()), (1, "Centre.".into())],
        };
        let edited = edit(&start, &bytes, &[coach_line]).unwrap();
        assert_eq!(
            render(START, &edited.moves),
            "1. e4 e5 (1... c5 2. Nf3) (1... e6 {[%crcoachline] [%crcoach The French.]} 2. d4 \
             {[%crcoach Centre.]}) 2. Nf3"
        );
        assert_eq!(edited.touched[0].variations, vec!["c5 Nf3", "e6 d4"]);
        // Named at a variation's first move, the line goes beside it, not inside it.
        let beside = edit(&start, &bytes, &[add(e5(&["c5"]), Author::Player, &["d5"])]).unwrap();
        assert_eq!(
            render(START, &beside.moves),
            "1. e4 e5 (1... c5 2. Nf3) (1... d5) 2. Nf3"
        );
        assert_eq!(beside.touched[0].label, "1... e5");
        assert!(beside.touched[0].line.is_empty());
        // A dictated line has no mark and plain comments.
        let dictated = edit(
            &start,
            &bytes,
            &[CommentOperation::AddVariation {
                at: e5(&[]),
                author: Author::Player,
                comment_before: None,
                moves: vec!["d6".into()],
                comments: vec![(0, "My idea.".into())],
            }],
        )
        .unwrap();
        assert!(render(START, &dictated.moves).contains("(1... d6 {My idea.})"));
        // A line starting with the move played, or with a line's first move, is refused.
        for (named, first) in [(e5(&[]), "e5"), (e5(&[]), "c5"), (e5(&["c5"]), "e5")] {
            assert!(
                matches!(
                    edit(&start, &bytes, &[add(named, Author::Coach, &[first])]),
                    Err(EditRefusal::Collision { .. })
                ),
                "{first}"
            );
        }
        // Inside a line: an alternative to its second move.
        let inner = edit(
            &start,
            &bytes,
            &[add(e5(&["c5", "Nf3"]), Author::Coach, &["Nc3"])],
        )
        .unwrap();
        assert_eq!(
            render(START, &inner.moves),
            "1. e4 e5 (1... c5 2. Nf3 (2. Nc3 {[%crcoachline]})) 2. Nf3"
        );
        assert_eq!(inner.touched[0].line, vec!["c5", "Nf3"]);
    }

    #[test]
    fn a_variation_is_continued_at_its_end_only() {
        let start = Chess::default();
        let bytes = stream(&start, &["e4", "e5", "(", "c5", "Nf3", ")", "Nf3"]);
        let e5 = |line: &[&str]| at_line(1, Color::Black, "e5", line);
        let go_on = |at: MoveRef| CommentOperation::ContinueVariation {
            at,
            author: Author::Coach,
            moves: vec!["d6".into(), "d4".into()],
            comments: vec![(1, "Open Sicilian.".into())],
        };
        let edited = edit(&start, &bytes, &[go_on(e5(&["c5", "Nf3"]))]).unwrap();
        assert_eq!(
            render(START, &edited.moves),
            "1. e4 e5 (1... c5 2. Nf3 d6 3. d4 {[%crcoach Open Sicilian.]}) 2. Nf3"
        );
        assert_eq!(edited.touched[0].continues, "d6 d4");
        assert_eq!(
            edit(&start, &bytes, &[go_on(e5(&["c5"]))]),
            Err(EditRefusal::NotLineEnd {
                label: "1... e5, line c5".into()
            })
        );
        assert_eq!(
            edit(&start, &bytes, &[go_on(at(2, Color::White, "Nf3"))]),
            Err(EditRefusal::MainLine {
                label: "2. Nf3".into()
            })
        );
    }

    #[test]
    fn a_variation_is_deleted_by_its_first_move_and_a_deleted_place_is_not_read_back() {
        let start = Chess::default();
        let bytes = stream(
            &start,
            &["e4", "e5", "(", "c5", "Nf3", ")", "(", "e6", ")", "Nf3"],
        );
        let e5 = |line: &[&str]| at_line(1, Color::Black, "e5", line);
        let remove = |at: MoveRef| CommentOperation::RemoveVariation { at };
        let edited = edit(
            &start,
            &bytes,
            &[
                player(e5(&["c5", "Nf3"]), "Gone soon."),
                remove(e5(&["c5"])),
            ],
        )
        .unwrap();
        assert_eq!(render(START, &edited.moves), "1. e4 e5 (1... e6) 2. Nf3");
        assert_eq!(edited.touched.len(), 1);
        assert_eq!(edited.touched[0].label, "1... e5");
        assert_eq!(edited.touched[0].variations, vec!["e6"]);
        assert_eq!(
            edit(&start, &bytes, &[remove(e5(&["c5", "Nf3"]))]),
            Err(EditRefusal::NotLineStart {
                label: "1... e5, line c5 Nf3".into(),
                first: "c5".into()
            })
        );
        assert_eq!(
            edit(&start, &bytes, &[remove(e5(&[]))]),
            Err(EditRefusal::MainLine {
                label: "1... e5".into()
            })
        );
    }

    #[test]
    fn an_alternative_nested_at_a_lines_first_move_belongs_to_the_same_fork() {
        let start = Chess::default();
        let bytes = stream(
            &start,
            &["e4", "e5", "(", "c5", "(", "d5", ")", "Nf3", ")", "Nf3"],
        );
        let e5 = |line: &[&str]| at_line(1, Color::Black, "e5", line);
        let commented = edit(&start, &bytes, &[player(e5(&["d5"]), "Scandinavian.")]).unwrap();
        assert_eq!(
            render(START, &commented.moves),
            "1. e4 e5 (1... c5 (1... d5 {Scandinavian.}) 2. Nf3) 2. Nf3"
        );
        assert!(matches!(
            edit(&start, &bytes, &[add(e5(&[]), Author::Coach, &["d5"])]),
            Err(EditRefusal::Collision { .. })
        ));
        let read = edit(&start, &bytes, &[player(e5(&[]), "x")]).unwrap();
        assert_eq!(read.touched[0].variations, vec!["c5 Nf3", "d5"]);
        let removed = edit(
            &start,
            &bytes,
            &[CommentOperation::RemoveVariation { at: e5(&["d5"]) }],
        )
        .unwrap();
        assert_eq!(
            render(START, &removed.moves),
            "1. e4 e5 (1... c5 2. Nf3) 2. Nf3"
        );
        // Deleting the line keeps the alternative nested at its first move.
        let outer = edit(
            &start,
            &bytes,
            &[CommentOperation::RemoveVariation { at: e5(&["c5"]) }],
        )
        .unwrap();
        assert_eq!(render(START, &outer.moves), "1. e4 e5 (1... d5) 2. Nf3");
        assert_eq!(outer.touched[0].variations, vec!["d5"]);
    }

    #[test]
    fn a_line_deeper_in_a_variation_is_added_beside_its_fork_and_deleted() {
        let start = Chess::default();
        let bytes = stream(
            &start,
            &[
                "e4", "e5", "(", "c5", "Nf3", "(", "Nc3", ")", "d6", ")", "Nf3",
            ],
        );
        let nc3 = at_line(1, Color::Black, "e5", &["c5", "Nc3"]);
        let added = edit(
            &start,
            &bytes,
            &[add(nc3.clone(), Author::Player, &["Bc4"])],
        )
        .unwrap();
        assert_eq!(
            render(START, &added.moves),
            "1. e4 e5 (1... c5 2. Nf3 (2. Nc3) (2. Bc4) 2... d6) 2. Nf3"
        );
        assert_eq!(added.touched[0].line, vec!["c5", "Nf3"]);
        assert_eq!(added.touched[0].variations, vec!["Nc3", "Bc4"]);
        let removed = edit(
            &start,
            &bytes,
            &[CommentOperation::RemoveVariation { at: nc3 }],
        )
        .unwrap();
        assert_eq!(
            render(START, &removed.moves),
            "1. e4 e5 (1... c5 2. Nf3 d6) 2. Nf3"
        );
    }

    #[test]
    fn an_illegal_variation_move_is_refused() {
        let start = Chess::default();
        let bytes = stream(&start, &["e4", "e5"]);
        assert_eq!(
            edit(
                &start,
                &bytes,
                &[add(
                    at(1, Color::Black, "e5"),
                    Author::Coach,
                    &["c5", "Ke3"]
                )]
            ),
            Err(EditRefusal::IllegalMove {
                label: "1... e5".into(),
                index: 1,
                san: "Ke3".into()
            })
        );
    }

    #[test]
    fn a_rewrite_keeps_the_diagram_marker_and_the_game_comment_is_added_and_deleted() {
        let start = Chess::default();
        let bytes = stream(&start, &["e4", "{[#] old [%clk 0:00:05]}", "e5"]);
        let edited = edit(&start, &bytes, &[player(at(1, Color::White, "e4"), "new")]).unwrap();
        assert_eq!(
            render(START, &edited.moves),
            "1. e4 {[#] [%clk 0:00:05] new} e5"
        );
        let bare = stream(&start, &["e4", "e5"]);
        let game = |text: Option<&str>| CommentOperation::SetGameComment {
            text: text.map(str::to_owned),
        };
        let added = edit(&start, &bare, &[game(Some("Hi."))]).unwrap();
        assert_eq!(render(START, &added.moves), "{Hi.} 1. e4 e5");
        let removed = edit(&start, &added.moves, &[game(None)]).unwrap();
        assert_eq!(render(START, &removed.moves), "1. e4 e5");
        assert_eq!(
            edit(&start, &removed.moves, &[game(None)]),
            Err(EditRefusal::NoComment {
                label: "start".into()
            })
        );
        assert!(matches!(
            edit(&start, &bare, &[game(Some("a {b}"))]),
            Err(EditRefusal::InvalidText { .. })
        ));
    }

    #[test]
    fn more_symbols_than_allowed_or_an_unknown_nag_are_refused() {
        let start = Chess::default();
        let bytes = stream(&start, &["e4", "{kept}", "(", "d4", ")", "e5"]);
        let set = |symbols: &[&str]| CommentOperation::SetSymbols {
            at: at(1, Color::White, "e4"),
            symbols: symbols.iter().map(|s| (*s).to_owned()).collect(),
        };
        for symbols in [&["!", "?", "=", "±"][..], &["$0"][..]] {
            assert!(
                matches!(
                    edit(&start, &bytes, &[set(symbols)]),
                    Err(EditRefusal::InvalidSymbol { .. })
                ),
                "{symbols:?}"
            );
        }
        let kept = edit(&start, &bytes, &[set(&["!"])]).unwrap();
        assert_eq!(render(START, &kept.moves), "1. e4! {kept} (1. d4) 1... e5");
    }

    #[test]
    fn moves_are_numbered_from_a_black_to_move_start_and_the_san_must_match() {
        let fen = "4k3/8/8/8/8/8/4P3/4K3 b - - 0 7";
        let start: Chess = fen
            .parse::<Fen>()
            .unwrap()
            .into_position(CastlingMode::Standard)
            .unwrap();
        let bytes = stream(&start, &["Kd7", "e4"]);
        assert!(edit(&start, &bytes, &[player(at(7, Color::Black, "Kd7"), "x")]).is_ok());
        assert!(edit(&start, &bytes, &[player(at(8, Color::White, "e4"), "x")]).is_ok());
        assert_eq!(
            edit(&start, &bytes, &[player(at(7, Color::White, "Kd7"), "x")]),
            Err(EditRefusal::MoveNotFound {
                label: "7. Kd7".into()
            })
        );
        assert_eq!(
            edit(&start, &bytes, &[player(at(8, Color::White, "e3"), "x")]),
            Err(EditRefusal::SanMismatch {
                label: "8. e4".into(),
                stored: "e4".into()
            })
        );
    }

    /// One chapter's marks are one operation: more than a model may write one by one, and all or
    /// nothing.
    #[test]
    fn a_chapters_training_pauses_are_one_operation_of_any_length() {
        let start = Chess::default();
        let shuffle = ["Nf3", "Nf6", "Ng1", "Ng8"];
        let line: Vec<&str> = shuffle.iter().copied().cycle().take(44).collect();
        let bytes = stream(&start, &line);
        let mut moves: Vec<(MoveRef, bool)> = line
            .iter()
            .enumerate()
            .map(|(ply, san)| {
                let side = [Color::White, Color::Black][ply % 2];
                (at(ply as u32 / 2 + 1, side, san), true)
            })
            .collect();
        assert!(moves.len() > MAX_COMMENT_OPERATIONS);
        let pauses = |moves: &[(MoveRef, bool)]| CommentOperation::SetTrainingPauses {
            moves: moves.to_vec(),
        };
        let edited = edit(&start, &bytes, &[pauses(&moves)]).unwrap();
        assert!(edited.changed && edited.touched.is_empty());
        let text = render(START, &edited.moves);
        assert_eq!(text.matches("[%crpause]").count(), 44, "{text}");
        // Pausing again changes nothing; resuming the first leaves the others.
        assert!(
            !edit(&start, &edited.moves, &[pauses(&moves)])
                .unwrap()
                .changed
        );
        moves[0].1 = false;
        let resumed = edit(&start, &edited.moves, &[pauses(&moves)]).unwrap();
        let text = render(START, &resumed.moves);
        assert_eq!(text.matches("[%crpause]").count(), 43, "{text}");
        // A Black move deep in a variation is named by the main-line move and the line from it.
        let deep = stream(
            &start,
            &["e4", "e5", "(", "c5", "Nf3", "d6", "(", "Nc6", ")", ")"],
        );
        let nc6 = (at_line(1, Color::Black, "e5", &["c5", "Nf3", "Nc6"]), true);
        let edited = edit(&start, &deep, &[pauses(&[nc6])]).unwrap();
        let text = render(START, &edited.moves);
        assert!(text.contains("Nc6 {[%crpause]}"), "{text}");
        // A stopped question ends between two marks.
        let stopped = CancellationToken::new();
        stopped.cancel();
        let mut nodes = parse_raw_game(&bytes, start.clone(), &CancellationToken::new()).unwrap();
        assert!(matches!(
            apply(&mut nodes, &start, &pauses(&moves), &stopped),
            Err(Error::Cancellation)
        ));
        // One wrong move refuses them all.
        moves[43].0.san = "e4".into();
        assert!(matches!(
            edit(&start, &bytes, &[pauses(&moves[1..])]),
            Err(EditRefusal::SanMismatch { .. })
        ));
    }

    #[test]
    fn a_refused_operation_leaves_the_whole_batch_unapplied() {
        let start = Chess::default();
        let bytes = stream(&start, &["e4", "e5"]);
        let result = edit(
            &start,
            &bytes,
            &[
                player(at(1, Color::White, "e4"), "fine"),
                player(at(5, Color::White, "e4"), "no such move"),
            ],
        );
        assert!(matches!(result, Err(EditRefusal::MoveNotFound { .. })));
        let too_many = vec![
            CommentOperation::RemoveComment {
                at: at(1, Color::White, "e4"),
                author: Author::Coach,
            };
            MAX_COMMENT_OPERATIONS + 1
        ];
        assert_eq!(
            edit(&start, &bytes, &too_many),
            Err(EditRefusal::TooManyOperations)
        );
    }

    #[test]
    fn chess960_castling_is_resolved_in_the_games_own_mode() {
        // King f1, rook g1: Chess960 short castling is legal at once.
        let fen = "bqnbrkrn/pppppppp/8/8/8/8/PPPPPPPP/BQNBRKRN w GEge - 0 1";
        let setup = fen.parse::<Fen>().unwrap().into_setup();
        let start: Chess = crate::db::encoding::database_setup_to_chess(setup).unwrap();
        let bytes = stream(&start, &["Nd3", "Nd6"]);
        let edited = edit(
            &start,
            &bytes,
            &[add(at(1, Color::White, "Nd3"), Author::Player, &["O-O"])],
        )
        .unwrap();
        assert_eq!(render(fen, &edited.moves), "1. Nd3 (1. O-O) 1... Nd6");
    }

    #[test]
    fn a_non_canonical_chunking_is_refused_by_the_round_trip_guard() {
        let start = Chess::default();
        let mut bytes = stream(&start, &["e4"]);
        // A full-length comment chunk without the empty terminating chunk: readable, but the
        // encoder would write a terminator.
        bytes.push(crate::db::encoding::COMMENT_MARKER);
        bytes.extend_from_slice(&u16::MAX.to_le_bytes());
        bytes.extend(std::iter::repeat_n(b'a', u16::MAX as usize));
        assert!(parse_raw_game(&bytes, start.clone(), &CancellationToken::new()).is_ok());
        assert_eq!(
            edit(
                &start,
                &bytes,
                &[CommentOperation::RemoveComment {
                    at: at(1, Color::White, "e4"),
                    author: Author::Player,
                }]
            ),
            Err(EditRefusal::NotEditable)
        );
    }

    #[test]
    fn bounds_and_text_rules_hold() {
        let start = Chess::default();
        let bytes = stream(&start, &["e4", "e5"]);
        let e4 = || at(1, Color::White, "e4");
        let line =
            |moves: Vec<String>, comments: Vec<(usize, String)>| CommentOperation::AddVariation {
                at: e4(),
                author: Author::Player,
                comment_before: None,
                moves,
                comments,
            };
        for text in [
            "   ".to_owned(),
            "x".repeat(MAX_COMMENT_BYTES + 1),
            "a } b".to_owned(),
            "a { b".to_owned(),
            "see [%clk 0:00:01]".to_owned(),
            "diagram [#]".to_owned(),
        ] {
            assert!(
                matches!(
                    edit(&start, &bytes, &[player(e4(), &text)]),
                    Err(EditRefusal::InvalidText { .. })
                ),
                "{text}"
            );
        }
        // The Coach's comment is encoded, so braces and markup are fine there; length still
        // counts.
        assert!(edit(&start, &bytes, &[coach(e4(), "see {this} [%x]")]).is_ok());
        assert!(matches!(
            edit(
                &start,
                &bytes,
                &[coach(e4(), &"x".repeat(MAX_COMMENT_BYTES + 1))]
            ),
            Err(EditRefusal::InvalidText { .. })
        ));
        assert!(edit(
            &start,
            &bytes,
            &[player(e4(), &"x".repeat(MAX_COMMENT_BYTES))]
        )
        .is_ok());
        assert!(matches!(
            edit(&start, &bytes, &[line(vec![], vec![])]),
            Err(EditRefusal::VariationTooLong { .. })
        ));
        let long: Vec<String> = ["Nf3", "Nf6", "Ng1", "Ng8"]
            .iter()
            .cycle()
            .take(MAX_VARIATION_PLIES + 1)
            .map(|san| (*san).to_owned())
            .collect();
        assert!(matches!(
            edit(&start, &bytes, &[line(long, vec![])]),
            Err(EditRefusal::VariationTooLong { .. })
        ));
        assert!(matches!(
            edit(
                &start,
                &bytes,
                &[line(vec!["d4".into()], vec![(1, "x".into())])]
            ),
            Err(EditRefusal::CommentIndex { index: 1, .. })
        ));
        assert!(matches!(
            edit(
                &start,
                &bytes,
                &[line(vec!["d4".into()], vec![(0, "".into())])]
            ),
            Err(EditRefusal::InvalidText { .. })
        ));
        let lines = vec![line(vec!["d4".into()], vec![]); MAX_VARIATION_OPERATIONS + 1];
        assert_eq!(
            edit(&start, &bytes, &lines),
            Err(EditRefusal::TooManyOperations)
        );
    }

    #[test]
    fn the_coach_reads_both_kinds_of_comment_plainly() {
        assert_eq!(
            coach_readable_movetext(
                "1. e4 {mine [%clk 0:01:00] [%crcoach Sharp %7Bmove%7D.]} (1. d4 {[%crcoachline]}) \
                 1... e5 {[%crcoach Fine.]}"
            ),
            "1. e4 {[%clk 0:01:00] mine Coach: Sharp {move.} (1. d4) 1... e5 {Coach: Fine.}"
        );
        assert_eq!(
            coach_readable_movetext("1. e4 {plain} e5"),
            "1. e4 {plain} e5"
        );
    }

    fn add_line_op(moves: &[&str], comments: &[(usize, &str)], author: Author) -> CommentOperation {
        CommentOperation::AddLine {
            number: None,
            author,
            moves: moves.iter().map(|san| (*san).to_owned()).collect(),
            comments: comments
                .iter()
                .map(|(index, text)| (*index, (*text).to_owned()))
                .collect(),
        }
    }

    #[test]
    fn a_line_follows_the_moves_there_and_adds_the_rest_where_it_parts() {
        let start = Chess::default();
        let bytes = stream(&start, &["e4", "e5", "Nf3", "(", "Nc3", ")", "Nc6"]);
        let line = |moves: &[&str], comments: &[(usize, &str)], author| {
            edit(&start, &bytes, &[add_line_op(moves, comments, author)])
        };
        // Through the variation 2. Nc3 to its end, where it goes on.
        let on = line(
            &["e4", "e5", "Nc3", "Nf6"],
            &[(3, "Vienna.")],
            Author::Player,
        )
        .unwrap();
        assert_eq!(
            render(START, &on.moves),
            "1. e4 e5 2. Nf3 (2. Nc3 Nf6 {Vienna.}) 2... Nc6"
        );
        assert!(on.changed && on.touched.is_empty());
        // Parting from the main line opens a variation beside the move there, after the others;
        // a Coach line carries the line mark.
        let beside = line(&["e4", "e5", "Bc4"], &[], Author::Coach).unwrap();
        assert_eq!(
            render(START, &beside.moves),
            format!("1. e4 e5 2. Nf3 (2. Nc3) (2. Bc4 {{[%{COACH_LINE_COMMAND}]}}) 2... Nc6")
        );
        // Past the main line's end it lengthens the main line; nothing else moves.
        let longer = line(&["e4", "e5", "Nf3", "Nc6", "Bb5"], &[], Author::Coach).unwrap();
        assert_eq!(
            render(START, &longer.moves),
            "1. e4 e5 2. Nf3 (2. Nc3) 2... Nc6 3. Bb5"
        );
        // A line that is there already changes nothing.
        let there = line(&["e4", "e5", "Nc3"], &[], Author::Coach).unwrap();
        assert!(!there.changed);
        assert_eq!(there.moves, bytes);
    }

    #[test]
    fn a_line_parts_inside_a_variation_and_follows_a_nested_alternative() {
        let start = Chess::default();
        // 1. e4 (1. d4 d5 (1... Nf6 2. c4)) 1... e5: Nf6 is nested at d5's place.
        let bytes = stream(
            &start,
            &["e4", "(", "d4", "d5", "(", "Nf6", "c4", ")", ")", "e5"],
        );
        let line =
            |moves: &[&str], author| edit(&start, &bytes, &[add_line_op(moves, &[], author)]);
        // Into the nested alternative and on at its end.
        let nested = line(&["d4", "Nf6", "c4", "e6"], Author::Coach).unwrap();
        assert_eq!(
            render(START, &nested.moves),
            "1. e4 (1. d4 d5 (1... Nf6 2. c4 e6)) 1... e5"
        );
        // Parting inside the variation 1. d4: a variation beside 1... d5, a player's without the
        // Coach's mark.
        let parted = line(&["d4", "e6"], Author::Player).unwrap();
        assert_eq!(
            render(START, &parted.moves),
            "1. e4 (1. d4 d5 (1... Nf6 2. c4) (1... e6)) 1... e5"
        );
    }

    #[test]
    fn a_line_into_an_empty_game_is_its_main_line() {
        let start = Chess::default();
        let edited = edit(
            &start,
            &[],
            &[add_line_op(
                &["d4", "d5", "c4"],
                &[(2, "Queen's Gambit.")],
                Author::Coach,
            )],
        )
        .unwrap();
        assert_eq!(
            render(START, &edited.moves),
            "1. d4 d5 2. c4 {[%crcoach Queen's Gambit.]}"
        );
    }

    #[test]
    fn a_line_is_refused_when_it_is_illegal_ambiguous_or_comments_old_moves() {
        let start = Chess::default();
        let bytes = stream(&start, &["e4", "e5", "Nf3"]);
        let refusal = |moves: &[&str], comments: &[(usize, &str)]| {
            edit(
                &start,
                &bytes,
                &[add_line_op(moves, comments, Author::Coach)],
            )
            .unwrap_err()
        };
        assert_eq!(
            refusal(&["e4", "e5", "Ke3"], &[]),
            EditRefusal::IllegalLineMove {
                index: 2,
                san: "Ke3".into()
            }
        );
        assert_eq!(
            refusal(&["e4", "e5", "Nc3"], &[(1, "Old.")]),
            EditRefusal::KnownMoveComment { index: 1 }
        );
        assert!(matches!(
            refusal(&["e4", "e5", "Nc3"], &[(3, "Past the end.")]),
            EditRefusal::CommentIndex { index: 3, .. }
        ));
        // Two lines of the game start with the same move: which one is meant is not known.
        let twice = stream(
            &start,
            &["e4", "(", "d4", "d5", ")", "(", "d4", "Nf6", ")", "e5"],
        );
        assert!(matches!(
            edit(
                &start,
                &twice,
                &[add_line_op(&["d4", "e6"], &[], Author::Coach)]
            )
            .unwrap_err(),
            EditRefusal::Ambiguous { .. }
        ));
        // Its number says it, and the rest goes into that line.
        let add_to = |moves: &[&str]| {
            edit(&start, &twice, &[add_line_op(moves, &[], Author::Player)])
                .map(|edited| render(START, &edited.moves))
        };
        let added = add_to(&["d4[2]", "Nf6", "c4"]).unwrap();
        assert!(added.contains("(1. d4 d5) (1. d4 Nf6 2. c4)"), "{added}");
        assert!(matches!(
            add_to(&["d4[3]", "e6"]),
            Err(EditRefusal::NoSuchLine { count: 2, .. })
        ));
        // A new move has no number.
        assert!(matches!(
            add_to(&["d4[2]", "e6[2]"]),
            Err(EditRefusal::NoSuchLine { count: 0, .. })
        ));
    }

    #[test]
    fn only_a_line_from_the_start_may_lengthen_the_moves_played() {
        let start = Chess::default();
        let bytes = stream(&start, &["e4", "e5"]);
        let longer = edit(
            &start,
            &bytes,
            &[add_line_op(&["e4", "e5", "Nf3"], &[], Author::Coach)],
        );
        assert!(longer.unwrap().changed);
        // A variation continued at the main line's end is still refused.
        let continued = CommentOperation::ContinueVariation {
            at: at(1, Color::Black, "e5"),
            author: Author::Coach,
            moves: vec!["Nf3".into()],
            comments: Vec::new(),
        };
        assert!(matches!(
            edit(&start, &bytes, &[continued]).unwrap_err(),
            EditRefusal::MainLine { .. }
        ));
    }
}
