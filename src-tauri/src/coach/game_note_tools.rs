//! The Coach writes game notes and undoes its changes (Coach write access, area 1).
//!
//! `write_game_notes` writes up to [`MAX_NOTES_PER_CALL`] notes in one call: each names its game
//! (a reviewed game's identifier, a Library game `<alias>:<id>`, or `board`), which the native side
//! resolves to the game itself and its analysis key before anything is written; a write that would
//! land on another game than the one named is refused. The notebook store applies the ownership
//! rules and records every change for undo. `undo_changes` undoes the last answer's changes or the
//! changes the Coach names. Offered only while the player lets the Coach write game notes; undo
//! is always offered, since it only restores.

use std::{collections::HashMap, sync::Arc, time::Duration};

use serde::Deserialize;
use serde_json::{json, Value};
use shakmaty::Color;
use specta::Type;
use tokio_util::sync::CancellationToken;

use super::{
    backend::{ToolCall, ToolSpec},
    error::CoachError,
    game_comments::{undo_everywhere, CoachGameStore},
    game_note_game::{
        board_note_game, stored_note_game, NoteGame, NoteGameError, NoteGameFields, NoteGameRefusal,
    },
    jobs::JobControl,
    lines::GameLine,
    material_file::MaterialFileStore,
    notebook::{
        truncate_chars, CoachGameNoteMark, CoachGameNoteOutcome, CoachGameNoteRefusal,
        CoachGameNoteTakeaway, CoachGameNoteWrite, CoachUndoFailure, CoachUndoItem,
        CoachUndoOutcome, CoachUndoReason, CoachUndoResult, CoachUndoSelection, EarlierCoachAnswer,
        GameNote, GameNoteHeader, GameNoteLeftOut, GameNoteWriteMode, NotebookError, NotebookStore,
        MAX_COACH_UNDO_IDS, MAX_FOCUS_PRINCIPLES, MAX_PRINCIPLE_MARKS_PER_NOTE,
        MAX_TAKEAWAYS_PER_NOTE,
    },
    personal::{PersonalActivity, PersonalActivitySource},
    personal_briefing::handle_store_read,
    personal_databases::{bounded_lookup, LookupDatabases, LookupList, LOOKUP_DEADLINE},
    personal_games::AMBIGUOUS_GAME_ID_LINE,
    practice_sessions::local_time,
    review_cache::{
        normalized_game_id, short_game_id, GameNoteTarget, NamedGame, ReviewCache,
        ReviewCacheError, ReviewTimeClass, ReviewUserSide,
    },
    tool_result::{
        bound_tool_result_with_tail, error_result, invalid_arguments, tool_arguments,
        written_items_result,
    },
};
use crate::{
    db::{BoardOrientation, DbGameLookup},
    infra::path_authority::DatabaseHandle,
};

pub(crate) const WRITE_GAME_NOTES: &str = "write_game_notes";
pub(crate) const UNDO_CHANGES: &str = "undo_changes";
/// The notes one `write_game_notes` call writes at most; three calls fit a turn's rounds.
pub(crate) const MAX_NOTES_PER_CALL: usize = 20;
/// The review sources a turn names at most (the look-up databases' bound).
pub(crate) const MAX_REVIEW_SOURCES: usize = 64;
/// A stored conclusion longer than twice this is read back by this much of its start and of its
/// end, where an addition stands.
const READ_BACK_CONCLUSION_END_CHARS: usize = 300;

/// A review source the renderer found ready: the source a reviewed game names and its database.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReviewSourceInput {
    pub source_id: String,
    pub database: DatabaseHandle,
}

/// The header of the board's game for a note the Coach writes with game `board`; the game itself
/// is the board part's start position and main line.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BoardNoteGameInput {
    pub white: String,
    pub black: String,
    #[serde(default)]
    #[specta(optional)]
    pub date: Option<String>,
    pub result: String,
    pub event: String,
    pub orientation: BoardOrientation,
    #[serde(default)]
    #[specta(optional)]
    pub time_class: Option<ReviewTimeClass>,
}

/// The tool specifications: `write_game_notes` only while the player lets the Coach write game
/// notes, `undo_changes` always.
pub(crate) fn tool_specs(writes_game_notes: bool) -> Vec<ToolSpec> {
    let mut specs = Vec::with_capacity(2);
    if writes_game_notes {
        specs.push(write_spec());
    }
    specs.push(undo_spec());
    specs
}

fn write_spec() -> ToolSpec {
    ToolSpec {
        name: WRITE_GAME_NOTES,
        description: "Write game notes for the player's games directly, 1 to 20 per call. Each \
                      names its game: a reviewed game's identifier from the games digest or \
                      find_games, a Library game as '<database alias>:<id>' from player_games \
                      (with the player's side), or 'board' for the game on the board. mode 'add' \
                      (default) adds what the note does not hold yet; 'replace' replaces its \
                      content, which a note the player wrote takes only with player_agreed after \
                      the player agreed in this conversation. The result says per game what was \
                      created, updated, left unchanged or refused, with the stored note as far \
                      as it fits.",
        parameters: json!({
            "type": "object",
            "properties": {
                "notes": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": MAX_NOTES_PER_CALL,
                    "items": {
                        "type": "object",
                        "properties": {
                            "game": {
                                "type": "string",
                                "description": "A reviewed game's identifier, '<alias>:<id>', or 'board'."
                            },
                            "side": {
                                "type": "string",
                                "enum": ["white", "black"],
                                "description": "The player's side; needed for '<alias>:<id>'."
                            },
                            "conclusion": {
                                "type": "string",
                                "description": "The game's conclusion in a few sentences (at most 4 KiB)."
                            },
                            "takeaways": {
                                "type": "array",
                                "maxItems": MAX_TAKEAWAYS_PER_NOTE,
                                "items": {
                                    "type": "object",
                                    "properties": {
                                        "move_number": { "type": "integer", "minimum": 1 },
                                        "side": { "type": "string", "enum": ["white", "black"] },
                                        "category": {
                                            "type": "string",
                                            "description": "One of the player's kinds of mistake by name, or omitted."
                                        },
                                        "text": { "type": "string", "description": "At most 1 KiB." }
                                    },
                                    "required": ["text"],
                                    "additionalProperties": false
                                }
                            },
                            "principle_marks": {
                                "type": "array",
                                "maxItems": MAX_PRINCIPLE_MARKS_PER_NOTE,
                                "items": {
                                    "type": "object",
                                    "properties": {
                                        "principle_id": { "type": "string" },
                                        "kept": { "type": "boolean" }
                                    },
                                    "required": ["principle_id", "kept"],
                                    "additionalProperties": false
                                }
                            },
                            "mode": { "type": "string", "enum": ["add", "replace"] },
                            "player_agreed": { "type": "boolean" }
                        },
                        "required": ["game"],
                        "additionalProperties": false
                    }
                }
            },
            "required": ["notes"],
            "additionalProperties": false
        }),
    }
}

