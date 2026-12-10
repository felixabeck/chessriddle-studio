//! The Coach's own comments and variations in a stored game (Coach write access, area 2).
//!
//! A Coach comment is the Studio command `[%crcoach <encoded text>]` inside a comment after a
//! main-line move; a Coach variation is a variation whose first move's comment carries the bare
//! `[%crcoachline]`. The editor works on the stored move stream (`Games.Moves`) through the one
//! raw parser in `db::encoding`: it refuses a stream it cannot write back byte for byte, never
//! touches the player's annotations (comment prose, other commands, NAGs, the player's
//! variations), never changes the main line, and applies a batch of operations all or nothing.
//! `src/utils/coach/coachCommentCases.json` pins the comment encoding to the renderer's.

use shakmaty::{san::San, Chess, Color, Move, Position};
use tokio_util::sync::CancellationToken;

use crate::{
    db::encoding::{
        decode_move, encode_move, encode_raw_nodes, iter_mainline_move_bytes, parse_raw_game,
        RawGameNode,
    },
    error::Error,
};

pub(crate) const COACH_COMMENT_COMMAND: &str = "crcoach";
pub(crate) const COACH_LINE_COMMAND: &str = "crcoachline";
/// Longest Coach comment, in UTF-8 bytes of its normalised text.
pub(crate) const MAX_COACH_COMMENT_BYTES: usize = 2048;
/// Comment operations one game write takes at most.
pub(crate) const MAX_COMMENT_OPERATIONS: usize = 40;
/// Variation operations one game write takes at most.
pub(crate) const MAX_VARIATION_OPERATIONS: usize = 8;
/// Longest Coach variation, in plies.
pub(crate) const MAX_VARIATION_PLIES: usize = 40;

/// Characters a Coach comment's command body cannot carry as they are.
fn is_escaped(character: char) -> bool {
    matches!(character, '%' | '[' | ']' | '{' | '}') || character.is_control()
}

/// A Coach comment as stored: line breaks are LF, every line trimmed, runs of spaces collapsed,
/// blank lines at either end dropped. `None` when nothing is left or it is longer than
/// [`MAX_COACH_COMMENT_BYTES`].
pub(crate) fn normalize_coach_comment(text: &str) -> Option<String> {
    let unified = text.replace("\r\n", "\n").replace('\r', "\n");
    let lines: Vec<String> = unified
        .split('\n')
        .map(|line| {
            let mut collapsed = String::with_capacity(line.len());
            let mut previous_space = false;
            for character in line.trim().chars() {
                if character == ' ' {
                    if !previous_space {
                        collapsed.push(' ');
                    }
                    previous_space = true;
                } else {
                    collapsed.push(character);
                    previous_space = false;
                }
            }
            collapsed
        })
        .collect();
    let normalized = lines.join("\n").trim_matches('\n').to_owned();
    (!normalized.is_empty() && normalized.len() <= MAX_COACH_COMMENT_BYTES).then_some(normalized)
}

/// The command body of a normalised Coach comment: `%`, brackets, braces and control characters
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
/// normalised comment, so a body that decodes is always written back byte for byte.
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

/// The Coach comment a comment carries: the first decodable `[%crcoach <body>]`, with the byte
/// range of the command.
fn coach_comment_in(comment: &str) -> Option<(usize, usize, String)> {
    comment_commands(comment).into_iter().find_map(|command| {
        (command.name == COACH_COMMENT_COMMAND)
            .then(|| command.tail.strip_prefix(' '))
            .flatten()
            .and_then(decode_coach_comment)
            .map(|text| (command.start, command.end, text))
    })
}

fn has_coach_line_mark(comment: &str) -> bool {
    comment_commands(comment)
        .iter()
        .any(|command| command.name == COACH_LINE_COMMAND && command.tail.is_empty())
}

/// Removes `[start, end)` from a comment with one adjacent space, so the rest keeps its spacing.
fn remove_range(comment: &str, start: usize, end: usize) -> String {
    let (mut start, mut end) = (start, end);
    if comment[end..].starts_with(' ') {
        end += 1;
    } else if comment[..start].ends_with(' ') {
        start -= 1;
    }
    format!("{}{}", &comment[..start], &comment[end..])
}

