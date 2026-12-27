//! The Coach's tools for notebook notes: `search_notebook`, `read_notebook`, `write_note`,
//! `change_note` and `archive_note`, with the position and the line of a lesson. The tools run on
//! [`PersonalTools`], which holds the turn's state.

use std::collections::HashMap;
use std::sync::Arc;

use serde::Deserialize;
use serde_json::json;
use shakmaty::Color;

use super::{
    answer_games::{read_stored_line, StoredLineRead},
    backend::ToolSpec,
    error::CoachError,
    game_note_tools::{resolve_stored_game_name, ReadLookupGame, StoredGameName},
    lines::{move_tokens, GameLine, GameMoveError, GameMoveName},
    notebook::{
        replay_lesson_line, truncate_chars, validate_lesson_position_fen, CoachChangeEntryInput,
        CoachEntryOutcome, CoachEntryRefusal, CoachLessonFields, CoachLessonOrigin,
        CoachWriteEntryInput, CoachWrittenEntry, GameNote, NotebookEntry, NotebookEntryKind,
        NotebookEntryWriter, NotebookStore, PersonalReadItem, PersonalSearchHit,
        PersonalSearchKind, PersonalSearchPage, MAX_BODY_BYTES, MAX_COACH_READ_IDS,
        MAX_GROUP_CHARS, MAX_ID_CHARS, MAX_LINE_MOVES, MAX_LINE_MOVE_CHARS, MAX_PAGE_LIMIT,
        MAX_SEARCH_CHARS, MAX_SOURCE_CHARS, MAX_TITLE_CHARS, MAX_WHEN_TO_USE_CHARS,
    },
    personal::PersonalActivity,
    personal_briefing::{coach_note_bytes, truncate_for_fence, yours},
    personal_databases::{
        lookup_game_link, lookup_game_origin_triple, LookupList, LOOKUP_DEADLINE,
    },
    personal_game_links::record_resolved_game,
    personal_game_moves::marked_move,
    personal_tools::PersonalTools,
    tool_result::{
        error_result, invalid_arguments, map_store_error, map_write_store_error, paged_tool_result,
        tool_arguments, whole_items_result, WriteOp,
    },
};

pub(crate) const SEARCH_NOTEBOOK: &str = "search_notebook";
pub(crate) const READ_NOTEBOOK: &str = "read_notebook";
pub(crate) const WRITE_NOTE: &str = "write_note";
pub(crate) const CHANGE_NOTE: &str = "change_note";
pub(crate) const ARCHIVE_NOTE: &str = "archive_note";
/// The bytes all active Coach notes may take together as the briefing writes them
/// ([`coach_note_bytes`]; step 18, B): the briefing's bound for the notes part, so every note the
/// Coach keeps is in every briefing.
pub(crate) const MAX_COACH_NOTES_BUDGET_BYTES: usize =
    super::personal_briefing::MAX_COACH_NOTES_BYTES;

/// How many notes a budget refusal names in each of its two lists.
const BUDGET_REFUSAL_NOTES: usize = 5;
/// Maximum UTF-8 byte length of one item returned by `read_notebook`: a 16 KiB body plus
/// headers and a 200-character when-to-use line stay uncut.
pub(crate) const MAX_READ_ITEM_BYTES: usize = MAX_BODY_BYTES + 2 * 1024;
/// Maximum hits returned by `search_notebook` (C4).
pub(crate) const MAX_SEARCH_HITS: u32 = 20;
const ITEM_CUT_LINE: &str = "\n(Item was cut to fit the size limit.)";
/// How a lesson's position is named, for `write_note` and `change_note`.
const LESSON_POSITION_FORM: &str = "A lesson position is exactly one of fen or from_game: \
     { \"fen\": \"...\" } or { \"from_game\": { \"game\": \"<game id>\", \"move\": \"23... Rd8\" } }.";