fn undo_spec() -> ToolSpec {
    ToolSpec {
        name: UNDO_CHANGES,
        description: "Undo your changes of any kind: notebook entries, focus, kinds of mistake, game \
                      notes, profile, materials, training plan, calendar, training log and reviews, notes on puzzles, \
                      game comments and details, games you created, repertoire lines and chapters. \
                      last_answer takes your most recent earlier answer with a change that is not \
                      undone yet, and only that one; change_ids takes the changes you name, \
                      also single items of a batch, by the change_id in the write results; job takes \
                      everything the newest job changed, once it is finished, paused or stopped, \
                      and leaves out what was edited since. Give exactly one of the three. The result says for each change \
                      whether it was undone, and if not, why: tell the player that reason, and say \
                      that they changed the item only when the reason says so. When it names an \
                      earlier answer, that one was not touched: ask the player before you undo it \
                      by its change_ids.",
        parameters: json!({
            "type": "object",
            "properties": {
                "last_answer": { "type": "boolean" },
                "job": { "type": "boolean" },
                "change_ids": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": MAX_COACH_UNDO_IDS,
                    "items": { "type": "string" }
                }
            },
            "additionalProperties": false
        }),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WriteArgs {
    notes: Vec<NoteArg>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NoteArg {
    game: String,
    #[serde(default)]
    side: Option<String>,
    #[serde(default)]
    conclusion: Option<String>,
    #[serde(default)]
    takeaways: Vec<TakeawayArg>,
    #[serde(default)]
    principle_marks: Vec<MarkArg>,
    #[serde(default)]
    mode: Option<String>,
    #[serde(default)]
    player_agreed: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TakeawayArg {
    #[serde(default)]
    move_number: Option<u64>,
    #[serde(default)]
    side: Option<String>,
    #[serde(default)]
    category: Option<String>,
    text: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MarkArg {
    principle_id: String,
    kept: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UndoArgs {
    #[serde(default)]
    last_answer: Option<bool>,
    #[serde(default)]
    change_ids: Option<Vec<String>>,
    #[serde(default)]
    job: Option<bool>,
}

fn side_of(raw: Option<&str>) -> Option<BoardOrientation> {
    match raw.map(str::trim) {
        Some("white") => Some(BoardOrientation::White),
        Some("black") => Some(BoardOrientation::Black),
        _ => None,
    }
}

/// The game a note names, resolved.
struct ResolvedGame {
    header: GameNoteHeader,
    game: NoteGame,
    /// The reviewed game's identifier, for the answer's game mark.
    link: Option<String>,
    /// Origin of a reviewed game; omitted for `<alias>:<id>` and `board`.
    source_id: Option<String>,
    content_id: Option<String>,
    row_number_hint: Option<u32>,
}

/// A note the tool did not write, and why, in words the model can act on.
type Refused = String;

/// Why a game could not be read for a note.
pub(crate) enum ReadRefusal {
    /// The database has no game with that id.
    Missing,
    /// The database could not be read, in words the model can act on.
    Other(Refused),
}

impl ReadRefusal {
    fn into_text(self) -> Refused {
        match self {
            Self::Missing => "The game is not in its database.".to_owned(),
            Self::Other(reason) => reason,
        }
    }
}

/// What one note's write came to.
enum ItemOutcome {
    Done(Value),
    /// The store failed as a whole: the call stops here.
    StoreFailed(NotebookError),
}

/// The board's game for a note named `board`: its header, the board part's main line and the
/// analysis key the renderer computed for it.
#[derive(Clone, Copy)]
pub(crate) struct BoardNote<'a> {
    pub header: &'a BoardNoteGameInput,
    pub line: &'a GameLine,
    pub analysis_key: Option<&'a str>,
}

pub(crate) struct NoteWriteTools<'a> {
    notebook: Arc<NotebookStore>,
    files: Arc<MaterialFileStore>,
    review_cache: Arc<ReviewCache>,
    rules_version: u32,
    turn_id: String,
    writes_game_notes: bool,
    list: &'a LookupList,
    sources: &'a [ReviewSourceInput],
    access: Option<Arc<dyn LookupDatabases>>,
    board: Option<BoardNote<'a>>,
    /// Where an undo of the Coach's game comments restores the games (area 2).
    games: Option<Arc<dyn CoachGameStore>>,
    /// Undoes a whole job.
    jobs: Option<JobControl>,
    cancellation: CancellationToken,
    deadline: Duration,
}

impl<'a> NoteWriteTools<'a> {
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn new(
        notebook: Arc<NotebookStore>,
        files: Arc<MaterialFileStore>,
        review_cache: Arc<ReviewCache>,
        rules_version: u32,
        turn_id: String,
        writes_game_notes: bool,
        list: &'a LookupList,
        sources: &'a [ReviewSourceInput],
        access: Option<Arc<dyn LookupDatabases>>,
        board: Option<BoardNote<'a>>,
        cancellation: CancellationToken,
    ) -> Self {
        Self {
            notebook,
            files,
            review_cache,
            rules_version,
            turn_id,
            writes_game_notes,
            list,
            sources,
            access,
            board,
            games: None,
            jobs: None,
            cancellation,
            deadline: LOOKUP_DEADLINE,
        }
    }

    /// Undo restores the Coach's game comments through `games` (area 2).
    pub(crate) fn with_game_store(mut self, games: Option<Arc<dyn CoachGameStore>>) -> Self {
        self.games = games;
        self
    }

    pub(crate) fn with_jobs(mut self, jobs: Option<JobControl>) -> Self {
        self.jobs = jobs;
        self
    }

    /// Runs `call` when it is one of these tools; `None` otherwise. A call of
    /// `write_game_notes` while the player does not let the Coach write game notes is refused.
    pub(crate) async fn execute(
        &self,
        call: &ToolCall,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Option<Result<String, CoachError>> {
        match call.name.as_str() {
            WRITE_GAME_NOTES if !self.writes_game_notes => Some(Ok(error_result(
                "The player has switched off writing game notes for the Coach.",
            ))),
            WRITE_GAME_NOTES => Some(self.write(&call.arguments, on_activity).await),
            UNDO_CHANGES => Some(self.undo(&call.arguments, on_activity).await),
            _ => None,
        }
    }

    async fn write(
        &self,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        let args: WriteArgs = match tool_arguments(
            arguments,
            "expected { notes: [{ game, side?, conclusion?, takeaways?, \
                 principle_marks?, mode?, player_agreed? }] }.",
        ) {
            Ok(args) => args,
            Err(refusal) => return Ok(refusal),
        };
        if args.notes.is_empty() || args.notes.len() > MAX_NOTES_PER_CALL {
            return Ok(error_result(&format!(
                "Give 1 to {MAX_NOTES_PER_CALL} notes per call."
            )));
        }
        on_activity(PersonalActivity::with_text(
            PersonalActivitySource::GameNote,
            None,
        ));
        // For what the write reads back; the write itself checks the kinds it is given.
        let kinds: HashMap<String, String> = handle_store_read(
            "mistake_kinds",
            self.notebook.mistake_categories_for_coach().await,
        )?
        .into_iter()
        .flatten()
        .map(|kind| (kind.id, kind.name))
        .collect();
        let total = args.notes.len();
        let mut items = Vec::with_capacity(total);
        for (index, note) in args.notes.into_iter().enumerate() {
            // A stopped turn writes nothing more, also between the notes of one call.
            if self.cancellation.is_cancelled() {
                return Err(CoachError::Cancelled);
            }
            let game = note.game.clone();
            match self.write_one(note, &kinds).await? {
                ItemOutcome::Done(value) => items.push(value),
                ItemOutcome::StoreFailed(err) => {
                    log::warn!(
                        "personal_coach: write_game_notes stopped (turn_id={}): the notebook store failed: {err:?}",
                        self.turn_id
                    );
                    items.push(json!({ "game": game, "outcome": "notAttempted",
                        "reason": "The notebook could not be written; nothing more was written." }));
                    for _ in index + 1..total {
                        items.push(json!({ "outcome": "notAttempted" }));
                    }
                    break;
                }
            }
        }
        Ok(written_items_result(
            "write_game_notes_result",
            "notes",
            "note",
            items,
        ))
    }

    async fn write_one(
        &self,
        note: NoteArg,
        kinds: &HashMap<String, String>,
    ) -> Result<ItemOutcome, CoachError> {
        let game_name = note.game.trim().to_owned();
        let refused = |reason: Refused| {
            Ok(ItemOutcome::Done(json!({
                "game": game_name,
                "outcome": "refused",
                "reason": reason,
            })))
        };
        let mode = match note.mode.as_deref().map(str::trim) {
            None | Some("add") => GameNoteWriteMode::Add,
            Some("replace") => GameNoteWriteMode::Replace,
            Some(_) => return refused("mode is 'add' or 'replace'.".to_owned()),
        };
        let resolved = match self.resolve(&game_name, note.side.as_deref()).await? {
            Ok(resolved) => resolved,
            Err(reason) => return refused(reason),
        };
        let takeaways = note
            .takeaways
            .into_iter()
            .map(|takeaway| {
                let at = match (takeaway.move_number, side_of(takeaway.side.as_deref())) {
                    (Some(number), Some(side)) => resolved.game.resolve_move(
                        number,
                        if side == BoardOrientation::White {
                            Color::White
                        } else {
                            Color::Black
                        },
                    ),
                    _ => None,
                };
                CoachGameNoteTakeaway {
                    moves_before: at.as_ref().map(|m| m.moves_before),
                    position_fen: at.as_ref().map(|m| m.position_fen.clone()),
                    move_san: at.as_ref().map(|m| m.move_san.clone()),
                    move_label: at.map(|m| m.move_label),
                    category: takeaway.category,
                    text: takeaway.text,
                }
            })
            .collect();
        let write = CoachGameNoteWrite {
            turn_id: self.turn_id.clone(),
            header: resolved.header,
            conclusion: note.conclusion.unwrap_or_default(),
            takeaways,
            principle_marks: note
                .principle_marks
                .into_iter()
                .map(|mark| CoachGameNoteMark {
                    principle_id: mark.principle_id,
                    kept: mark.kept,
                })
                .collect(),
            mode,
            player_agreed: note.player_agreed,
            source_id: resolved.source_id,
            content_id: resolved.content_id,
            row_number_hint: resolved.row_number_hint,
        };
        let link = resolved.link.map(|id| format!("[[game:{id}]]"));
        let item = |outcome: &str, note: &GameNote, change_id: Option<&str>| {
            let mut value = json!({
                "game": game_name,
                "outcome": outcome,
                "note": read_back(note, kinds),
            });
            if let Some(change_id) = change_id {
                value["change_id"] = json!(change_id);
            }
            if let Some(link) = &link {
                value["link"] = json!(link);
            }
            value
        };
        // The game was read after the last check: a turn stopped meanwhile writes nothing.
        if self.cancellation.is_cancelled() {
            return Err(CoachError::Cancelled);
        }
        match self.notebook.coach_write_game_note(write).await {
            Ok(CoachGameNoteOutcome::Created { note, change_id }) => {
                Ok(ItemOutcome::Done(item("created", &note, Some(&change_id))))
            }
            Ok(CoachGameNoteOutcome::Updated { note, change_id }) => {
                Ok(ItemOutcome::Done(item("updated", &note, Some(&change_id))))
            }
            Ok(CoachGameNoteOutcome::Unchanged { note }) => {
                Ok(ItemOutcome::Done(item("unchanged", &note, None)))
            }
            Ok(CoachGameNoteOutcome::Refused(refusal)) => refused(refusal_text(&refusal)),
            Err(NotebookError::Cancelled) => Err(CoachError::Cancelled),
            Err(NotebookError::InvalidInput) => {
                refused("The note is outside the bounds of a game note.".to_owned())
            }
            Err(err) => Ok(ItemOutcome::StoreFailed(err)),
        }
    }

    /// The game a note names: `board`, `<alias>:<id>` or a reviewed game's identifier.
    async fn resolve(
        &self,
        game: &str,
        side: Option<&str>,
    ) -> Result<Result<ResolvedGame, Refused>, CoachError> {
        if game == "board" {
            let Some(BoardNote {
                header: board,
                line,
                analysis_key: Some(analysis_key),
            }) = self.board
            else {
                return Ok(Err(
                    "There is no game on the board whose note can be written.".to_owned(),
                ));
            };
            let fields = NoteGameFields {
                white: board.white.clone(),
                black: board.black.clone(),
                date: board.date.clone(),
                result: board.result.clone(),
                event: board.event.clone(),
                time_class: board.time_class,
            };
            return Ok(board_note_game(
                line.start_fen(),
                line.uci(),
                &fields,
                board.orientation,
                analysis_key,
            )
            .map(|(header, game)| ResolvedGame {
                header,
                game,
                link: None,
                source_id: None,
                content_id: None,
                row_number_hint: None,
            })
            .map_err(note_game_refusal_text));
        }
        let named = match resolve_stored_game_name(
            game,
            self.list,
            self.sources,
            &self.review_cache,
            self.rules_version,
            WRITE_GAME_NOTES,
            &self.turn_id,
        )
        .await?
        {
            Ok(named) => named,
            Err(refusal) => return Ok(Err(refusal.text())),
        };
        let (id, target, source, row) = match named {
            StoredGameName::Library {
                database,
                game_id,
                alias,
            } => {
                let Some(side) = side_of(side) else {
                    return Ok(Err(
                        "Say the player's side ('white' or 'black') for a Library game.".to_owned(),
                    ));
                };
                return Ok(match self.read_game(database, game_id, &alias).await? {
                    Ok(found) => stored_note_game(&found, side, None)
                        .map(|(header, game)| ResolvedGame {
                            header,
                            game,
                            link: None,
                            source_id: None,
                            content_id: None,
                            row_number_hint: None,
                        })
                        .map_err(note_game_refusal_text),
                    Err(refusal) => Err(refusal.into_text()),
                });
            }
            StoredGameName::Reviewed {
                id,
                target,
                source,
                row,
            } => (id, target, source, row),
        };
        let side = match target.user_side {
            Some(ReviewUserSide::White) => BoardOrientation::White,
            Some(ReviewUserSide::Black) => BoardOrientation::Black,
            None => match side_of(side) {
                Some(side) => side,
                None => {
                    return Ok(Err(
                        "The player's side in this game is not known; say it.".to_owned()
                    ))
                }
            },
        };
        Ok(
            match self
                .read_game(source.database.clone(), row, &target.source_id)
                .await?
            {
                Ok(found) => {
                    match stored_note_game(&found, side, Some(&target.analysis_key)) {
                        Ok((header, game)) => Ok(ResolvedGame {
                            header,
                            game,
                            link: Some(id),
                            source_id: Some(target.source_id.clone()),
                            content_id: Some(target.content_id.clone()),
                            row_number_hint: u32::try_from(target.row_number_hint).ok(),
                        }),
                        // The row now holds another game, or the game changed since its review.
                        Err(NoteGameRefusal::KeyMismatch) => Err(NOT_WHERE_REVIEWED.to_owned()),
                        Err(other) => Err(note_game_refusal_text(other)),
                    }
                }
                // A missing row means the game moved; a database that cannot be read says so.
                Err(ReadRefusal::Missing) => Err(NOT_WHERE_REVIEWED.to_owned()),
                Err(ReadRefusal::Other(reason)) => Err(reason),
            },
        )
    }

    async fn read_game(
        &self,
        database: DatabaseHandle,
        id: i32,
        label: &str,
    ) -> Result<Result<crate::db::NormalizedGame, ReadRefusal>, CoachError> {
        read_lookup_game(ReadLookupGame {
            access: self.access.clone(),
            cancellation: &self.cancellation,
            deadline: self.deadline,
            tool: WRITE_GAME_NOTES,
            turn_id: &self.turn_id,
            database,
            id,
            label,
        })
        .await
    }

    async fn undo(
        &self,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        let expected = format!(
            "give exactly one of last_answer: true, job: true or change_ids (1 to \
             {MAX_COACH_UNDO_IDS})."
        );
        let args: UndoArgs = match tool_arguments(arguments, &expected) {
            Ok(args) => args,
            Err(refusal) => return Ok(refusal),
        };
        if args.job == Some(true) {
            if args.last_answer == Some(true) || args.change_ids.is_some() {
                return Ok(invalid_arguments(&expected));
            }
            on_activity(PersonalActivity::noting(None));
            return self.undo_job().await;
        }
        let selection = match (args.last_answer, args.change_ids) {
            (Some(true), None) => CoachUndoSelection::LastAnswer {
                current_turn_id: self.turn_id.clone(),
            },
            (None | Some(false), Some(ids))
                if !ids.is_empty() && ids.len() <= MAX_COACH_UNDO_IDS =>
            {
                CoachUndoSelection::Ids(ids.into_iter().map(|id| id.trim().to_owned()).collect())
            }
            _ => return Ok(invalid_arguments(&expected)),
        };
        on_activity(PersonalActivity::noting(None));
        if self.cancellation.is_cancelled() {
            return Err(CoachError::Cancelled);
        }
        match undo_everywhere(
            &self.notebook,
            &self.files,
            self.games.as_deref(),
            self.sources,
            selection,
            &self.cancellation,
        )
        .await
        {
            Ok(outcome) if outcome.items.is_empty() => {
                Ok(json!({ "result": "Nothing to undo." }).to_string())
            }
            Ok(outcome) => Ok(undo_result(&outcome)),
            Err(NotebookError::Cancelled) => Err(CoachError::Cancelled),
            Err(NotebookError::InvalidInput) => Ok(invalid_arguments(&expected)),
            Err(err) => {
                log::warn!(
                    "personal_coach: undo_changes failed (turn_id={}): {err:?}",
                    self.turn_id
                );
                Ok(error_result(
                    "The changes could not be undone; nothing was undone.",
                ))
            }
        }
    }
}

impl NoteWriteTools<'_> {
    async fn undo_job(&self) -> Result<String, CoachError> {
        let Some(jobs) = &self.jobs else {
            return Ok(error_result("There is no job to undo."));
        };
        let failed = |error: NotebookError| {
            log::warn!(
                "personal_coach: a job was not undone (turn_id={}): {error:?}",
                self.turn_id
            );
            Ok(error_result("The job could not be undone; try once more."))
        };
        let job = match jobs.newest().await {
            Ok(Some(job)) => job,
            Ok(None) => return Ok(error_result("There is no job to undo.")),
            Err(NotebookError::Cancelled) => return Err(CoachError::Cancelled),
            Err(error) => return failed(error),
        };
        let undone = jobs.undo(
            &job.id,
            &self.files,
            self.games.as_deref(),
            self.sources,
            &self.cancellation,
        );
        match undone.await {
            Ok(outcome) if outcome.items.is_empty() => {
                Ok(json!({ "result": "The job has nothing left to undo." }).to_string())
            }
            Ok(outcome) => Ok(undo_result(&outcome)),
            Err(NotebookError::Cancelled) => Err(CoachError::Cancelled),
            Err(NotebookError::Conflict) => Ok(error_result(
                "The job is still running: pause or stop it with control_job first. Nothing was \
                 undone.",
            )),
            Err(error) => failed(error),
        }
    }
}

/// The most changes the undo's result lists, those not undone first; the counts name them all.
const MAX_UNDO_CHANGES_LISTED: usize = 30;
/// The most changes of an earlier answer the undo's result names.
const MAX_EARLIER_CHANGES_NAMED: usize = 20;
/// A title in a list of changes is cut to this many characters.
const MAX_LISTED_TITLE_CHARS: usize = 45;

/// A title on one line, cut to [`MAX_LISTED_TITLE_CHARS`].
pub(super) fn short_title(title: &str) -> String {
    one_line(title, MAX_LISTED_TITLE_CHARS)
}

/// `text` on one line, cut to `max_chars` characters.
pub(super) fn one_line(text: &str, max_chars: usize) -> String {
    truncate_chars(&text.replace(char::is_control, " "), max_chars)
}

/// What an undo came to, as the Coach reads it: the changes that were not undone come first, with
/// their reasons, and the earlier answer stands in the line that is always kept.
fn undo_result(outcome: &CoachUndoOutcome) -> String {
    let (undone, not_undone): (Vec<_>, Vec<_>) = outcome
        .items
        .iter()
        .partition(|item| item.result == CoachUndoResult::Undone);
    let changes: Vec<Value> = not_undone
        .into_iter()
        .chain(undone)
        .take(MAX_UNDO_CHANGES_LISTED)
        .map(undo_line)
        .collect();
    let not_listed = outcome.items.len() - changes.len();
    let mut body = json!({
        "undone": outcome.undone(),
        "skipped": outcome.skipped(),
        "failed": outcome.failed(),
        "changes": changes,
    });
    if not_listed > 0 {
        body["changes_not_listed"] = json!(not_listed);
    }
    if let Some(answer) = &outcome.answer {
        body["answer_of"] = json!(local_time(answer.changed_at));
    }
    if outcome.stopped.is_some() {
        body["stopped"] = json!("An error ended the undo before every change was tried.");
    }
    bound_tool_result_with_tail(
        "undo_changes_result",
        &serde_json::to_string_pretty(&body).unwrap_or_default(),
        outcome.earlier.as_ref().map(earlier_answer_line).as_deref(),
    )
}

fn undo_line(item: &CoachUndoItem) -> Value {
    let title = item.entry_title.as_deref().map(short_title);
    let mut line = json!({ "change_id": item.change_id, "title": title });
    match &item.result {
        CoachUndoResult::Undone => line["outcome"] = json!("undone"),
        CoachUndoResult::Skipped(reason) => {
            line["outcome"] = json!("skipped");
            line["reason"] = json!(undo_reason_text(reason));
            if let CoachUndoReason::LaterCoachChange(later) = reason {
                line["later_change_id"] = json!(later);
            }
        }
        CoachUndoResult::Failed(failure) => {
            line["outcome"] = json!("failed");
            line["reason"] = json!(undo_failure_text(*failure));
        }
    }
    line
}

fn undo_reason_text(reason: &CoachUndoReason) -> String {
    let text = match reason {
        CoachUndoReason::ChangedByPlayer => "The player changed it since.",
        CoachUndoReason::LaterCoachChange(_) => {
            "A later change of yours came after it (later_change_id); this one can only be undone \
             once that one has been undone."
        }
        CoachUndoReason::ChangedSince => "It was changed since; it is not known by whom.",
        CoachUndoReason::ItemGone => "It no longer exists.",
        CoachUndoReason::InUse => "Something else uses it now, such as a task or a game note.",
        CoachUndoReason::FocusFull => {
            return format!(
                "{MAX_FOCUS_PRINCIPLES} other principles are in focus; one of them has to leave \
                 the focus first."
            )
        }
        CoachUndoReason::NameTaken => "Another kind of mistake has its earlier name now.",
        CoachUndoReason::KindsFull => "There is no room for another kind of mistake.",
        CoachUndoReason::Ambiguous => {
            "More than one game holds this content, so it is not clear which one to restore."
        }
        CoachUndoReason::NoLongerKept => "The earlier content is no longer kept.",
        CoachUndoReason::UnknownChange => {
            "No change has this id: it is wrong, or the change is too old to be listed."
        }
    };
    text.to_owned()
}

fn undo_failure_text(failure: CoachUndoFailure) -> &'static str {
    match failure {
        CoachUndoFailure::SourceUnavailable => {
            "The Library does not list its database now; it can be undone once the database is there."
        }
        CoachUndoFailure::RestoreFailed => {
            "The earlier content could not be written back; it can be tried again."
        }
        CoachUndoFailure::NotReached => {
            "An error ended the undo before this change, which is not undone."
        }
    }
}

fn earlier_answer_line(earlier: &EarlierCoachAnswer) -> String {
    let named: Vec<String> = earlier
        .changes
        .iter()
        .take(MAX_EARLIER_CHANGES_NAMED)
        .map(|change| format!("{} ({})", change.id, short_title(&change.entry_title)))
        .collect();
    let more = match earlier.changes.len().saturating_sub(named.len()) {
        0 => String::new(),
        more => format!("; and {more} more, which the player can undo under that answer"),
    };
    format!(
        "Not touched: your earlier answer of {}. Its changes that can be undone: {}{more}.",
        local_time(earlier.changed_at),
        named.join("; "),
    )
}

/// A stored game a Coach write names (areas 1 and 2), besides `board`.
pub(crate) enum StoredGameName<'s> {
    /// `<alias>:<id>`: a game of a database the turn lists.
    Library {
        database: DatabaseHandle,
        game_id: i32,
        alias: String,
    },
    /// A reviewed game's identifier, found in the source it was reviewed from.
    Reviewed {
        /// The identifier the game has now, also when it was named by a replaced one.
        id: String,
        target: GameNoteTarget,
        source: &'s ReviewSourceInput,
        row: i32,
    },
}

/// Arguments for [`read_lookup_game`].
pub(crate) struct ReadLookupGame<'a> {
    pub access: Option<Arc<dyn LookupDatabases>>,
    pub cancellation: &'a CancellationToken,
    pub deadline: Duration,
    pub tool: &'a str,
    pub turn_id: &'a str,
    pub database: DatabaseHandle,
    pub id: i32,
    pub label: &'a str,
}