/// A main-line move the Coach names: its number and side, anchored to the game's start
/// position, and its SAN, which must name the stored move.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct MoveRef {
    pub move_number: u32,
    pub side: Color,
    pub san: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum CommentOperation {
    /// Writes the Coach comment after a move, replacing the Coach's earlier one there.
    SetComment {
        at: MoveRef,
        text: String,
    },
    RemoveComment {
        at: MoveRef,
    },
    /// Adds a Coach variation as an alternative to a move, replacing the Coach's variation there
    /// that starts with the same move. `comments` are Coach comments after variation moves, by
    /// index into `moves`.
    SetVariation {
        at: MoveRef,
        moves: Vec<String>,
        comments: Vec<(usize, String)>,
    },
    RemoveVariation {
        at: MoveRef,
        first: String,
    },
}

/// Why a game write was refused, in words the Coach can act on.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum EditRefusal {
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
    InvalidText {
        label: String,
    },
    IllegalMove {
        label: String,
        index: usize,
        san: String,
    },
    /// The variation's first move is the move played or one of the player's variations.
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
    NoCoachComment {
        label: String,
    },
    NoCoachVariation {
        label: String,
        first: String,
    },
}

impl EditRefusal {
    pub(crate) fn text(&self) -> String {
        match self {
            Self::NotEditable => {
                "This game cannot be written safely; nothing was changed.".to_owned()
            }
            Self::TooManyOperations => format!(
                "Give at most {MAX_COMMENT_OPERATIONS} comments and {MAX_VARIATION_OPERATIONS} \
                 variations per game."
            ),
            Self::MoveNotFound { label } => format!("The game's main line has no move {label}."),
            Self::SanMismatch { label, stored } => {
                format!("Move {label} of the game is {stored}, not the move named.")
            }
            Self::InvalidText { label } => format!(
                "The comment at {label} is empty or longer than {MAX_COACH_COMMENT_BYTES} bytes."
            ),
            Self::IllegalMove { label, index, san } => format!(
                "Move {} of the variation at {label} ({san}) is not legal there.",
                index + 1
            ),
            Self::Collision { label, san } => format!(
                "The variation at {label} starts with {san}, which is the move played or one of \
                 the player's variations there."
            ),
            Self::VariationTooLong { label } => format!(
                "The variation at {label} is empty or longer than {MAX_VARIATION_PLIES} moves."
            ),
            Self::CommentIndex { label, index } => format!(
                "The variation at {label} has no move {} for a comment.",
                index + 1
            ),
            Self::NoCoachComment { label } => format!("There is no Coach comment at {label}."),
            Self::NoCoachVariation { label, first } => {
                format!("There is no Coach variation starting with {first} at {label}.")
            }
        }
    }
}

