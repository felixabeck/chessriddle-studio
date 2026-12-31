//! The Coach reads and writes the player's repertoire files (`d-20261220-20`).
//!
//! `read_repertoire` lists a file's chapters or reads one; `write_repertoire` adds lines to
//! chapters and chapters to a file; `create_repertoire` has the window create a new file. Nothing
//! that is there is moved or removed: comments, symbols and variations of a chapter are edited with
//! `write_game_comments`, titles with `write_game_details`, both by `<alias>:<chapter>`. Lines and
//! chapters are recorded and undone through [`super::game_comments`]; a new file is not, because
//! undoing it would delete a file.

use std::collections::BTreeMap;

use serde::Deserialize;
use serde_json::{json, Value};
use shakmaty::{fen::Fen, Color};
use tokio_util::sync::CancellationToken;

use super::{
    backend::ToolSpec,
    error::CoachError,
    game_comment_edit::{
        coach_readable_movetext, edit_game, in_line_text, Author, CommentOperation, MoveRef,
        MAX_VARIATION_PLIES,
    },
    game_comment_tools::{
        line_comments, line_comments_schema, CommentWriteTools, LineCommentArg, NOT_UNDOABLE,
        READ_BACK,
    },
    game_comments::{
        create_stored_game, CoachGameStore, GameCreateOutcome, GameCreation, GameEdit,
        GameWriteFailure, NewGamePlace, OPEN_GAMES_UNKNOWN,
    },
    game_detail_tools::{game_pgn, new_start, resolve_moves, NewStart},
    lines::normalize_move_token,
    personal::{PersonalActivity, PersonalActivitySource},
    personal_bridge::{
        activity_of, BridgeFailure, ChapterPauses, KeptMove, PersonalColor, PersonalToolCall,
        PersonalToolErrorCode, PersonalToolOutcome, TrainOneMoveRequest,
    },
    prompt,
    repertoire_files::{chapter_ref, find_file, RepertoireFile},
    tool_result::{
        bound_tool_result, error_result, invalid_arguments, paged_tool_result, parse_arguments,
        tool_arguments, written_items_result, MAX_TOOL_RESULT_BYTES,
    },
};
use crate::{
    chessriddle_training::same_position,
    db::{
        coach_game_details::DetailsChange,
        coach_game_write::{GameForEdit, ReadOutcome},
        coach_repertoire::{ChapterHead, FileChapters},
        encoding::decode_game_to_movetext_cancellable,
    },
    error::Error,
};

pub(crate) const READ_REPERTOIRE: &str = "read_repertoire";
pub(crate) const WRITE_REPERTOIRE: &str = "write_repertoire";
pub(crate) const CREATE_REPERTOIRE: &str = "create_repertoire";
pub(crate) const TRAIN_ONE_MOVE: &str = "train_one_move";

/// The lines one `write_repertoire` call adds at most.
const MAX_ADDED_LINES: usize = 20;
/// The chapters one call adds or a new file gets at most.
const MAX_ADDED_CHAPTERS: usize = 20;
/// The longest line from a chapter's start, in half-moves; at most [`MAX_VARIATION_PLIES`] of them
/// are new to the chapter.
const MAX_LINE_FROM_START: usize = 120;
/// The longest new chapter's line, in half-moves.
const MAX_CHAPTER_PLIES: usize = MAX_VARIATION_PLIES;
const MAX_FILE_NAME_CHARS: usize = 100;
const MAX_TITLE_CHARS: usize = 200;
/// The positions one `train_one_move` call names at most, in `keep` and in `leave`.
const MAX_NAMED_POSITIONS: usize = 100;
/// The starts a refusal names at most.
const MAX_LISTED_STARTS: usize = 5;
/// The fence of what `read_repertoire` answers.
const READ_RESULT_TAG: &str = "repertoire_result";
/// The fence of what `train_one_move` answers.
const TRAIN_RESULT_TAG: &str = "train_one_move_result";
/// The longest piece of a chapter that is one line of its paged text.
const CHAPTER_LINE_BYTES: usize = 160;
/// What a file name may not hold, on any system the Library is on.
const FILE_NAME_FORBIDDEN: &[char] = &['/', '\\', ':', '*', '?', '"', '<', '>', '|'];

/// The tool that reads, offered in every personal turn.
pub(crate) fn read_spec() -> ToolSpec {
    ToolSpec {
        name: READ_REPERTOIRE,
        description: "Read one of the player's repertoire files by its alias from the repertoire \
                      files part: without chapter the list of its chapters with their numbers, \
                      with chapter that chapter's moves, variations and comments. What is too \
                      long for one result names the offset it goes on from.",
        parameters: json!({
            "type": "object",
            "properties": {
                "file": { "type": "string", "description": "The file's alias." },
                "chapter": { "type": "integer", "minimum": 1, "description": "The chapter's number." },
                "offset": {
                    "type": "integer",
                    "minimum": 0,
                    "description": "Where to go on, as an earlier result named it: the chapters to skip, or with chapter the lines of its text (default 0)."
                }
            },
            "required": ["file"],
            "additionalProperties": false
        }),
    }
}