/// Reads one game from a look-up database. Shared with `write_note` `from_game`.
pub(crate) async fn read_lookup_game(
    request: ReadLookupGame<'_>,
) -> Result<Result<crate::db::NormalizedGame, ReadRefusal>, CoachError> {
    let Some(access) = request.access else {
        return Ok(Err(ReadRefusal::Other(
            "The player's databases cannot be read in this turn.".to_owned(),
        )));
    };
    let database = request.database;
    let id = request.id;
    let looked_up = bounded_lookup(
        request.cancellation,
        request.deadline,
        request.tool,
        request.label,
        |token| async move { access.read_game(database, id, &token).await },
    )
    .await?;
    Ok(match looked_up {
        Ok(DbGameLookup::Found { game }) => Ok(*game),
        Ok(DbGameLookup::Missing) => Err(ReadRefusal::Missing),
        Err(failure) => {
            log::warn!(
                "personal_coach: {} could not read a game (turn_id={}): {failure:?}",
                request.tool,
                request.turn_id
            );
            Err(ReadRefusal::Other(
                "The game's database could not be read.".to_owned(),
            ))
        }
    })
}

/// Why [`resolve_stored_game_name`] names no game, with the text the model reads.
pub(crate) enum NameRefusal {
    /// Nothing has this name: another name would help.
    Unknown(&'static str),
    /// The name may be right, but it does not lead to one readable game now.
    Unavailable(&'static str),
}

impl NameRefusal {
    pub(crate) fn text(&self) -> String {
        match self {
            Self::Unknown(text) | Self::Unavailable(text) => (*text).to_owned(),
        }
    }
}

/// Resolves `<alias>:<id>` or a reviewed game's identifier (`board` is each tool's own). The
/// inner `Err` says why not ([`NameRefusal::text`] for the model); `tool` names the caller in the log.
pub(crate) async fn resolve_stored_game_name<'s>(
    name: &str,
    list: &LookupList,
    sources: &'s [ReviewSourceInput],
    review_cache: &Arc<ReviewCache>,
    rules_version: u32,
    tool: &str,
    turn_id: &str,
) -> Result<Result<StoredGameName<'s>, NameRefusal>, CoachError> {
    if let Some((alias, id)) = name.split_once(':') {
        let Ok(id) = id.trim().parse::<i32>() else {
            return Ok(Err(NameRefusal::Unknown(
                "A Library game is named '<database alias>:<id>'.",
            )));
        };
        let Some(db) = list.find(alias.trim()) else {
            return Ok(Err(NameRefusal::Unknown(
                "No database of this turn has that alias.",
            )));
        };
        return Ok(Ok(StoredGameName::Library {
            database: db.handle.clone(),
            game_id: id,
            alias: db.alias.clone(),
        }));
    }
    let Some(id) = normalized_game_id(name) else {
        return Ok(Err(NameRefusal::Unknown(
            "Name the game by a reviewed game's identifier, '<alias>:<id>' or 'board'.",
        )));
    };
    let target = match review_cache.note_target(id, rules_version).await {
        Ok(NamedGame::Found(target)) => target,
        Ok(NamedGame::Ambiguous) => {
            return Ok(Err(NameRefusal::Unavailable(AMBIGUOUS_GAME_ID_LINE)))
        }
        Ok(NamedGame::Missing) => {
            return Ok(Err(NameRefusal::Unknown(
                "No reviewed game has this identifier.",
            )))
        }
        Err(ReviewCacheError::Cancelled) => return Err(CoachError::Cancelled),
        Err(err) => {
            log::warn!(
                "personal_coach: {tool} could not read the reviews (turn_id={turn_id}): {err:?}"
            );
            return Ok(Err(NameRefusal::Unavailable(
                "The reviewed games could not be read.",
            )));
        }
    };
    let Some(source) = sources
        .iter()
        .find(|source| source.source_id == target.source_id)
    else {
        return Ok(Err(NameRefusal::Unavailable(
            "The game's source is not available in Studio right now.",
        )));
    };
    let Ok(row) = i32::try_from(target.row_number_hint) else {
        return Ok(Err(NameRefusal::Unavailable(NOT_WHERE_REVIEWED)));
    };
    Ok(Ok(StoredGameName::Reviewed {
        id: short_game_id(&target.content_id).to_owned(),
        target,
        source,
        row,
    }))
}