/// The `position` field of `write_note` and `change_note` ([`LessonPositionArg`]).
fn lesson_position_schema(description: &str) -> serde_json::Value {
    json!({
        "type": "object",
        "description": description,
        "properties": {
            "fen": { "type": "string", "description": "The position as a FEN." },
            "from_game": {
                "type": "object",
                "description": "The position of a game before the named move; the lesson then links to that game.",
                "properties": {
                    "game": {
                        "type": "string",
                        "description": "The game's identifier from the games digest or a tool result, '<alias>:<id>' for a database game, or 'board' for the game on the board."
                    },
                    "move": {
                        "type": "string",
                        "description": "The move with its number, such as '23... Rd8' for Black or '24. Qe2' for White."
                    }
                },
                "required": ["game", "move"],
                "additionalProperties": false
            }
        },
        "additionalProperties": false
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SearchNotebookArgs {
    #[serde(default)]
    query: Option<String>,
    #[serde(default)]
    kind: Option<String>,
    #[serde(default)]
    offset: u32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReadNotebookArgs {
    ids: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WriteNoteArgs {
    kind: String,
    title: String,
    body: String,
    #[serde(default)]
    group: Option<String>,
    #[serde(default)]
    when_to_use: Option<String>,
    #[serde(default)]
    position: Option<LessonPositionArg>,
    #[serde(default)]
    line: Option<String>,
    #[serde(default)]
    source: Option<String>,
    #[serde(default)]
    orientation: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ChangeNoteArgs {
    id: String,
    title: String,
    body: String,
    #[serde(default)]
    group: Option<String>,
    #[serde(default)]
    when_to_use: Option<String>,
    #[serde(default)]
    position: Option<LessonPositionArg>,
    #[serde(default)]
    line: Option<String>,
    #[serde(default)]
    source: Option<String>,
    #[serde(default)]
    orientation: Option<String>,
    #[serde(default)]
    origin: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LessonPositionArg {
    #[serde(default)]
    fen: Option<String>,
    #[serde(default)]
    from_game: Option<FromGameArg>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FromGameArg {
    game: String,
    #[serde(rename = "move")]
    named_move: String,
}

struct ResolvedLessonPosition {
    fen: String,
    /// The player's side in a reviewed game.
    players_side: Option<crate::db::BoardOrientation>,
    origin: Option<CoachLessonOrigin>,
}

struct ResolvedLessonChange {
    position_fen: Option<String>,
    orientation: Option<crate::db::BoardOrientation>,
    line_san: Option<Vec<String>>,
    origin: Option<CoachLessonOrigin>,
    clear_origin: bool,
}

struct LessonGameLoad<'a> {
    database: crate::infra::path_authority::DatabaseHandle,
    id: i32,
    label: &'a str,
    missing: &'a str,
    /// The main line the game must still have; without it the row holds another game (`missing`).
    analysis_key: Option<&'a str>,
}

pub(crate) fn parse_orientation(
    value: Option<&str>,
) -> Result<Option<crate::db::BoardOrientation>, String> {
    match value.map(str::trim) {
        None | Some("") => Ok(None),
        Some("white") => Ok(Some(crate::db::BoardOrientation::White)),
        Some("black") => Ok(Some(crate::db::BoardOrientation::Black)),
        Some(_) => Err("A lesson orientation is white or black.".to_owned()),
    }
}

pub(crate) fn parse_line_tokens(line: Option<&str>) -> Result<Vec<String>, String> {
    let Some(line) = line else {
        return Ok(Vec::new());
    };
    let tokens = move_tokens(line);
    if tokens.len() > MAX_LINE_MOVES {
        return Err(format!("A lesson line has at most {MAX_LINE_MOVES} moves."));
    }
    for token in &tokens {
        if token.chars().count() > MAX_LINE_MOVE_CHARS {
            return Err(format!(
                "A lesson move is at most {MAX_LINE_MOVE_CHARS} characters."
            ));
        }
    }
    Ok(tokens)
}

fn side_to_move_of(fen: &str) -> crate::db::BoardOrientation {
    if fen.split_whitespace().nth(1) == Some("b") {
        crate::db::BoardOrientation::Black
    } else {
        crate::db::BoardOrientation::White
    }
}

fn named_move_label(name: GameMoveName, san: &str) -> String {
    if name.side == Color::White {
        format!("{}. {san}", name.move_number)
    } else {
        format!("{}... {san}", name.move_number)
    }
}

fn position_from_game_line(
    line: &GameLine,
    named: &str,
    origin: Option<CoachLessonOrigin>,
) -> Result<ResolvedLessonPosition, String> {
    let marked = marked_move(named).ok_or_else(|| {
        "A from_game move is named '<number>. <SAN>' or '<number>... <SAN>'.".to_owned()
    })?;
    let name = marked.name;
    let san = marked.token;
    let before = match line.position_at(name) {
        Ok(before) => before,
        Err(err) => return Err(err.explain()),
    };
    let Some(played) = before.next_move.as_deref() else {
        let last = line.numbered(line.uci().len() - 1);
        return Err(GameMoveError::PastEnd { asked: name, last }.explain());
    };
    if line.checked_move(name, san).is_none() {
        return Err(format!(
            "The move at {} is {played}.",
            named_move_label(name, played)
        ));
    }
    let stored = validate_lesson_position_fen(&before.turn.fen())?;
    Ok(ResolvedLessonPosition {
        fen: stored,
        players_side: None,
        origin,
    })
}

fn lesson_origin_from_lookup(
    list: &LookupList,
    alias: &str,
    game: &crate::db::NormalizedGame,
) -> Option<CoachLessonOrigin> {
    let db = list.find(alias)?;
    let (source_id, content_id, row_number_hint) = lookup_game_origin_triple(db, game)?;
    Some(CoachLessonOrigin {
        source_id,
        content_id,
        row_number_hint,
        origin_label: lesson_origin_label(game),
        origin_white: nonempty_cut(&game.white),
    })
}

fn lesson_origin_label(game: &crate::db::NormalizedGame) -> Option<String> {
    let white = game.white.trim();
    let black = game.black.trim();
    let white = if white.is_empty() { "?" } else { white };
    let black = if black.is_empty() { "?" } else { black };
    let event = game.event.trim();
    let year = game.date.as_deref().and_then(|date| {
        let year = date.trim().get(..4)?;
        year.bytes().all(|b| b.is_ascii_digit()).then_some(year)
    });
    let label = match (event.is_empty(), year) {
        (false, Some(year)) => format!("{white} – {black}, {event} {year}"),
        (false, None) => format!("{white} – {black}, {event}"),
        (true, Some(year)) => format!("{white} – {black}, {year}"),
        (true, None) => format!("{white} – {black}"),
    };
    nonempty_cut(&label)
}

fn nonempty_cut(value: &str) -> Option<String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(truncate_chars(trimmed, MAX_SOURCE_CHARS))
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ArchiveNoteArgs {
    id: String,
}

/// The refusal a Coach's note gets when it would push the active Coach notes past
/// [`MAX_COACH_NOTES_BUDGET_BYTES`] (step 18, B), counted as the briefing writes them;
/// `replacing` names the note a change replaces, whose group stays when `group` is `None`; a new
/// or a restored note replaces none. A
/// change that does not grow the total is never refused, and a change of an entry that is not a
/// Coach note is outside the budget.
pub(crate) async fn notes_budget_refusal(
    notebook: &Arc<NotebookStore>,
    turn_id: &str,
    replacing: Option<&str>,
    title: &str,
    body: &str,
    group: Option<&str>,
) -> Result<Option<String>, CoachError> {
    let notes = match notebook.list_coach_notes_by_recency(MAX_PAGE_LIMIT).await {
        Ok(notes) => notes,
        Err(err) => return map_store_error(err, turn_id, "notes_budget").map(Some),
    };
    let bytes = |entry: &NotebookEntry| {
        coach_note_bytes(&entry.id, &entry.title, entry.group.as_deref(), &entry.body)
    };
    let used: usize = notes.iter().map(bytes).sum();
    let (replaced, new_bytes) = match replacing {
        // A new or a restored note; every id is a UUID, and all of them are equally long.
        None => {
            let id = uuid::Uuid::nil().to_string();
            (0, coach_note_bytes(&id, title, group, body))
        }
        Some(id) => match notes.iter().find(|entry| entry.id == id) {
            Some(entry) => {
                let group = group.or(entry.group.as_deref());
                (bytes(entry), coach_note_bytes(id, title, group, body))
            }
            None => return Ok(None),
        },
    };
    let total = used - replaced + new_bytes;
    if total <= MAX_COACH_NOTES_BUDGET_BYTES || total <= used {
        return Ok(None);
    }
    let item = |entry: &NotebookEntry| json!({ "id": entry.id, "title": entry.title, "bytes": bytes(entry) });
    let mut largest: Vec<&NotebookEntry> = notes.iter().collect();
    largest.sort_by_key(|entry| std::cmp::Reverse(bytes(entry)));
    // Newest updated first, so the least recently updated are at the end.
    let oldest: Vec<_> = notes
        .iter()
        .rev()
        .take(BUDGET_REFUSAL_NOTES)
        .map(item)
        .collect();
    Ok(Some(
        json!({
            "error": format!(
                "Refused: your notes about the player may hold {MAX_COACH_NOTES_BUDGET_BYTES} \
                 bytes together, counted as your briefing lists them with id, group and date, \
                 and would hold {total}. Merge notes about the same topic with \
                 change_note, shorten them, or archive notes that no longer hold, then try again."
            ),
            "used_bytes": used,
            "largest": largest.into_iter().take(BUDGET_REFUSAL_NOTES).map(item).collect::<Vec<_>>(),
            "least_recently_updated": oldest,
        })
        .to_string(),
    ))
}

fn when_to_use_refusal(kind: NotebookEntryKind, when_to_use: Option<&str>) -> Option<String> {
    if kind == NotebookEntryKind::Procedure {
        let Some(raw) = when_to_use else {
            return Some(error_result(
                "Invalid arguments: kind procedure needs when_to_use (1 to 200 characters).",
            ));
        };
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            Some(error_result(
                "Invalid arguments: kind procedure needs when_to_use (1 to 200 characters).",
            ))
        } else if trimmed.chars().count() > MAX_WHEN_TO_USE_CHARS
            || trimmed.chars().any(char::is_control)
        {
            Some(error_result(
                "Invalid arguments: when_to_use must be 1 to 200 characters without control characters.",
            ))
        } else {
            None
        }
    } else if when_to_use.is_some_and(|value| !value.trim().is_empty()) {
        Some(error_result(
            "Invalid arguments: when_to_use is only for kind procedure.",
        ))
    } else {
        None
    }
}

fn parse_search_kind(raw: &str) -> Option<PersonalSearchKind> {
    match raw {
        "principle" => Some(PersonalSearchKind::Principle),
        "lesson" => Some(PersonalSearchKind::Lesson),
        "note" => Some(PersonalSearchKind::Note),
        "coachNote" => Some(PersonalSearchKind::CoachNote),
        "procedure" => Some(PersonalSearchKind::Procedure),
        "gameNote" => Some(PersonalSearchKind::GameNote),
        _ => None,
    }
}

/// One line of a `search_notebook` result.
fn format_search_hit(hit: &PersonalSearchHit) -> String {
    let group = hit
        .group
        .as_deref()
        .filter(|group| !group.is_empty())
        .map(|group| format!(" [group: {group}]"))
        .unwrap_or_default();
    let archived = if hit.archived { " [archived]" } else { "" };
    let yours = yours(hit.coach_written);
    let head = format!(
        "- [{}] ({}) {}{group}{archived}{yours}",
        hit.id,
        hit.kind.as_str(),
        hit.title
    );
    match hit.snippet.trim() {
        "" => head,
        snippet => format!("{head}: {snippet}"),
    }
}

fn written_by_line(writer: NotebookEntryWriter) -> String {
    let writer = match writer {
        NotebookEntryWriter::Coach => "you",
        NotebookEntryWriter::User => "the player",
    };
    format!("Written by: {writer}")
}

fn format_entry_full(entry: &NotebookEntry) -> String {
    let mut lines = Vec::new();
    lines.push(format!("ID: {}", entry.id));
    lines.push(format!("Kind: {}", entry.kind.as_str()));
    lines.push(written_by_line(entry.writer));
    lines.push(format!("Title: {}", entry.title));
    if let Some(when_to_use) = &entry.when_to_use {
        if !when_to_use.is_empty() {
            lines.push(format!("When to use: {when_to_use}"));
        }
    }
    if let Some(group) = &entry.group {
        if !group.is_empty() {
            lines.push(format!("Group: {group}"));
        }
    }
    if let Some(source) = &entry.source {
        if !source.is_empty() {
            lines.push(format!("Source: {source}"));
        }
    }
    if entry.in_focus {
        lines.push("In focus: yes".to_owned());
    }
    if entry.archived {
        lines.push("Archived: yes".to_owned());
    }
    if let Some(fen) = &entry.position_fen {
        lines.push(format!("Position FEN: {fen}"));
    }
    if let Some(side) = entry.orientation {
        lines.push(format!(
            "Board shown from: {}",
            match side {
                crate::db::BoardOrientation::White => "White",
                crate::db::BoardOrientation::Black => "Black",
            }
        ));
    }
    if let Some(game) = &entry.origin_label {
        lines.push(format!("From the game: {game}"));
    }
    if !entry.line_san.is_empty() {
        lines.push(format!("Line: {}", entry.line_san.join(" ")));
    }
    if !entry.body.trim().is_empty() {
        lines.push(format!("Body:\n{}", entry.body.trim()));
    }
    truncate_for_fence(None, &lines.join("\n"), MAX_READ_ITEM_BYTES, ITEM_CUT_LINE)
}

pub(crate) fn format_game_note_full(
    note: &GameNote,
    category_names: &HashMap<String, String>,
) -> String {
    let mut lines = Vec::new();
    lines.push(format!("ID: {}", note.analysis_key));
    lines.push("Kind: gameNote".to_owned());
    lines.push(written_by_line(note.writer));
    lines.push(format!(
        "Game: {} vs {} ({}, {})",
        note.white, note.black, note.result, note.date
    ));
    if !note.event.trim().is_empty() {
        lines.push(format!("Event: {}", note.event.trim()));
    }
    if !note.conclusion.trim().is_empty() {
        lines.push(format!("Conclusion:\n{}", note.conclusion.trim()));
    }
    if !note.principle_marks.is_empty() {
        lines.push("Principle marks:".to_owned());
        for mark in &note.principle_marks {
            let status = if mark.kept { "kept" } else { "not kept" };
            lines.push(format!("- {}: {status}", mark.principle_title));
        }
    }
    if !note.takeaways.is_empty() {
        lines.push("Takeaways:".to_owned());
        for t in &note.takeaways {
            let move_part = t
                .move_label
                .as_deref()
                .filter(|s| !s.is_empty())
                .map(|m| format!("[{m}] "))
                .unwrap_or_default();
            let cat_part = t
                .category_id
                .as_deref()
                .and_then(|id| category_names.get(id))
                .map(|name| format!(" ({name})"))
                .unwrap_or_default();
            lines.push(format!("- {move_part}{}{cat_part}", t.text.trim()));
        }
    }
    truncate_for_fence(None, &lines.join("\n"), MAX_READ_ITEM_BYTES, ITEM_CUT_LINE)
}

/// The tool's answer to a change or archive the store did or refused (step 21, D).
fn entry_outcome_result(status: &str, outcome: CoachEntryOutcome) -> String {
    match outcome {
        CoachEntryOutcome::Done(written) => write_result(status, &written),
        CoachEntryOutcome::Refused(CoachEntryRefusal::Archived) => {
            error_result("Refused: the entry is archived. Bring it back with restore_note first.")
        }
    }
}

fn write_result(status: &str, written: &CoachWrittenEntry) -> String {
    let entry = &written.entry;
    json!({
        "status": status,
        "id": entry.id,
        "kind": entry.kind.as_str(),
        "title": entry.title,
        "change_id": written.change_id,
    })
    .to_string()
}

fn validate_entry_id(id: &str) -> Result<(), String> {
    if id.is_empty()
        || id.trim().is_empty()
        || id.chars().count() > MAX_ID_CHARS
        || id.chars().any(char::is_control)
    {
        return Err(error_result(
            "Invalid arguments: id must be 1 to 128 characters without control characters.",
        ));
    }
    Ok(())
}

/// The trimmed title when title, body and group are within a notebook entry's bounds, else why not.
pub(crate) fn validate_note_fields(
    title: &str,
    body: &str,
    group: Option<&str>,
) -> Result<String, String> {
    let trimmed_title = title.trim();
    if trimmed_title.is_empty()
        || trimmed_title.chars().count() > MAX_TITLE_CHARS
        || trimmed_title.chars().any(char::is_control)
    {
        return Err("title must be 1 to 200 characters without control characters.".to_owned());
    }
    if body.len() > MAX_BODY_BYTES || body.contains('\0') {
        return Err("body must be at most 16 KiB and contain no NUL characters.".to_owned());
    }
    if let Some(raw_group) = group {
        let trimmed_group = raw_group.trim();
        if trimmed_group.chars().count() > MAX_GROUP_CHARS
            || trimmed_group.chars().any(char::is_control)
        {
            return Err(
                "group must be at most 64 characters without control characters.".to_owned(),
            );
        }
    }
    Ok(trimmed_title.to_owned())
}

/// `search_notebook` and `read_notebook`.
pub(super) fn read_specs() -> Vec<ToolSpec> {
    vec![
        ToolSpec {
            name: SEARCH_NOTEBOOK,
            description: "Search the player's notebook entries and game notes by text, or list \
                          the newest of them when no query is given, optionally filtered by kind. \
                          Returns up to 20 items with id, kind, title, group and a short snippet, \
                          newest created first; '(yours)' marks what you wrote. The last line \
                          says how many there are in all; go on from the offset it names. \
                          Archiving an item moves nothing; deleting one, or changing it so \
                          that the query no longer finds it, shifts the items after it.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "Text to search for in titles, bodies, groups and game notes \
                                        (any case, with or without accents and apostrophes). \
                                        Leave it out to list the newest items."
                    },
                    "kind": {
                        "type": "string",
                        "enum": ["principle", "lesson", "note", "coachNote", "procedure", "gameNote"],
                        "description": "Optional kind filter."
                    },
                    "offset": {
                        "type": "integer",
                        "minimum": 0,
                        "description": "How many items to skip (default 0)."
                    }
                },
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: READ_NOTEBOOK,
            description:
                "Read up to 6 notebook entries or game notes in full by their identifiers.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "ids": {
                        "type": "array",
                        "items": { "type": "string" },
                        "minItems": 1,
                        "maxItems": MAX_COACH_READ_IDS,
                        "description": "Identifiers of notebook entries or game notes to read."
                    }
                },
                "required": ["ids"],
                "additionalProperties": false
            }),
        },
    ]
}