/// A Coach mark in the edited game, for the write's read-back.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum CoachMark {
    Comment { label: String, text: String },
    Variation { label: String, line: String },
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct EditedGame {
    pub moves: Vec<u8>,
    pub changed: bool,
    /// Every Coach mark the edited game holds on its main line, in game order.
    pub marks: Vec<CoachMark>,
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
    move_label(at.move_number, at.side, &at.san)
}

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
pub(crate) fn mainline_uci(moves: &[u8], start: &Chess) -> Result<Vec<String>, Error> {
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

/// The legal move a SAN names in `position`.
fn parse_san(position: &Chess, san: &str) -> Option<Move> {
    San::from_ascii(san.trim().trim_end_matches(['+', '#', '!', '?']).as_bytes())
        .ok()?
        .to_move(position)
        .ok()
}

/// The token range after a main-line move up to the next main-line move: its annotations and
/// variations.
fn region(nodes: &[RawGameNode], index: usize) -> std::ops::Range<usize> {
    let end = nodes[index + 1..]
        .iter()
        .position(|node| matches!(node, RawGameNode::Move { .. }))
        .map_or(nodes.len(), |offset| index + 1 + offset);
    index + 1..end
}

fn comment_text(payload: &[u8]) -> Option<&str> {
    std::str::from_utf8(payload).ok()
}

/// The first move of a variation (after any comment or NAG before it) and whether the Coach
/// marked it.
fn variation_head(children: &[RawGameNode]) -> Option<(u8, bool)> {
    let first = children
        .iter()
        .position(|node| matches!(node, RawGameNode::Move { .. }))?;
    let RawGameNode::Move { byte, .. } = &children[first] else {
        return None;
    };
    let marked = children[first + 1..]
        .iter()
        .take_while(|node| !matches!(node, RawGameNode::Move { .. }))
        .any(|node| match node {
            RawGameNode::Comment(payload) => comment_text(payload).is_some_and(has_coach_line_mark),
            _ => false,
        });
    Some((*byte, marked))
}

fn coach_comment_payload(text: &str) -> Vec<u8> {
    format!("[%{COACH_COMMENT_COMMAND} {}]", encode_coach_comment(text)).into_bytes()
}

/// Applies `operations` to a stored move stream starting at `start`. `Ok(Err(_))` is a refusal
/// (nothing applies); `Err(_)` only for cancellation.
pub(crate) fn edit_game(
    moves: &[u8],
    start: &Chess,
    operations: &[CommentOperation],
    cancellation: &CancellationToken,
) -> Result<Result<EditedGame, EditRefusal>, Error> {
    let comments = operations
        .iter()
        .filter(|op| {
            matches!(
                op,
                CommentOperation::SetComment { .. } | CommentOperation::RemoveComment { .. }
            )
        })
        .count();
    if comments > MAX_COMMENT_OPERATIONS || operations.len() - comments > MAX_VARIATION_OPERATIONS {
        return Ok(Err(EditRefusal::TooManyOperations));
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
    for operation in operations {
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        if let Err(refusal) = apply(&mut nodes, start, operation)? {
            return Ok(Err(refusal));
        }
    }
    let mut edited = Vec::with_capacity(moves.len() + 256);
    encode_raw_nodes(&nodes, &mut edited);
    // The main line is never changed: ply count, material, pawn home and the analysis key
    // derived from it stay valid.
    if !iter_mainline_move_bytes(&edited).eq(iter_mainline_move_bytes(moves)) {
        return Ok(Err(EditRefusal::NotEditable));
    }
    let marks = coach_marks(&nodes, start)?;
    Ok(Ok(EditedGame {
        changed: edited != moves,
        moves: edited,
        marks,
    }))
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

fn apply(
    nodes: &mut Vec<RawGameNode>,
    start: &Chess,
    operation: &CommentOperation,
) -> Result<Result<(), EditRefusal>, Error> {
    let main = main_moves(nodes, start)?;
    let at = match operation {
        CommentOperation::SetComment { at, .. }
        | CommentOperation::RemoveComment { at }
        | CommentOperation::SetVariation { at, .. }
        | CommentOperation::RemoveVariation { at, .. } => at,
    };
    let target = match find_move(&main, at) {
        Ok(target) => target,
        Err(refusal) => return Ok(Err(refusal)),
    };
    let label = target.label.clone();
    let range = region(nodes, target.index);
    Ok(match operation {
        CommentOperation::SetComment { text, .. } => {
            let Some(text) = normalize_coach_comment(text) else {
                return Ok(Err(EditRefusal::InvalidText { label }));
            };
            set_comment(nodes, range, &text);
            Ok(())
        }
        CommentOperation::RemoveComment { .. } => {
            if remove_comment(nodes, range) {
                Ok(())
            } else {
                Err(EditRefusal::NoCoachComment { label })
            }
        }
        CommentOperation::SetVariation {
            moves, comments, ..
        } => set_variation(nodes, range, target, moves, comments),
        CommentOperation::RemoveVariation { first, .. } => {
            let before = target.before.clone();
            let found = parse_san(&before, first).and_then(|mv| {
                let byte = encode_move(&mv, &before).ok()?;
                coach_variation_at(nodes, range.clone(), byte)
            });
            match found {
                Some(index) => {
                    nodes.remove(index);
                    Ok(())
                }
                None => Err(EditRefusal::NoCoachVariation {
                    label,
                    first: first.clone(),
                }),
            }
        }
    })
}

/// Index of the Coach variation in `range` that starts with the move `byte`.
fn coach_variation_at(
    nodes: &[RawGameNode],
    range: std::ops::Range<usize>,
    byte: u8,
) -> Option<usize> {
    range.into_iter().find(|&index| match &nodes[index] {
        RawGameNode::Variation(children) => variation_head(children) == Some((byte, true)),
        _ => false,
    })
}

fn set_comment(nodes: &mut Vec<RawGameNode>, range: std::ops::Range<usize>, text: &str) {
    for index in range.clone() {
        let RawGameNode::Comment(payload) = &nodes[index] else {
            continue;
        };
        let Some(comment) = comment_text(payload) else {
            continue;
        };
        if let Some((start, end, _)) = coach_comment_in(comment) {
            let replaced = format!(
                "{}{}{}",
                &comment[..start],
                String::from_utf8_lossy(&coach_comment_payload(text)),
                &comment[end..]
            );
            nodes[index] = RawGameNode::Comment(replaced.into_bytes());
            return;
        }
    }
    // A new comment goes after the move's NAGs and comments, before its variations.
    let insert_at = range
        .clone()
        .find(|&index| matches!(nodes[index], RawGameNode::Variation(_)))
        .unwrap_or(range.end);
    nodes.insert(insert_at, RawGameNode::Comment(coach_comment_payload(text)));
}

/// Removes the Coach comment in `range`; `false` when there is none.
fn remove_comment(nodes: &mut Vec<RawGameNode>, range: std::ops::Range<usize>) -> bool {
    for index in range {
        let RawGameNode::Comment(payload) = &nodes[index] else {
            continue;
        };
        let Some(comment) = comment_text(payload) else {
            continue;
        };
        if let Some((start, end, _)) = coach_comment_in(comment) {
            let rest = remove_range(comment, start, end);
            if rest.trim().is_empty() {
                nodes.remove(index);
            } else {
                nodes[index] = RawGameNode::Comment(rest.into_bytes());
            }
            return true;
        }
    }
    false
}

fn set_variation(
    nodes: &mut Vec<RawGameNode>,
    range: std::ops::Range<usize>,
    target: &MainMove,
    moves: &[String],
    comments: &[(usize, String)],
) -> Result<(), EditRefusal> {
    let (before, played, label) = (&target.before, &target.mv, target.label.clone());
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
        let Some(text) = normalize_coach_comment(text) else {
            return Err(EditRefusal::InvalidText { label });
        };
        *slot = Some(text);
    }
    let mut position = before.clone();
    let mut children = Vec::with_capacity(moves.len() * 2);
    let mut first_byte = None;
    for (index, san) in moves.iter().enumerate() {
        let illegal = || EditRefusal::IllegalMove {
            label: label.clone(),
            index,
            san: san.clone(),
        };
        let mv = parse_san(&position, san).ok_or_else(illegal)?;
        let byte = encode_move(&mv, &position).map_err(|_| illegal())?;
        if index == 0 {
            if &mv == played {
                return Err(EditRefusal::Collision {
                    label,
                    san: san.clone(),
                });
            }
            first_byte = Some(byte);
        }
        let stored_san =
            shakmaty::san::SanPlus::from_move_and_play_unchecked(&mut position, &mv).to_string();
        children.push(RawGameNode::Move {
            byte,
            san: stored_san,
        });
        let mut comment = String::new();
        if index == 0 {
            comment.push_str(&format!("[%{COACH_LINE_COMMAND}]"));
        }
        if let Some(text) = &texts[index] {
            if !comment.is_empty() {
                comment.push(' ');
            }
            comment.push_str(&String::from_utf8_lossy(&coach_comment_payload(text)));
        }
        if !comment.is_empty() {
            children.push(RawGameNode::Comment(comment.into_bytes()));
        }
    }
    let first_byte = first_byte.ok_or(EditRefusal::VariationTooLong {
        label: label.clone(),
    })?;
    // The player's variations at this move keep their first moves to themselves.
    let player_collision = range.clone().any(|index| match &nodes[index] {
        RawGameNode::Variation(existing) => {
            variation_head(existing).is_some_and(|(byte, marked)| byte == first_byte && !marked)
        }
        _ => false,
    });
    if player_collision {
        return Err(EditRefusal::Collision {
            label,
            san: moves[0].clone(),
        });
    }
    let variation = RawGameNode::Variation(children);
    if let Some(index) = coach_variation_at(nodes, range.clone(), first_byte) {
        nodes[index] = variation;
    } else {
        // A new variation goes after the move's existing variations.
        let insert_at = range
            .clone()
            .rev()
            .find(|&index| matches!(nodes[index], RawGameNode::Variation(_)))
            .map_or(range.end, |index| index + 1);
        nodes.insert(insert_at, variation);
    }
    Ok(())
}

/// Every Coach mark on the main line of `nodes`, in game order.
fn coach_marks(nodes: &[RawGameNode], start: &Chess) -> Result<Vec<CoachMark>, Error> {
    let main = main_moves(nodes, start)?;
    let mut marks = Vec::new();
    for target in &main {
        let mut commented = false;
        for index in region(nodes, target.index) {
            match &nodes[index] {
                RawGameNode::Comment(payload) if !commented => {
                    if let Some((_, _, text)) = comment_text(payload).and_then(coach_comment_in) {
                        commented = true;
                        marks.push(CoachMark::Comment {
                            label: target.label.clone(),
                            text,
                        });
                    }
                }
                RawGameNode::Variation(children)
                    if variation_head(children).is_some_and(|(_, marked)| marked) =>
                {
                    let line = children
                        .iter()
                        .filter_map(|node| match node {
                            RawGameNode::Move { san, .. } => Some(san.as_str()),
                            _ => None,
                        })
                        .collect::<Vec<_>>()
                        .join(" ");
                    marks.push(CoachMark::Variation {
                        label: target.label.clone(),
                        line,
                    });
                }
                _ => {}
            }
        }
    }
    Ok(marks)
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

    /// The shared cases (`src/utils/coach/coachCommentCases.json`): the renderer's test runs the
    /// same table through its codec.
    #[test]
    fn the_comment_codec_matches_the_shared_cases() {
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
    fn a_comment_goes_after_the_players_annotations_and_before_the_variations() {
        let start = Chess::default();
        let bytes = stream(&start, &["e4", "$1", "{mine}", "(", "d4", ")", "e5"]);
        let edited = edit(
            &start,
            &bytes,
            &[CommentOperation::SetComment {
                at: at(1, Color::White, "e4"),
                text: "A  good   move.\r\nCentre!".into(),
            }],
        )
        .unwrap();
        assert!(edited.changed);
        assert_eq!(
            render(START, &edited.moves),
            "1. e4! {mine} {[%crcoach A good move.%0ACentre!]} (1. d4) 1... e5"
        );
        assert_eq!(
            edited.marks,
            vec![CoachMark::Comment {
                label: "1. e4".into(),
                text: "A good move.\nCentre!".into()
            }]
        );
        // Replacing touches only the command; removing gives back the original stream.
        let replaced = edit(
            &start,
            &edited.moves,
            &[CommentOperation::SetComment {
                at: at(1, Color::White, "e4"),
                text: "Better.".into(),
            }],
        )
        .unwrap();
        assert_eq!(
            render(START, &replaced.moves),
            "1. e4! {mine} {[%crcoach Better.]} (1. d4) 1... e5"
        );
        let removed = edit(
            &start,
            &replaced.moves,
            &[CommentOperation::RemoveComment {
                at: at(1, Color::White, "e4"),
            }],
        )
        .unwrap();
        assert_eq!(removed.moves, bytes);
    }

    #[test]
    fn a_coach_command_inside_the_players_comment_is_replaced_and_removed_alone() {
        let start = Chess::default();
        let bytes = stream(
            &start,
            &["e4", "{mine [%crcoach Old.] [%clk 0:01:00]}", "e5"],
        );
        let edited = edit(
            &start,
            &bytes,
            &[CommentOperation::RemoveComment {
                at: at(1, Color::White, "e4"),
            }],
        )
        .unwrap();
        assert_eq!(
            render(START, &edited.moves),
            "1. e4 {mine [%clk 0:01:00]} e5"
        );
        // Not a Coach comment: another separator, an undecodable body.
        for comment in [
            "{[%crcoach\tOld.]}",
            "{[%crcoach a%zz]}",
            "{[%crcoach  two]}",
        ] {
            let bytes = stream(&start, &["e4", comment, "e5"]);
            assert_eq!(
                edit(
                    &start,
                    &bytes,
                    &[CommentOperation::RemoveComment {
                        at: at(1, Color::White, "e4")
                    }]
                ),
                Err(EditRefusal::NoCoachComment {
                    label: "1. e4".into()
                }),
                "{comment}"
            );
        }
    }

    #[test]
    fn variations_are_added_after_the_players_replaced_and_removed() {
        let start = Chess::default();
        let bytes = stream(&start, &["e4", "e5", "(", "c5", ")", "Nf3"]);
        let line = |first: &str| CommentOperation::SetVariation {
            at: at(1, Color::Black, "e5"),
            moves: vec![first.into(), "Nf3".into()],
            comments: vec![(1, "Develops.".into())],
        };
        let edited = edit(&start, &bytes, &[line("e6")]).unwrap();
        assert_eq!(
            render(START, &edited.moves),
            "1. e4 e5 (1... c5) (1... e6 {[%crcoachline]} 2. Nf3 {[%crcoach Develops.]}) 2. Nf3"
        );
        // Marks are read on the main line: the variation, not the comment inside it.
        assert_eq!(
            edited.marks,
            vec![CoachMark::Variation {
                label: "1... e5".into(),
                line: "e6 Nf3".into()
            }]
        );
        let replaced = edit(
            &start,
            &edited.moves,
            &[CommentOperation::SetVariation {
                at: at(1, Color::Black, "e5"),
                moves: vec!["e6".into(), "d4".into()],
                comments: vec![],
            }],
        )
        .unwrap();
        assert_eq!(
            render(START, &replaced.moves),
            "1. e4 e5 (1... c5) (1... e6 {[%crcoachline]} 2. d4) 2. Nf3"
        );
        let removed = edit(
            &start,
            &replaced.moves,
            &[CommentOperation::RemoveVariation {
                at: at(1, Color::Black, "e5"),
                first: "e6".into(),
            }],
        )
        .unwrap();
        assert_eq!(removed.moves, bytes);
        // The move played and the player's variation are refused as a first move.
        for first in ["e5", "c5"] {
            assert!(matches!(
                edit(&start, &bytes, &[line(first)]),
                Err(EditRefusal::Collision { .. })
            ));
        }
        assert!(matches!(
            edit(
                &start,
                &bytes,
                &[CommentOperation::SetVariation {
                    at: at(1, Color::Black, "e5"),
                    moves: vec!["e6".into(), "Ke7".into()],
                    comments: vec![],
                }]
            ),
            Err(EditRefusal::IllegalMove { index: 1, .. })
        ));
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
        let set = |number, side, san: &str| CommentOperation::SetComment {
            at: at(number, side, san),
            text: "x".into(),
        };
        assert!(edit(&start, &bytes, &[set(7, Color::Black, "Kd7")]).is_ok());
        assert!(edit(&start, &bytes, &[set(8, Color::White, "e4")]).is_ok());
        assert_eq!(
            edit(&start, &bytes, &[set(7, Color::White, "Kd7")]),
            Err(EditRefusal::MoveNotFound {
                label: "7. Kd7".into()
            })
        );
        assert_eq!(
            edit(&start, &bytes, &[set(8, Color::White, "e3")]),
            Err(EditRefusal::SanMismatch {
                label: "8. e4".into(),
                stored: "e4".into()
            })
        );
    }

    #[test]
    fn a_refused_operation_leaves_the_whole_batch_unapplied() {
        let start = Chess::default();
        let bytes = stream(&start, &["e4", "e5"]);
        let result = edit(
            &start,
            &bytes,
            &[
                CommentOperation::SetComment {
                    at: at(1, Color::White, "e4"),
                    text: "fine".into(),
                },
                CommentOperation::SetComment {
                    at: at(5, Color::White, "e4"),
                    text: "no such move".into(),
                },
            ],
        );
        assert!(matches!(result, Err(EditRefusal::MoveNotFound { .. })));
        let too_many = vec![
            CommentOperation::RemoveComment {
                at: at(1, Color::White, "e4")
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
            &[CommentOperation::SetVariation {
                at: at(1, Color::White, "Nd3"),
                moves: vec!["O-O".into()],
                comments: vec![],
            }],
        )
        .unwrap();
        assert_eq!(
            render(fen, &edited.moves),
            "1. Nd3 (1. O-O {[%crcoachline]}) 1... Nd6"
        );
    }
    #[test]
    fn a_coach_comment_inside_the_players_comment_is_replaced_without_touching_the_rest() {
        let start = Chess::default();
        let bytes = stream(
            &start,
            &["e4", "{mine [%crcoach Old.] [%clk 0:01:00]}", "e5"],
        );
        let edited = edit(
            &start,
            &bytes,
            &[CommentOperation::SetComment {
                at: at(1, Color::White, "e4"),
                text: "New.".into(),
            }],
        )
        .unwrap();
        assert_eq!(
            render(START, &edited.moves),
            "1. e4 {mine [%crcoach New.] [%clk 0:01:00]} e5"
        );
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
                    at: at(1, Color::White, "e4")
                }]
            ),
            Err(EditRefusal::NotEditable)
        );
    }

    #[test]
    fn the_players_variations_are_never_the_coaches() {
        let start = Chess::default();
        // The player's variation opens with a comment before its first move.
        let bytes = stream(&start, &["e4", "e5", "(", "{prep}", "c5", ")", "Nf3"]);
        assert_eq!(
            edit(
                &start,
                &bytes,
                &[CommentOperation::RemoveVariation {
                    at: at(1, Color::Black, "e5"),
                    first: "c5".into(),
                }]
            ),
            Err(EditRefusal::NoCoachVariation {
                label: "1... e5".into(),
                first: "c5".into()
            })
        );
        assert!(matches!(
            edit(
                &start,
                &bytes,
                &[CommentOperation::SetVariation {
                    at: at(1, Color::Black, "e5"),
                    moves: vec!["c5".into()],
                    comments: vec![],
                }]
            ),
            Err(EditRefusal::Collision { .. })
        ));
    }

    #[test]
    fn bounds_and_the_first_coach_comment_rule_hold() {
        let start = Chess::default();
        let bytes = stream(&start, &["e4", "e5"]);
        let e4 = || at(1, Color::White, "e4");
        let comment = |text: String| CommentOperation::SetComment { at: e4(), text };
        let line =
            |moves: Vec<String>, comments: Vec<(usize, String)>| CommentOperation::SetVariation {
                at: e4(),
                moves,
                comments,
            };
        for text in ["   ".to_owned(), "x".repeat(MAX_COACH_COMMENT_BYTES + 1)] {
            assert!(matches!(
                edit(&start, &bytes, &[comment(text)]),
                Err(EditRefusal::InvalidText { .. })
            ));
        }
        assert!(edit(
            &start,
            &bytes,
            &[comment("x".repeat(MAX_COACH_COMMENT_BYTES))]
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
        // Two Coach commands on one move: the first is the Coach's comment, read and replaced.
        let twice = stream(
            &start,
            &["e4", "{[%crcoach First.]}", "{[%crcoach Second.]}", "e5"],
        );
        let edited = edit(&start, &twice, &[comment("Third.".into())]).unwrap();
        assert_eq!(
            render(START, &edited.moves),
            "1. e4 {[%crcoach Third.]} {[%crcoach Second.]} e5"
        );
        assert_eq!(
            edited.marks,
            vec![CoachMark::Comment {
                label: "1. e4".into(),
                text: "Third.".into()
            }]
        );
    }
}