pub(crate) const NOT_WHERE_REVIEWED: &str =
    "The game is no longer where it was reviewed, or it changed since; it was not written.";

fn note_game_refusal_text(refusal: NoteGameRefusal) -> Refused {
    match refusal {
        NoteGameRefusal::KeyMismatch => {
            "The game is not the one this note is for; it was not written.".to_owned()
        }
        NoteGameRefusal::Game(NoteGameError::NoMoves) => "The game has no moves.".to_owned(),
        NoteGameRefusal::Game(_) => "The game cannot be read as a game note's game.".to_owned(),
    }
}

fn refusal_text(refusal: &CoachGameNoteRefusal) -> String {
    let text = match refusal {
        CoachGameNoteRefusal::PlayersNote => {
            "The player wrote this note. Ask the player before replacing it, and replace it only \
             with player_agreed after the player agreed; or add to it."
        }
        CoachGameNoteRefusal::TurnLimit => {
            "This answer has written the most game notes one answer may; continue in the next."
        }
        CoachGameNoteRefusal::Full => "The notebook holds the most game notes it can.",
        CoachGameNoteRefusal::UnknownCategory => {
            "A kind of mistake is not one of the player's; use one by name or none."
        }
        CoachGameNoteRefusal::PrincipleNotInFocus => {
            "A mark names a principle that is not in focus; use the identifiers in the briefing."
        }
        CoachGameNoteRefusal::Invalid => "The note is empty or outside the bounds of a game note.",
        CoachGameNoteRefusal::DoesNotFit(left_out) => return does_not_fit_text(left_out),
    };
    text.to_owned()
}

/// Why an addition does not fit, with the room there is; nothing of it was stored.
fn does_not_fit_text(left_out: &GameNoteLeftOut) -> String {
    const NOTHING_ADDED: &str = "Nothing was added";
    match left_out {
        GameNoteLeftOut::Conclusion { room } => format!(
            "{NOTHING_ADDED}: the note's conclusion has room for {room} more bytes. Say it \
             shorter, or rewrite the note with mode 'replace'."
        ),
        GameNoteLeftOut::Takeaway { move_label, room } => format!(
            "{NOTHING_ADDED}: the takeaway at {} has room for {room} more bytes. Say it shorter, \
             or rewrite the note with mode 'replace'.",
            move_label.as_deref().unwrap_or("the whole game")
        ),
        GameNoteLeftOut::Takeaways => format!(
            "{NOTHING_ADDED}: the note has room for {MAX_TAKEAWAYS_PER_NOTE} takeaways and this \
             would be more."
        ),
        GameNoteLeftOut::PrincipleMarks => format!(
            "{NOTHING_ADDED}: the note has room for {MAX_PRINCIPLE_MARKS_PER_NOTE} marks of \
             principles and this would be more."
        ),
    }
}

/// `text`, or its start and its end around a mark that says how much is not shown.
fn start_and_end(text: &str, chars: usize) -> String {
    let left_out = text.chars().count().saturating_sub(2 * chars);
    if left_out == 0 {
        return text.to_owned();
    }
    let start: String = text.chars().take(chars).collect();
    let end: String = text.chars().skip(chars + left_out).collect();
    format!("{start} [… {left_out} stored characters not shown here …] {end}")
}

/// The stored note as a write result reads it back: conclusion (a long one by its start and end),
/// takeaways with their kinds of mistake by name, marks, writer.
fn read_back(note: &GameNote, kinds: &HashMap<String, String>) -> Value {
    json!({
        "players": format!("{} – {}", note.white, note.black),
        "date": note.date,
        "conclusion": start_and_end(&note.conclusion, READ_BACK_CONCLUSION_END_CHARS),
        "takeaways": note.takeaways.iter().map(|takeaway| json!({
            "move": takeaway.move_label,
            "category": takeaway.category_id.as_ref().map(|id| {
                kinds.get(id).map_or("(its name could not be read)", String::as_str)
            }),
            "text": takeaway.text,
        })).collect::<Vec<_>>(),
        "principle_marks": note.principle_marks.iter().map(|mark| json!({
            "principle": mark.principle_title,
            "kept": mark.kept,
        })).collect::<Vec<_>>(),
        "written_by": match note.writer {
            super::notebook::NotebookEntryWriter::Coach => "coach",
            super::notebook::NotebookEntryWriter::User => "player",
        },
    })
}