/// `write_note`, `change_note` and `archive_note`.
pub(super) fn write_specs() -> Vec<ToolSpec> {
    vec![
        ToolSpec {
            name: WRITE_NOTE,
            description: "Write a new entry of the Coach's own in the player's notebook \
                          (kind: coachNote, principle, note, procedure or lesson). Keep each note \
                          short and about one thing. A procedure needs when_to_use. A lesson may \
                          take a position (a FEN or a named move of a game), a legal line from \
                          that position, a free-text source and the board orientation.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "kind": {
                        "type": "string",
                        "enum": ["coachNote", "principle", "note", "procedure", "lesson"],
                        "description": "Entry kind: coachNote, principle, note, procedure or lesson."
                    },
                    "title": {
                        "type": "string",
                        "description": "Short entry title (1 to 200 characters)."
                    },
                    "body": {
                        "type": "string",
                        "description": "Plain-text entry body (up to 16 KiB)."
                    },
                    "group": {
                        "type": "string",
                        "description": "Optional group name (up to 64 characters)."
                    },
                    "when_to_use": {
                        "type": "string",
                        "description": "Required for kind procedure: one line naming when to use it (1 to 200 characters)."
                    },
                    "position": lesson_position_schema(
                        "Lesson position: exactly one of fen or from_game. A lesson without a \
                         position is allowed."
                    ),
                    "line": {
                        "type": "string",
                        "description": format!(
                            "Lesson line in SAN from the position, at most {MAX_LINE_MOVES} moves. \
                             Refused without a position."
                        )
                    },
                    "source": {
                        "type": "string",
                        "description": "Optional free-text source of a lesson (up to 200 characters)."
                    },
                    "orientation": {
                        "type": "string",
                        "enum": ["white", "black"],
                        "description": "Side at the bottom of a lesson board; default the player's side when known, else the side to move."
                    }
                },
                "required": ["kind", "title", "body"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: CHANGE_NOTE,
            description: "Change the title, body and optional group of an active notebook entry: \
                          your own notes at any time, an entry the player wrote (principle, \
                          lesson, note or procedure) only when the player asked for it or agreed \
                          in this conversation. A lesson also takes position, line, source and \
                          orientation; leave them out to keep the stored values. A procedure also \
                          takes when_to_use.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "id": {
                        "type": "string",
                        "description": "Identifier of the entry to change."
                    },
                    "title": {
                        "type": "string",
                        "description": "Updated title (1 to 200 characters)."
                    },
                    "body": {
                        "type": "string",
                        "description": "Updated plain-text body (up to 16 KiB)."
                    },
                    "group": {
                        "type": "string",
                        "description": "Optional new group name (up to 64 characters); leave it out to keep the entry's group, give an empty text to remove it."
                    },
                    "when_to_use": {
                        "type": "string",
                        "description": "Required when the entry is a procedure (1 to 200 characters); refused on every other kind."
                    },
                    "position": lesson_position_schema(
                        "Replace a lesson's position: exactly one of fen or from_game."
                    ),
                    "line": {
                        "type": "string",
                        "description": "Replace a lesson's line in SAN from the position."
                    },
                    "source": {
                        "type": "string",
                        "description": "Replace a lesson's free-text source; empty text removes it."
                    },
                    "orientation": {
                        "type": "string",
                        "enum": ["white", "black"],
                        "description": "Replace a lesson's board orientation. Left out, it stays, except that a from_game position of a reviewed game shows the player's side."
                    },
                    "origin": {
                        "type": "string",
                        "enum": ["none"],
                        "description": "Give origin: none to remove a stored game origin. A new from_game replaces it."
                    }
                },
                "required": ["id", "title", "body"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: ARCHIVE_NOTE,
            description: "Archive an active notebook entry: your own notes when they no longer \
                          hold, an entry the player wrote only when the player asked for it or \
                          agreed in this conversation. A principle in focus leaves it.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "id": {
                        "type": "string",
                        "description": "Identifier of the entry to archive."
                    }
                },
                "required": ["id"],
                "additionalProperties": false
            }),
        },
    ]
}

impl PersonalTools {
    async fn resolve_lesson_fields(
        &self,
        position: Option<&LessonPositionArg>,
        line: Option<&str>,
        source: Option<&str>,
        orientation: Option<&str>,
        tool: &str,
    ) -> Result<Result<CoachLessonFields, String>, CoachError> {
        let resolved = match self.resolve_position(position, tool).await? {
            Ok(resolved) => resolved,
            Err(refusal) => return Ok(Err(refusal)),
        };
        if resolved.is_none()
            && (line.is_some_and(|raw| !raw.trim().is_empty()) || orientation.is_some())
        {
            return Ok(Err(
                "A lesson line or orientation needs a position.".to_owned()
            ));
        }
        let Some(resolved) = resolved else {
            return Ok(Ok(CoachLessonFields {
                source: source.map(str::to_owned),
                ..CoachLessonFields::default()
            }));
        };
        let orientation = match parse_orientation(orientation) {
            Ok(Some(side)) => Some(side),
            Ok(None) => Some(
                resolved
                    .players_side
                    .unwrap_or_else(|| side_to_move_of(&resolved.fen)),
            ),
            Err(refusal) => return Ok(Err(refusal)),
        };
        let line_san = match parse_line_tokens(line) {
            Ok(tokens) => tokens,
            Err(refusal) => return Ok(Err(refusal)),
        };
        if !line_san.is_empty() {
            if let Err(refusal) = replay_lesson_line(&resolved.fen, &line_san) {
                return Ok(Err(refusal));
            }
        }
        Ok(Ok(CoachLessonFields {
            source: source.map(str::to_owned),
            position_fen: Some(resolved.fen),
            orientation,
            line_san,
            source_id: resolved.origin.as_ref().map(|o| o.source_id.clone()),
            content_id: resolved.origin.as_ref().map(|o| o.content_id.clone()),
            row_number_hint: resolved.origin.as_ref().map(|o| o.row_number_hint),
            origin_label: resolved
                .origin
                .as_ref()
                .and_then(|o| o.origin_label.clone()),
            origin_white: resolved
                .origin
                .as_ref()
                .and_then(|o| o.origin_white.clone()),
            picture_id: None,
        }))
    }