/// A line's arguments; `max_moves` bounds the line.
fn line_properties(max_moves: usize) -> serde_json::Map<String, Value> {
    let properties = json!({
        "line": {
            "type": "array",
            "minItems": 1,
            "maxItems": max_moves,
            "items": { "type": "string" },
            "description": "The moves in SAN from the chapter's start position, one per item."
        },
        "comments": line_comments_schema("line", "Comments after moves that are new."),
        "by_player": {
            "type": "boolean",
            "description": "true when the player dictates the line: its comments are the \
                            player's. Otherwise they are yours."
        }
    });
    match properties {
        Value::Object(properties) => properties,
        _ => serde_json::Map::new(),
    }
}

/// The tools that write, offered while the player lets the Coach write into games and repertoires.
pub(super) fn write_specs() -> Vec<ToolSpec> {
    let mut line = line_properties(MAX_LINE_FROM_START);
    line.insert(
        "chapter".to_owned(),
        json!({ "type": "integer", "minimum": 1, "description": "The chapter's number." }),
    );
    line["line"]["description"] = json!(
        "The moves in SAN from the chapter's start position, one per item. When several lines of \
         the chapter start with the same move at one place, write the number of the one to follow \
         after it, from 1 in the order of the chapter's text: \"c5[2]\"."
    );
    let chapters = |fen: &str| {
        let mut chapter = line_properties(MAX_CHAPTER_PLIES);
        chapter.insert(
            "title".to_owned(),
            json!({ "type": "string", "description": "The chapter's title." }),
        );
        chapter.insert(
            "fen".to_owned(),
            json!({ "type": "string", "description": fen }),
        );
        json!({
            "type": "array",
            "maxItems": MAX_ADDED_CHAPTERS,
            "items": {
                "type": "object",
                "properties": chapter,
                "required": ["title", "line"],
                "additionalProperties": false
            }
        })
    };
    vec![
        ToolSpec {
            name: WRITE_REPERTOIRE,
            description: "Add to one of the player's repertoire files when the player asks for \
                          it. add_lines follows the moves the chapter already has and adds the \
                          rest, as a variation or at the end of a line; give whole lines from \
                          the chapter's start. add_chapters puts new chapters at the end of the \
                          file. Nothing that is there is moved or removed. Read the chapter \
                          first with read_repertoire. To change comments, symbols or variations \
                          of a chapter use write_game_comments, for its title the white field of \
                          write_game_details, both with '<alias>:<chapter>' as the game. The \
                          result says per item what was done, with change ids for undo_changes.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "file": { "type": "string", "description": "The file's alias." },
                    "add_lines": {
                        "type": "array",
                        "maxItems": MAX_ADDED_LINES,
                        "items": {
                            "type": "object",
                            "properties": line,
                            "required": ["chapter", "line"],
                            "additionalProperties": false
                        }
                    },
                    "add_chapters": chapters(
                        "The start position, only when the file's chapters do not share one."
                    )
                },
                "required": ["file"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: CREATE_REPERTOIRE,
            description: "Create a new repertoire file in the player's Library when the player \
                          asks for one. All its chapters start from the same position. It cannot \
                          be taken back with undo_changes: the player deletes the file in the \
                          Library. Its alias is in the repertoire files part from the next \
                          question on.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "name": { "type": "string", "description": "The file's name." },
                    "color": { "type": "string", "enum": ["white", "black"], "description": "The side the player plays." },
                    "chapters": chapters(
                        "The start position, the same for every chapter; omit it for the normal \
                         start."
                    )
                },
                "required": ["name", "color", "chapters"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: TRAIN_ONE_MOVE,
            description:
                "Keep one move of the player's own per position in opening training, when \
                          the player asks for it: where a repertoire file holds several own moves, \
                          one stays and the others are paused with everything after them, in every \
                          chapter at once. Paused lines stay in the repertoire and leave opponent \
                          preparation too. list names the positions with several own moves in \
                          training, with their FEN, their moves and the main move, each \
                          position with its [[rep:<code>]] mark, and writes nothing. apply settles all of them: keep names other moves than the main \
                          ones, leave names positions to leave as they are. Unless keep names one \
                          of their moves, these stay as they are too: positions the player confirmed \
                          with all their moves, the player's first moves of the game, which often \
                          stand for whole repertoires, and positions where the main move would pause \
                          the main line of a chapter; list and apply name that chapter. The result has a change id per chapter for undo_changes.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "file": { "type": "string", "description": "The file's alias." },
                    "action": { "type": "string", "enum": ["list", "apply"] },
                    "offset": {
                        "type": "integer",
                        "minimum": 0,
                        "description": "With list: number of positions to skip, for paging (default 0)."
                    },
                    "keep": {
                        "type": "array",
                        "maxItems": MAX_NAMED_POSITIONS,
                        "items": {
                            "type": "object",
                            "properties": {
                                "fen": { "type": "string", "description": "The position's FEN from list." },
                                "move": { "type": "string", "description": "The move to keep, in SAN as list has it." }
                            },
                            "required": ["fen", "move"],
                            "additionalProperties": false
                        }
                    },
                    "leave": {
                        "type": "array",
                        "maxItems": MAX_NAMED_POSITIONS,
                        "items": { "type": "string" },
                        "description": "FENs from list of positions that keep several moves in training."
                    }
                },
                "required": ["file", "action"],
                "additionalProperties": false
            }),
        },
    ]
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReadArgs {
    file: String,
    #[serde(default)]
    chapter: Option<i32>,
    #[serde(default)]
    offset: usize,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WriteArgs {
    file: String,
    #[serde(default)]
    add_lines: Vec<LineArg>,
    #[serde(default)]
    add_chapters: Vec<ChapterArg>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CreateArgs {
    name: String,
    color: PersonalColor,
    chapters: Vec<ChapterArg>,
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
enum TrainAction {
    List,
    Apply,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TrainArgs {
    file: String,
    action: TrainAction,
    #[serde(default)]
    offset: u32,
    #[serde(default)]
    keep: Vec<KeptMove>,
    #[serde(default)]
    leave: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LineArg {
    chapter: i32,
    line: Vec<String>,
    #[serde(default)]
    comments: Vec<LineCommentArg>,
    #[serde(default)]
    by_player: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ChapterArg {
    title: String,
    line: Vec<String>,
    #[serde(default)]
    comments: Vec<LineCommentArg>,
    #[serde(default)]
    by_player: bool,
    #[serde(default)]
    fen: Option<String>,
}

/// A line from a chapter's start as an edit; move numbers and other spellings are taken as
/// elsewhere, but a line with comments must give one move per item, for their indices. `number` is
/// the line's place in the call.
fn add_line(
    number: usize,
    line: &[String],
    comments: &[LineCommentArg],
    by_player: bool,
) -> Result<CommentOperation, String> {
    let moves: Vec<String> = line
        .iter()
        .flat_map(|word| word.split_whitespace())
        .filter_map(normalize_move_token)
        .collect();
    if moves.is_empty() {
        return Err("A line needs at least one move.".to_owned());
    }
    if moves.len() != line.len() && !comments.is_empty() {
        return Err(
            "Give one move per item, without move numbers, when the line has \
                    comments."
                .to_owned(),
        );
    }
    Ok(line_operation(Some(number), moves, comments, by_player))
}

/// The operation that adds `moves`, already one move each, with their comments. `number` tells the
/// lines of one call apart in a refusal.
fn line_operation(
    number: Option<usize>,
    moves: Vec<String>,
    comments: &[LineCommentArg],
    by_player: bool,
) -> CommentOperation {
    CommentOperation::AddLine {
        number,
        author: if by_player {
            Author::Player
        } else {
            Author::Coach
        },
        moves,
        comments: line_comments(comments),
    }
}

/// The start a new chapter takes: the one the file's chapters share, or `fen`, which must be one of
/// theirs. Another start would hide the chapters that are there from the file's tree.
fn chapter_start(heads: &[ChapterHead], fen: Option<&str>) -> Result<NewStart, String> {
    let given = fen.map(str::trim).filter(|fen| !fen.is_empty());
    let mut starts: Vec<NewStart> = Vec::new();
    for head in heads {
        // A chapter whose start cannot be read takes no part in the file's tree.
        let Ok(start) = new_start(head.fen.as_deref()) else {
            continue;
        };
        if !starts
            .iter()
            .any(|known| same_position(&known.position, &start.position))
        {
            starts.push(start);
        }
    }
    if starts.is_empty() {
        return new_start(given);
    }
    let named = given.map(|fen| new_start(Some(fen))).transpose()?;
    let wanted = match &named {
        Some(named) => starts
            .iter()
            .position(|start| same_position(&start.position, &named.position)),
        None => (starts.len() == 1).then_some(0),
    };
    if let Some(found) = wanted {
        return Ok(starts.swap_remove(found));
    }
    let listed: Vec<String> = starts
        .iter()
        .take(MAX_LISTED_STARTS)
        .map(|start| {
            start
                .fen
                .clone()
                .unwrap_or_else(|| "the normal start".to_owned())
        })
        .collect();
    Err(format!(
        "The file's chapters start from: {}. Give one of these as fen.",
        listed.join("; ")
    ))
}

/// A new chapter's PGN from `start`; a problem of the arguments in words.
fn chapter_pgn(
    chapter: &ChapterArg,
    start: &NewStart,
    color: Option<PersonalColor>,
    token: &tokio_util::sync::CancellationToken,
) -> Result<String, String> {
    let title = chapter.title.trim();
    if title.is_empty() || title.chars().count() > MAX_TITLE_CHARS {
        return Err(format!("A title has 1 to {MAX_TITLE_CHARS} characters."));
    }
    let moves = resolve_moves(&start.position, &chapter.line)?;
    if moves.is_empty() || moves.len() > MAX_CHAPTER_PLIES {
        return Err(format!(
            "A chapter's line has 1 to {MAX_CHAPTER_PLIES} half-moves; add longer lines with \
             add_lines."
        ));
    }
    if moves.len() != chapter.line.len() && !chapter.comments.is_empty() {
        return Err("Give one move per item, without move numbers.".to_owned());
    }
    let line = line_operation(None, moves, &chapter.comments, chapter.by_player);
    let edited = match edit_game(&[], &start.position, &[line], token) {
        Ok(Ok(edited)) => edited,
        Ok(Err(refusal)) => return Err(refusal.text()),
        Err(_) => return Err("The question was stopped.".to_owned()),
    };
    let fen = match &start.fen {
        Some(fen) => fen
            .parse::<Fen>()
            .map_err(|_| "The FEN is not valid.".to_owned())?,
        None => Fen::default(),
    };
    let movetext = decode_game_to_movetext_cancellable(&edited.moves, fen, token)
        .map_err(|_| "The line cannot be written.".to_owned())?;
    let details = DetailsChange {
        white: Some(title.to_owned()),
        black: Some(String::new()),
        event: Some(String::new()),
        result: Some("*".to_owned()),
        ..DetailsChange::default()
    };
    let orientation = color.map(|color| ("Orientation", color.name()));
    game_pgn(&details, orientation.as_slice(), start, &movetext)
}

/// The file's chapters after the first `offset`, as many as fit, and where the list goes on.
fn listing(file: &RepertoireFile, chapters: &FileChapters, offset: usize) -> String {
    let total = chapters.heads.len();
    let heading = format!("{} ({total} chapters):", file.name);
    if total == 0 {
        return bound_tool_result(READ_RESULT_TAG, &heading);
    }
    if offset >= total {
        return error_result(&format!(
            "Invalid arguments: offset must be from 0 to {} for this file.",
            total - 1
        ));
    }
    let mut lines = Vec::new();
    for (index, head) in chapters.heads.iter().enumerate().skip(offset) {
        let mut line = format!(
            "{}:{} {}",
            file.alias,
            index + 1,
            head.title.as_deref().unwrap_or("(no title)")
        );
        if let Some(idea) = &head.idea {
            line.push_str(&format!(" – {idea}"));
        }
        if let Some(fen) = &head.fen {
            line.push_str(&format!(" [from {fen}]"));
        }
        lines.push(line);
    }
    paged_tool_result(READ_RESULT_TAG, &heading, &lines, offset, total, "")
}

/// A chapter's text under `head`; one that does not fit is read in parts from `offset`, a line of
/// the text. The text is wrapped at blanks, so no move or word is cut and the parts join up.
fn chapter_result(tag: &str, head: &str, text: &str, offset: usize) -> String {
    let whole = format!("{head}\n{text}");
    if offset == 0 && prompt::fenced(tag, &whole).len() <= MAX_TOOL_RESULT_BYTES {
        return prompt::fenced(tag, &whole);
    }
    let mut lines: Vec<String> = Vec::new();
    let mut line = String::new();
    for word in text.split(' ') {
        if !line.is_empty() && line.len() + 1 + word.len() > CHAPTER_LINE_BYTES {
            lines.push(std::mem::take(&mut line));
        }
        if !line.is_empty() {
            line.push(' ');
        }
        line.push_str(word);
    }
    lines.push(line);
    let total = lines.len();
    if offset >= total {
        return error_result(&format!(
            "The text has {total} lines; offset is less than that."
        ));
    }
    paged_tool_result(tag, head, &lines[offset..], offset, total, "")
}

/// A stored game as the Coach reads it, under `label` and its start position, from `offset`.
pub(super) fn game_text(
    tag: &str,
    label: &str,
    game: &GameForEdit,
    offset: usize,
    token: &CancellationToken,
) -> Result<String, Error> {
    let start = game.start_fen().and_then(|fen| fen.parse::<Fen>().ok());
    let head = match game.start_fen() {
        Some(fen) => format!("{label} [from {fen}]"),
        None => label.to_owned(),
    };
    let movetext =
        decode_game_to_movetext_cancellable(&game.moves, start.unwrap_or_default(), token)?;
    Ok(chapter_result(
        tag,
        &head,
        &coach_readable_movetext(&movetext),
        offset,
    ))
}

/// Why a repertoire file could not be read, in words the Coach can pass on.
fn unreadable_file(error: &Error) -> &'static str {
    match error {
        Error::FileTrashed => "The repertoire file is in the trash.",
        Error::ResourceLimit(_) => "The repertoire file is too large to be read whole.",
        error if error.is_missing_entry() => "The repertoire file is no longer there.",
        _ => "The repertoire file could not be read.",
    }
}

impl CommentWriteTools<'_> {
    fn repertoire_file(&self, alias: &str) -> Result<&RepertoireFile, String> {
        find_file(self.repertoire_files, alias).ok_or_else(|| {
            error_result(&format!(
                "There is no repertoire file '{}' in the repertoire files part.",
                alias.trim()
            ))
        })
    }

    pub(super) async fn read_repertoire(
        &self,
        store: &dyn CoachGameStore,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        let args: ReadArgs = match tool_arguments(
            arguments,
            "expected { file: alias, chapter?: number, offset?: integer from 0 }.",
        ) {
            Ok(args) => args,
            Err(refusal) => return Ok(refusal),
        };
        let file = match self.repertoire_file(&args.file) {
            Ok(file) => file,
            Err(answer) => return Ok(answer),
        };
        on_activity(PersonalActivity::reading_repertoire());
        let failed = |error: &Error| {
            log::warn!(
                "personal_coach: {READ_REPERTOIRE} failed (turn_id={}): {}",
                self.turn_id,
                error.diagnostic()
            );
            Ok(error_result(unreadable_file(error)))
        };
        Ok(match args.chapter {
            None => match store.chapters(&file.handle, &self.cancellation).await {
                Ok(chapters) => listing(file, &chapters, args.offset),
                Err(Error::Cancellation) => return Err(CoachError::Cancelled),
                Err(error) => return failed(&error),
            },
            Some(chapter) if chapter < 1 => {
                return Ok(error_result("Chapters are counted from 1."))
            }
            Some(chapter) => {
                let read = store.read(chapter_ref(&file.handle, chapter), &self.cancellation);
                let game = match read.await {
                    Ok(ReadOutcome::Found(game)) => game,
                    Ok(ReadOutcome::Missing) => {
                        return Ok(error_result("The file has no such chapter."))
                    }
                    Ok(ReadOutcome::Refused(refusal)) => return Ok(error_result(refusal.text())),
                    Err(Error::Cancellation) => return Err(CoachError::Cancelled),
                    Err(error) => return failed(&error),
                };
                let label = format!("{}:{chapter}", file.alias);
                match game_text(
                    READ_RESULT_TAG,
                    &label,
                    &game,
                    args.offset,
                    &self.cancellation,
                ) {
                    Ok(text) => text,
                    Err(Error::Cancellation) => return Err(CoachError::Cancelled),
                    Err(error) => return failed(&error),
                }
            }
        })
    }

    pub(super) async fn write_repertoire(
        &self,
        store: &dyn CoachGameStore,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        let args: WriteArgs = match tool_arguments(
            arguments,
            &format!(
                "expected {{ file: alias, add_lines?: [up to {MAX_ADDED_LINES} of {{ chapter, \
                 line: [SAN], comments?: [{{ index, text }}], by_player? }}], add_chapters?: [up \
                 to {MAX_ADDED_CHAPTERS} of {{ title, line, comments?, by_player?, fen? }}] }}, at \
                 least one of them."
            ),
        ) {
            Ok(args) => args,
            Err(refusal) => return Ok(refusal),
        };
        if args.add_lines.is_empty() && args.add_chapters.is_empty() {
            return Ok(invalid_arguments("give add_lines, add_chapters or both."));
        }
        if self.job.is_some() && !args.add_chapters.is_empty() {
            return Ok(error_result(super::jobs::NO_NEW_CHAPTERS));
        }
        if args.add_lines.len() > MAX_ADDED_LINES || args.add_chapters.len() > MAX_ADDED_CHAPTERS {
            return Ok(invalid_arguments(&format!(
                "add up to {MAX_ADDED_LINES} lines and {MAX_ADDED_CHAPTERS} chapters per call."
            )));
        }
        let file = match self.repertoire_file(&args.file) {
            Ok(file) => file,
            Err(answer) => return Ok(answer),
        };
        on_activity(PersonalActivity::with_text(
            PersonalActivitySource::WritingRepertoire,
            None,
        ));
        // One chapter is one write and one change; a line that is refused refuses its chapter.
        let mut by_chapter: BTreeMap<i32, Result<Vec<CommentOperation>, String>> = BTreeMap::new();
        for (index, line) in args.add_lines.iter().enumerate() {
            let number = index + 1;
            let added = add_line(number, &line.line, &line.comments, line.by_player)
                .map_err(|reason| in_line_text(number, &reason));
            let chapter = by_chapter.entry(line.chapter).or_insert(Ok(Vec::new()));
            match (chapter.as_mut(), added) {
                (Ok(lines), Ok(added)) => lines.push(added),
                (Ok(_), Err(reason)) => *chapter = Err(reason),
                (Err(_), _) => {}
            }
        }
        let edits = by_chapter
            .into_iter()
            .map(|(chapter, lines)| {
                let name = format!("{}:{chapter}", file.alias);
                (name, lines.map(GameEdit::Comments), None)
            })
            .collect();
        let (mut items, go_on) = self
            .write_game_items(store, WRITE_REPERTOIRE, edits)
            .await?;
        let mut chapters = args.add_chapters.iter();
        if go_on {
            for chapter in chapters.by_ref() {
                let (item, go_on) = self.add_chapter(store, file, chapter).await?;
                items.push(item);
                if !go_on {
                    break;
                }
            }
        }
        for chapter in chapters {
            items.push(json!({ "title": chapter.title, "outcome": "notAttempted" }));
        }
        Ok(written_items_result(
            "write_repertoire_result",
            "items",
            READ_BACK,
            items,
        ))
    }

    /// Adds one chapter; `false` when the change log failed or the window did not answer, and
    /// the rest is not tried.
    async fn add_chapter(
        &self,
        store: &dyn CoachGameStore,
        file: &RepertoireFile,
        chapter: &ChapterArg,
    ) -> Result<(Value, bool), CoachError> {
        let title = chapter.title.trim();
        let refused = |reason: &str| {
            let item = json!({ "title": title, "outcome": "refused", "reason": reason });
            Ok((item, true))
        };
        let now = match store.chapters(&file.handle, &self.cancellation).await {
            Ok(now) => now,
            Err(Error::Cancellation) => return Err(CoachError::Cancelled),
            Err(error) => {
                log::warn!(
                    "personal_coach: {WRITE_REPERTOIRE} could not read a file (turn_id={}): {}",
                    self.turn_id,
                    error.diagnostic()
                );
                return refused(unreadable_file(&error));
            }
        };
        let pgn = chapter_start(&now.heads, chapter.fen.as_deref())
            .and_then(|start| chapter_pgn(chapter, &start, file.color, &self.cancellation));
        if self.cancellation.is_cancelled() {
            return Err(CoachError::Cancelled);
        }
        let pgn = match pgn {
            Ok(pgn) => pgn,
            Err(reason) => return refused(&reason),
        };
        // The file's own line endings do not make the same chapter another one.
        let same_text = |text: &str| text.replace("\r\n", "\n").trim().to_owned();
        if now.last.as_deref().map(same_text) == Some(same_text(&pgn)) {
            return refused("The file's last chapter is exactly this one already.");
        }
        let Ok(ordinal) = i32::try_from(now.heads.len()) else {
            return refused("The file has too many chapters.");
        };
        let creation = GameCreation {
            turn_id: &self.turn_id,
            place: NewGamePlace::File {
                file: file.handle.clone(),
                ordinal,
                revision: now.revision,
            },
            title: format!("{title} ({})", file.name),
            pgn,
            window: self.bridge.as_deref(),
        };
        let outcome = create_stored_game(store, &self.notebook, creation, &self.cancellation).await;
        match outcome {
            Ok(GameCreateOutcome::Created {
                change_id,
                undoable,
                ..
            }) => {
                let mut item = json!({
                    "title": title, "outcome": "added",
                    "chapter": format!("{}:{}", file.alias, ordinal + 1), "change_id": change_id,
                });
                if !undoable {
                    item["note"] = json!(NOT_UNDOABLE);
                }
                Ok((item, true))
            }
            Ok(GameCreateOutcome::Unconfirmed) => Ok((
                json!({
                    "title": title, "outcome": "unconfirmed",
                    "reason": "The chapter may have been added, but Studio could not confirm it. \
                               Read the file before you try again; it cannot be undone from here.",
                }),
                true,
            )),
            Ok(GameCreateOutcome::Refused(reason)) => refused(&reason),
            Err(failure) => {
                let reason = match failure {
                    GameWriteFailure::Cancelled => return Err(CoachError::Cancelled),
                    GameWriteFailure::OpenGamesUnknown => OPEN_GAMES_UNKNOWN,
                    GameWriteFailure::Notebook(error) => {
                        log::warn!(
                            "personal_coach: {WRITE_REPERTOIRE} stopped (turn_id={}): the notebook store failed: {error:?}",
                            self.turn_id
                        );
                        "The change log could not be written; nothing more was written."
                    }
                };
                let item = json!({ "title": title, "outcome": "notAttempted", "reason": reason });
                Ok((item, false))
            }
        }
    }

    pub(super) async fn create_repertoire(
        &self,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        let refused = |reason: &str| Ok(error_result(&format!("Nothing was created: {reason}")));
        let args: CreateArgs = match parse_arguments(arguments) {
            Ok(args) => args,
            Err(reason) => {
                return refused(&format!(
                    "{reason}; expected {{ name, color: white|black, chapters: [1 to \
                     {MAX_ADDED_CHAPTERS} of {{ title, line: [SAN], comments?, by_player?, fen? \
                     }}] }}."
                ))
            }
        };
        if !(1..=MAX_ADDED_CHAPTERS).contains(&args.chapters.len()) {
            return refused(&format!("give 1 to {MAX_ADDED_CHAPTERS} chapters."));
        }
        let name = args.name.trim().to_owned();
        if name.is_empty()
            || name.chars().count() > MAX_FILE_NAME_CHARS
            || name.starts_with('.')
            || name
                .chars()
                .any(|c| c.is_control() || FILE_NAME_FORBIDDEN.contains(&c))
        {
            return refused(&format!(
                "a file name has 1 to {MAX_FILE_NAME_CHARS} characters, does not start with a \
                 dot and holds none of / \\ : * ? \" < > |."
            ));
        }
        let start = match new_start(args.chapters[0].fen.as_deref()) {
            Ok(start) => start,
            Err(reason) => return refused(&reason),
        };
        let mut pgns = Vec::with_capacity(args.chapters.len());
        for chapter in &args.chapters {
            let same = new_start(chapter.fen.as_deref()).and_then(|own| {
                let same = same_position(&own.position, &start.position);
                same.then_some(())
                    .ok_or_else(|| "all chapters start from the same position.".to_owned())
            });
            let pgn = same
                .and_then(|()| chapter_pgn(chapter, &start, Some(args.color), &self.cancellation));
            match pgn {
                Ok(pgn) => pgns.push(pgn),
                Err(_) if self.cancellation.is_cancelled() => return Err(CoachError::Cancelled),
                Err(reason) => return refused(&format!("'{}': {reason}", chapter.title.trim())),
            }
        }
        let Some(bridge) = self.bridge.clone() else {
            return refused("Studio's Library cannot be reached in this question.");
        };
        let call = PersonalToolCall::CreateRepertoire {
            name: name.clone(),
            color: args.color,
            pgn: pgns.join("\n"),
        };
        on_activity(activity_of(&call));
        let unconfirmed = || {
            let reason =
                "The file may have been created, but Studio could not confirm it. Look it \
                          up before you try again.";
            Ok(json!({ "outcome": "unconfirmed", "reason": reason }).to_string())
        };
        match bridge.ask(call, &self.cancellation).await {
            Ok(PersonalToolOutcome::Ok { text }) => Ok(json!({
                "outcome": "created", "file": text, "chapters": args.chapters.len(),
                "note": "It is in the Library; only the player can delete it there.",
            })
            .to_string()),
            Ok(PersonalToolOutcome::Error { code }) => match code {
                PersonalToolErrorCode::NameTaken => {
                    refused("a file with this name is already there; choose another name.")
                }
                PersonalToolErrorCode::TooSlow | PersonalToolErrorCode::Unconfirmed => {
                    unconfirmed()
                }
                _ => refused("the file could not be created."),
            },
            // Creating is never answered with links, chapters, losses or games: the window was
            // asked, what it did is not known.
            Ok(
                PersonalToolOutcome::RepertoireLinks { .. }
                | PersonalToolOutcome::StudioHelp { .. }
                | PersonalToolOutcome::StudioLinks { .. }
                | PersonalToolOutcome::TrainingPauses { .. }
                | PersonalToolOutcome::RepertoireMoveLosses { .. }
                | PersonalToolOutcome::LibraryFolders { .. }
                | PersonalToolOutcome::BusyGames { .. },
            ) => unconfirmed(),
            // The window was never asked.
            Err(BridgeFailure::Unavailable) => {
                refused("Studio's Library cannot be reached in this question.")
            }
            Err(BridgeFailure::TooSlow | BridgeFailure::Lost) => unconfirmed(),
            Err(BridgeFailure::Cancelled) => Err(CoachError::Cancelled),
        }
    }

    /// `train_one_move`: the window decides which move each position keeps, on the file as it is;
    /// the marks are written here, one change per chapter.
    pub(super) async fn train_one_move(
        &self,
        store: &dyn CoachGameStore,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        let args: TrainArgs = match tool_arguments(
            arguments,
            "expected { file: alias, action: list|apply, offset?: integer from 0, keep?: \
             [{ fen, move }], leave?: [fen] }.",
        ) {
            Ok(args) => args,
            Err(refusal) => return Ok(refusal),
        };
        if args.keep.len() > MAX_NAMED_POSITIONS || args.leave.len() > MAX_NAMED_POSITIONS {
            return Ok(invalid_arguments(&format!(
                "keep and leave name up to {MAX_NAMED_POSITIONS} positions each."
            )));
        }
        let request = match args.action {
            TrainAction::List if !args.keep.is_empty() || !args.leave.is_empty() => {
                return Ok(invalid_arguments("keep and leave belong to apply."))
            }
            TrainAction::List => TrainOneMoveRequest::List {
                offset: args.offset,
            },
            TrainAction::Apply => TrainOneMoveRequest::Apply {
                keep: args.keep,
                leave: args.leave,
            },
        };
        let file = match self.repertoire_file(&args.file) {
            Ok(file) => file,
            Err(answer) => return Ok(answer),
        };
        let refused = |reason: &str| Ok(error_result(&format!("Nothing was written: {reason}")));
        let Some(bridge) = self.bridge.clone() else {
            return refused("the repertoire cannot be read in this question.");
        };
        let call = PersonalToolCall::TrainOneMove {
            file: file.handle.clone(),
            request,
        };
        on_activity(activity_of(&call));
        // The window only decides: until its answer is here, nothing is written.
        let (text, chapters) = match bridge.ask(call, &self.cancellation).await {
            Ok(PersonalToolOutcome::TrainingPauses { text, chapters }) => (text, chapters),
            Ok(PersonalToolOutcome::Ok { text }) => {
                return Ok(bound_tool_result(TRAIN_RESULT_TAG, &text))
            }
            Err(BridgeFailure::Cancelled) => return Err(CoachError::Cancelled),
            Ok(PersonalToolOutcome::Error {
                code: PersonalToolErrorCode::TooSlow,
            })
            | Err(BridgeFailure::TooSlow) => {
                return refused("the repertoire took too long to read; try again.")
            }
            Ok(
                PersonalToolOutcome::Error { .. }
                | PersonalToolOutcome::RepertoireLinks { .. }
                | PersonalToolOutcome::StudioHelp { .. }
                | PersonalToolOutcome::StudioLinks { .. }
                | PersonalToolOutcome::RepertoireMoveLosses { .. }
                | PersonalToolOutcome::LibraryFolders { .. }
                | PersonalToolOutcome::BusyGames { .. },
            )
            | Err(BridgeFailure::Unavailable | BridgeFailure::Lost) => {
                return refused("the repertoire file could not be read.")
            }
        };
        let total = chapters.len();
        let mut items = Vec::with_capacity(total);
        for (index, chapter) in chapters.into_iter().enumerate() {
            let name = format!("{}:{}", file.alias, chapter.chapter);
            let stamp = chapter.stamp.clone();
            let edit = GameEdit::Comments(vec![pauses_operation(chapter)]);
            let (written, _) = self
                .write_game_items(store, TRAIN_ONE_MOVE, vec![(name, Ok(edit), Some(stamp))])
                .await?;
            let done = written
                .iter()
                .all(|item| matches!(item["outcome"].as_str(), Some("written" | "unchanged")));
            items.extend(written);
            // A position's pauses never go ahead of the resume of its kept move, which stands in
            // an earlier chapter: the first chapter that is not written ends the call.
            if !done {
                let left = total - index - 1;
                if left > 0 {
                    items.push(json!({
                    "outcome": "notAttempted", "chapters": left,
                    "reason": "Repeat the call with the same keep and leave once the reason above \
                               is gone; what is written already stays and is skipped.",
                }));
                }
                break;
            }
        }
        // With an outcome like every item: a shortened answer keeps the items only then.
        items.insert(0, json!({ "outcome": "decided", "positions": text }));
        Ok(written_items_result(
            TRAIN_RESULT_TAG,
            "chapters",
            READ_BACK,
            items,
        ))
    }
}

/// The pause marks of one chapter as one edit.
fn pauses_operation(chapter: ChapterPauses) -> CommentOperation {
    let moves = chapter
        .moves
        .into_iter()
        .map(|place| {
            let at = MoveRef {
                move_number: place.move_number,
                side: match place.side {
                    PersonalColor::White => Color::White,
                    PersonalColor::Black => Color::Black,
                },
                san: place.san,
                line: place.line,
            };
            (at, place.paused)
        })
        .collect();
    CommentOperation::SetTrainingPauses { moves }
}