#[cfg(test)]
pub(crate) mod tests {
    use std::sync::atomic::{AtomicI64, Ordering};

    use super::*;
    use crate::coach::notebook::EditBase;
    use crate::coach::tool_result::READ_BACK_LEFT_OUT;
    use crate::coach::{
        lookup_record::MAX_KEPT_RESULT_BYTES,
        notebook::{
            CoachWriteEntryInput, MistakeTallyWindow, NotebookEntryKind, NotebookEntryWriter,
            SaveGameNoteInput, MAX_ENTRIES,
        },
        personal_databases::{
            tests::{handle, Fake},
            validate_lookup, LookupDatabaseInput, PersonalLookupInput,
        },
        review_cache::{
            FormerGameId, GameSheetInput, GameSheetWrite, GameSummaryState, PutGameSummaryInput,
            ReviewPlatform, ReviewTimeClass, SheetUserResult,
        },
    };
    use crate::db::{NormalizedGame, Outcome};
    use crate::infra::path_authority::AppDataDir;

    pub(crate) const RULES: u32 = 1;
    pub(crate) const MOVES: &str = "1. e4 e5 2. Nf3 Nc6 *";
    pub(crate) const CONTENT: &str =
        "abcdef012345abcdef012345abcdef012345abcdef012345abcdef0123456789";

    fn stored_game(id: i32, moves: &str) -> NormalizedGame {
        NormalizedGame {
            orientation: None,
            annotator: None,
            white_fide_id: None,
            black_fide_id: None,
            scoresheet_photos: None,
            stamp: None,
            linked: None,
            id,
            fen: String::new(),
            event: "Club".into(),
            event_id: 1,
            site: String::new(),
            site_id: 1,
            date: Some("2026.10.29".into()),
            time: None,
            round: None,
            white: "Beck, Felix".into(),
            white_id: 1,
            white_elo: None,
            black: "Boos, Thomas".into(),
            black_id: 2,
            black_elo: None,
            result: Outcome::WhiteWin,
            time_control: None,
            eco: None,
            ply_count: None,
            moves: moves.into(),
        }
    }

    pub(crate) fn notebook(locked: bool) -> (Arc<NotebookStore>, tempfile::TempDir) {
        let dir = tempfile::tempdir().unwrap();
        let counter = Arc::new(AtomicI64::new(1_700_000_000_000));
        let clock = Arc::new(move || counter.fetch_add(1_000, Ordering::SeqCst));
        let store =
            NotebookStore::for_test(AppDataDir::for_test(dir.path()), locked, MAX_ENTRIES, clock);
        (store, dir)
    }

    /// A review cache holding one reviewed game of source `src` at row 7 under the key of `MOVES`.
    pub(crate) async fn reviewed_cache() -> (Arc<ReviewCache>, tempfile::TempDir) {
        let dir = tempfile::tempdir().unwrap();
        let cache = ReviewCache::for_test_default(AppDataDir::for_test(dir.path()));
        cache
            .put_game_summary(reviewed_summary(CONTENT, 7))
            .await
            .unwrap();
        (cache, dir)
    }

    fn reviewed_summary(content_id: &str, row: u32) -> PutGameSummaryInput {
        let key = NoteGame::from_stored("", MOVES).unwrap().analysis_key();
        PutGameSummaryInput {
            repertoire_key: None,
            source_id: "src".into(),
            content_id: content_id.into(),
            state: GameSummaryState::Reviewed,
            rules_version: RULES,
            date_key: Some("20261029".into()),
            game_time: None,
            time_class: Some(ReviewTimeClass::Classical),
            user_side: Some(ReviewUserSide::White),
            row_number_hint: row,
            failed_attempts: 0,
            document: "{}".into(),
            user_rating: None,
            opponent_rating: None,
            platform: ReviewPlatform::Other,
            sheet: Some(GameSheetWrite::Sheet {
                sheet_version: 1,
                sheet: GameSheetInput {
                    analysis_key: key,
                    players: "Me – Boos".into(),
                    opponent: "Boos".into(),
                    user_result: SheetUserResult::Win,
                    opening: None,
                    eco: None,
                    line: "2026-10-29 | Me vs Boos".into(),
                    text: "SHEET".into(),
                },
            }),
        }
    }

    /// The note of [`reviewed_cache`]'s game as stored when its content identifier was `content_id`.
    pub(crate) fn stored_note_of(content_id: &str) -> SaveGameNoteInput {
        SaveGameNoteInput {
            analysis_key: NoteGame::from_stored("", MOVES).unwrap().analysis_key(),
            white: "Me".into(),
            black: "Boos".into(),
            date: "2026.10.29".into(),
            date_key: Some("20261029".into()),
            result: "1-0".into(),
            event: "Club".into(),
            mainline_plies: 4,
            start_fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1".into(),
            orientation: BoardOrientation::White,
            mainline_san: ["e4", "e5", "Nf3", "Nc6"].map(str::to_owned).to_vec(),
            conclusion: "The old note.".into(),
            principle_marks: Vec::new(),
            takeaways: Vec::new(),
            source_id: Some("src".into()),
            content_id: Some(content_id.into()),
            row_number_hint: Some(7),
            time_class: None,
        }
    }

    pub(crate) const FORMER_CONTENT: &str =
        "0d63a197bc2f0d63a197bc2f0d63a197bc2f0d63a197bc2f0d63a197bc2f0123";

    /// Notes [`FORMER_CONTENT`] as a former identifier of [`reviewed_cache`]'s game, and answers
    /// its short form.
    pub(crate) async fn note_former_id(cache: &Arc<ReviewCache>) -> String {
        let note = stored_note_of(FORMER_CONTENT);
        let noted = cache
            .note_former_ids(vec![FormerGameId {
                content_id: FORMER_CONTENT.into(),
                source_id: "src".into(),
                analysis_key: note.analysis_key,
                players: "Me – Boos".into(),
                date_key: note.date_key,
            }])
            .await
            .unwrap();
        assert_eq!(noted, 1);
        short_game_id(FORMER_CONTENT).to_owned()
    }

    /// Adds a second game like [`reviewed_cache`]'s, with the same moves, players and day.
    pub(crate) async fn add_twin(cache: &Arc<ReviewCache>) {
        cache
            .put_game_summary(reviewed_summary(&"9".repeat(64), 8))
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn a_main_line_reviewed_in_two_time_classes_has_none() {
        let (cache, _dir) = reviewed_cache().await;
        let key = NoteGame::from_stored("", MOVES).unwrap().analysis_key();
        let classes = || cache.time_classes_of(vec![key.clone()]);
        let classical = vec![(key.clone(), ReviewTimeClass::Classical)];
        assert_eq!(classes().await.unwrap(), classical);
        add_twin(&cache).await;
        assert_eq!(classes().await.unwrap(), classical);
        cache
            .put_game_summary(PutGameSummaryInput {
                repertoire_key: None,
                time_class: Some(ReviewTimeClass::Blitz),
                ..reviewed_summary(&"8".repeat(64), 9)
            })
            .await
            .unwrap();
        assert_eq!(classes().await.unwrap(), vec![]);
    }

    struct Setup {
        notebook: Arc<NotebookStore>,
        cache: Arc<ReviewCache>,
        list: LookupList,
        sources: Vec<ReviewSourceInput>,
        fake: Arc<Fake>,
        _dirs: Vec<tempfile::TempDir>,
    }

    async fn setup(game: Option<NormalizedGame>) -> Setup {
        let (notebook, notebook_dir) = notebook(true);
        let (cache, cache_dir) = reviewed_cache().await;
        let list = validate_lookup(Some(PersonalLookupInput::List {
            databases: vec![LookupDatabaseInput {
                handle: handle("db1"),
                title: "My games".into(),
                source_key: Some("database:db1.db3".into()),
                games: None,
                reference: false,
                own_games: true,
            }],
        }))
        .unwrap();
        Setup {
            notebook,
            cache,
            list,
            sources: vec![ReviewSourceInput {
                source_id: "src".into(),
                database: handle("db1"),
            }],
            fake: Arc::new(Fake {
                game,
                ..Fake::default()
            }),
            _dirs: vec![notebook_dir, cache_dir],
        }
    }

    impl Setup {
        fn tools(&self, writes: bool) -> NoteWriteTools<'_> {
            NoteWriteTools::new(
                Arc::clone(&self.notebook),
                MaterialFileStore::for_test(AppDataDir::for_test(self._dirs[0].path())),
                Arc::clone(&self.cache),
                RULES,
                "turn-notes".into(),
                writes,
                &self.list,
                &self.sources,
                Some(self.fake.clone() as Arc<dyn LookupDatabases>),
                None,
                CancellationToken::new(),
            )
        }

        fn alias(&self) -> String {
            match &self.list {
                LookupList::Listed(databases) => databases[0].alias.clone(),
                _ => panic!("listed"),
            }
        }
    }

    async fn call(tools: &NoteWriteTools<'_>, name: &str, arguments: Value) -> Value {
        let result = tools
            .execute(
                &ToolCall {
                    id: "c".into(),
                    name: name.into(),
                    arguments: arguments.to_string(),
                    extra_content: None,
                },
                &mut |_| {},
            )
            .await
            .expect("one of the tools")
            .expect("a tool result");
        parse_result(&result)
    }

    /// The JSON inside a fenced tool result, or the plain JSON of an error result.
    pub(crate) fn parse_result(result: &str) -> Value {
        let body = result
            .find('{')
            .and_then(|start| result.rfind('}').map(|end| &result[start..=end]))
            .unwrap_or(result);
        serde_json::from_str(body).unwrap_or_else(|_| json!({ "raw": result }))
    }

    pub(crate) fn review_id() -> String {
        CONTENT[..12].to_owned()
    }