    async fn resolve_lesson_change(
        &self,
        position: Option<&LessonPositionArg>,
        line: Option<&str>,
        orientation: Option<&str>,
        origin: Option<&str>,
        stored_orientation: Option<crate::db::BoardOrientation>,
        tool: &str,
    ) -> Result<Result<ResolvedLessonChange, String>, CoachError> {
        let resolved = match self.resolve_position(position, tool).await? {
            Ok(resolved) => resolved,
            Err(refusal) => return Ok(Err(refusal)),
        };
        let orientation = match parse_orientation(orientation) {
            // A new position keeps the side the lesson is shown from, unless the game says which
            // side the player had. Only a lesson without a stored side takes the side to move.
            Ok(side) => side.or_else(|| {
                resolved.as_ref().map(|resolved| {
                    resolved
                        .players_side
                        .or(stored_orientation)
                        .unwrap_or_else(|| side_to_move_of(&resolved.fen))
                })
            }),
            Err(refusal) => return Ok(Err(refusal)),
        };
        let line_san = match parse_line_tokens(line) {
            Ok(tokens) => {
                if line.is_some() {
                    Some(tokens)
                } else {
                    None
                }
            }
            Err(refusal) => return Ok(Err(refusal)),
        };
        let resolved_origin = resolved
            .as_ref()
            .and_then(|resolved| resolved.origin.clone());
        // A new from_game replaces the stored origin, including when it yields none (`board`,
        // or a look-up database with no sourceKey). A new fen keeps the stored origin.
        let from_game = position.is_some_and(|position| position.from_game.is_some());
        let clear_origin = origin == Some("none") || (from_game && resolved_origin.is_none());
        Ok(Ok(ResolvedLessonChange {
            position_fen: resolved.map(|resolved| resolved.fen),
            orientation,
            line_san,
            origin: resolved_origin,
            clear_origin,
        }))
    }

    async fn resolve_position(
        &self,
        position: Option<&LessonPositionArg>,
        tool: &str,
    ) -> Result<Result<Option<ResolvedLessonPosition>, String>, CoachError> {
        let Some(position) = position else {
            return Ok(Ok(None));
        };
        match (&position.fen, &position.from_game) {
            (Some(fen), None) => match validate_lesson_position_fen(fen) {
                Ok(stored) => Ok(Ok(Some(ResolvedLessonPosition {
                    fen: stored,
                    players_side: None,
                    origin: None,
                }))),
                Err(reason) => Ok(Err(reason)),
            },
            (None, Some(from_game)) => self.resolve_from_game(from_game, tool).await,
            (None, None) | (Some(_), Some(_)) => Ok(Err(LESSON_POSITION_FORM.to_owned())),
        }
    }

    async fn load_lesson_game_line(
        &self,
        load: LessonGameLoad<'_>,
        tool: &str,
    ) -> Result<Result<(crate::db::NormalizedGame, GameLine), String>, CoachError> {
        read_stored_line(StoredLineRead {
            read: ReadLookupGame {
                access: self.lookup_access.clone(),
                cancellation: &self.cancellation,
                deadline: LOOKUP_DEADLINE,
                tool,
                turn_id: &self.turn_id,
                database: load.database,
                id: load.id,
                label: load.label,
            },
            missing: load.missing,
            analysis_key: load.analysis_key,
        })
        .await
    }

    async fn resolve_from_game(
        &self,
        from_game: &FromGameArg,
        tool: &str,
    ) -> Result<Result<Option<ResolvedLessonPosition>, String>, CoachError> {
        let named = from_game.named_move.trim();
        let game_name = from_game.game.trim();
        if game_name.eq_ignore_ascii_case("board") {
            let Some(line) = self.board_line.as_ref() else {
                return Ok(Err(
                    "This board has no game moves to start from; give a FEN, or name a game."
                        .to_owned(),
                ));
            };
            return Ok(position_from_game_line(line, named, None).map(Some));
        }
        let Some(cache) = self.review_cache.as_ref() else {
            return Ok(Err(
                "The player's databases cannot be read in this turn.".to_owned()
            ));
        };
        let named_game = match resolve_stored_game_name(
            game_name,
            &self.lookup,
            &self.review_sources,
            cache,
            self.rules_version,
            tool,
            &self.turn_id,
        )
        .await?
        {
            Ok(named) => named,
            Err(refusal) => return Ok(Err(refusal.text())),
        };
        match named_game {
            StoredGameName::Library {
                database,
                game_id,
                alias,
            } => {
                let loaded = match self
                    .load_lesson_game_line(
                        LessonGameLoad {
                            database,
                            id: game_id,
                            label: &alias,
                            missing: "The game is not in its database.",
                            analysis_key: None,
                        },
                        tool,
                    )
                    .await?
                {
                    Ok(loaded) => loaded,
                    Err(refusal) => return Ok(Err(refusal)),
                };
                let (game, line) = loaded;
                let origin = lesson_origin_from_lookup(&self.lookup, &alias, &game);
                if let (Some(record), Some(db)) = (&self.resolved_games, self.lookup.find(&alias)) {
                    if let Some(link) = lookup_game_link(db, &game) {
                        record_resolved_game(record, format!("{alias}:{game_id}"), link);
                    }
                }
                Ok(position_from_game_line(&line, named, origin).map(Some))
            }
            StoredGameName::Reviewed {
                target,
                source,
                row,
                ..
            } => {
                let loaded = match self
                    .load_lesson_game_line(
                        LessonGameLoad {
                            database: source.database.clone(),
                            id: row,
                            label: &target.source_id,
                            missing:
                                "The game is no longer where it was reviewed, or it changed since.",
                            analysis_key: Some(&target.analysis_key),
                        },
                        tool,
                    )
                    .await?
                {
                    Ok(loaded) => loaded,
                    Err(refusal) => return Ok(Err(refusal)),
                };
                let (game, line) = loaded;
                let players_side = target.user_side.map(|side| match side {
                    super::review_cache::ReviewUserSide::White => {
                        crate::db::BoardOrientation::White
                    }
                    super::review_cache::ReviewUserSide::Black => {
                        crate::db::BoardOrientation::Black
                    }
                });
                let Some(row_number_hint) = u32::try_from(target.row_number_hint)
                    .ok()
                    .filter(|row| *row >= 1)
                else {
                    return Ok(Err(
                        "The reviewed game's row cannot be stored as a lesson origin.".to_owned(),
                    ));
                };
                let origin = Some(CoachLessonOrigin {
                    source_id: target.source_id.clone(),
                    content_id: target.content_id.clone(),
                    row_number_hint,
                    origin_label: lesson_origin_label(&game),
                    origin_white: nonempty_cut(&game.white),
                });
                match position_from_game_line(&line, named, origin) {
                    Ok(mut resolved) => {
                        resolved.players_side = players_side;
                        Ok(Ok(Some(resolved)))
                    }
                    Err(refusal) => Ok(Err(refusal)),
                }
            }
        }
    }

    pub(super) async fn run_search_notebook(
        &self,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        let args: SearchNotebookArgs = match tool_arguments(
            arguments,
            "expected { query?: string, kind?: string, offset?: integer from 0 }.",
        ) {
            Ok(args) => args,
            Err(refusal) => return Ok(refusal),
        };
        // Without a query (or with a blank one) the newest items are listed (step 8, R3.4).
        let query = args
            .query
            .as_deref()
            .map(str::trim)
            .filter(|query| !query.is_empty());
        if query.is_some_and(|query| query.chars().count() > MAX_SEARCH_CHARS) {
            return Ok(error_result(
                "Invalid arguments: query must be at most 200 characters.",
            ));
        }
        let kind = match args.kind.as_deref() {
            None => None,
            Some(raw) => match parse_search_kind(raw) {
                Some(parsed) => Some(parsed),
                None => {
                    return Ok(error_result(
                        "Invalid arguments: kind must be principle, lesson, note, coachNote, procedure or gameNote.",
                    ))
                }
            },
        };
        on_activity(PersonalActivity::looking_up(query));
        match self
            .notebook
            .search_notebook_for_coach(query.map(str::to_owned), kind, MAX_SEARCH_HITS, args.offset)
            .await
        {
            Ok(PersonalSearchPage { hits, total }) if hits.is_empty() && total > 0 => {
                Ok(format!("No items at this offset ({total} in all)."))
            }
            Ok(PersonalSearchPage { hits, .. }) if hits.is_empty() => Ok(if query.is_some() {
                "No matching entries or game notes found."
            } else {
                "No entries or game notes found."
            }
            .to_owned()),
            Ok(PersonalSearchPage { hits, total }) => {
                let lines: Vec<String> = hits.iter().map(format_search_hit).collect();
                Ok(paged_tool_result(
                    "search_notebook_result",
                    "",
                    &lines,
                    args.offset as usize,
                    total as usize,
                    "",
                ))
            }
            Err(err) => map_store_error(err, &self.turn_id, SEARCH_NOTEBOOK),
        }
    }