    #[tokio::test]
    async fn a_note_by_review_id_is_written_on_the_game_its_source_holds() {
        let mut rapid = stored_game(7, MOVES);
        rapid.time_control = Some("900+10".into());
        let s = setup(Some(rapid)).await;
        let result = call(
            &s.tools(true),
            WRITE_GAME_NOTES,
            json!({ "notes": [{
                "game": review_id(),
                "conclusion": "Played too fast.",
                "takeaways": [
                    { "move_number": 2, "side": "black", "text": "Developed." },
                    { "move_number": 40, "side": "white", "text": "Whole game." }
                ]
            }] }),
        )
        .await;
        let item = &result["notes"][0];
        assert_eq!(item["outcome"], "created", "{result}");
        assert_eq!(item["link"], format!("[[game:{}]]", review_id()));
        assert!(item["change_id"].is_string());
        assert_eq!(item["note"]["written_by"], "coach");
        let key = NoteGame::from_stored("", MOVES).unwrap().analysis_key();
        let note = s.notebook.get_game_note(key).await.unwrap().unwrap();
        assert_eq!(note.writer, NotebookEntryWriter::Coach);
        assert_eq!(note.white, "Beck, Felix");
        assert_eq!(note.takeaways[0].move_label.as_deref(), Some("2... Nc6"));
        assert_eq!(
            note.takeaways[1].moves_before, None,
            "a move the game lacks: whole game"
        );
        assert_eq!(note.source_id.as_deref(), Some("src"));
        assert_eq!(note.content_id.as_deref(), Some(CONTENT));
        assert_eq!(note.row_number_hint, Some(7));
        let tally = s
            .notebook
            .mistake_tally(MistakeTallyWindow::All, vec![])
            .await
            .unwrap();
        assert_eq!(tally.time_classes, vec![ReviewTimeClass::Rapid]);
        assert_eq!(s.fake.asked.lock().unwrap().as_slice(), ["read db1 7"]);
    }

    #[tokio::test]
    async fn a_game_that_moved_or_changed_since_its_review_gets_no_note() {
        for game in [
            // The row now holds another game.
            Some(stored_game(7, "1. d4 d5 *")),
            // The row is empty.
            Some(stored_game(8, MOVES)),
        ] {
            let s = setup(game).await;
            let result = call(
                &s.tools(true),
                WRITE_GAME_NOTES,
                json!({ "notes": [{ "game": review_id(), "conclusion": "X." }] }),
            )
            .await;
            assert_eq!(result["notes"][0]["outcome"], "refused", "{result}");
            let key = NoteGame::from_stored("", MOVES).unwrap().analysis_key();
            assert!(s.notebook.get_game_note(key).await.unwrap().is_none());
            assert!(s
                .notebook
                .list_coach_changes(Some("turn-notes".into()))
                .await
                .unwrap()
                .is_empty());
        }
        let mut s = setup(Some(stored_game(7, MOVES))).await;
        s.sources.clear();
        let result = call(
            &s.tools(true),
            WRITE_GAME_NOTES,
            json!({ "notes": [{ "game": review_id(), "conclusion": "X." }] }),
        )
        .await;
        assert!(result["notes"][0]["reason"]
            .as_str()
            .unwrap()
            .contains("source is not available"));
    }

    #[tokio::test]
    async fn a_note_by_a_replaced_identifier_goes_to_its_game_and_answers_the_current_one() {
        let s = setup(Some(stored_game(7, MOVES))).await;
        let former = note_former_id(&s.cache).await;
        let write = json!({ "notes": [{ "game": former, "conclusion": "X." }] });
        let result = call(&s.tools(true), WRITE_GAME_NOTES, write.clone()).await;
        assert_eq!(result["notes"][0]["outcome"], "created", "{result}");
        assert_eq!(
            result["notes"][0]["link"],
            format!("[[game:{}]]", review_id())
        );
        let key = NoteGame::from_stored("", MOVES).unwrap().analysis_key();
        let note = s
            .notebook
            .get_game_note(key.clone())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(note.content_id.as_deref(), Some(CONTENT));

        // With a second game it could mean, nothing is read or written.
        let s = setup(Some(stored_game(7, MOVES))).await;
        note_former_id(&s.cache).await;
        add_twin(&s.cache).await;
        let result = call(&s.tools(true), WRITE_GAME_NOTES, write).await;
        assert_eq!(result["notes"][0]["outcome"], "refused", "{result}");
        assert_eq!(result["notes"][0]["reason"], AMBIGUOUS_GAME_ID_LINE);
        assert!(s.fake.asked.lock().unwrap().is_empty());
        assert!(s.notebook.get_game_note(key).await.unwrap().is_none());
    }

    #[tokio::test]
    async fn a_library_game_needs_the_players_side_and_items_are_answered_one_by_one() {
        let s = setup(Some(stored_game(9, MOVES))).await;
        let alias = s.alias();
        let result = call(
            &s.tools(true),
            WRITE_GAME_NOTES,
            json!({ "notes": [
                { "game": format!("{alias}:9"), "conclusion": "No side." },
                { "game": format!("{alias}:9"), "side": "black", "conclusion": "With side." },
                { "game": "not-an-id", "conclusion": "Unknown." }
            ] }),
        )
        .await;
        let notes = result["notes"].as_array().unwrap();
        assert_eq!(notes[0]["outcome"], "refused");
        assert_eq!(notes[1]["outcome"], "created");
        assert_eq!(notes[2]["outcome"], "refused");
        assert!(
            notes[1].get("link").is_none(),
            "a Library game has no review mark"
        );
        let key = NoteGame::from_stored("", MOVES).unwrap().analysis_key();
        let note = s.notebook.get_game_note(key).await.unwrap().unwrap();
        assert_eq!(note.orientation, BoardOrientation::Black);
    }

    /// f-20261224-64: a full batch of long notes names every game's outcome and change.
    #[tokio::test]
    async fn twenty_long_notes_come_back_with_twenty_outcomes() {
        let s = setup(Some(stored_game(7, MOVES))).await;
        let notes: Vec<Value> = (0..MAX_NOTES_PER_CALL)
            .map(|index| {
                let takeaways: Vec<Value> = (0..4)
                    .map(|part| json!({ "text": format!("{index} {part} {}", "t".repeat(195)) }))
                    .collect();
                json!({ "game": review_id(), "mode": "replace", "takeaways": takeaways,
                        "conclusion": format!("{index} {}", "c".repeat(495)) })
            })
            .collect();
        let result = call(&s.tools(true), WRITE_GAME_NOTES, json!({ "notes": notes })).await;
        let items = result["notes"].as_array().unwrap();
        assert_eq!(items.len(), MAX_NOTES_PER_CALL, "{result}");
        for item in items {
            assert!(
                item["change_id"].is_string() && item["link"].is_string(),
                "{item}"
            );
        }
        assert!(items[0]["note"]["conclusion"].is_string(), "{result}");
        assert_eq!(items[19]["note"], READ_BACK_LEFT_OUT);

        // Three notes are read back whole.
        let three = call(
            &s.tools(true),
            WRITE_GAME_NOTES,
            json!({ "notes": notes[..3] }),
        )
        .await;
        for item in three["notes"].as_array().unwrap() {
            assert_eq!(
                item["note"]["takeaways"].as_array().unwrap().len(),
                4,
                "{item}"
            );
        }
    }

    /// f-20261224-74: the read-back names each takeaway's kind of mistake and shows a long
    /// conclusion's end, where an addition stands; a refused addition says how much room there is.
    #[tokio::test]
    async fn a_write_reads_back_the_kind_and_the_end_of_a_long_conclusion() {
        let s = setup(Some(stored_game(7, MOVES))).await;
        let kinds = s
            .notebook
            .list_mistake_categories(vec!["Time trouble".into()])
            .await
            .unwrap();
        let tools = s.tools(true);
        let long = format!("Start. {}", "ä".repeat(1_900));
        let first = json!({ "notes": [{ "game": review_id(), "conclusion": long,
            "takeaways": [{ "text": "Too slow." }] }] });
        let first = call(&tools, WRITE_GAME_NOTES, first).await;
        assert!(first["notes"][0]["note"]["takeaways"][0]["category"].is_null());
        let more = json!({ "notes": [{ "game": review_id(), "conclusion": "The new end.",
            "takeaways": [{ "text": "Too slow.", "category": kinds[0].name }] }] });
        let more = call(&tools, WRITE_GAME_NOTES, more).await;
        assert_eq!(more["notes"][0]["outcome"], "updated", "{more}");
        let note = &more["notes"][0]["note"];
        assert_eq!(note["takeaways"][0]["category"], kinds[0].name.as_str());
        let conclusion = note["conclusion"].as_str().unwrap();
        assert!(conclusion.starts_with("Start. ") && conclusion.ends_with("The new end."));
        assert!(conclusion.contains("[… 1321 stored characters not shown here …]"));
        let over = json!({ "notes": [{ "game": review_id(), "conclusion": "x".repeat(900) }] });
        let over = call(&tools, WRITE_GAME_NOTES, over).await;
        assert_eq!(over["notes"][0]["outcome"], "refused", "{over}");
        assert!(over["notes"][0]["reason"]
            .as_str()
            .unwrap()
            .contains("has room for 273 more bytes"));
    }

    #[tokio::test]
    async fn a_retried_batch_changes_nothing_and_a_batch_is_one_to_twenty_notes() {
        let s = setup(Some(stored_game(7, MOVES))).await;
        let tools = s.tools(true);
        let note = json!({ "notes": [{ "game": review_id(), "conclusion": "Once." }] });
        assert_eq!(
            call(&tools, WRITE_GAME_NOTES, note.clone()).await["notes"][0]["outcome"],
            "created"
        );
        assert_eq!(
            call(&tools, WRITE_GAME_NOTES, note).await["notes"][0]["outcome"],
            "unchanged"
        );
        assert_eq!(
            s.notebook
                .list_coach_changes(Some("turn-notes".into()))
                .await
                .unwrap()
                .len(),
            1
        );
        let many: Vec<Value> = (0..=MAX_NOTES_PER_CALL)
            .map(|_| json!({ "game": review_id(), "conclusion": "X." }))
            .collect();
        for notes in [many, Vec::new()] {
            let refused = call(&tools, WRITE_GAME_NOTES, json!({ "notes": notes })).await;
            assert!(
                refused["error"].as_str().unwrap().contains("1 to 20"),
                "{refused}"
            );
        }
    }