    pub(super) async fn run_read_notebook(
        &self,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        let args: ReadNotebookArgs = match tool_arguments(
            arguments,
            &format!("expected {{ ids: string[] }} with 1 to {MAX_COACH_READ_IDS} identifiers."),
        ) {
            Ok(args) => args,
            Err(refusal) => return Ok(refusal),
        };
        if args.ids.is_empty() || args.ids.len() > MAX_COACH_READ_IDS {
            return Ok(invalid_arguments(&format!(
                "ids must contain 1 to {MAX_COACH_READ_IDS} identifiers."
            )));
        }
        if args.ids.iter().any(|id| id.trim().is_empty()) {
            return Ok(error_result("Invalid arguments: ids must be non-empty."));
        }
        on_activity(PersonalActivity::looking_up(None));
        match self.notebook.read_notebook_items_for_coach(args.ids).await {
            Ok(items) => {
                let mut parts = Vec::with_capacity(items.len());
                for item in items {
                    match item {
                        PersonalReadItem::Entry(entry) => {
                            parts.push((entry.id.clone(), format_entry_full(&entry)))
                        }
                        PersonalReadItem::GameNote {
                            note,
                            category_names,
                        } => parts.push((
                            note.analysis_key.clone(),
                            format_game_note_full(&note, &category_names),
                        )),
                        PersonalReadItem::NotFound(id) => {
                            let text = format!("ID: {id}\nNot found.");
                            parts.push((id, text))
                        }
                    }
                }
                Ok(whole_items_result("read_notebook_result", &parts))
            }
            Err(err) => map_store_error(err, &self.turn_id, READ_NOTEBOOK),
        }
    }

    pub(super) async fn run_write_note(
        &self,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        let args: WriteNoteArgs = match tool_arguments(
            arguments,
            &format!(
                "expected {{ kind: 'coachNote' | 'principle' | 'note' | 'procedure' | 'lesson', \
                 title: string, body: string, group?: string, when_to_use?: string, position?: \
                 object, line?: string, source?: string, orientation?: 'white' | 'black' }}. \
                 {LESSON_POSITION_FORM}"
            ),
        ) {
            Ok(args) => args,
            Err(refusal) => return Ok(refusal),
        };
        let kind = match args.kind.as_str() {
            "coachNote" => NotebookEntryKind::CoachNote,
            "principle" => NotebookEntryKind::Principle,
            "note" => NotebookEntryKind::Note,
            "procedure" => NotebookEntryKind::Procedure,
            "lesson" => NotebookEntryKind::Lesson,
            _ => return Ok(error_result(
                "Invalid arguments: kind must be coachNote, principle, note, procedure or lesson.",
            )),
        };
        if kind != NotebookEntryKind::Lesson
            && (args.position.is_some()
                || args.line.is_some()
                || args.source.is_some()
                || args.orientation.is_some())
        {
            return Ok(error_result(
                "Invalid arguments: position, line, source and orientation are only for a lesson.",
            ));
        }
        if let Some(refusal) = when_to_use_refusal(kind, args.when_to_use.as_deref()) {
            return Ok(refusal);
        }
        let trimmed_title =
            match validate_note_fields(&args.title, &args.body, args.group.as_deref()) {
                Ok(title) => title,
                Err(reason) => return Ok(error_result(&format!("Invalid arguments: {reason}"))),
            };
        if kind == NotebookEntryKind::CoachNote {
            if let Some(refusal) = notes_budget_refusal(
                &self.notebook,
                &self.turn_id,
                None,
                &args.title,
                &args.body,
                args.group.as_deref(),
            )
            .await?
            {
                return Ok(refusal);
            }
        }
        let lesson = if kind == NotebookEntryKind::Lesson {
            match self
                .resolve_lesson_fields(
                    args.position.as_ref(),
                    args.line.as_deref(),
                    args.source.as_deref(),
                    args.orientation.as_deref(),
                    WRITE_NOTE,
                )
                .await?
            {
                Ok(fields) => fields,
                Err(refusal) => return Ok(error_result(&refusal)),
            }
        } else {
            CoachLessonFields::default()
        };
        on_activity(PersonalActivity::noting(Some(&trimmed_title)));
        match self
            .notebook
            .coach_write_entry(CoachWriteEntryInput {
                turn_id: self.turn_id.clone(),
                kind,
                title: args.title,
                body: args.body,
                group: args.group,
                when_to_use: args.when_to_use,
                lesson,
            })
            .await
        {
            Ok(written) => Ok(write_result("written", &written)),
            Err(err) => map_write_store_error(err, WriteOp::Create, &self.turn_id, WRITE_NOTE),
        }
    }

    pub(super) async fn run_change_note(
        &self,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        let args: ChangeNoteArgs = match tool_arguments(
            arguments,
            &format!(
                "expected {{ id: string, title: string, body: string, group?: string, \
                 when_to_use?: string, position?: object, line?: string, source?: string, \
                 orientation?: 'white' | 'black', origin?: 'none' }}. {LESSON_POSITION_FORM}"
            ),
        ) {
            Ok(args) => args,
            Err(refusal) => return Ok(refusal),
        };
        if let Err(err_json) = validate_entry_id(&args.id) {
            return Ok(err_json);
        }
        let existing = match self.notebook.get_entry(args.id.clone()).await {
            Ok(Some(entry)) => {
                if let Some(refusal) = when_to_use_refusal(entry.kind, args.when_to_use.as_deref())
                {
                    return Ok(refusal);
                }
                Some(entry)
            }
            Ok(None) => None,
            Err(err) => {
                return map_write_store_error(err, WriteOp::Modify, &self.turn_id, CHANGE_NOTE)
            }
        };
        let existing_kind = existing.as_ref().map(|entry| entry.kind);
        if existing_kind != Some(NotebookEntryKind::Lesson)
            && (args.position.is_some()
                || args.line.is_some()
                || args.source.is_some()
                || args.orientation.is_some()
                || args.origin.is_some())
        {
            return Ok(error_result(
                "Invalid arguments: position, line, source, orientation and origin are only for a lesson.",
            ));
        }
        if let Some(origin) = args.origin.as_deref() {
            if origin != "none" {
                return Ok(error_result(
                    "Invalid arguments: origin is 'none' to remove a stored game origin.",
                ));
            }
        }
        let trimmed_title =
            match validate_note_fields(&args.title, &args.body, args.group.as_deref()) {
                Ok(title) => title,
                Err(reason) => return Ok(error_result(&format!("Invalid arguments: {reason}"))),
            };
        if let Some(refusal) = notes_budget_refusal(
            &self.notebook,
            &self.turn_id,
            Some(&args.id),
            &args.title,
            &args.body,
            args.group.as_deref(),
        )
        .await?
        {
            return Ok(refusal);
        }
        let change = if existing_kind == Some(NotebookEntryKind::Lesson)
            && (args.position.is_some()
                || args.line.is_some()
                || args.source.is_some()
                || args.orientation.is_some()
                || args.origin.is_some())
        {
            match self
                .resolve_lesson_change(
                    args.position.as_ref(),
                    args.line.as_deref(),
                    args.orientation.as_deref(),
                    args.origin.as_deref(),
                    existing.as_ref().and_then(|entry| entry.orientation),
                    CHANGE_NOTE,
                )
                .await?
            {
                Ok(change) => {
                    if let Some(existing) = existing.as_ref() {
                        let fen = change
                            .position_fen
                            .as_deref()
                            .or(existing.position_fen.as_deref());
                        let line = change
                            .line_san
                            .clone()
                            .unwrap_or_else(|| existing.line_san.clone());
                        if let Some(fen) = fen {
                            if let Err(refusal) = replay_lesson_line(fen, &line) {
                                return Ok(error_result(&refusal));
                            }
                        }
                    }
                    change
                }
                Err(refusal) => return Ok(error_result(&refusal)),
            }
        } else {
            ResolvedLessonChange {
                position_fen: None,
                orientation: None,
                line_san: None,
                origin: None,
                clear_origin: false,
            }
        };
        on_activity(PersonalActivity::noting(Some(&trimmed_title)));
        match self
            .notebook
            .coach_change_entry(CoachChangeEntryInput {
                turn_id: self.turn_id.clone(),
                id: args.id,
                title: args.title,
                body: args.body,
                group: args.group,
                when_to_use: args.when_to_use,
                source: args.source,
                position_fen: change.position_fen,
                orientation: change.orientation,
                line_san: change.line_san,
                clear_origin: change.clear_origin,
                origin: change.origin,
            })
            .await
        {
            Ok(outcome) => Ok(entry_outcome_result("changed", outcome)),
            Err(err) => map_write_store_error(err, WriteOp::Modify, &self.turn_id, CHANGE_NOTE),
        }
    }

    pub(super) async fn run_archive_note(
        &self,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        let args: ArchiveNoteArgs = match tool_arguments(arguments, "expected { id: string }.") {
            Ok(args) => args,
            Err(refusal) => return Ok(refusal),
        };
        if let Err(err_json) = validate_entry_id(&args.id) {
            return Ok(err_json);
        }
        on_activity(PersonalActivity::noting(None));
        match self
            .notebook
            .coach_archive_entry(self.turn_id.clone(), args.id)
            .await
        {
            Ok(outcome) => Ok(entry_outcome_result("archived", outcome)),
            Err(err) => map_write_store_error(err, WriteOp::Modify, &self.turn_id, ARCHIVE_NOTE),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::coach::personal_tools::tests::{
        briefing_of, call, test_notebook, text_of, tool_json, tools_of,
    };
    use crate::coach::{
        material_file::MaterialFileStore, model_loop::ToolExecutor, review_cache::ReviewCache,
    };
    use tokio_util::sync::CancellationToken;

    #[tokio::test]
    async fn write_note_and_change_note_from_game_store_origin_and_name_refusals() {
        use crate::coach::game_content_id::game_content_id;
        use crate::coach::game_note_tools::tests::{add_twin, note_former_id, review_id};
        use crate::coach::personal_databases::tests::{alias_of, entry, listed, Fake};
        use crate::coach::personal_databases::{
            validate_lookup, LookupDatabases, PersonalLookupInput,
        };
        use crate::coach::personal_game_links::{
            link_games, new_resolved_turn_games, snapshot_resolved_games, PersonalSegment,
        };
        use crate::coach::review_cache::ReviewCache;
        use crate::db::Outcome;
        use crate::infra::path_authority::AppDataDir;

        const AFTER_E4: &str = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
        const AFTER_E4_C5: &str = "rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2";
        let (store, _dir) = test_notebook();
        let cache_dir = tempfile::tempdir().unwrap();
        let cache = ReviewCache::for_test_default(AppDataDir::for_test(cache_dir.path()));
        let list = listed(vec![entry("club", "Club")]);
        let alias = alias_of(&list, 0);
        let mut stored = crate::db::NormalizedGame {
            orientation: None,
            annotator: None,
            white_fide_id: None,
            black_fide_id: None,
            scoresheet_photos: None,
            stamp: None,
            linked: None,
            id: 7,
            fen: AFTER_E4.into(),
            event: "Club championship".into(),
            event_id: 1,
            site: "Berlin".into(),
            site_id: 1,
            date: Some("2026.05.01".into()),
            time: None,
            round: None,
            white: "Doe, Jane".into(),
            white_id: 7,
            white_elo: Some(2010),
            black: "Roe, Rick".into(),
            black_id: 8,
            black_elo: None,
            result: Outcome::WhiteWin,
            time_control: None,
            eco: Some("B90".into()),
            ply_count: Some(2),
            moves: "c5 Nf3".into(),
        };
        let fake = Arc::new(Fake {
            game: Some(stored.clone()),
            ..Fake::default()
        });
        let resolved = new_resolved_turn_games();
        let board = GameLine::new(
            "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
            &["e2e4".into(), "c7c5".into()],
        )
        .unwrap();
        let mut tools = PersonalTools::new(
            Arc::clone(&store),
            Arc::new(MaterialFileStore::new()),
            "turn-from".into(),
        )
        .with_lesson_context(
            list,
            Arc::clone(&cache),
            1,
            Vec::new(),
            Some(fake.clone() as Arc<dyn LookupDatabases>),
            Some(board),
            resolved.clone(),
            CancellationToken::new(),
        );

        let written = tool_json(
            &mut tools,
            WRITE_NOTE,
            json!({
                "kind": "lesson",
                "title": "From the database",
                "body": "Black to move.",
                "position": { "from_game": { "game": format!("{alias}:7"), "move": "1... c5" } },
            }),
        )
        .await;
        assert_eq!(written["status"], "written", "{written}");
        let id = written["id"].as_str().unwrap().to_owned();
        let entry = store.get_entry(id.clone()).await.unwrap().unwrap();
        assert_eq!(entry.position_fen.as_deref(), Some(AFTER_E4));
        assert_eq!(entry.orientation, Some(crate::db::BoardOrientation::Black));
        assert_eq!(entry.source_id.as_deref(), Some("database:club.db3"));
        assert_eq!(
            entry.content_id.as_deref(),
            Some(game_content_id(&stored).as_str())
        );
        assert_eq!(entry.row_number_hint, Some(7));
        assert!(entry.origin_label.as_deref().unwrap().contains("Doe"));
        assert_eq!(entry.origin_white.as_deref(), Some("Doe, Jane"));

        let mismatch = tool_json(
            &mut tools,
            WRITE_NOTE,
            json!({
                "kind": "lesson",
                "title": "Mismatch",
                "body": "x",
                "position": { "from_game": { "game": format!("{alias}:7"), "move": "1... e5" } },
            }),
        )
        .await;
        assert!(
            mismatch["error"].as_str().unwrap().contains("c5"),
            "{mismatch}"
        );

        let past_end = tool_json(
            &mut tools,
            WRITE_NOTE,
            json!({
                "kind": "lesson",
                "title": "Past",
                "body": "x",
                "position": { "from_game": { "game": format!("{alias}:7"), "move": "2... Nc6" } },
            }),
        )
        .await;
        assert!(
            past_end["error"].as_str().unwrap().contains("last move"),
            "{past_end}"
        );

        let board_written = tool_json(
            &mut tools,
            WRITE_NOTE,
            json!({
                "kind": "lesson",
                "title": "From the board",
                "body": "x",
                "position": { "from_game": { "game": "board", "move": "1. e4" } },
            }),
        )
        .await;
        assert_eq!(board_written["status"], "written", "{board_written}");
        let board_entry = store
            .get_entry(board_written["id"].as_str().unwrap().to_owned())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(board_entry.source_id, None);
        assert_eq!(board_entry.origin_label, None);

        let changed = tool_json(
            &mut tools,
            CHANGE_NOTE,
            json!({
                "id": id,
                "title": "From the database",
                "body": "Changed.",
                "position": { "from_game": { "game": format!("{alias}:7"), "move": "2. Nf3" } },
            }),
        )
        .await;
        assert_eq!(changed["status"], "changed", "{changed}");
        let changed_entry = store.get_entry(id.clone()).await.unwrap().unwrap();
        assert_eq!(changed_entry.position_fen.as_deref(), Some(AFTER_E4_C5));
        // Nobody says which side of a database game is the player's, so the lesson keeps its side.
        assert_eq!(
            changed_entry.orientation,
            Some(crate::db::BoardOrientation::Black)
        );
        assert_eq!(
            changed_entry.source_id.as_deref(),
            Some("database:club.db3")
        );
        assert_eq!(
            changed_entry.content_id.as_deref(),
            Some(game_content_id(&stored).as_str())
        );
        assert_eq!(changed_entry.row_number_hint, Some(7));
        assert!(changed_entry
            .origin_label
            .as_deref()
            .unwrap()
            .contains("Doe"));
        assert_eq!(changed_entry.origin_white.as_deref(), Some("Doe, Jane"));
        let read = tools
            .execute(&call(READ_NOTEBOOK, json!({ "ids": [id] })), &mut |_| {})
            .await
            .unwrap();
        assert!(
            read.contains("\nBoard shown from: Black\nFrom the game: Doe, Jane"),
            "{read}"
        );

        let map = snapshot_resolved_games(&resolved);
        assert!(map.contains_key(&format!("{alias}:7")));
        let segments = link_games(
            vec![PersonalSegment::Text {
                text: format!("See [[game:{alias}:7]] and [[game:{alias}:99]]."),
            }],
            &cache,
            1,
            "turn-from",
            &CancellationToken::new(),
            &map,
        )
        .await
        .unwrap();
        assert!(segments
            .iter()
            .any(|segment| matches!(segment, PersonalSegment::Game { .. })));
        assert!(segments.iter().all(|segment| match segment {
            PersonalSegment::Text { text } => {
                !text.contains(&format!("{alias}:7")) && !text.contains("99")
            }
            _ => true,
        }));

        let (review_cache, _review_dir) =
            crate::coach::game_note_tools::tests::reviewed_cache().await;
        stored.id = 7;
        stored.fen = String::new();
        stored.moves = crate::coach::game_note_tools::tests::MOVES.into();
        stored.white = "Beck, Felix".into();
        let moved_away = crate::db::NormalizedGame {
            moves: "1. e4 c5 *".into(),
            ..stored.clone()
        };
        let review_fake = Arc::new(Fake {
            game: Some(stored),
            ..Fake::default()
        });
        let review_list = validate_lookup(Some(PersonalLookupInput::List {
            databases: vec![crate::coach::personal_databases::LookupDatabaseInput {
                handle: crate::coach::personal_databases::tests::handle("db1"),
                title: "My games".into(),
                source_key: Some("database:db1.db3".into()),
                games: None,
                reference: false,
                own_games: true,
            }],
        }))
        .unwrap();
        let review_tools_for = |fake: Arc<Fake>| {
            PersonalTools::new(
                Arc::clone(&store),
                Arc::new(MaterialFileStore::new()),
                "turn-review".into(),
            )
            .with_lesson_context(
                review_list.clone(),
                Arc::clone(&review_cache),
                crate::coach::game_note_tools::tests::RULES,
                vec![crate::coach::game_note_tools::ReviewSourceInput {
                    source_id: "src".into(),
                    database: crate::coach::personal_databases::tests::handle("db1"),
                }],
                Some(fake as Arc<dyn LookupDatabases>),
                None,
                new_resolved_turn_games(),
                CancellationToken::new(),
            )
        };
        let mut review_tools = review_tools_for(review_fake);
        // Named by the identifier it had before its comments were edited.
        let former = note_former_id(&review_cache).await;
        let from_review = json!({
            "kind": "lesson",
            "title": "From a review",
            "body": "x",
            "position": { "from_game": { "game": former, "move": "1. e4" } },
        });
        let review_written = tool_json(&mut review_tools, WRITE_NOTE, from_review.clone()).await;
        assert_eq!(review_written["status"], "written", "{review_written}");
        let review_entry = store
            .get_entry(review_written["id"].as_str().unwrap().to_owned())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(review_entry.source_id.as_deref(), Some("src"));
        assert!(review_entry
            .content_id
            .as_deref()
            .unwrap()
            .starts_with(&review_id()));
        assert_eq!(review_entry.row_number_hint, Some(7));
        assert_eq!(
            review_entry.orientation,
            Some(crate::db::BoardOrientation::White)
        );

        // Before a Black move the lesson is still shown from the player's side.
        let before_black = tool_json(
            &mut review_tools,
            WRITE_NOTE,
            json!({ "kind": "lesson", "title": "Before 1...e5", "body": "x",
                    "position": { "from_game": { "game": review_id(), "move": "1... e5" } } }),
        )
        .await;
        let before_black = store
            .get_entry(before_black["id"].as_str().unwrap().to_owned())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            before_black.orientation,
            Some(crate::db::BoardOrientation::White)
        );

        // The player had White in the reviewed game, which wins over the lesson's side (Black
        // here) and over the side to move.
        let review_lesson = review_entry.id.clone();
        for (change, side) in [
            (
                json!({ "orientation": "black" }),
                crate::db::BoardOrientation::Black,
            ),
            (
                json!({ "position": { "from_game": { "game": review_id(), "move": "1... e5" } } }),
                crate::db::BoardOrientation::White,
            ),
        ] {
            let mut arguments = json!({ "id": review_lesson, "title": "Reviewed", "body": "x" });
            for (field, value) in change.as_object().unwrap() {
                arguments[field] = value.clone();
            }
            let changed = tool_json(&mut review_tools, CHANGE_NOTE, arguments).await;
            assert_eq!(changed["status"], "changed", "{changed}");
            let entry = store
                .get_entry(review_lesson.clone())
                .await
                .unwrap()
                .unwrap();
            assert_eq!(entry.orientation, Some(side));
        }

        // The row now holds another game that starts with the same move.
        let mut moved_tools = review_tools_for(Arc::new(Fake {
            game: Some(moved_away),
            ..Fake::default()
        }));
        let refused = tool_json(&mut moved_tools, WRITE_NOTE, from_review.clone()).await;
        assert!(
            refused
                .to_string()
                .contains("no longer where it was reviewed"),
            "{refused}"
        );
        // A second reviewed game fits the replaced identifier too.
        add_twin(&review_cache).await;
        let refused = tool_json(&mut review_tools, WRITE_NOTE, from_review).await;
        assert!(
            refused
                .to_string()
                .contains("more than one reviewed game fits"),
            "{refused}"
        );
    }

    #[tokio::test]
    async fn change_note_from_game_without_origin_clears_the_stored_origin() {
        use crate::coach::personal_databases::tests::{alias_of, entry, listed, Fake};
        use crate::coach::personal_databases::LookupDatabases;
        use crate::coach::personal_game_links::new_resolved_turn_games;
        use crate::infra::path_authority::AppDataDir;

        const AFTER_E4: &str = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
        const START: &str = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
        let (store, _dir) = test_notebook();
        let cache_dir = tempfile::tempdir().unwrap();
        let cache = ReviewCache::for_test_default(AppDataDir::for_test(cache_dir.path()));
        let mut no_key = entry("plain", "Plain");
        no_key.source_key = None;
        let list = listed(vec![entry("club", "Club"), no_key]);
        let club = alias_of(&list, 0);
        let plain = alias_of(&list, 1);
        let stored = crate::db::NormalizedGame {
            orientation: None,
            annotator: None,
            white_fide_id: None,
            black_fide_id: None,
            scoresheet_photos: None,
            stamp: None,
            linked: None,
            id: 7,
            fen: AFTER_E4.into(),
            event: "Club championship".into(),
            event_id: 1,
            site: "Berlin".into(),
            site_id: 1,
            date: Some("2026.05.01".into()),
            time: None,
            round: None,
            white: "Doe, Jane".into(),
            white_id: 7,
            white_elo: Some(2010),
            black: "Roe, Rick".into(),
            black_id: 8,
            black_elo: None,
            result: crate::db::Outcome::WhiteWin,
            time_control: None,
            eco: Some("B90".into()),
            ply_count: Some(2),
            moves: "c5 Nf3".into(),
        };
        let fake = Arc::new(Fake {
            game: Some(stored),
            ..Fake::default()
        });
        let board = GameLine::new(START, &["e2e4".into(), "c7c5".into()]).unwrap();
        let mut tools = PersonalTools::new(
            Arc::clone(&store),
            Arc::new(MaterialFileStore::new()),
            "turn-clear-origin".into(),
        )
        .with_lesson_context(
            list,
            cache,
            1,
            Vec::new(),
            Some(fake as Arc<dyn LookupDatabases>),
            Some(board),
            new_resolved_turn_games(),
            CancellationToken::new(),
        );

        let board_written = tool_json(
            &mut tools,
            WRITE_NOTE,
            json!({
                "kind": "lesson",
                "title": "Has origin",
                "body": "Black to move.",
                "position": { "from_game": { "game": format!("{club}:7"), "move": "1... c5" } },
            }),
        )
        .await;
        assert_eq!(board_written["status"], "written", "{board_written}");
        let board_id = board_written["id"].as_str().unwrap().to_owned();
        let before_board = store.get_entry(board_id.clone()).await.unwrap().unwrap();
        assert_eq!(before_board.source_id.as_deref(), Some("database:club.db3"));

        let board_changed = tool_json(
            &mut tools,
            CHANGE_NOTE,
            json!({
                "id": board_id,
                "title": "Has origin",
                "body": "From the board.",
                "position": { "from_game": { "game": "board", "move": "1. e4" } },
            }),
        )
        .await;
        assert_eq!(board_changed["status"], "changed", "{board_changed}");
        let after_board = store.get_entry(board_id).await.unwrap().unwrap();
        assert_eq!(after_board.position_fen.as_deref(), Some(START));
        assert_eq!(after_board.source_id, None);
        assert_eq!(after_board.content_id, None);
        assert_eq!(after_board.row_number_hint, None);
        assert_eq!(after_board.origin_label, None);
        assert_eq!(after_board.origin_white, None);

        let keyless_written = tool_json(
            &mut tools,
            WRITE_NOTE,
            json!({
                "kind": "lesson",
                "title": "Has origin too",
                "body": "Black to move.",
                "position": { "from_game": { "game": format!("{club}:7"), "move": "1... c5" } },
            }),
        )
        .await;
        assert_eq!(keyless_written["status"], "written", "{keyless_written}");
        let keyless_id = keyless_written["id"].as_str().unwrap().to_owned();
        let before_keyless = store.get_entry(keyless_id.clone()).await.unwrap().unwrap();
        assert_eq!(
            before_keyless.source_id.as_deref(),
            Some("database:club.db3")
        );

        let keyless_changed = tool_json(
            &mut tools,
            CHANGE_NOTE,
            json!({
                "id": keyless_id,
                "title": "Has origin too",
                "body": "No source key.",
                "position": { "from_game": { "game": format!("{plain}:7"), "move": "1... c5" } },
            }),
        )
        .await;
        assert_eq!(keyless_changed["status"], "changed", "{keyless_changed}");
        let after_keyless = store.get_entry(keyless_id).await.unwrap().unwrap();
        assert_eq!(after_keyless.position_fen.as_deref(), Some(AFTER_E4));
        assert_eq!(after_keyless.source_id, None);
        assert_eq!(after_keyless.content_id, None);
        assert_eq!(after_keyless.row_number_hint, None);
        assert_eq!(after_keyless.origin_label, None);
        assert_eq!(after_keyless.origin_white, None);
    }

    #[tokio::test]
    async fn write_note_and_change_note_name_an_illegal_line_move() {
        let (store, _dir) = test_notebook();
        let mut tools = PersonalTools::new(
            Arc::clone(&store),
            Arc::new(MaterialFileStore::new()),
            "turn-line".into(),
        );
        let start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
        let illegal = tool_json(
            &mut tools,
            WRITE_NOTE,
            json!({
                "kind": "lesson",
                "title": "Bad line",
                "body": "x",
                "position": { "fen": start },
                "line": "e4 e4",
            }),
        )
        .await;
        assert_eq!(
            illegal["error"].as_str().unwrap(),
            "Illegal move 2 in the line: e4.",
            "{illegal}"
        );

        let written = tool_json(
            &mut tools,
            WRITE_NOTE,
            json!({
                "kind": "lesson",
                "title": "Legal line",
                "body": "x",
                "position": { "fen": start },
                "line": "e4",
            }),
        )
        .await;
        assert_eq!(written["status"], "written", "{written}");
        let id = written["id"].as_str().unwrap();
        let after_e4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
        let position_change = tool_json(
            &mut tools,
            CHANGE_NOTE,
            json!({
                "id": id,
                "title": "Legal line",
                "body": "x",
                "position": { "fen": after_e4 },
            }),
        )
        .await;
        assert_eq!(
            position_change["error"].as_str().unwrap(),
            "Illegal move 1 in the line: e4.",
            "{position_change}"
        );
    }

    /// f-20261224-68: the budget counts a note as the briefing writes it, so every accepted note is
    /// in the briefing.
    #[tokio::test]
    async fn every_note_the_budget_accepts_is_in_the_briefing() {
        let (store, _dir) = test_notebook();
        let mut accepted = Vec::new();
        for i in 0..100 {
            // One turn takes a limited number of changes.
            let mut tools = tools_of(&store, &format!("turn-{}", i / 10));
            let written = tool_json(
                &mut tools,
                WRITE_NOTE,
                json!({ "kind": "coachNote", "title": format!("Agreement {i}"), "group": "Agreements",
                        "body": "z".repeat(300) }),
            )
            .await;
            match written["id"].as_str() {
                Some(id) => accepted.push(id.to_owned()),
                None => {
                    let reason = written["error"].as_str().unwrap();
                    assert!(reason.starts_with("Refused: your notes"), "{reason}");
                    break;
                }
            }
        }
        assert!((35..100).contains(&accepted.len()), "{}", accepted.len());
        let briefing = briefing_of(&store).await;
        for id in &accepted {
            assert!(briefing.contains(&format!("- [{id}] ")), "{id} is missing");
        }
    }

    /// A store that held more before the budget counted the whole line: its notes can still be
    /// changed as long as they do not grow.
    #[tokio::test]
    async fn a_store_above_the_budget_takes_changes_that_do_not_grow_it() {
        let (store, _dir) = test_notebook();
        let mut ids = Vec::new();
        for title in ["A", "B"] {
            let entry = store
                .coach_write_entry(CoachWriteEntryInput {
                    turn_id: "turn-0".into(),
                    kind: NotebookEntryKind::CoachNote,
                    title: title.into(),
                    body: "x".repeat(10_000),
                    group: Some("G".into()),
                    when_to_use: None,
                    lesson: CoachLessonFields::default(),
                })
                .await
                .unwrap()
                .entry;
            ids.push(entry.id);
        }
        let mut tools = tools_of(&store, "turn-1");
        for (body, group, accepted) in [
            ("y".repeat(10_000), None, true),
            ("y".repeat(10_001), None, false),
            // A longer group makes the line longer too.
            ("y".repeat(10_000), Some("Group"), false),
            ("y".repeat(9_000), Some("Group"), true),
        ] {
            let mut change = json!({ "id": ids[0], "title": "A", "body": body });
            if let Some(group) = group {
                change["group"] = json!(group);
            }
            let changed = tool_json(&mut tools, CHANGE_NOTE, change).await;
            assert_eq!(changed["status"] == "changed", accepted, "{changed}");
        }
    }

    /// f-20261224-69: the search says how many items there are and pages through them in an order a
    /// change does not touch.
    #[tokio::test]
    async fn the_notebook_search_names_the_total_and_pages_through_it() {
        let (store, _dir) = test_notebook();
        let mut created = Vec::new();
        for i in 0..25 {
            let mut tools = tools_of(&store, &format!("turn-{}", i / 10));
            let written = tool_json(
                &mut tools,
                WRITE_NOTE,
                json!({ "kind": "note", "title": format!("Grünfeld {i:02}"), "body": "x" }),
            )
            .await;
            assert_eq!(written["status"], "written", "{written}");
            created.push(written["id"].as_str().unwrap().to_owned());
        }
        let mut tools = tools_of(&store, "turn-9");
        let ids = |text: &str| -> Vec<String> {
            text.lines()
                .filter_map(|line| Some(line.strip_prefix("- [")?.split_once(']')?.0.to_owned()))
                .collect()
        };
        for (round, query) in [json!({ "query": "grunfeld" }), json!({ "kind": "note" })]
            .into_iter()
            .enumerate()
        {
            let first = text_of(&mut tools, SEARCH_NOTEBOOK, query.clone()).await;
            assert!(
                first.contains("Showing 1–20 of 25. Go on from offset 20."),
                "{first}"
            );
            assert!(first.contains("] (note) Grünfeld 24 (yours): x"), "{first}");
            let mut seen = ids(&first);
            assert_eq!(seen.len(), 20);

            // Between the pages an entry of the second one changes and one of the first is
            // archived: neither moves. Each round takes others, which stand where they were made.
            let changed = tool_json(
                &mut tools,
                CHANGE_NOTE,
                json!({ "id": created[round], "title": "Grünfeld changed", "body": "y" }),
            )
            .await;
            assert_eq!(changed["status"], "changed", "{changed}");
            store
                .set_entry_archived(seen[5 + round].clone(), true)
                .await
                .unwrap();
            let mut next = query;
            next["offset"] = json!(20);
            let second = text_of(&mut tools, SEARCH_NOTEBOOK, next.clone()).await;
            assert!(second.contains("Showing 21–25 of 25.\n<"), "{second}");
            seen.extend(ids(&second));
            seen.sort_unstable();
            seen.dedup();
            assert_eq!(seen.len(), 25);
            next["offset"] = json!(25);
            assert_eq!(
                text_of(&mut tools, SEARCH_NOTEBOOK, next).await,
                "No items at this offset (25 in all)."
            );
        }
    }

    /// f-20261224-85: who wrote an entry, a lesson's side and its game are read; a refused position
    /// names the form; a corrected position does not turn the board.
    #[tokio::test]
    async fn an_entry_reads_with_its_writer_and_a_corrected_position_keeps_the_side() {
        use crate::coach::game_note_tools::tests as game_notes;
        let (store, _dir) = test_notebook();
        let mut tools = tools_of(&store, "turn-1");
        let players = store
            .create_entry(crate::coach::notebook::CreateNotebookEntryInput {
                kind: NotebookEntryKind::Principle,
                title: "Player's".into(),
                ..crate::coach::notebook::CreateNotebookEntryInput::default()
            })
            .await
            .unwrap();
        let mine = tool_json(
            &mut tools,
            WRITE_NOTE,
            json!({ "kind": "principle", "title": "Coach's", "body": "Rooks first." }),
        )
        .await;
        let mine = mine["id"].as_str().unwrap();
        // The Coach's own route: a principle the player puts in focus by hand becomes theirs.
        let both = vec![mine.to_owned(), players.id.clone()];
        store
            .coach_set_focus("turn-1".into(), vec![], both)
            .await
            .unwrap()
            .unwrap();
        let briefing = briefing_of(&store).await;
        assert!(briefing.contains(&format!("- [{mine}] Coach's (yours): Rooks first.\n")));
        assert!(briefing.contains(&format!("- [{}] Player's\n", players.id)));
        for writer in [NotebookEntryWriter::Coach, NotebookEntryWriter::User] {
            let hit = PersonalSearchHit {
                id: "c-1".into(),
                kind: PersonalSearchKind::CoachNote,
                title: "Agreement".into(),
                group: None,
                snippet: String::new(),
                archived: false,
                coach_written: writer == NotebookEntryWriter::Coach,
                created_at: 0,
            };
            let mark = match writer {
                NotebookEntryWriter::Coach => " (yours)",
                NotebookEntryWriter::User => "",
            };
            assert_eq!(
                format_search_hit(&hit),
                format!("- [c-1] (coachNote) Agreement{mark}")
            );
        }
        let found = text_of(&mut tools, SEARCH_NOTEBOOK, json!({})).await;
        assert!(found.contains(&format!(
            "- [{mine}] (principle) Coach's (yours): Rooks first.\n"
        )));
        assert!(found.contains(&format!("- [{}] (principle) Player's\n", players.id)));
        for (id, writer) in [(mine, "you"), (players.id.as_str(), "the player")] {
            let read = text_of(&mut tools, READ_NOTEBOOK, json!({ "ids": [id] })).await;
            assert!(read.contains(&format!("Written by: {writer}\n")), "{read}");
            assert!(!read.contains("Board shown from"), "{read}");
        }

        let game_note = store
            .save_game_note(
                game_notes::stored_note_of(game_notes::FORMER_CONTENT),
                crate::coach::notebook::EditBase::Nothing,
            )
            .await
            .unwrap();
        let ids = json!({ "ids": [game_note.analysis_key] });
        let read = text_of(&mut tools, READ_NOTEBOOK, ids).await;
        assert!(
            read.contains("Kind: gameNote\nWritten by: the player\n"),
            "{read}"
        );
        let coachs = GameNote {
            writer: NotebookEntryWriter::Coach,
            ..game_note
        };
        assert!(format_game_note_full(&coachs, &HashMap::new()).contains("Written by: you\n"));

        let white_to_move = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
        let refused = tool_json(
            &mut tools,
            WRITE_NOTE,
            json!({ "kind": "lesson", "title": "L", "body": "x", "position": { "game": "g" } }),
        )
        .await;
        assert!(
            refused["error"]
                .as_str()
                .unwrap()
                .contains(r#"{ "from_game": { "game": "<game id>", "move": "23... Rd8" } }"#),
            "{refused}"
        );
        let lesson = tool_json(
            &mut tools,
            WRITE_NOTE,
            json!({ "kind": "lesson", "title": "L", "body": "x", "orientation": "black",
                    "position": { "fen": white_to_move } }),
        )
        .await;
        let id = lesson["id"].as_str().unwrap();
        let without_a6 = "rnbqkbnr/1ppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
        let correct =
            json!({ "id": id, "title": "L", "body": "x", "position": { "fen": without_a6 } });
        let changed = tool_json(&mut tools, CHANGE_NOTE, correct.clone()).await;
        assert_eq!(changed["status"], "changed", "{changed}");
        let read = text_of(&mut tools, READ_NOTEBOOK, json!({ "ids": [id] })).await;
        assert!(
            read.contains(&format!(
                "Position FEN: {without_a6}\nBoard shown from: Black\n"
            )),
            "{read}"
        );
        // Control: a side the call names wins.
        let mut turned = correct;
        turned["orientation"] = json!("white");
        tool_json(&mut tools, CHANGE_NOTE, turned).await;
        let read = text_of(&mut tools, READ_NOTEBOOK, json!({ "ids": [id] })).await;
        assert!(read.contains("Board shown from: White\n"), "{read}");
    }
}