    #[tokio::test]
    async fn switched_off_the_write_is_refused_and_writes_nothing() {
        let s = setup(Some(stored_game(7, MOVES))).await;
        let result = call(
            &s.tools(false),
            WRITE_GAME_NOTES,
            json!({ "notes": [{ "game": review_id(), "conclusion": "X." }] }),
        )
        .await;
        assert!(result["error"].as_str().unwrap().contains("switched off"));
        assert!(s.fake.asked.lock().unwrap().is_empty());
        assert_eq!(tool_specs(false).len(), 1);
        assert_eq!(tool_specs(false)[0].name, UNDO_CHANGES);
        assert_eq!(tool_specs(true)[0].name, WRITE_GAME_NOTES);
    }

    #[tokio::test]
    async fn a_failing_notebook_stops_the_batch_once() {
        let mut s = setup(Some(stored_game(7, MOVES))).await;
        let (unavailable, dir) = notebook(false);
        s.notebook = unavailable;
        s._dirs.push(dir);
        let alias = s.alias();
        let result = call(
            &s.tools(true),
            WRITE_GAME_NOTES,
            json!({ "notes": [
                { "game": review_id(), "conclusion": "A." },
                { "game": format!("{alias}:7"), "side": "white", "conclusion": "B." },
                { "game": review_id(), "conclusion": "C." }
            ] }),
        )
        .await;
        let notes = result["notes"].as_array().unwrap();
        assert_eq!(notes.len(), 3);
        assert!(
            notes.iter().all(|item| item["outcome"] == "notAttempted"),
            "{result}"
        );
        // The batch stopped at the first failure: the later games were not read.
        assert_eq!(s.fake.asked.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn a_cancelled_turn_ends_the_batch() {
        let s = setup(None).await;
        let hanging = Arc::new(Fake {
            hang: true,
            ..Fake::default()
        });
        let token = CancellationToken::new();
        let tools = NoteWriteTools::new(
            Arc::clone(&s.notebook),
            MaterialFileStore::for_test(AppDataDir::for_test(s._dirs[0].path())),
            Arc::clone(&s.cache),
            RULES,
            "turn-notes".into(),
            true,
            &s.list,
            &s.sources,
            Some(hanging as Arc<dyn LookupDatabases>),
            None,
            token.clone(),
        );
        token.cancel();
        let outcome = tools
            .execute(
                &ToolCall {
                    id: "c".into(),
                    name: WRITE_GAME_NOTES.into(),
                    arguments: json!({ "notes": [{ "game": review_id(), "conclusion": "X." }] })
                        .to_string(),
                    extra_content: None,
                },
                &mut |_| {},
            )
            .await
            .unwrap();
        assert_eq!(outcome, Err(CoachError::Cancelled));
    }

    /// The player's save of the note as it is stored: the note becomes the player's.
    async fn save_as_player(notebook: &Arc<NotebookStore>, key: &str, conclusion: &str) {
        let note = notebook
            .get_game_note(key.to_owned())
            .await
            .unwrap()
            .unwrap();
        notebook
            .save_game_note(
                crate::coach::notebook::SaveGameNoteInput {
                    analysis_key: note.analysis_key,
                    white: note.white,
                    black: note.black,
                    date: note.date,
                    date_key: note.date_key,
                    result: note.result,
                    event: note.event,
                    mainline_plies: note.mainline_plies,
                    start_fen: note.start_fen,
                    orientation: note.orientation,
                    mainline_san: note.mainline_san,
                    conclusion: conclusion.into(),
                    principle_marks: Vec::new(),
                    takeaways: Vec::new(),
                    source_id: note.source_id,
                    content_id: note.content_id,
                    row_number_hint: note.row_number_hint,
                    time_class: None,
                },
                EditBase::Replace,
            )
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn replace_needs_the_players_agreement_on_their_note_and_add_keeps_their_text() {
        let s = setup(Some(stored_game(7, MOVES))).await;
        let tools = s.tools(true);
        let key = NoteGame::from_stored("", MOVES).unwrap().analysis_key();
        let created = call(
            &tools,
            WRITE_GAME_NOTES,
            json!({ "notes": [{ "game": review_id(), "conclusion": "Coach's view." }] }),
        )
        .await;
        assert_eq!(created["notes"][0]["outcome"], "created", "{created}");
        // The Coach's own note can be replaced without asking.
        let replaced = call(
            &tools,
            WRITE_GAME_NOTES,
            json!({ "notes": [{ "game": review_id(), "conclusion": "Better view.", "mode": "replace" }] }),
        )
        .await;
        assert_eq!(replaced["notes"][0]["outcome"], "updated", "{replaced}");
        assert_eq!(replaced["notes"][0]["note"]["conclusion"], "Better view.");

        save_as_player(&s.notebook, &key, "My own words.").await;
        let refused = call(
            &tools,
            WRITE_GAME_NOTES,
            json!({ "notes": [
                { "game": review_id(), "conclusion": "Overwrite.", "mode": "replace" },
                { "game": review_id(), "conclusion": "x", "mode": "rewrite" },
            ] }),
        )
        .await;
        assert_eq!(refused["notes"][0]["outcome"], "refused", "{refused}");
        assert!(refused["notes"][0]["reason"]
            .as_str()
            .unwrap()
            .contains("player_agreed"));
        assert_eq!(refused["notes"][1]["outcome"], "refused");
        assert!(refused["notes"][1]["reason"]
            .as_str()
            .unwrap()
            .contains("'add' or 'replace'"));
        let stored = s
            .notebook
            .get_game_note(key.clone())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(stored.conclusion, "My own words.");

        let added = call(
            &tools,
            WRITE_GAME_NOTES,
            json!({ "notes": [{ "game": review_id(), "conclusion": "An addition." }] }),
        )
        .await;
        assert_eq!(added["notes"][0]["outcome"], "updated", "{added}");
        let stored = s
            .notebook
            .get_game_note(key.clone())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(stored.conclusion, "My own words.\n\nAn addition.");

        let agreed = call(
            &tools,
            WRITE_GAME_NOTES,
            json!({ "notes": [{ "game": review_id(), "conclusion": "Agreed text.",
                "mode": "replace", "player_agreed": true }] }),
        )
        .await;
        assert_eq!(agreed["notes"][0]["outcome"], "updated", "{agreed}");
        let stored = s.notebook.get_game_note(key).await.unwrap().unwrap();
        assert_eq!(stored.conclusion, "Agreed text.");
    }

    #[tokio::test]
    async fn the_board_and_unknown_names_are_refused_one_by_one() {
        let s = setup(Some(stored_game(7, MOVES))).await;
        let result = call(
            &s.tools(true),
            WRITE_GAME_NOTES,
            json!({ "notes": [
                { "game": "board", "conclusion": "x" },
                { "game": "nope:7", "side": "white", "conclusion": "x" },
                { "game": format!("{}:seven", s.alias()), "side": "white", "conclusion": "x" },
                { "game": "not an id", "conclusion": "x" },
            ] }),
        )
        .await;
        let reasons: Vec<&str> = (0..4)
            .map(|index| {
                assert_eq!(result["notes"][index]["outcome"], "refused", "{result}");
                result["notes"][index]["reason"].as_str().unwrap()
            })
            .collect();
        assert!(reasons[0].contains("no game on the board"), "{reasons:?}");
        assert!(reasons[1].contains("alias"), "{reasons:?}");
        assert!(reasons[2].contains("<database alias>:<id>"), "{reasons:?}");
        assert!(
            reasons[3].contains("reviewed game's identifier"),
            "{reasons:?}"
        );
    }

    #[tokio::test]
    async fn an_unknown_review_id_and_an_unreadable_database_say_what_went_wrong() {
        let mut s = setup(Some(stored_game(7, MOVES))).await;
        let unknown = call(
            &s.tools(true),
            WRITE_GAME_NOTES,
            json!({ "notes": [{ "game": "0123456789ab", "conclusion": "x" }] }),
        )
        .await;
        assert_eq!(unknown["notes"][0]["outcome"], "refused", "{unknown}");
        assert!(unknown["notes"][0]["reason"]
            .as_str()
            .unwrap()
            .contains("No reviewed game"));

        // A database that cannot be read is named as such, never as a game that moved.
        s.fake = Arc::new(Fake {
            fail: Some(|| crate::error::Error::NotIndexed),
            ..Fake::default()
        });
        let alias = s.alias();
        let unreadable = call(
            &s.tools(true),
            WRITE_GAME_NOTES,
            json!({ "notes": [
                { "game": review_id(), "conclusion": "x" },
                { "game": format!("{alias}:7"), "side": "white", "conclusion": "x" },
            ] }),
        )
        .await;
        for index in 0..2 {
            assert_eq!(
                unreadable["notes"][index]["outcome"], "refused",
                "{unreadable}"
            );
            assert_eq!(
                unreadable["notes"][index]["reason"], "The game's database could not be read.",
                "{unreadable}"
            );
        }
    }

    #[tokio::test]
    async fn a_board_note_needs_the_key_of_the_boards_game() {
        let s = setup(None).await;
        let uci = vec!["e2e4".to_owned(), "e7e5".to_owned()];
        let line = GameLine::new(
            "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
            &uci,
        )
        .unwrap();
        let header = BoardNoteGameInput {
            white: "Me".into(),
            black: "Them".into(),
            date: None,
            result: "*".into(),
            event: String::new(),
            orientation: BoardOrientation::White,
            time_class: Some(ReviewTimeClass::Blitz),
        };
        let key = NoteGame::from_line(line.start_fen(), line.uci())
            .unwrap()
            .analysis_key();
        fn tools_with<'a>(
            s: &'a Setup,
            header: &'a BoardNoteGameInput,
            line: &'a GameLine,
            analysis_key: &'a str,
        ) -> NoteWriteTools<'a> {
            NoteWriteTools::new(
                Arc::clone(&s.notebook),
                MaterialFileStore::for_test(AppDataDir::for_test(s._dirs[0].path())),
                Arc::clone(&s.cache),
                RULES,
                "turn-board".into(),
                true,
                &s.list,
                &s.sources,
                None,
                Some(BoardNote {
                    header,
                    line,
                    analysis_key: Some(analysis_key),
                }),
                CancellationToken::new(),
            )
        }
        let other = "f".repeat(64);
        let mismatch = call(
            &tools_with(&s, &header, &line, &other),
            WRITE_GAME_NOTES,
            json!({ "notes": [{ "game": "board", "conclusion": "x" }] }),
        )
        .await;
        assert_eq!(mismatch["notes"][0]["outcome"], "refused", "{mismatch}");
        assert!(s.notebook.get_game_note(other).await.unwrap().is_none());
        let written = call(
            &tools_with(&s, &header, &line, &key),
            WRITE_GAME_NOTES,
            json!({ "notes": [{ "game": "board", "conclusion": "Kept the centre.",
                "takeaways": [{ "move_number": 1, "side": "black", "text": "e5 is fine." }] }] }),
        )
        .await;
        assert_eq!(written["notes"][0]["outcome"], "created", "{written}");
        let stored = s.notebook.get_game_note(key).await.unwrap().unwrap();
        assert_eq!(stored.white, "Me");
        assert_eq!(stored.takeaways[0].move_san.as_deref(), Some("e5"));
        let tally = s
            .notebook
            .mistake_tally(MistakeTallyWindow::All, vec![])
            .await
            .unwrap();
        assert_eq!(tally.time_classes, vec![ReviewTimeClass::Blitz]);
    }

    #[tokio::test]
    async fn undo_by_named_changes_undoes_a_live_change() {
        let s = setup(Some(stored_game(7, MOVES))).await;
        let written = call(
            &s.tools(true),
            WRITE_GAME_NOTES,
            json!({ "notes": [{ "game": review_id(), "conclusion": "X." }] }),
        )
        .await;
        let change_id = written["notes"][0]["change_id"]
            .as_str()
            .unwrap()
            .to_owned();
        let undone = call(
            &s.tools(true),
            UNDO_CHANGES,
            json!({ "change_ids": [format!(" {change_id} ")] }),
        )
        .await;
        assert_eq!(undone["undone"], 1, "{undone}");
        assert_eq!(undone["changes"][0]["change_id"], change_id.as_str());
        let key = NoteGame::from_stored("", MOVES).unwrap().analysis_key();
        assert!(s.notebook.get_game_note(key).await.unwrap().is_none());
    }

    /// The answer to an undo that skipped: the reason, and the earlier answer's ids outside the
    /// part a cut could reach.
    #[tokio::test]
    async fn an_undo_that_skips_says_why_and_names_the_earlier_answer() {
        let s = setup(Some(stored_game(7, MOVES))).await;
        for (turn, title) in [("turn-a", "Older"), ("turn-b", "Newer")] {
            s.notebook
                .coach_write_entry(CoachWriteEntryInput {
                    turn_id: turn.into(),
                    kind: NotebookEntryKind::Note,
                    title: title.into(),
                    body: "Body".into(),
                    ..CoachWriteEntryInput::default()
                })
                .await
                .unwrap();
        }
        let change = |turn: &'static str| {
            let notebook = Arc::clone(&s.notebook);
            async move {
                let changes = notebook.list_coach_changes(Some(turn.into())).await;
                changes.unwrap().remove(0)
            }
        };
        let (older, newer) = (change("turn-a").await, change("turn-b").await);
        s.notebook
            .set_entry_archived(newer.entry_id.clone(), true)
            .await
            .unwrap();
        let answer = s
            .tools(true)
            .execute(
                &ToolCall {
                    id: "c".into(),
                    name: UNDO_CHANGES.into(),
                    arguments: json!({ "last_answer": true }).to_string(),
                    extra_content: None,
                },
                &mut |_| {},
            )
            .await
            .unwrap()
            .unwrap();
        let body = parse_result(&answer);
        assert_eq!((&body["undone"], &body["skipped"]), (&json!(0), &json!(1)));
        assert_eq!(body["changes"][0]["change_id"], json!(newer.id));
        assert_eq!(body["changes"][0]["outcome"], "skipped");
        assert_eq!(body["changes"][0]["reason"], "The player changed it since.");
        assert!(
            answer.contains("Not touched: your earlier answer of ")
                && answer.contains(&format!("{} (Older)", older.id)),
            "{answer}"
        );
        let unknown = call(
            &s.tools(true),
            UNDO_CHANGES,
            json!({ "change_ids": ["missing-change"] }),
        )
        .await;
        assert!(unknown["changes"][0]["reason"]
            .as_str()
            .unwrap()
            .starts_with("No change has this id"));
    }

    /// What each result tells the model beside its text, and that only one reason names the player.
    #[test]
    fn an_undo_line_carries_the_later_change_and_blames_the_player_only_when_known() {
        let line = |result| {
            undo_line(&CoachUndoItem {
                change_id: "c1".into(),
                entry_title: Some("Title".into()),
                result,
            })
        };
        let later = line(CoachUndoResult::Skipped(CoachUndoReason::LaterCoachChange(
            "c2".into(),
        )));
        assert_eq!(later["later_change_id"], "c2");
        // Also true of an added chapter, which was not changed again itself.
        assert!(later["reason"]
            .as_str()
            .unwrap()
            .starts_with("A later change of yours came after it"));
        for reason in [
            CoachUndoReason::LaterCoachChange("c2".into()),
            CoachUndoReason::ChangedSince,
            CoachUndoReason::ItemGone,
            CoachUndoReason::InUse,
            CoachUndoReason::FocusFull,
            CoachUndoReason::NameTaken,
            CoachUndoReason::KindsFull,
            CoachUndoReason::Ambiguous,
            CoachUndoReason::NoLongerKept,
            CoachUndoReason::UnknownChange,
        ] {
            let line = line(CoachUndoResult::Skipped(reason));
            assert_eq!(line["outcome"], "skipped");
            let text = line["reason"].as_str().unwrap();
            assert!(!text.is_empty() && !text.contains("player"), "{text}");
        }
        for failure in [
            CoachUndoFailure::SourceUnavailable,
            CoachUndoFailure::RestoreFailed,
            CoachUndoFailure::NotReached,
        ] {
            let line = line(CoachUndoResult::Failed(failure));
            assert_eq!(line["outcome"], "failed");
            assert!(!line["reason"].as_str().unwrap().contains("player"));
        }
        let stopped = CoachUndoOutcome {
            stopped: Some(NotebookError::Storage),
            ..CoachUndoOutcome::default()
        };
        assert!(parse_result(&undo_result(&stopped))["stopped"].is_string());
    }

    /// The largest undo leaves an answer the next question keeps whole: the reasons first, the
    /// earlier answer's ids at the end.
    #[tokio::test]
    async fn a_large_undo_lists_what_was_not_undone_first_and_fits_the_record() {
        let s = setup(None).await;
        let title = "🙂".repeat(200);
        for index in 0..20 {
            s.notebook
                .coach_write_entry(CoachWriteEntryInput {
                    turn_id: "turn-a".into(),
                    kind: NotebookEntryKind::Note,
                    title: format!("{index}{}", &title[..title.len() - 8]),
                    body: "Body".into(),
                    ..CoachWriteEntryInput::default()
                })
                .await
                .unwrap();
        }
        let mut changes = s
            .notebook
            .list_coach_changes(Some("turn-a".into()))
            .await
            .unwrap();
        let mut unnamed = changes[0].clone();
        unnamed.id = "one-too-many".into();
        changes.push(unnamed);
        let named = changes[19].id.clone();
        let mut outcome = CoachUndoOutcome {
            earlier: Some(EarlierCoachAnswer {
                changed_at: 0,
                changes,
            }),
            ..CoachUndoOutcome::default()
        };
        for index in 0..200 {
            outcome.items.push(CoachUndoItem {
                change_id: format!("{index:036}"),
                entry_title: Some(title.clone()),
                result: if index < 150 {
                    CoachUndoResult::Undone
                } else {
                    CoachUndoResult::Skipped(CoachUndoReason::LaterCoachChange("l".repeat(36)))
                },
            });
        }
        let answer = undo_result(&outcome);
        let body = parse_result(&answer);
        let changes = body["changes"].as_array().unwrap();
        assert_eq!(
            (&body["undone"], &body["skipped"]),
            (&json!(150), &json!(50))
        );
        assert!(changes.iter().all(|line| line["outcome"] == "skipped"));
        assert_eq!(body["changes_not_listed"], 200 - changes.len());
        assert!(answer.contains(&named) && !answer.contains("one-too-many"));
        assert!(answer.contains("; and 1 more, "), "{answer}");
        assert!(answer.len() <= MAX_KEPT_RESULT_BYTES, "{}", answer.len());
    }

    #[tokio::test]
    async fn undo_takes_the_last_answer_or_the_named_changes_and_one_of_the_two() {
        let s = setup(Some(stored_game(7, MOVES))).await;
        let written = call(
            &s.tools(true),
            WRITE_GAME_NOTES,
            json!({ "notes": [{ "game": review_id(), "conclusion": "X." }] }),
        )
        .await;
        let change_id = written["notes"][0]["change_id"]
            .as_str()
            .unwrap()
            .to_owned();
        // A later turn undoes the last answer.
        let later = NoteWriteTools::new(
            Arc::clone(&s.notebook),
            MaterialFileStore::for_test(AppDataDir::for_test(s._dirs[0].path())),
            Arc::clone(&s.cache),
            RULES,
            "turn-later".into(),
            true,
            &s.list,
            &s.sources,
            None,
            None,
            CancellationToken::new(),
        );
        let undone = call(&later, UNDO_CHANGES, json!({ "last_answer": true })).await;
        assert_eq!(undone["undone"], 1, "{undone}");
        let key = NoteGame::from_stored("", MOVES).unwrap().analysis_key();
        assert!(s.notebook.get_game_note(key).await.unwrap().is_none());
        let nothing = call(&later, UNDO_CHANGES, json!({ "last_answer": true })).await;
        assert_eq!(nothing["result"], "Nothing to undo.");
        let by_id = call(&later, UNDO_CHANGES, json!({ "change_ids": [change_id] })).await;
        assert_eq!(
            by_id["result"], "Nothing to undo.",
            "already undone: {by_id}"
        );
        for invalid in [
            json!({}),
            json!({ "last_answer": true, "change_ids": ["a"] }),
            json!({ "change_ids": [] }),
            json!({ "change_ids": vec!["a"; MAX_COACH_UNDO_IDS + 1] }),
        ] {
            let refused = call(&later, UNDO_CHANGES, invalid).await;
            assert!(refused["error"].as_str().unwrap().contains("exactly one"));
        }
    }
}
