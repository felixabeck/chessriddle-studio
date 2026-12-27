//! Notebook tools for the personal Coach turn (C4).
//!
//! Read tools: `search_notebook`, `read_notebook`, `training_log`, `reviews`, `materials`.
//! Write tools: `write_note`, `change_note`, `archive_note`.
//! Proposal tools: `propose_plan` and `propose_tasks` (store nothing; attach a validated proposal
//! to the answer).
//! Each validates its arguments, returns an error result to the model on invalid arguments,
//! refusals or store failures, ends the turn as [`CoachError::Cancelled`] on store cancellation,
//! fences user-authored text as data, and bounds every tool result to 24 KiB.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use async_trait::async_trait;
use serde::Deserialize;
use serde_json::{json, Value};
use shakmaty::Color;
use tokio_util::sync::CancellationToken;

use super::{
    answer_games::{read_stored_line, StoredLineRead},
    backend::{ToolCall, ToolSpec, MAX_TOOL_ARGUMENT_BYTES},
    conversation::Exchange,
    error::CoachError,
    game_note_tools::{
        resolve_stored_game_name, ReadLookupGame, ReviewSourceInput, StoredGameName,
    },
    lines::{move_tokens, GameLine, GameMoveError, GameMoveName},
    lookup_record::MAX_KEPT_RESULT_BYTES,
    material_file::{MaterialFileStore, MaterialStoreError},
    material_parts::{parts_from_text, MaterialFileKind},
    model_loop::{ToolExecutor, WithoutWords},
    notebook::{
        all_materials_with_files,
        calendar::{
            format_occurrence_lines, format_task_line, CalendarRangeQuery, MAX_PROPOSED_TASKS,
            MAX_TASK_TITLE_CHARS,
        },
        parse_calendar_date,
        profile::{
            background_version, validate_profile_text, BackgroundSave, BackgroundWrite,
            ProfileField, ProfileTextProblem, MAX_BACKGROUND_CHARS, MAX_PROFILE_FIELD_CHARS,
        },
        replay_lesson_line, truncate_chars, validate_lesson_position_fen, CoachChangeEntryInput,
        CoachCreateMaterialInput, CoachEntryOutcome, CoachEntryRefusal, CoachLessonFields,
        CoachLessonOrigin, CoachWriteEntryInput, CoachWrittenEntry, GameNote, NotebookEntry,
        NotebookEntryKind, NotebookEntryWriter, NotebookError, NotebookStore, PersonalReadItem,
        PersonalSearchHit, PersonalSearchKind, PersonalSearchPage, TrainingMaterial,
        TrainingMaterialStatus, TrainingMinutesSummaryQuery, TrainingPlanState,
        TrainingReviewPeriodKind, TrainingSessionNoteListQuery, TrainingSessionNoteListResult,
        MAX_BODY_BYTES, MAX_COACH_CHANGES_PER_TURN, MAX_COACH_LESSONS_PER_TURN, MAX_COACH_READ_IDS,
        MAX_GROUP_CHARS, MAX_ID_CHARS, MAX_LINE_MOVES, MAX_LINE_MOVE_CHARS, MAX_PAGE_LIMIT,
        MAX_PLAN_GOAL_BYTES, MAX_PLAN_NOTE_BYTES, MAX_REVIEW_QUESTIONS_PER_PERIOD,
        MAX_REVIEW_QUESTION_CHARS, MAX_SEARCH_CHARS, MAX_SOURCE_CHARS, MAX_TITLE_CHARS,
        MAX_TRAINING_AREAS, MAX_TRAINING_AREA_NAME_CHARS, MAX_TRAINING_MATERIALS,
        MAX_WEEKLY_TARGET_MINUTES, MAX_WHEN_TO_USE_CHARS,
    },
    personal::{
        PersonalActivity, PersonalPlanProposal, PersonalTasksProposal, ProposedTask,
        ProposedTrainingArea,
    },
    personal_briefing::{
        coach_note_bytes, defused_len, format_material_lines, format_session_note_line,
        format_training_plan, format_training_review, pack_counted_items, truncate_for_fence,
        yours, ReviewFormat, ATTACHED_FILES_UNREADABLE_LINE, PLAN_TAG, STORE_UNREADABLE_LINE,
    },
    personal_databases::{
        lookup_game_link, lookup_game_origin_triple, LookupDatabases, LookupList, LOOKUP_DEADLINE,
    },
    personal_game_links::{record_resolved_game, ResolvedTurnGames},
    personal_game_moves::marked_move,
    prompt,
    review_cache::ReviewCache,
    tool_result::{invalid_arguments, tool_arguments},
};

pub(crate) const SEARCH_NOTEBOOK: &str = "search_notebook";
pub(crate) const READ_NOTEBOOK: &str = "read_notebook";
pub(crate) const TRAINING_LOG: &str = "training_log";
pub(crate) const REVIEWS: &str = "reviews";
pub(crate) const MATERIALS: &str = "materials";
pub(crate) const WRITE_NOTE: &str = "write_note";
pub(crate) const CHANGE_NOTE: &str = "change_note";
pub(crate) const ARCHIVE_NOTE: &str = "archive_note";
pub(crate) const PROPOSE_PLAN: &str = "propose_plan";
pub(crate) const UPDATE_PROFILE: &str = "update_profile";
pub(crate) const SAVE_BACKGROUND: &str = "save_background";
pub(crate) const PROPOSE_TASKS: &str = "propose_tasks";
pub(crate) const READ_BACKGROUND: &str = "read_background";
pub(crate) const READ_TRAINING_PLAN: &str = "read_training_plan";
pub(crate) const CREATE_MATERIAL: &str = "create_material";
const MATERIALS_RESULT_TAG: &str = "materials_result";
/// Most bytes of background text one `read_background` call returns (step 21, B).
pub(crate) const MAX_BACKGROUND_READ_BYTES: usize = 20 * 1024;
/// Most characters of an anchor that names a passage by its first or last words (step 21, C).
pub(crate) const MAX_ANCHOR_CHARS: usize = 200;
/// Most days after today a proposed task may fall on (nine weeks).
pub(crate) const MAX_PROPOSED_TASK_DAYS_AHEAD: u64 = 62;
/// Most minutes of one proposed task.
pub(crate) const MAX_PROPOSED_TASK_MINUTES: u32 = 240;
/// Most characters of a task proposal's reason.
pub(crate) const MAX_PROPOSAL_REASON_CHARS: usize = 300;

/// The bytes all active Coach notes may take together as the briefing writes them
/// ([`coach_note_bytes`]; step 18, B): the briefing's bound for the notes part, so every note the
/// Coach keeps is in every briefing.
pub(crate) const MAX_COACH_NOTES_BUDGET_BYTES: usize =
    super::personal_briefing::MAX_COACH_NOTES_BYTES;
/// How many notes a budget refusal names in each of its two lists.
const BUDGET_REFUSAL_NOTES: usize = 5;

/// Maximum UTF-8 byte length of any single tool result returned to the model (24 KiB, C4).
pub(crate) const MAX_TOOL_RESULT_BYTES: usize = 24 * 1024;
/// Maximum UTF-8 byte length of one item returned by `read_notebook`: a 16 KiB body plus
/// headers and a 200-character when-to-use line stay uncut.
pub(crate) const MAX_READ_ITEM_BYTES: usize = MAX_BODY_BYTES + 2 * 1024;
/// Maximum hits returned by `search_notebook` (C4).
pub(crate) const MAX_SEARCH_HITS: u32 = 20;
/// Maximum span in days between `start_date` and `end_date` for `training_log` (C4).
pub(crate) const MAX_TRAINING_LOG_DAYS: i64 =
    crate::coach::notebook::calendar::MAX_CALENDAR_RANGE_DAYS;
/// Maximum session notes returned by `training_log` (C4).
pub(crate) const MAX_TRAINING_LOG_SESSIONS: u32 = 100;
/// Maximum characters of a session's text and a task's comment in a `training_log` result that
/// cannot hold all of them whole (C4).
pub(crate) const MAX_SESSION_NOTE_CHARS: usize = 300;
/// Says in the `training_log` result of one day that texts are cut: no shorter period exists.
const CUT_DAY_TEXTS_LINE: &str =
    "The texts that end in \"…\" go on, and this day holds more than one result can show: add to \
     them, never replace them.";
/// Says in a `training_log` result that texts are cut to [`MAX_SESSION_NOTE_CHARS`].
const CUT_LOG_TEXTS_LINE: &str =
    "The texts that end in \"…\" go on: ask for a shorter period, down to their day, to read them \
     whole.";
/// Maximum reviews returned by `reviews` (C4).
pub(crate) const MAX_REVIEWS_PER_CALL: u32 = 4;
/// Maximum materials returned by one `materials` call (step 3c).
pub(crate) const MAX_MATERIALS_PER_CALL: usize = 100;

const RESULT_CUT_LINE: &str = "\n(Result was cut to fit the size limit.)";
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

pub(crate) fn tool_specs() -> Vec<ToolSpec> {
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
        ToolSpec {
            name: TRAINING_LOG,
            description:
                "Read logged training minutes per area (session notes and ticked tasks), up to 100 \
                          session notes, the planned tasks with their tick and comment, and the \
                          player's dates (tournaments, club evenings, other dates) between two \
                          calendar dates (YYYY-MM-DD, at most 92 days apart). Texts and comments \
                          are whole unless the result says that some are cut.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "start_date": {
                        "type": "string",
                        "description": "Inclusive start date in YYYY-MM-DD format."
                    },
                    "end_date": {
                        "type": "string",
                        "description": "Inclusive end date in YYYY-MM-DD format."
                    }
                },
                "required": ["start_date", "end_date"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: PROPOSE_TASKS,
            description:
                "Propose training tasks for coming days. Stores nothing: the tasks appear \
                          as a card under your answer, and the player adds the ones they want to \
                          their calendar. Read the player's dates first and respect them.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "reason": {
                        "type": "string",
                        "description": "One sentence on why these tasks, in the language of the conversation."
                    },
                    "tasks": {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": MAX_PROPOSED_TASKS,
                        "items": {
                            "type": "object",
                            "properties": {
                                "date": {
                                    "type": "string",
                                    "description": "Day of the task, YYYY-MM-DD, from today to 62 days ahead."
                                },
                                "title": {
                                    "type": "string",
                                    "description": "What to do, short, in the language of the conversation."
                                },
                                "minutes": {
                                    "type": "integer",
                                    "minimum": 1,
                                    "maximum": MAX_PROPOSED_TASK_MINUTES,
                                    "description": "Planned minutes; leave out when it has no length."
                                },
                                "area": {
                                    "type": "string",
                                    "description": "Name of one of the plan's training areas; leave out when none fits."
                                },
                                "material_id": {
                                    "type": "string",
                                    "description": "Identifier of one of the player's training materials, from the briefing or the materials tool."
                                },
                                "activity": {
                                    "type": "string",
                                    "enum": ["practice", "chessriddle", "offline_puzzles", "endgames", "coordinates"],
                                    "description": "The trainer whose sessions Studio logs by itself and counts toward the task; leave out for other training."
                                }
                            },
                            "required": ["date", "title"],
                            "additionalProperties": false
                        }
                    }
                },
                "required": ["reason", "tasks"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: REVIEWS,
            description: "Read up to 4 newest weekly or monthly training reviews with questions, \
                          answers, ratings and facts.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "period": {
                        "type": "string",
                        "enum": ["week", "month"],
                        "description": "Whether to read weekly or monthly reviews."
                    },
                    "limit": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": MAX_REVIEWS_PER_CALL,
                        "description": "How many newest reviews to return (1 to 4, default 4)."
                    }
                },
                "required": ["period"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: MATERIALS,
            description: "Read the player's training materials, up to 100 per call: identifier, \
                          title, kind, training area, source and series, status (active, library, \
                          completed or no status), the time logged with each (minutes, sessions, \
                          newest session date), `file: <n> parts` when a file is attached, and the \
                          whole note. Active materials come first, completed ones last; changing \
                          anything but the status does not move a material. The last line \
                          says which were shown and from which offset to go on.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "status": {
                        "type": "string",
                        "enum": ["active", "library", "completed", "none"],
                        "description": "Only materials with this status; none: without a status."
                    },
                    "source": {
                        "type": "string",
                        "description": "Only materials of this source; '' for those without one."
                    },
                    "series": {
                        "type": "string",
                        "description": "Only materials of this series; '' for those without one."
                    },
                    "offset": {
                        "type": "integer",
                        "minimum": 0,
                        "maximum": MAX_TRAINING_MATERIALS - 1,
                        "description": "Number of materials to skip, for paging (default 0)."
                    }
                },
                "additionalProperties": false
            }),
        },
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
        ToolSpec {
            name: UPDATE_PROFILE,
            description: "Set one field of the player's profile, in the player's own words: what \
                          they say about their playing style, their mental game and nerves, their \
                          time management, their strengths or their weaknesses. Field other is for \
                          the few short facts every answer needs and no other field or note \
                          holds; their history belongs in the background. Replaces the field's \
                          text; an empty text clears it. Use it when the player tells you \
                          something new about themselves; what you measured in their games \
                          belongs in a note of yours.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "field": {
                        "type": "string",
                        "enum": ["style", "mentalGame", "timeManagement", "strengths", "weaknesses", "other"],
                        "description": "The profile field to set."
                    },
                    "text": {
                        "type": "string",
                        "description": format!("The field's new text in the player's words (up to {MAX_PROFILE_FIELD_CHARS} characters; empty clears it).")
                    }
                },
                "required": ["field", "text"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: SAVE_BACKGROUND,
            description: "Write the player's chess background: the curated account of their \
                          chess, in the first person. mode replace: the text becomes the whole \
                          background; over a saved one it needs version and player_agreed. mode \
                          edit: body takes the place of one passage of the saved background, \
                          which is how new information goes into the section it belongs to. \
                          mode append: the text becomes a new last section. For replace and \
                          append, text says where the text comes from: passage copies a draft \
                          from your own answer exactly as the player approved it; composed takes \
                          body; whole_message copies a message word for word, only when the \
                          player asked for that. undo_changes takes a write back.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "mode": {
                        "type": "string",
                        "enum": ["replace", "append", "edit"],
                        "description": "replace the whole background, append a section, or edit one passage."
                    },
                    "text": {
                        "type": "string",
                        "enum": ["passage", "composed", "whole_message"],
                        "description": "Needed with replace and append. passage: from begins_with to ends_with in a message of the running conversation, such as the draft in your last answer. composed: body, for text that is in no message. whole_message: a whole message, this turn's player message unless message names an earlier one."
                    },
                    "from": {
                        "type": "string",
                        "enum": ["player", "coach"],
                        "description": "Optional with passage and whole_message: search only that speaker's messages, newest first. Use coach for your own draft."
                    },
                    "message": {
                        "type": "integer",
                        "minimum": 0,
                        "description": "With whole_message: 0-based count back from the newest matching message."
                    },
                    "begins_with": {
                        "type": "string",
                        "description": "The first words of the passage, copied exactly and found once (1 to 200 characters): in the message with text passage, in the saved background with mode edit."
                    },
                    "ends_with": {
                        "type": "string",
                        "description": "The last words of the passage, copied exactly and found once (1 to 200 characters)."
                    },
                    "body": {
                        "type": "string",
                        "description": format!("With text composed or mode edit: the text you wrote, plain text in paragraphs without Markdown marks. The whole background holds at most {MAX_BACKGROUND_CHARS} characters.")
                    },
                    "version": {
                        "type": "integer",
                        "description": "With replace over a saved background: the version read_background gave when you read the text your draft is based on. Leave it out when none is saved."
                    },
                    "player_agreed": {
                        "type": "boolean",
                        "description": "true only after the player approved exactly this text or change in this conversation. Needed to replace a saved background, and for an edit that changes or removes saved text; an edit whose body still holds the passage word for word only adds and does not need it."
                    }
                },
                "required": ["mode"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: READ_BACKGROUND,
            description: "Read the player's chess background, the long account of their chess \
                          you keep with them, from a character offset. Returns up to 20 KiB of \
                          text, its version (which save_background takes to replace it), the \
                          total number of characters, and next_offset when more remains.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "offset": {
                        "type": "integer",
                        "minimum": 0,
                        "maximum": MAX_BACKGROUND_CHARS,
                        "description": "Character offset to read from (default 0)."
                    }
                },
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: READ_TRAINING_PLAN,
            description: "Read the player's whole training plan: first weekday, areas with \
                          weekly targets, review questions, goal and note. The briefing carries \
                          the plan too and says when it is cut there; read the whole plan before \
                          you rewrite a text that is cut.",
            parameters: json!({
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: CREATE_MATERIAL,
            description: "Create a training material in the player's Training section, optionally \
                          with text copied from a message of the running conversation as its \
                          content (stored as the material's file, which you can read later). You \
                          do not retype the player's words: name the first and the last words of \
                          the passage, or take a whole message. A takeaway you composed that \
                          exists verbatim in none of the messages is saved with text composed.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "title": {
                        "type": "string",
                        "description": "Title of the material (1 to 200 characters)."
                    },
                    "kind": {
                        "type": "string",
                        "description": "Optional kind, such as book, course or notes (up to 64 characters)."
                    },
                    "area": {
                        "type": "string",
                        "description": "Optional name of one of the training plan's areas."
                    },
                    "note": {
                        "type": "string",
                        "description": "Optional short note about the material."
                    },
                    "source": {
                        "type": "string",
                        "description": "Optional source, such as a course platform, publisher or author (up to 100 characters); use the spelling the player's other materials have."
                    },
                    "series": {
                        "type": "string",
                        "description": "Optional series within the source (up to 100 characters)."
                    },
                    "status": {
                        "type": "string",
                        "enum": ["active", "library", "completed"],
                        "description": "active: the player works through it now; library (default): the player has it; completed."
                    },
                    "text": {
                        "type": "string",
                        "enum": ["whole_message", "passage", "composed"],
                        "description": "Leave it out for a material without content. whole_message: a whole message of the running conversation (this turn's player question unless message names an earlier one). passage: the content runs from begins_with to ends_with in a message. composed: body is text you wrote (at most 16 KiB); use it only when that takeaway exists verbatim in none of the messages. The player's own words are copied, never retyped."
                    },
                    "from": {
                        "type": "string",
                        "enum": ["player", "coach"],
                        "description": "Optional: search only that speaker's messages, newest first."
                    },
                    "message": {
                        "type": "integer",
                        "minimum": 0,
                        "description": "With whole_message: 0-based count back from the newest matching message. Leave it out to take this turn's player question."
                    },
                    "begins_with": {
                        "type": "string",
                        "description": "With text passage: the first words of the passage, copied exactly from the message and found there once (1 to 200 characters)."
                    },
                    "ends_with": {
                        "type": "string",
                        "description": "With text passage: the last words of the passage, copied exactly from the message and found there once (1 to 200 characters)."
                    },
                    "body": {
                        "type": "string",
                        "description": "With text composed: the takeaway you wrote (1 to 16 KiB, no NUL)."
                    }
                },
                "required": ["title"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: PROPOSE_PLAN,
            // Step 10, U6: the proposal is a card under the answer, not something already in
            // the plan editor or saved.
            description: "Propose a training plan. The proposal appears as a card under your \
                          answer; the player opens it to review, change and save it. Stores \
                          nothing. A later valid call in the same turn replaces the earlier \
                          proposal.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "goal": {
                        "type": "string",
                        "description": "Optional training goal (up to 2 KiB)."
                    },
                    "note": {
                        "type": "string",
                        "description": "Optional plan note (up to 4 KiB)."
                    },
                    "areas": {
                        "type": "array",
                        "maxItems": MAX_TRAINING_AREAS,
                        "items": {
                            "type": "object",
                            "properties": {
                                "name": {
                                    "type": "string",
                                    "description": "Unique training area name (1 to 64 characters)."
                                },
                                "weekly_target_minutes": {
                                    "type": "integer",
                                    "minimum": 0,
                                    "maximum": MAX_WEEKLY_TARGET_MINUTES,
                                    "description": "Optional weekly target in minutes (0 to 10080)."
                                }
                            },
                            "required": ["name"],
                            "additionalProperties": false
                        },
                        "description": "Up to 12 training areas with optional weekly minute targets."
                    },
                    "weekly_questions": {
                        "type": "array",
                        "maxItems": MAX_REVIEW_QUESTIONS_PER_PERIOD,
                        "items": { "type": "string" },
                        "description": "Up to 8 weekly review questions (1 to 200 characters each)."
                    },
                    "monthly_questions": {
                        "type": "array",
                        "maxItems": MAX_REVIEW_QUESTIONS_PER_PERIOD,
                        "items": { "type": "string" },
                        "description": "Up to 8 monthly review questions (1 to 200 characters each)."
                    }
                },
                "additionalProperties": false
            }),
        },
    ]
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReadTrainingPlanArgs {}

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
struct MaterialsArgs {
    /// A status, or `none` for the materials without one.
    #[serde(default)]
    status: Option<String>,
    #[serde(default)]
    source: Option<String>,
    #[serde(default)]
    series: Option<String>,
    #[serde(default)]
    offset: u32,
}

/// A status the model sets or clears: `''` clears it, any other text must name one.
pub(crate) fn parse_status(raw: &str) -> Result<Option<TrainingMaterialStatus>, String> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Ok(None);
    }
    TrainingMaterialStatus::parse(raw).map(Some).ok_or_else(|| {
        error_result("status is 'active', 'library' or 'completed'; '' leaves it without one.")
    })
}

/// Whether a material's source or series is the one asked for, without regard to case; `''` asks
/// for materials without one.
fn is_group_name(actual: Option<&str>, asked: Option<&str>) -> bool {
    asked.is_none_or(|asked| {
        actual.unwrap_or_default().to_lowercase() == asked.trim().to_lowercase()
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TrainingLogArgs {
    start_date: String,
    end_date: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReviewsArgs {
    period: String,
    #[serde(default)]
    limit: Option<u32>,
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
struct ProposeTaskArgs {
    date: String,
    title: String,
    #[serde(default)]
    minutes: Option<u32>,
    #[serde(default)]
    area: Option<String>,
    #[serde(default)]
    material_id: Option<String>,
    #[serde(default)]
    activity: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ProposeTasksArgs {
    reason: String,
    tasks: Vec<ProposeTaskArgs>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UpdateProfileArgs {
    field: String,
    text: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SaveBackgroundArgs {
    mode: BackgroundMode,
    #[serde(default)]
    text: Option<TextSource>,
    #[serde(default)]
    from: Option<CopySpeaker>,
    #[serde(default)]
    message: Option<u32>,
    #[serde(default)]
    begins_with: Option<String>,
    #[serde(default)]
    ends_with: Option<String>,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    version: Option<i64>,
    #[serde(default)]
    player_agreed: bool,
}

/// What `save_background` does with its text.
#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
enum BackgroundMode {
    Replace,
    Append,
    Edit,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ArchiveNoteArgs {
    id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReadBackgroundArgs {
    #[serde(default)]
    offset: usize,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CreateMaterialArgs {
    title: String,
    #[serde(default)]
    kind: Option<String>,
    #[serde(default)]
    area: Option<String>,
    #[serde(default)]
    source: Option<String>,
    #[serde(default)]
    series: Option<String>,
    #[serde(default)]
    status: Option<String>,
    #[serde(default)]
    note: Option<String>,
    #[serde(default)]
    text: Option<TextSource>,
    #[serde(default)]
    from: Option<CopySpeaker>,
    #[serde(default)]
    message: Option<u32>,
    #[serde(default)]
    begins_with: Option<String>,
    #[serde(default)]
    ends_with: Option<String>,
    #[serde(default)]
    body: Option<String>,
}

/// Where a text the Coach saves (a material's file, the chess background) comes from: a message of the running conversation, whole or
/// between two anchors, or text the Coach composed (step 21, C; package A).
#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum TextSource {
    WholeMessage,
    Passage,
    Composed,
}

/// Whose messages a copy looks in, newest first.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum CopySpeaker {
    Player,
    Coach,
}

/// One copyable message of the running conversation, newest first at index 0.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct CopyableMessage {
    pub speaker: CopySpeaker,
    pub text: String,
}

/// Newest-first copyable messages: this turn's player words, then each completed exchange's Coach
/// answer and player words.
pub(crate) fn copyable_messages(this_turn: &str, exchanges: &[Exchange]) -> Vec<CopyableMessage> {
    let mut messages = Vec::with_capacity(1 + exchanges.len() * 2);
    messages.push(CopyableMessage {
        speaker: CopySpeaker::Player,
        text: this_turn.to_owned(),
    });
    for exchange in exchanges.iter().rev() {
        messages.push(CopyableMessage {
            speaker: CopySpeaker::Coach,
            text: super::strip_answer_note(&exchange.answer).to_owned(),
        });
        messages.push(CopyableMessage {
            speaker: CopySpeaker::Player,
            text: super::strip_picture_note(&exchange.question).to_owned(),
        });
    }
    messages
}

fn filtered_copy_messages(
    messages: &[CopyableMessage],
    from: Option<CopySpeaker>,
) -> Vec<&CopyableMessage> {
    messages
        .iter()
        .filter(|message| from.is_none_or(|speaker| message.speaker == speaker))
        .collect()
}

fn check_anchor(anchor: &str) -> Result<(), String> {
    let chars = anchor.chars().count();
    if chars == 0 || chars > MAX_ANCHOR_CHARS {
        Err(format!(
            "each anchor holds 1 to {MAX_ANCHOR_CHARS} characters"
        ))
    } else {
        Ok(())
    }
}

/// Where in `text` the passage from the start of `begins_with` to the end of `ends_with` stands
/// (step 21, C). Each anchor must occur exactly once; `ends_with` must start at or after the start
/// of `begins_with` and end at or after its end. The error is the refusal's reason, which calls
/// the text `place`.
pub(crate) fn passage_range(
    text: &str,
    begins_with: &str,
    ends_with: &str,
    place: &str,
) -> Result<std::ops::Range<usize>, String> {
    check_anchor(begins_with)?;
    check_anchor(ends_with)?;
    let only = |anchor: &str, name: &str| -> Result<usize, String> {
        let mut found = text.match_indices(anchor).map(|(index, _)| index);
        match (found.next(), found.next()) {
            (Some(index), None) => Ok(index),
            (None, _) => Err(format!("{name} is not in {place}")),
            (Some(_), Some(_)) => Err(format!(
                "{name} occurs more than once in {place}; give more words"
            )),
        }
    };
    let start = only(begins_with, "begins_with")?;
    let end_start = only(ends_with, "ends_with")?;
    let end = end_start + ends_with.len();
    if end_start < start || end < start + begins_with.len() {
        return Err("ends_with must come after begins_with".to_owned());
    }
    Ok(start..end)
}

/// The passage of `message` between two anchors ([`passage_range`]).
pub(crate) fn passage_between<'a>(
    message: &'a str,
    begins_with: &str,
    ends_with: &str,
) -> Result<&'a str, String> {
    passage_range(message, begins_with, ends_with, "the message").map(|range| &message[range])
}

/// Text the Coach composed, at most `max_bytes` long.
fn composed_body(body: Option<&str>, max_bytes: usize) -> Result<String, String> {
    let Some(body) = body else {
        return Err(error_result("Refused: text composed needs body."));
    };
    if body.is_empty() || body.len() > max_bytes || body.contains('\0') {
        return Err(error_result(&format!(
            "Refused: composed text must be 1 to {} KiB and contain no NUL characters.",
            max_bytes / 1024
        )));
    }
    nonempty_text(body)
}

fn nonempty_text(text: &str) -> Result<String, String> {
    if text.trim().is_empty() {
        return Err(error_result("Refused: the text is empty."));
    }
    Ok(text.to_owned())
}

fn whole_message_text(
    messages: &[CopyableMessage],
    from: Option<CopySpeaker>,
    message: Option<u32>,
) -> Result<String, String> {
    let Some(index) = message else {
        if matches!(from, Some(CopySpeaker::Coach)) {
            return Err(error_result(
                "Refused: whole_message without message takes this turn's player question; name a \
                 message or leave from out.",
            ));
        }
        let Some(first) = messages
            .first()
            .filter(|message| message.speaker == CopySpeaker::Player)
        else {
            return Err(no_copy_message_refusal(None));
        };
        return nonempty_text(&first.text);
    };
    let filtered = filtered_copy_messages(messages, from);
    let Some(chosen) = filtered.get(index as usize) else {
        return Err(error_result("Refused: there is no message at that index."));
    };
    nonempty_text(&chosen.text)
}

fn no_copy_message_refusal(from: Option<CopySpeaker>) -> String {
    error_result(&format!(
        "Refused: this turn has no message of the {} to take the text from.",
        match from {
            Some(CopySpeaker::Coach) => "Coach",
            _ => "player",
        }
    ))
}

fn passage_from_messages(
    messages: &[CopyableMessage],
    from: Option<CopySpeaker>,
    begins_with: Option<&str>,
    ends_with: Option<&str>,
) -> Result<String, String> {
    let (Some(begins_with), Some(ends_with)) = (begins_with, ends_with) else {
        return Err(error_result(
            "Refused: text passage needs begins_with and ends_with.",
        ));
    };
    if let Err(reason) = check_anchor(begins_with).and(check_anchor(ends_with)) {
        return Err(error_result(&format!("Refused: {reason}.")));
    }
    let filtered = filtered_copy_messages(messages, from);
    if filtered.is_empty() {
        return Err(no_copy_message_refusal(from));
    }
    let mut saw_begins = false;
    let mut saw_ends = false;
    for chosen in filtered {
        let has_begins = chosen.text.contains(begins_with);
        let has_ends = chosen.text.contains(ends_with);
        saw_begins |= has_begins;
        saw_ends |= has_ends;
        if !has_begins || !has_ends {
            continue;
        }
        let passage = passage_between(&chosen.text, begins_with, ends_with)
            .map_err(|reason| error_result(&format!("Refused: {reason}.")))?;
        return nonempty_text(passage);
    }
    Err(error_result(if !saw_begins {
        "Refused: begins_with is not in the message."
    } else if !saw_ends {
        "Refused: ends_with is not in the message."
    } else {
        "Refused: begins_with and ends_with are not in the same message."
    }))
}

fn unused_text_field_refusal(
    source: Option<TextSource>,
    from: Option<CopySpeaker>,
    message: Option<u32>,
    begins_with: Option<&str>,
    ends_with: Option<&str>,
    body: Option<&str>,
) -> Option<String> {
    let has_copy =
        from.is_some() || message.is_some() || begins_with.is_some() || ends_with.is_some();
    let has_body = body.is_some();
    let reason = match source {
        None if has_copy || has_body => "from, message, begins_with, ends_with and body need text",
        Some(TextSource::Composed) if has_copy => "composed text uses body only",
        Some(TextSource::Passage) if has_body || message.is_some() => {
            "passage uses begins_with and ends_with"
        }
        Some(TextSource::WholeMessage)
            if has_body || begins_with.is_some() || ends_with.is_some() =>
        {
            "whole_message does not take body or anchors"
        }
        _ => return None,
    };
    Some(error_result(&format!("Refused: {reason}.")))
}

/// The text a Coach material write takes from the running conversation or from composed body;
/// `Ok(None)` leaves the file unchanged, `Err` is the refusal the model reads.
pub(crate) fn material_text(
    messages: &[CopyableMessage],
    source: Option<TextSource>,
    from: Option<CopySpeaker>,
    message: Option<u32>,
    begins_with: Option<&str>,
    ends_with: Option<&str>,
    body: Option<&str>,
) -> Result<Option<String>, String> {
    let selection = TextSelection {
        source,
        from,
        message,
        begins_with,
        ends_with,
        body,
    };
    selected_text(messages, selection, MAX_BODY_BYTES)
}

/// The arguments with which a tool names the text to save.
struct TextSelection<'a> {
    source: Option<TextSource>,
    from: Option<CopySpeaker>,
    message: Option<u32>,
    begins_with: Option<&'a str>,
    ends_with: Option<&'a str>,
    body: Option<&'a str>,
}

/// The text a `selection` names, in which a composed body holds at most `max_composed_bytes`;
/// `Ok(None)` when it names none, `Err` is the refusal the model reads.
fn selected_text(
    messages: &[CopyableMessage],
    selection: TextSelection<'_>,
    max_composed_bytes: usize,
) -> Result<Option<String>, String> {
    let TextSelection {
        source,
        from,
        message,
        begins_with,
        ends_with,
        body,
    } = selection;
    if let Some(refusal) =
        unused_text_field_refusal(source, from, message, begins_with, ends_with, body)
    {
        return Err(refusal);
    }
    match source {
        None => Ok(None),
        Some(TextSource::Composed) => composed_body(body, max_composed_bytes).map(Some),
        Some(TextSource::WholeMessage) => whole_message_text(messages, from, message).map(Some),
        Some(TextSource::Passage) => {
            passage_from_messages(messages, from, begins_with, ends_with).map(Some)
        }
    }
}

/// The plan area a tool names (step 20 tasks, step 21 materials): `Ok(None)` for no name, the
/// area's identifier and name when one matches without regard to case, otherwise the refusal
/// naming the plan's areas.
pub(crate) fn resolve_area(
    areas: &[(String, String)],
    name: Option<&str>,
) -> Result<Option<(String, String)>, String> {
    let Some(name) = name.map(str::trim).filter(|name| !name.is_empty()) else {
        return Ok(None);
    };
    match areas
        .iter()
        .find(|(_, n)| n.to_lowercase() == name.to_lowercase())
    {
        Some((id, n)) => Ok(Some((id.clone(), n.clone()))),
        None => {
            let names: Vec<&str> = areas.iter().map(|(_, n)| n.as_str()).collect();
            Err(error_result(&format!(
                "Unknown area {name:?}. The plan's areas are: {}. Use one of them or leave the area out.",
                if names.is_empty() { "none".to_owned() } else { names.join(", ") }
            )))
        }
    }
}

/// The fields `update_profile` sets, as its refusals name them.
fn profile_field_names() -> String {
    ProfileField::SHORT
        .map(|field| format!("'{}'", field.as_str()))
        .join(", ")
}

/// Why `update_profile` refused a text. A model cannot count characters reliably, so a text that
/// is too long is answered with its length and how much has to go.
fn profile_text_refusal(field: ProfileField, problem: ProfileTextProblem) -> String {
    let name = field.as_str();
    error_result(&match problem {
        ProfileTextProblem::TooLong { chars } => {
            let max = field.max_chars();
            format!(
                "Refused: the text for {name} has {chars} characters, the limit is {max}. Shorten \
                 it by at least {}. Nothing was changed.",
                chars - max
            )
        }
        ProfileTextProblem::ControlCharacter(control) => format!(
            "Refused: the text for {name} holds the control character U+{:04X}; only line breaks \
             and tabs are allowed. Nothing was changed.",
            u32::from(control)
        ),
    })
}

/// The background write `save_background`'s arguments ask for; `Err` is the refusal the model
/// reads.
fn background_write(
    messages: &[CopyableMessage],
    args: SaveBackgroundArgs,
) -> Result<BackgroundWrite, String> {
    if matches!(args.mode, BackgroundMode::Edit) {
        if !matches!(args.text, None | Some(TextSource::Composed))
            || args.from.is_some()
            || args.message.is_some()
        {
            return Err(error_result(
                "Refused: mode edit takes begins_with, ends_with, body and player_agreed only.",
            ));
        }
        let (Some(begins_with), Some(ends_with), Some(text)) =
            (args.begins_with, args.ends_with, args.body)
        else {
            return Err(error_result(
                "Refused: mode edit needs begins_with, ends_with and body.",
            ));
        };
        return Ok(BackgroundWrite::Edit {
            begins_with,
            ends_with,
            text,
            player_agreed: args.player_agreed,
        });
    }
    let selection = TextSelection {
        source: args.text,
        from: args.from,
        message: args.message,
        begins_with: args.begins_with.as_deref(),
        ends_with: args.ends_with.as_deref(),
        body: args.body.as_deref(),
    };
    // The store bounds the text in characters; a body never exceeds a call's arguments.
    let Some(text) = selected_text(messages, selection, MAX_TOOL_ARGUMENT_BYTES)? else {
        return Err(error_result(
            "Refused: modes replace and append need text: 'passage', 'composed' or 'whole_message'.",
        ));
    };
    Ok(match args.mode {
        BackgroundMode::Append => BackgroundWrite::Append { text },
        _ => BackgroundWrite::Replace {
            text,
            version: args.version,
            player_agreed: args.player_agreed,
        },
    })
}

/// How a `read_background` result names the version it read.
const BACKGROUND_VERSION_LINE: &str = "Version ";

/// The version a `read_background` result names, for the look-up record: the text itself is not
/// kept, but a draft approved some answers later is saved against the version it was based on.
/// The line stands before the player's text, so text that looks like it is never read.
pub(crate) fn read_background_version(result: &str) -> Option<i64> {
    result
        .lines()
        .nth(1)?
        .strip_prefix(BACKGROUND_VERSION_LINE)?
        .parse()
        .ok()
}

/// The background from the character `offset`, at most [`MAX_BACKGROUND_READ_BYTES`] bytes cut at
/// a character boundary, and the offset after it when more remains (step 21, B). `None` when the
/// offset is at or past the end.
pub(crate) fn background_page(text: &str, offset: usize) -> Option<(&str, Option<usize>)> {
    let start = text.char_indices().nth(offset).map(|(index, _)| index)?;
    let rest = &text[start..];
    let mut end = 0;
    let mut chars = 0;
    for (index, ch) in rest.char_indices() {
        if index + ch.len_utf8() > MAX_BACKGROUND_READ_BYTES {
            break;
        }
        end = index + ch.len_utf8();
        chars += 1;
    }
    let next = (end < rest.len()).then_some(offset + chars);
    Some((&rest[..end], next))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ProposePlanAreaArgs {
    name: String,
    #[serde(default)]
    weekly_target_minutes: Option<u32>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ProposePlanArgs {
    #[serde(default)]
    goal: String,
    #[serde(default)]
    note: String,
    #[serde(default)]
    areas: Vec<ProposePlanAreaArgs>,
    #[serde(default)]
    weekly_questions: Vec<String>,
    #[serde(default)]
    monthly_questions: Vec<String>,
}

/// One list of the training log: a heading and whole lines, each with its day.
struct LogPart {
    heading: String,
    /// What the lines are, for the line that says how many of them are shown.
    noun: &'static str,
    lines: Vec<String>,
    /// The day of each line.
    days: Vec<String>,
    /// How many there are; more than `lines` when the store returned only the first.
    total: usize,
    /// The lines go back in time, so what is left out lies before the last one shown.
    newest_first: bool,
}

impl LogPart {
    /// The line after `shown` lines that says how to reach the rest; empty when all are shown.
    fn rest_line(&self, shown: usize) -> String {
        let Some(day) = shown
            .checked_sub(1)
            .and_then(|last| self.days.get(last))
            .filter(|_| shown < self.total)
        else {
            return String::new();
        };
        let direction = if self.newest_first {
            "that ends on"
        } else {
            "from"
        };
        format!(
            "\n({shown} of {} {} shown; for the rest ask for a shorter period {direction} {day}.)",
            self.total, self.noun
        )
    }

    /// The part within `max_bytes`, whole lines only.
    fn packed(&self, tag: &str, max_bytes: usize) -> String {
        if self.lines.is_empty() {
            return self.heading.clone();
        }
        let room = max_bytes.saturating_sub(self.heading.len() + 1);
        let lines = whole_lines_with_end(tag, &self.lines, room, |shown| self.rest_line(shown));
        format!("{}\n{lines}", self.heading)
    }

    /// The bytes that hold the whole part, whichever line it ends with.
    fn whole_len(&self, tag: &str) -> usize {
        let lines: usize = self
            .lines
            .iter()
            .map(|line| defused_len(tag, line) + 1)
            .sum();
        let rest = longest_end(tag, self.lines.len(), |shown| self.rest_line(shown));
        self.heading.len() + 1 + lines + rest
    }
}

/// The parts one after the other within `max_bytes`. A part takes what the parts after it leave,
/// and at least half of what is left, so none is pushed out by another.
fn pack_log_parts(tag: &str, parts: &[LogPart], max_bytes: usize) -> Vec<String> {
    let mut left = max_bytes;
    parts
        .iter()
        .enumerate()
        .map(|(index, part)| {
            let later: usize = parts[index + 1..]
                .iter()
                .map(|part| part.whole_len(tag) + 1)
                .sum();
            let text = part.packed(tag, (left / 2).max(left.saturating_sub(later)));
            left = left.saturating_sub(defused_len(tag, &text) + 1);
            text
        })
        .collect()
}

/// The sessions of a period, for the `training_log` tool, each text cut to `text_chars`.
fn session_log_part(sessions: &TrainingSessionNoteListResult, text_chars: usize) -> LogPart {
    LogPart {
        heading: "Sessions:".to_owned(),
        noun: "sessions",
        lines: sessions
            .notes
            .iter()
            .map(|note| {
                let area = note.area_name.as_deref().unwrap_or("no area");
                format!(
                    "{}{} [id {}]",
                    format_session_note_line(note, area, text_chars),
                    yours(note.coach_written),
                    note.id
                )
            })
            .collect(),
        days: sessions
            .notes
            .iter()
            .map(|note| note.date.clone())
            .collect(),
        total: sessions.total as usize,
        newest_first: true,
    }
}

/// The dates and the tasks of a calendar read, for the `training_log` tool, each comment cut to
/// `comment_chars`.
fn calendar_log_parts(
    calendar: &crate::coach::notebook::calendar::CalendarRange,
    comment_chars: usize,
) -> [LogPart; 2] {
    let tasks = LogPart {
        heading: if calendar.tasks.is_empty() {
            "Tasks: none planned in this period."
        } else {
            "Tasks ([x] done):"
        }
        .to_owned(),
        noun: "tasks",
        // Each line carries the item's id, which `write_calendar` names it by (area 3).
        lines: calendar
            .tasks
            .iter()
            .map(|task| {
                format!(
                    "- {}{} [id {}]",
                    format_task_line(task, comment_chars),
                    yours(task.coach_written),
                    task.id
                )
            })
            .collect(),
        days: calendar
            .tasks
            .iter()
            .map(|task| task.date.clone())
            .collect(),
        total: calendar.tasks.len(),
        newest_first: false,
    };
    let shown: Vec<_> = calendar
        .occurrences
        .iter()
        .filter_map(|occurrence| {
            let event = calendar
                .events
                .iter()
                .find(|event| event.id == occurrence.event_id)?;
            Some((occurrence, event))
        })
        .collect();
    // One call for all of them: the first line of a weekly date names the weeks left out.
    let lines: Vec<String> = format_occurrence_lines(
        &calendar.events,
        shown.iter().map(|(occurrence, _)| *occurrence),
    )
    .into_iter()
    .zip(&shown)
    .map(|(line, (_, event))| {
        format!(
            "- {line}{} [id {}{}]",
            yours(event.coach_written),
            event.id,
            if event.repeat_weekly {
                "; the id is the whole series"
            } else {
                ""
            }
        )
    })
    .collect();
    let days = shown
        .iter()
        .map(|(occurrence, _)| occurrence.start_date.clone())
        .collect();
    let dates = LogPart {
        heading: if calendar.truncated {
            "Dates (this period has more than can be listed; ask for a shorter one):"
        } else if lines.is_empty() {
            "Dates: none in this period."
        } else {
            "Dates:"
        }
        .to_owned(),
        noun: "dates",
        total: lines.len(),
        lines,
        days,
        newest_first: false,
    };
    [dates, tasks]
}

pub(crate) fn error_result(message: &str) -> String {
    json!({ "error": message }).to_string()
}

/// A failed tool call with a stable `code` the model can act on, beside its message.
pub(crate) fn coded_error_result(code: &str, message: &str) -> String {
    json!({ "error": message, "code": code }).to_string()
}

/// A tool result fenced as data under `tag` and cut to [`MAX_TOOL_RESULT_BYTES`] with a line.
pub(crate) fn bound_tool_result(tag: &str, body: &str) -> String {
    bound_tool_result_with_tail(tag, body, None)
}

/// [`bound_tool_result`] whose last line `tail` is kept whole: the body is cut first.
pub(crate) fn bound_tool_result_with_tail(tag: &str, body: &str, tail: Option<&str>) -> String {
    let overhead = format!("<{tag}>\n\n</{tag}>").len();
    let tail_len = tail.map_or(0, |tail| defused_len(tag, tail) + 1);
    let inner_budget = MAX_TOOL_RESULT_BYTES.saturating_sub(overhead + tail_len);
    let mut bounded = truncate_for_fence(Some(tag), body, inner_budget, RESULT_CUT_LINE);
    if let Some(tail) = tail {
        bounded.push('\n');
        bounded.push_str(tail);
    }
    prompt::fenced(tag, &bounded)
}

/// The bytes of the longest `end(shown)` that up to `count` lines can have.
fn longest_end(tag: &str, count: usize, end: impl Fn(usize) -> String) -> usize {
    (0..=count)
        .map(|shown| defused_len(tag, &end(shown)))
        .max()
        .unwrap_or_default()
}

/// As many whole `lines` as fit in `max_bytes` beside `end(shown)`, which follows them and is always
/// kept; `shown` is the number of lines that stand before it.
fn whole_lines_with_end(
    tag: &str,
    lines: &[String],
    max_bytes: usize,
    end: impl Fn(usize) -> String,
) -> String {
    let end_len = longest_end(tag, lines.len(), &end);
    let (text, shown) =
        pack_counted_items(tag, lines, max_bytes.saturating_sub(end_len), "", false);
    format!("{}{}", text.trim_end(), end(shown))
}

/// A page of `lines` (the items from `offset` of `total`) fenced under `tag` within
/// [`MAX_TOOL_RESULT_BYTES`]: whole lines only, so every item of the page is either shown or named
/// as the next offset. `head` (lines before them, or empty), the range and `end` (text after it, or
/// empty) are always kept.
pub(crate) fn paged_tool_result(
    tag: &str,
    head: &str,
    lines: &[String],
    offset: usize,
    total: usize,
    end: &str,
) -> String {
    let head = if head.is_empty() {
        String::new()
    } else {
        format!("{head}\n")
    };
    let range = |shown: usize| {
        let last = offset + shown;
        let more = if last < total {
            format!(" Go on from offset {last}.")
        } else {
            String::new()
        };
        format!("\nShowing {}–{last} of {total}.{more}{end}", offset + 1)
    };
    let room = MAX_TOOL_RESULT_BYTES.saturating_sub(prompt::fenced(tag, &head).len());
    let page = whole_lines_with_end(tag, lines, room, range);
    prompt::fenced(tag, &format!("{head}{page}"))
}

/// The items read by identifier (identifier and text), whole ones only, fenced under `tag` within
/// [`MAX_TOOL_RESULT_BYTES`]; those that do not fit beside the others are named at the end.
fn whole_items_result(tag: &str, items: &[(String, String)]) -> String {
    const BETWEEN: &str = "\n\n---\n\n";
    let left_out_line = |ids: &[&str]| {
        format!(
            "Not shown, the result would be too long: {}. Read them in a call of their own.",
            ids.join(", ")
        )
    };
    let texts: Vec<&str> = items.iter().map(|(_, text)| text.as_str()).collect();
    let whole = prompt::fenced(tag, &texts.join(BETWEEN));
    if whole.len() <= MAX_TOOL_RESULT_BYTES {
        return whole;
    }
    let all: Vec<&str> = items.iter().map(|(id, _)| id.as_str()).collect();
    let mut room = MAX_TOOL_RESULT_BYTES
        .saturating_sub(prompt::fenced(tag, "").len() + defused_len(tag, &left_out_line(&all)));
    let mut shown = Vec::new();
    let mut left_out = Vec::new();
    for (id, text) in items {
        let needed = defused_len(tag, text) + BETWEEN.len();
        if needed <= room {
            room -= needed;
            shown.push(text.clone());
        } else {
            left_out.push(id.as_str());
        }
    }
    if !left_out.is_empty() {
        shown.push(left_out_line(&left_out));
    }
    bound_tool_result(tag, &shown.join(BETWEEN))
}

/// The offset a paged result names for its next page.
#[cfg(test)]
pub(crate) fn next_offset(page: &str) -> Option<usize> {
    let rest = page.split("Go on from offset ").nth(1)?;
    rest.split('.').next()?.parse().ok()
}

/// What stands in a write's result where the stored text of an item was left out.
pub(crate) const READ_BACK_LEFT_OUT: &str =
    "Not shown, the result would be too long. The outcome holds.";
/// The characters an outcome's texts are cut to, one after the other, when the outcomes alone are
/// too long: only names and reasons are ever that long, identifiers are shorter than the last.
const SHORT_OUTCOME_CHARS: [usize; 3] = [200, 100, 50];

/// The result of a batch of writes, `{ key: items }` fenced under `tag` within
/// [`MAX_KEPT_RESULT_BYTES`], so the next question still knows its outcomes and change ids. Every
/// item keeps its outcome, reason and identifiers. What was stored, its field `read_back`, stands whole while there is room, item after item, and otherwise
/// says that it was left out ([`READ_BACK_LEFT_OUT`]).
pub(crate) fn written_items_result(
    tag: &str,
    key: &str,
    read_back: &str,
    items: Vec<Value>,
) -> String {
    let render =
        |items: &[Value]| serde_json::to_string_pretty(&json!({ key: items })).unwrap_or_default();
    let room = MAX_KEPT_RESULT_BYTES.saturating_sub(prompt::fenced(tag, "").len());
    let fits = |items: &[Value]| defused_len(tag, &render(items)) <= room;
    if fits(&items) {
        return prompt::fenced(tag, &render(&items));
    }
    let mut shown = items.clone();
    for item in &mut shown {
        if let Some(stored) = item.get_mut(read_back) {
            *stored = json!(READ_BACK_LEFT_OUT);
        }
    }
    for max_chars in SHORT_OUTCOME_CHARS {
        if fits(&shown) {
            break;
        }
        for (field, value) in shown.iter_mut().filter_map(Value::as_object_mut).flatten() {
            if let (true, Value::String(text)) = (field != read_back, value) {
                *text = truncate_chars(text, max_chars);
            }
        }
    }
    for (index, item) in items.iter().enumerate() {
        let Some(stored) = item.get(read_back) else {
            continue;
        };
        let left_out = std::mem::replace(&mut shown[index][read_back], stored.clone());
        if !fits(&shown) {
            shown[index][read_back] = left_out;
        }
    }
    bound_tool_result(tag, &render(&shown))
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

pub(crate) fn map_store_error(
    err: NotebookError,
    turn_id: &str,
    tool: &str,
) -> Result<String, CoachError> {
    match err {
        NotebookError::Cancelled => Err(CoachError::Cancelled),
        NotebookError::InvalidInput => Ok(error_result("Invalid arguments for notebook query.")),
        NotebookError::NotFound => Ok(error_result("Requested item was not found.")),
        NotebookError::Unavailable
        | NotebookError::Damaged
        | NotebookError::TooNew
        | NotebookError::Storage
        | NotebookError::WriteFailed
        | NotebookError::Full
        | NotebookError::FocusLimit
        | NotebookError::GameNotRestored
        // Only a player's save is refused as changed meanwhile; listed so a Coach tool that ever
        // meets it reports a store failure rather than panicking.
        | NotebookError::Conflict => {
            log::warn!(
                "personal_coach: tool store read failed (turn_id={turn_id}, tool={tool}): {err:?}"
            );
            Ok(error_result("The notebook store could not be read."))
        }
    }
}

#[derive(Clone, Copy)]
enum WriteOp {
    Create,
    Modify,
}

fn map_write_store_error(
    err: NotebookError,
    op: WriteOp,
    turn_id: &str,
    tool: &str,
) -> Result<String, CoachError> {
    match err {
        NotebookError::Cancelled => Err(CoachError::Cancelled),
        NotebookError::Full => Ok(error_result(&match op {
            WriteOp::Create => format!(
                "Refused: at most {MAX_COACH_CHANGES_PER_TURN} notebook changes, and \
                 {MAX_COACH_LESSONS_PER_TURN} new lessons beside them, are allowed in one turn, or \
                 the notebook is full."
            ),
            WriteOp::Modify => format!(
                "Refused: at most {MAX_COACH_CHANGES_PER_TURN} notebook changes are allowed in one \
                 turn."
            ),
        })),
        NotebookError::NotFound => Ok(error_result(
            "Refused: no notebook entry was found with that identifier.",
        )),
        NotebookError::InvalidInput => Ok(error_result(match op {
            WriteOp::Create => "Refused: invalid entry kind or field exceeds notebook bounds.",
            WriteOp::Modify => "Refused: a field exceeds the notebook's bounds.",
        })),
        NotebookError::Unavailable
        | NotebookError::Damaged
        | NotebookError::TooNew
        | NotebookError::Storage
        | NotebookError::WriteFailed
        | NotebookError::FocusLimit
        | NotebookError::GameNotRestored
        // Only a player's save is refused as changed meanwhile; listed so a Coach tool that ever
        // meets it reports a store failure rather than panicking.
        | NotebookError::Conflict => {
            log::warn!(
                "personal_coach: tool store write failed (turn_id={turn_id}, tool={tool}): {err:?}"
            );
            Ok(error_result("The notebook store could not be written."))
        }
    }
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

fn validate_review_questions(questions: Vec<String>) -> Result<Vec<String>, String> {
    let mut validated = Vec::with_capacity(questions.len());
    for question in questions {
        let trimmed = question.trim();
        if trimmed.is_empty()
            || trimmed.chars().count() > MAX_REVIEW_QUESTION_CHARS
            || trimmed.chars().any(char::is_control)
        {
            return Err(error_result(
                "Invalid arguments: each review question must be 1 to 200 characters without control characters.",
            ));
        }
        validated.push(trimmed.to_owned());
    }
    Ok(validated)
}

fn validate_plan_proposal(args: ProposePlanArgs) -> Result<PersonalPlanProposal, String> {
    if args.goal.len() > MAX_PLAN_GOAL_BYTES || args.goal.contains('\0') {
        return Err(error_result(
            "Invalid arguments: goal must be at most 2 KiB and contain no NUL characters.",
        ));
    }
    if args.note.len() > MAX_PLAN_NOTE_BYTES || args.note.contains('\0') {
        return Err(error_result(
            "Invalid arguments: note must be at most 4 KiB and contain no NUL characters.",
        ));
    }
    if args.areas.len() > MAX_TRAINING_AREAS {
        return Err(error_result(
            "Invalid arguments: at most 12 training areas are allowed.",
        ));
    }
    let mut seen_names = HashSet::new();
    let mut areas = Vec::with_capacity(args.areas.len());
    for area in args.areas {
        let trimmed = area.name.trim();
        if trimmed.is_empty()
            || trimmed.chars().count() > MAX_TRAINING_AREA_NAME_CHARS
            || trimmed.chars().any(char::is_control)
        {
            return Err(error_result(
                "Invalid arguments: area name must be 1 to 64 characters without control characters.",
            ));
        }
        if !seen_names.insert(trimmed.to_lowercase()) {
            return Err(error_result(
                "Invalid arguments: area names must be unique (case-insensitive).",
            ));
        }
        if let Some(target) = area.weekly_target_minutes {
            if target > MAX_WEEKLY_TARGET_MINUTES {
                return Err(error_result(
                    "Invalid arguments: weekly_target_minutes must be between 0 and 10080.",
                ));
            }
        }
        areas.push(ProposedTrainingArea {
            name: trimmed.to_owned(),
            weekly_target_minutes: area.weekly_target_minutes,
        });
    }
    if args.weekly_questions.len() > MAX_REVIEW_QUESTIONS_PER_PERIOD
        || args.monthly_questions.len() > MAX_REVIEW_QUESTIONS_PER_PERIOD
    {
        return Err(error_result(
            "Invalid arguments: at most 8 weekly and 8 monthly review questions are allowed.",
        ));
    }
    let weekly_questions = validate_review_questions(args.weekly_questions)?;
    let monthly_questions = validate_review_questions(args.monthly_questions)?;
    Ok(PersonalPlanProposal {
        goal: args.goal,
        note: args.note,
        areas,
        weekly_questions,
        monthly_questions,
    })
}

pub(crate) struct PersonalTools {
    notebook: Arc<NotebookStore>,
    /// The files attached to materials, for the `materials` tool's `file` mark (F8).
    files: Arc<MaterialFileStore>,
    turn_id: String,
    /// Newest-first copyable messages of the running conversation.
    copy_messages: Vec<CopyableMessage>,
    /// The turn's local date, which a task proposal's days are checked against.
    today: chrono::NaiveDate,
    plan_proposal: Option<PersonalPlanProposal>,
    tasks_proposal: Option<PersonalTasksProposal>,
    lookup: LookupList,
    review_cache: Option<Arc<ReviewCache>>,
    rules_version: u32,
    review_sources: Vec<ReviewSourceInput>,
    lookup_access: Option<Arc<dyn LookupDatabases>>,
    board_line: Option<GameLine>,
    resolved_games: Option<ResolvedTurnGames>,
    cancellation: CancellationToken,
}

impl PersonalTools {
    pub(crate) fn new(
        notebook: Arc<NotebookStore>,
        files: Arc<MaterialFileStore>,
        turn_id: String,
    ) -> Self {
        Self {
            notebook,
            files,
            turn_id,
            copy_messages: Vec::new(),
            today: chrono::Local::now().date_naive(),
            plan_proposal: None,
            tasks_proposal: None,
            lookup: LookupList::default(),
            review_cache: None,
            rules_version: 0,
            review_sources: Vec::new(),
            lookup_access: None,
            board_line: None,
            resolved_games: None,
            cancellation: CancellationToken::new(),
        }
    }

    /// Look-up, review cache and board line for a lesson `from_game`.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn with_lesson_context(
        mut self,
        lookup: LookupList,
        review_cache: Arc<ReviewCache>,
        rules_version: u32,
        review_sources: Vec<ReviewSourceInput>,
        lookup_access: Option<Arc<dyn LookupDatabases>>,
        board_line: Option<GameLine>,
        resolved_games: ResolvedTurnGames,
        cancellation: CancellationToken,
    ) -> Self {
        self.lookup = lookup;
        self.review_cache = Some(review_cache);
        self.rules_version = rules_version;
        self.review_sources = review_sources;
        self.lookup_access = lookup_access;
        self.board_line = board_line;
        self.resolved_games = Some(resolved_games);
        self.cancellation = cancellation;
        self
    }

    /// The turn's local date, for checking the days of a task proposal.
    pub(crate) fn with_today(mut self, today: chrono::NaiveDate) -> Self {
        self.today = today;
        self
    }

    /// This turn's question as the only copyable message.
    #[cfg(test)]
    pub(crate) fn with_question(self, question: String) -> Self {
        self.with_copy_messages(copyable_messages(&question, &[]))
    }

    /// The newest-first copyable messages `create_material` and `save_background` search.
    pub(crate) fn with_copy_messages(mut self, messages: Vec<CopyableMessage>) -> Self {
        self.copy_messages = messages;
        self
    }

    /// What the answer shows besides words: a plan or tasks the Coach proposed, or the list of
    /// what it changed in this turn.
    pub(crate) async fn without_words(&self) -> WithoutWords {
        if self.plan_proposal.is_some() || self.tasks_proposal.is_some() {
            return WithoutWords::Answer;
        }
        match self
            .notebook
            .list_coach_changes(Some(self.turn_id.clone()))
            .await
        {
            Ok(changes) if changes.is_empty() => WithoutWords::Nothing,
            Ok(_) => WithoutWords::Changes,
            Err(error) => {
                log::warn!(
                    "personal_coach: the turn's changes were not read (turn_id={}): {error:?}",
                    self.turn_id
                );
                WithoutWords::Nothing
            }
        }
    }

    /// The plan and the tasks the Coach proposed in this turn (the last valid call of each).
    pub(crate) fn into_proposals(
        self,
    ) -> (Option<PersonalPlanProposal>, Option<PersonalTasksProposal>) {
        (self.plan_proposal, self.tasks_proposal)
    }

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

    async fn run_search_notebook(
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

    async fn run_read_notebook(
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

    async fn run_training_log(
        &self,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        let args: TrainingLogArgs = match tool_arguments(
            arguments,
            "expected { start_date: 'YYYY-MM-DD', end_date: 'YYYY-MM-DD' }.",
        ) {
            Ok(args) => args,
            Err(refusal) => return Ok(refusal),
        };
        let (Some(start), Some(end)) = (
            parse_calendar_date(&args.start_date),
            parse_calendar_date(&args.end_date),
        ) else {
            return Ok(error_result(
                "Invalid arguments: start_date and end_date must be valid YYYY-MM-DD dates.",
            ));
        };
        let span = (end - start).num_days();
        if !(0..=MAX_TRAINING_LOG_DAYS).contains(&span) {
            return Ok(error_result(
                "Invalid arguments: end_date must be on or after start_date and at most 92 days apart.",
            ));
        }
        let activity_range = format!("{} – {}", args.start_date, args.end_date);
        on_activity(PersonalActivity::looking_up(Some(&activity_range)));
        let (plan_state, plan_read_failed) = match self.notebook.get_training_plan().await {
            Ok(state) => (Some(state), false),
            Err(NotebookError::Cancelled) => return Err(CoachError::Cancelled),
            Err(err) => {
                log::warn!(
                    "personal_coach: tool store read failed (turn_id={}, tool={TRAINING_LOG}, part=training_plan): {err:?}",
                    self.turn_id
                );
                (None, true)
            }
        };
        let area_names: HashMap<String, String> = plan_state
            .and_then(|s| s.plan)
            .map(|p| p.areas.into_iter().map(|a| (a.id, a.name)).collect())
            .unwrap_or_default();

        let summary = match self
            .notebook
            .training_minutes_summary(TrainingMinutesSummaryQuery {
                start_date: args.start_date.clone(),
                end_date: args.end_date.clone(),
            })
            .await
        {
            Ok(summary) => summary,
            Err(err) => return map_store_error(err, &self.turn_id, TRAINING_LOG),
        };
        let sessions = match self
            .notebook
            .list_session_notes(TrainingSessionNoteListQuery {
                start_date: Some(args.start_date.clone()),
                end_date: Some(args.end_date.clone()),
                limit: MAX_TRAINING_LOG_SESSIONS,
                offset: 0,
            })
            .await
        {
            Ok(result) => result,
            Err(err) => return map_store_error(err, &self.turn_id, TRAINING_LOG),
        };

        // Step 8, R3.5: an empty period says whether the player logged anything before or after
        // it, so that "nothing in this period" is not read as "nothing at all".
        let history_line = if summary.session_count == 0 && summary.done_task_count == 0 {
            match self
                .notebook
                .session_dates_around(&args.start_date, &args.end_date)
                .await
            {
                Ok((Some(before), _)) => Some(format!(
                    "No training logged in this period. The last logged training before it was on {before}."
                )),
                Ok((None, Some(after))) => Some(format!(
                    "No training logged in this period or before it. The first logged training after it was on {after}."
                )),
                Ok((None, None)) => Some("No training has been logged at all.".to_owned()),
                Err(err) => return map_store_error(err, &self.turn_id, TRAINING_LOG),
            }
        } else {
            None
        };

        let mut lines = Vec::new();
        lines.push(format!(
            "Period: {} to {} — {} minutes logged across {} session(s) and {} ticked task(s).",
            args.start_date,
            args.end_date,
            summary.total_minutes,
            summary.session_count,
            summary.done_task_count
        ));
        lines.extend(history_line);
        if plan_read_failed {
            lines.push(
                "Note: the training plan could not be read, so the minutes below show area ids instead of names."
                    .to_owned(),
            );
        }
        for by_area in &summary.by_area {
            let name = area_names
                .get(&by_area.area_id)
                .map(String::as_str)
                .unwrap_or(&by_area.area_id);
            lines.push(format!("- {name}: {} min", by_area.minutes));
        }
        if summary.without_area_minutes > 0 {
            lines.push(format!(
                "- Without area: {} min",
                summary.without_area_minutes
            ));
        }
        // #21: whether Studio writes practice sessions into the log by itself.
        match self.notebook.auto_log_on().await {
            Ok(on) => lines.push(format!(
                "Automatic logging of practice sessions: {} (write_calendar set_auto_log changes it).",
                if on { "on" } else { "off" }
            )),
            Err(NotebookError::Cancelled) => return Err(CoachError::Cancelled),
            Err(err) => {
                log::warn!(
                    "personal_coach: tool store read failed (turn_id={}, tool={TRAINING_LOG}, part=auto_log): {err:?}",
                    self.turn_id
                );
                lines.push(format!(
                    "Automatic logging of practice sessions: {STORE_UNREADABLE_LINE}"
                ));
            }
        }
        // Step 20: the period's dates and tasks; a failed read says so instead of "none". The dates
        // come first: they are few, and a long list of tasks or sessions must not push them out.
        let calendar = match self
            .notebook
            .list_calendar(CalendarRangeQuery {
                start_date: args.start_date.clone(),
                end_date: args.end_date.clone(),
            })
            .await
        {
            Ok(calendar) => Some(calendar),
            Err(NotebookError::Cancelled) => return Err(CoachError::Cancelled),
            Err(err) => {
                log::warn!(
                    "personal_coach: tool store read failed (turn_id={}, tool={TRAINING_LOG}, part=calendar): {err:?}",
                    self.turn_id
                );
                lines.push(format!("Tasks and dates: {STORE_UNREADABLE_LINE}"));
                None
            }
        };
        let parts_with = |text_chars: usize| -> Vec<LogPart> {
            let mut parts = Vec::new();
            if let Some(calendar) = &calendar {
                parts.extend(calendar_log_parts(calendar, text_chars));
            }
            if !sessions.notes.is_empty() {
                parts.push(session_log_part(&sessions, text_chars));
            }
            parts
        };
        const TAG: &str = "training_log_result";
        let room_after = |lines: &[String]| {
            MAX_TOOL_RESULT_BYTES.saturating_sub(
                prompt::fenced(TAG, "").len() + defused_len(TAG, &lines.join("\n")) + 1,
            )
        };
        // Texts stay whole while the whole period fits. The Coach replaces a text only after it
        // read all of it, so a cut one says how to read the rest (f-20261224-100).
        let mut parts = parts_with(usize::MAX);
        let whole: usize = parts.iter().map(|part| part.whole_len(TAG) + 1).sum();
        if whole > room_after(&lines) {
            let cut = parts_with(MAX_SESSION_NOTE_CHARS);
            if cut
                .iter()
                .zip(&parts)
                .any(|(cut, part)| cut.lines != part.lines)
            {
                let line = if span == 0 {
                    CUT_DAY_TEXTS_LINE
                } else {
                    CUT_LOG_TEXTS_LINE
                };
                lines.push(line.to_owned());
            }
            parts = cut;
        }
        let packed = pack_log_parts(TAG, &parts, room_after(&lines));
        let mut body = vec![lines.join("\n")];
        body.extend(packed);
        Ok(bound_tool_result(TAG, &body.join("\n")))
    }

    async fn run_materials(
        &self,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        let args: MaterialsArgs = match tool_arguments(
            arguments,
            "expected { status?: 'active' | 'library' | 'completed' | 'none', source?, series?, \
             offset?: integer from 0 }.",
        ) {
            Ok(args) => args,
            Err(refusal) => return Ok(refusal),
        };
        if args.offset as usize >= MAX_TRAINING_MATERIALS {
            return Ok(invalid_arguments(&format!(
                "offset must be below {MAX_TRAINING_MATERIALS}."
            )));
        }
        let status = match args.status.as_deref().map(str::trim) {
            None | Some("") => None,
            Some("none") => Some(None),
            Some(raw) => match parse_status(raw) {
                Ok(status) => Some(status),
                Err(refusal) => return Ok(refusal),
            },
        };
        on_activity(PersonalActivity::looking_up(None));
        let mut list = match all_materials_with_files(&self.notebook, &self.files).await {
            Ok(list) => list,
            Err(err) => return map_store_error(err, &self.turn_id, MATERIALS),
        };
        let totals = match self.notebook.material_totals().await {
            Ok(totals) => totals,
            Err(err) => return map_store_error(err, &self.turn_id, MATERIALS),
        };
        list.materials.retain(|material: &TrainingMaterial| {
            status.is_none_or(|status| material.status == status)
                && is_group_name(material.source.as_deref(), args.source.as_deref())
                && is_group_name(material.series.as_deref(), args.series.as_deref())
        });
        // By creation within a status, so an edit between two pages moves nothing.
        for group in list.materials.chunk_by_mut(|a, b| a.status == b.status) {
            group.sort_by(|a, b| {
                b.created_at
                    .total_cmp(&a.created_at)
                    .then_with(|| a.id.cmp(&b.id))
            });
        }
        let total = list.materials.len();
        let offset = args.offset as usize;
        list.materials = list
            .materials
            .into_iter()
            .skip(offset)
            .take(MAX_MATERIALS_PER_CALL)
            .collect();
        if list.materials.is_empty() {
            return Ok(bound_tool_result(
                MATERIALS_RESULT_TAG,
                &format!("No materials at this offset ({total} in all)."),
            ));
        }
        let lines = format_material_lines(&list, &totals, usize::MAX);
        let files_line = if list.files_unavailable {
            format!("\n{ATTACHED_FILES_UNREADABLE_LINE}")
        } else {
            String::new()
        };
        Ok(paged_tool_result(
            MATERIALS_RESULT_TAG,
            "",
            &lines,
            offset,
            total,
            &files_line,
        ))
    }

    async fn run_reviews(
        &self,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        let args: ReviewsArgs = match tool_arguments(
            arguments,
            "expected { period: 'week' | 'month', limit?: 1..4 }.",
        ) {
            Ok(args) => args,
            Err(refusal) => return Ok(refusal),
        };
        let period_kind = match args.period.as_str() {
            "week" => TrainingReviewPeriodKind::Week,
            "month" => TrainingReviewPeriodKind::Month,
            _ => {
                return Ok(error_result(
                    "Invalid arguments: period must be 'week' or 'month'.",
                ))
            }
        };
        let limit = args.limit.unwrap_or(MAX_REVIEWS_PER_CALL);
        if !(1..=MAX_REVIEWS_PER_CALL).contains(&limit) {
            return Ok(error_result(
                "Invalid arguments: limit must be between 1 and 4.",
            ));
        }
        on_activity(PersonalActivity::looking_up(None));
        match self
            .notebook
            .list_training_reviews_by_kind(period_kind, limit)
            .await
        {
            Ok(reviews) if reviews.is_empty() => Ok(format!(
                "No {} reviews found.",
                if period_kind == TrainingReviewPeriodKind::Week {
                    "weekly"
                } else {
                    "monthly"
                }
            )),
            Ok(reviews) => {
                let formatted: Vec<String> = reviews
                    .iter()
                    .map(|r| format_training_review(r, ReviewFormat::Tool))
                    .collect();
                Ok(bound_tool_result(
                    "reviews_result",
                    &formatted.join("\n\n---\n\n"),
                ))
            }
            Err(err) => map_store_error(err, &self.turn_id, REVIEWS),
        }
    }

    async fn run_write_note(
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

    async fn run_change_note(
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

    async fn run_archive_note(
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

    async fn run_update_profile(
        &self,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        let args: UpdateProfileArgs = match tool_arguments(
            arguments,
            &format!(
                "expected {{ field: one of {}, text: string }}. Nothing was \
                 changed.",
                profile_field_names()
            ),
        ) {
            Ok(args) => args,
            Err(refusal) => return Ok(refusal),
        };
        let Some(field) = ProfileField::parse_short(&args.field) else {
            return Ok(error_result(&format!(
                "Refused: update_profile has no field {:?}. Its fields are {}; the chess \
                 background is written with save_background. Nothing was changed.",
                args.field,
                profile_field_names()
            )));
        };
        if let Err(problem) = validate_profile_text(field, &args.text) {
            return Ok(profile_text_refusal(field, problem));
        }
        on_activity(PersonalActivity::noting(Some(field.label())));
        match self
            .notebook
            .coach_update_profile(self.turn_id.clone(), field, args.text)
            .await
        {
            Ok(change_id) => Ok(json!({
                "status": "changed", "field": field.as_str(), "change_id": change_id,
            })
            .to_string()),
            Err(err) => map_write_store_error(err, WriteOp::Modify, &self.turn_id, UPDATE_PROFILE),
        }
    }

    async fn run_save_background(
        &self,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        let args: SaveBackgroundArgs = match tool_arguments(
            arguments,
            "expected { mode: 'replace' | 'append' | 'edit', text?: 'passage' | 'composed' | \
             'whole_message', from?: 'player' | 'coach', message?: integer, begins_with?, \
             ends_with?, body?, version?: integer, player_agreed?: boolean }.",
        ) {
            Ok(args) => args,
            Err(refusal) => return Ok(refusal),
        };
        let write = match background_write(&self.copy_messages, args) {
            Ok(write) => write,
            Err(refusal) => return Ok(refusal),
        };
        let field = ProfileField::Background;
        on_activity(PersonalActivity::noting(Some(field.label())));
        match self
            .notebook
            .coach_save_background(self.turn_id.clone(), write)
            .await
        {
            Ok(BackgroundSave::Saved {
                chars,
                version,
                change_id,
            }) => Ok(json!({
                "status": "saved",
                "field": field.as_str(),
                "characters": chars,
                "version": version,
                "change_id": change_id,
            })
            .to_string()),
            Ok(BackgroundSave::AlreadyThere) => Ok(error_result(
                "Refused: the background already holds this text. Nothing was changed.",
            )),
            Ok(BackgroundSave::NeedsAgreement) => Ok(error_result(
                "Refused: this replaces or removes saved text. Show the player the new text and \
                 save it with player_agreed after they approved it. Nothing was changed.",
            )),
            Ok(BackgroundSave::NotTheReadVersion) => Ok(error_result(
                "Refused: version is missing, or the background changed since you read that \
                 version. Nothing was changed. Read it again with read_background, bring what is \
                 new in it into your draft, and show the player the draft again if it changed.",
            )),
            Ok(BackgroundSave::NoSuchPassage(reason)) => Ok(error_result(&format!(
                "Refused: {reason}. Nothing was changed."
            ))),
            Ok(BackgroundSave::TooLong { chars }) => Ok(error_result(&format!(
                "Refused: the background would hold {chars} characters, more than \
                 {MAX_BACKGROUND_CHARS}. Nothing was changed. Offer the player a shorter, \
                 consolidated version."
            ))),
            Ok(BackgroundSave::Empty) => Ok(error_result(
                "Refused: the background would hold no text. Nothing was changed. The player can \
                 clear it on the Profile page.",
            )),
            Err(NotebookError::InvalidInput) => Ok(error_result(
                "Refused: the background could not be saved as given.",
            )),
            Err(err) => map_write_store_error(err, WriteOp::Modify, &self.turn_id, SAVE_BACKGROUND),
        }
    }

    /// Reads the player's chess background from a character offset (step 21, B).
    async fn run_read_background(
        &self,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        let args: ReadBackgroundArgs = match tool_arguments(
            arguments,
            &format!("expected {{ offset?: integer from 0 to {MAX_BACKGROUND_CHARS} }}."),
        ) {
            Ok(args) => args,
            Err(refusal) => return Ok(refusal),
        };
        on_activity(PersonalActivity::looking_up(None));
        let profile = match self.notebook.get_player_profile().await {
            Ok(profile) => profile,
            Err(err) => return map_store_error(err, &self.turn_id, READ_BACKGROUND),
        };
        let Some(background) = profile
            .fields
            .into_iter()
            .find(|value| value.field == ProfileField::Background)
        else {
            return Ok(json!({ "status": "none", "message": "The player has not saved a chess background." }).to_string());
        };
        let total = background.text.chars().count();
        let Some((text, next_offset)) = background_page(&background.text, args.offset) else {
            return Ok(error_result(&format!(
                "Invalid offset {}: the background holds {total} characters.",
                args.offset
            )));
        };
        let mut body = format!(
            "{BACKGROUND_VERSION_LINE}{}\nCharacters {} of {total}",
            background_version(&background),
            args.offset
        );
        if let Some(next) = next_offset {
            body.push_str(&format!("; more from next_offset {next}"));
        }
        body.push_str(":\n");
        body.push_str(&prompt::fenced("player_background", text));
        Ok(bound_tool_result("background", &body))
    }

    /// Reads the player's whole training plan, which the briefing may cut. Its bounds
    /// (`notebook/training.rs`) keep it within one result.
    async fn run_read_training_plan(
        &self,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        if let Err(refusal) = tool_arguments::<ReadTrainingPlanArgs>(
            arguments,
            "read_training_plan takes none; send {}.",
        ) {
            return Ok(refusal);
        }
        on_activity(PersonalActivity::looking_up(None));
        match self.notebook.get_training_plan().await {
            Ok(TrainingPlanState { plan: None, .. }) => Ok("No training plan saved.".to_owned()),
            Ok(TrainingPlanState {
                plan: Some(plan), ..
            }) => Ok(bound_tool_result(PLAN_TAG, &format_training_plan(&plan))),
            Err(err) => map_store_error(err, &self.turn_id, READ_TRAINING_PLAN),
        }
    }

    /// Creates a training material, optionally with text copied from the running conversation or
    /// composed by the Coach as its file (step 21, C). The material and its change record are
    /// written first; a file that cannot be stored takes both back again.
    async fn run_create_material(
        &self,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        let args: CreateMaterialArgs = match tool_arguments(
            arguments,
            "expected { title, kind?, area?, source?, series?, status?, note?, text?: \
             'whole_message' | 'passage' | 'composed', from?: 'player' | 'coach', message?: \
             integer, begins_with?, ends_with?, body? }.",
        ) {
            Ok(args) => args,
            Err(refusal) => return Ok(refusal),
        };
        let text = match material_text(
            &self.copy_messages,
            args.text,
            args.from,
            args.message,
            args.begins_with.as_deref(),
            args.ends_with.as_deref(),
            args.body.as_deref(),
        ) {
            Ok(text) => text,
            Err(refusal) => return Ok(refusal),
        };
        let names_an_area = args
            .area
            .as_deref()
            .is_some_and(|name| !name.trim().is_empty());
        let areas: Vec<(String, String)> = if names_an_area {
            match self.notebook.get_training_plan().await {
                Ok(state) => state
                    .plan
                    .map(|plan| plan.areas.into_iter().map(|a| (a.id, a.name)).collect())
                    .unwrap_or_default(),
                Err(err) => return map_store_error(err, &self.turn_id, CREATE_MATERIAL),
            }
        } else {
            Vec::new()
        };
        let area_id = match resolve_area(&areas, args.area.as_deref()) {
            Ok(area) => area.map(|(id, _)| id),
            Err(refusal) => return Ok(refusal),
        };
        let status = match args.status.as_deref().map_or(Ok(None), parse_status) {
            Ok(status) => status.unwrap_or(TrainingMaterialStatus::Library),
            Err(refusal) => return Ok(refusal),
        };
        on_activity(PersonalActivity::noting(Some(args.title.trim())));
        let created = match self
            .notebook
            .coach_create_material(CoachCreateMaterialInput {
                turn_id: self.turn_id.clone(),
                title: args.title,
                kind: args.kind,
                area_id,
                note: args.note.unwrap_or_default(),
                source: args.source,
                series: args.series,
                status: Some(status),
            })
            .await
        {
            Ok(created) => created,
            Err(NotebookError::InvalidInput) => {
                return Ok(error_result(
                    "Refused: the title, kind, source, series or note exceeds the bounds of a training material, \
                     or the area no longer exists.",
                ))
            }
            Err(NotebookError::Full) => {
                return Ok(error_result(&format!(
                    "Refused: at most {MAX_COACH_CHANGES_PER_TURN} notebook changes are allowed \
                         in one turn, or the player already has the most training materials Studio \
                         keeps (500)."
                )))
            }
            Err(err) => {
                return map_write_store_error(err, WriteOp::Create, &self.turn_id, CREATE_MATERIAL)
            }
        };
        let material = created.material;
        let Some(text) = text else {
            return Ok(json!({
                "status": "created",
                "id": material.id,
                "title": material.title,
                "change_id": created.change_id,
            })
            .to_string());
        };
        // The file store and, on its failure, the take-back run in their own task, so a turn that
        // is cancelled meanwhile cannot leave a material without its text (step 21, C).
        let files = Arc::clone(&self.files);
        let notebook = Arc::clone(&self.notebook);
        let turn_id = self.turn_id.clone();
        let change_id = created.change_id.clone();
        let material_id = material.id.clone();
        let name = format!("{}.txt", material.title);
        let logged_material = material.id.clone();
        let stored = tokio::spawn(async move {
            let parts = parts_from_text(&text, MaterialFileKind::Text);
            let source_bytes = text.len() as u64;
            match files.store_file(material_id.clone(), name, source_bytes, parts).await {
                Ok(info) => Ok(info),
                Err(error) => {
                    let taken_back = notebook
                        .coach_discard_material(change_id, material_id.clone())
                        .await;
                    if let Err(discard) = &taken_back {
                        log::warn!(
                            "personal_coach: material {material_id} kept without its text (turn_id={turn_id}): {discard:?}"
                        );
                    }
                    Err((error, taken_back.is_ok()))
                }
            }
        })
        .await;
        match stored {
            Ok(Ok(info)) => Ok(json!({
                "status": "created",
                "id": material.id,
                "title": material.title,
                "file_parts": info.parts,
                "change_id": created.change_id,
            })
            .to_string()),
            Ok(Err((MaterialStoreError::Cancelled, true))) => Err(CoachError::Cancelled),
            Ok(Err((error, true))) => {
                log::warn!(
                    "personal_coach: material {logged_material} taken back, its text was not stored (turn_id={}): {}",
                    self.turn_id,
                    error.category()
                );
                Ok(error_result(
                    "The material's text could not be stored, so no material was created.",
                ))
            }
            Ok(Err((_, false))) => Ok(json!({
                "error": "The material was created, but its text could not be stored. Tell the \
                          player; the material can be undone, or they attach the text as a file.",
                "change_id": created.change_id,
            })
            .to_string()),
            Err(join) => {
                log::error!(
                    "personal_coach: material {logged_material} store task failed (turn_id={}): {join}",
                    self.turn_id
                );
                Ok(json!({
                    "error": "The material's text could not be stored. Tell the player; the \
                              material can be undone.",
                    "change_id": created.change_id,
                })
                .to_string())
            }
        }
    }

    /// Checks a task proposal against today, the plan's areas and the player's materials, and keeps
    /// it for the answer. Stores nothing. An invalid call keeps an earlier valid proposal.
    async fn run_propose_tasks(&mut self, arguments: &str) -> Result<String, CoachError> {
        let args: ProposeTasksArgs = match tool_arguments(
            arguments,
            "expected { reason, tasks: [{ date: 'YYYY-MM-DD', title, minutes?, area?, \
             material_id?, activity? }] }.",
        ) {
            Ok(args) => args,
            Err(refusal) => return Ok(refusal),
        };
        let reason = args.reason.trim();
        if reason.is_empty() || reason.chars().count() > MAX_PROPOSAL_REASON_CHARS {
            return Ok(error_result(&format!(
                "Invalid arguments: reason must be 1 to {MAX_PROPOSAL_REASON_CHARS} characters."
            )));
        }
        if args.tasks.is_empty() || args.tasks.len() > MAX_PROPOSED_TASKS {
            return Ok(error_result(&format!(
                "Invalid arguments: propose 1 to {MAX_PROPOSED_TASKS} tasks."
            )));
        }
        let last_day = self
            .today
            .checked_add_days(chrono::Days::new(MAX_PROPOSED_TASK_DAYS_AHEAD))
            .unwrap_or(self.today);
        for task in &args.tasks {
            let Some(day) = parse_calendar_date(&task.date) else {
                return Ok(error_result(&format!(
                    "Invalid task date {:?}: use YYYY-MM-DD.",
                    task.date
                )));
            };
            if day < self.today || day > last_day {
                return Ok(error_result(&format!(
                    "Invalid task date {}: tasks go from today ({}) to {}.",
                    task.date, self.today, last_day
                )));
            }
            let title = task.title.trim();
            if title.is_empty()
                || title.chars().count() > MAX_TASK_TITLE_CHARS
                || title.chars().any(char::is_control)
            {
                return Ok(error_result(&format!(
                    "Invalid task title: 1 to {MAX_TASK_TITLE_CHARS} characters on one line."
                )));
            }
            if task
                .minutes
                .is_some_and(|m| !(1..=MAX_PROPOSED_TASK_MINUTES).contains(&m))
            {
                return Ok(error_result(&format!(
                    "Invalid task minutes: 1 to {MAX_PROPOSED_TASK_MINUTES}, or leave them out."
                )));
            }
        }

        // The plan's areas, matched by name; the materials, by identifier.
        let names_an_area = args.tasks.iter().any(|t| {
            t.area
                .as_deref()
                .is_some_and(|name| !name.trim().is_empty())
        });
        let areas: Vec<(String, String)> = if names_an_area {
            match self.notebook.get_training_plan().await {
                Ok(state) => state
                    .plan
                    .map(|plan| plan.areas.into_iter().map(|a| (a.id, a.name)).collect())
                    .unwrap_or_default(),
                Err(NotebookError::Cancelled) => return Err(CoachError::Cancelled),
                Err(err) => {
                    log::warn!(
                        "personal_coach: tool store read failed (turn_id={}, tool={PROPOSE_TASKS}, part=training_plan): {err:?}",
                        self.turn_id
                    );
                    return Ok(error_result(
                        "The training plan could not be read; propose the tasks without areas.",
                    ));
                }
            }
        } else {
            Vec::new()
        };
        let materials = if args.tasks.iter().all(|t| t.material_id.is_none()) {
            HashMap::new()
        } else {
            match self.notebook.material_titles().await {
                Ok(titles) => titles,
                Err(NotebookError::Cancelled) => return Err(CoachError::Cancelled),
                Err(err) => {
                    log::warn!(
                        "personal_coach: tool store read failed (turn_id={}, tool={PROPOSE_TASKS}, part=materials): {err:?}",
                        self.turn_id
                    );
                    return Ok(error_result(
                        "The materials could not be read; propose the tasks without materials.",
                    ));
                }
            }
        };

        let mut tasks = Vec::with_capacity(args.tasks.len());
        for task in args.tasks {
            let area = match resolve_area(&areas, task.area.as_deref()) {
                Ok(area) => area,
                Err(refusal) => return Ok(refusal),
            };
            let material = match task.material_id {
                None => None,
                Some(id) => match materials.get(&id) {
                    Some(title) => Some((id, title.clone())),
                    None => {
                        return Ok(error_result(&format!(
                            "Unknown material_id {id:?}: use an identifier from the briefing or the materials tool, or leave it out."
                        )))
                    }
                },
            };
            let activity = match task.activity.as_deref() {
                None => None,
                Some(key) => match crate::coach::practice_sessions::PracticeSurface::from_key(key) {
                    Some(surface) => Some(surface),
                    None => {
                        return Ok(error_result(&format!(
                            "Unknown activity {key:?}: use one of practice, chessriddle, offline_puzzles, endgames, coordinates, or leave it out."
                        )))
                    }
                },
            };
            tasks.push(ProposedTask {
                activity,
                date: task.date,
                title: task.title.trim().to_owned(),
                minutes: task.minutes,
                area_id: area.as_ref().map(|(id, _)| id.clone()),
                area_name: area.map(|(_, name)| name),
                material_id: material.as_ref().map(|(id, _)| id.clone()),
                material_title: material.map(|(_, title)| title),
            });
        }
        tasks.sort_by(|a, b| a.date.cmp(&b.date));
        let count = tasks.len();
        self.tasks_proposal = Some(PersonalTasksProposal {
            reason: reason.to_owned(),
            tasks,
        });
        Ok(json!({ "status": "proposed", "tasks": count }).to_string())
    }

    fn run_propose_plan(&mut self, arguments: &str) -> Result<String, CoachError> {
        let args: ProposePlanArgs = match tool_arguments(
            arguments,
            "expected { goal?, note?, areas?: [{ name, weekly_target_minutes? }], \
             weekly_questions?, monthly_questions? }.",
        ) {
            Ok(args) => args,
            Err(refusal) => return Ok(refusal),
        };
        let proposal = match validate_plan_proposal(args) {
            Ok(proposal) => proposal,
            Err(err_json) => return Ok(err_json),
        };
        let areas = proposal.areas.len();
        let weekly_questions = proposal.weekly_questions.len();
        let monthly_questions = proposal.monthly_questions.len();
        self.plan_proposal = Some(proposal);
        Ok(json!({
            "status": "proposed",
            "areas": areas,
            "weekly_questions": weekly_questions,
            "monthly_questions": monthly_questions,
        })
        .to_string())
    }
}

#[async_trait]
impl ToolExecutor<PersonalActivity> for PersonalTools {
    async fn execute(
        &mut self,
        call: &ToolCall,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        match call.name.as_str() {
            SEARCH_NOTEBOOK => self.run_search_notebook(&call.arguments, on_activity).await,
            READ_NOTEBOOK => self.run_read_notebook(&call.arguments, on_activity).await,
            TRAINING_LOG => self.run_training_log(&call.arguments, on_activity).await,
            REVIEWS => self.run_reviews(&call.arguments, on_activity).await,
            MATERIALS => self.run_materials(&call.arguments, on_activity).await,
            WRITE_NOTE => self.run_write_note(&call.arguments, on_activity).await,
            CHANGE_NOTE => self.run_change_note(&call.arguments, on_activity).await,
            ARCHIVE_NOTE => self.run_archive_note(&call.arguments, on_activity).await,
            UPDATE_PROFILE => self.run_update_profile(&call.arguments, on_activity).await,
            SAVE_BACKGROUND => self.run_save_background(&call.arguments, on_activity).await,
            READ_BACKGROUND => self.run_read_background(&call.arguments, on_activity).await,
            READ_TRAINING_PLAN => {
                self.run_read_training_plan(&call.arguments, on_activity)
                    .await
            }
            CREATE_MATERIAL => self.run_create_material(&call.arguments, on_activity).await,
            PROPOSE_PLAN => self.run_propose_plan(&call.arguments),
            PROPOSE_TASKS => self.run_propose_tasks(&call.arguments).await,
            _ => Ok(error_result("Unknown tool.")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Area 3: every task and date line carries the id `write_calendar` names it by, and the
    /// Coach's own items say so.
    #[test]
    fn calendar_lines_carry_the_ids_write_calendar_names() {
        use crate::coach::notebook::calendar::{
            CalendarEvent, CalendarEventKind, CalendarOccurrence, CalendarRange, TrainingTask,
        };
        let task = TrainingTask {
            id: "task-1".into(),
            date: "2026-12-17".into(),
            title: "Calculation".into(),
            minutes: Some(30),
            area_id: None,
            area_name: None,
            material_id: None,
            material_title: None,
            done: false,
            comment: String::new(),
            series_id: None,
            coach_written: true,
            created_at: 0.0,
            updated_at: 0.0,
            activity: None,
            logged_minutes: None,
        };
        let event = CalendarEvent {
            id: "event-1".into(),
            kind: CalendarEventKind::Club,
            title: "Club evening".into(),
            start_date: "2026-12-16".into(),
            end_date: "2026-12-16".into(),
            start_time: None,
            end_time: None,
            location: String::new(),
            note: String::new(),
            repeat_weekly: false,
            repeat_until: None,
            skipped_days: Vec::new(),
            coach_written: false,
            created_at: 0.0,
            updated_at: 0.0,
        };
        let [dates, tasks] = calendar_log_parts(
            &CalendarRange {
                occurrences: vec![CalendarOccurrence {
                    event_id: "event-1".into(),
                    start_date: "2026-12-16".into(),
                    end_date: "2026-12-16".into(),
                }],
                events: vec![event],
                tasks: vec![task],
                truncated: false,
            },
            usize::MAX,
        );
        let task_line = &tasks.lines[0];
        assert!(task_line.ends_with("(yours) [id task-1]"), "{task_line}");
        let event_line = &dates.lines[0];
        assert!(event_line.ends_with("[id event-1]") && !event_line.contains("(yours)"));
        assert_eq!(dates.heading, "Dates:");
        let [dates, _] = calendar_log_parts(
            &CalendarRange {
                occurrences: Vec::new(),
                events: Vec::new(),
                tasks: Vec::new(),
                truncated: true,
            },
            usize::MAX,
        );
        assert!(dates.heading.contains("more than can be listed"));
    }

    /// f-20261224-64: every outcome of a batch of writes stands in its result, whatever was stored.
    #[test]
    fn a_write_result_keeps_every_outcome_and_leaves_whole_read_backs_out() {
        let item = |index: usize, stored: usize| {
            json!({ "game": format!("g{index}"), "outcome": "written",
                    "change_id": format!("c{index}"), "now": "x".repeat(stored) })
        };
        let parsed = |result: &str| -> Vec<Value> {
            assert!(result.len() <= MAX_KEPT_RESULT_BYTES);
            let json = result
                .strip_prefix("<r>\n")
                .and_then(|rest| rest.strip_suffix("\n</r>"))
                .unwrap();
            let value: Value = serde_json::from_str(json).unwrap();
            value["games"].as_array().unwrap().clone()
        };
        // All fit: nothing is left out.
        let small = vec![item(0, 100), item(1, 100)];
        assert_eq!(
            parsed(&written_items_result("r", "games", "now", small.clone())),
            small
        );
        // The second is too long beside the first, the third fits again. The whole stays short
        // enough for the record the next question carries.
        let items = vec![item(0, 12_000), item(1, 12_000), item(2, 5_000)];
        let shown = parsed(&written_items_result("r", "games", "now", items.clone()));
        assert_eq!(shown[0], items[0]);
        assert_eq!(shown[1]["now"], READ_BACK_LEFT_OUT);
        assert_eq!(shown[1]["change_id"], "c1");
        assert_eq!(shown[2], items[2]);
        // Outcomes too long by themselves are shortened, never dropped.
        let refused: Vec<Value> = (0..40)
            .map(|index| {
                json!({ "title": "ü".repeat(2_000), "outcome": "refused",
                        "reason": format!("Reason {index}: {}", "y".repeat(900)) })
            })
            .collect();
        let shown = parsed(&written_items_result("r", "games", "now", refused));
        assert_eq!(shown.len(), 40);
        assert!(shown[39]["reason"]
            .as_str()
            .unwrap()
            .starts_with("Reason 39"));
    }

    /// Items read by identifier come whole or are named, never cut away at the end.
    #[test]
    fn items_that_do_not_fit_are_named_with_their_identifier() {
        let items: Vec<(String, String)> = [("a", 14_000), ("b", 14_000), ("c", 500)]
            .iter()
            .map(|(id, length)| (id.to_string(), id.repeat(*length)))
            .collect();
        let result = whole_items_result("r", &items);
        assert!(result.len() <= MAX_TOOL_RESULT_BYTES);
        assert!(result.contains(&items[0].1) && result.contains(&items[2].1));
        assert!(!result.contains("bb") && !result.contains("cut to fit"));
        assert!(
            result.contains("would be too long: b. Read them"),
            "{result}"
        );
        // Two that fill the result to its last bytes need no room for that line.
        let exact = [
            ("a".to_owned(), "a".repeat(12_000)),
            ("b".to_owned(), "b".repeat(MAX_TOOL_RESULT_BYTES - 12_020)),
        ];
        assert!(!whole_items_result("r", &exact).contains("Not shown"));
        let both = whole_items_result("r", &items[1..]);
        assert_eq!(
            both,
            format!("<r>\n{}\n\n---\n\n{}\n</r>", items[1].1, items[2].1)
        );
    }

    /// A list of the log takes the room the lists after it do not need, and at least half.
    #[test]
    fn a_log_list_takes_the_room_the_later_ones_leave() {
        let part = |count: usize| LogPart {
            heading: "List:".into(),
            noun: "tasks",
            lines: vec!["x".repeat(99); count],
            days: vec!["2026-12-24".into(); count],
            total: count,
            newest_first: false,
        };
        let shown = |parts: &[LogPart]| -> Vec<usize> {
            pack_log_parts("t", parts, 10_000)
                .iter()
                .map(|text| text.matches(&"x".repeat(99)).count())
                .collect()
        };
        assert_eq!(shown(&[part(80), part(10)]), [80, 10]);
        assert_eq!(shown(&[part(10), part(80)]), [10, 80]);
        let [first, second] = shown(&[part(200), part(200)])[..] else {
            panic!("two lists")
        };
        assert!((45..50).contains(&first) && (45..50).contains(&second));
    }

    /// f-20261224-65: a long period keeps its dates, and what is left out of its tasks and
    /// sessions is named with the day it goes on from.
    #[tokio::test]
    async fn a_long_training_log_keeps_the_dates_and_says_where_the_rest_is() {
        use crate::coach::notebook::{
            calendar::{CalendarEventInput, CalendarEventKind, CreateTrainingTasksInput},
            CreateTrainingSessionNoteInput,
        };
        let (store, _dir) = test_notebook();
        let first = parse_calendar_date("2026-09-01").unwrap();
        let day = |offset: u64| (first + chrono::Days::new(offset)).to_string();
        for offset in 0..90 {
            for title in ["Tactics", "Endgames"] {
                store
                    .create_tasks(CreateTrainingTasksInput {
                        date: day(offset),
                        title: title.into(),
                        minutes: Some(30),
                        area_id: None,
                        material_id: None,
                        repeat: None,
                        activity: None,
                    })
                    .await
                    .unwrap();
            }
            store
                .create_session_note(CreateTrainingSessionNoteInput {
                    date: day(offset),
                    minutes: 30,
                    area_id: None,
                    material_id: None,
                    text: "Rook endings with the king cut off. ".repeat(6),
                    task_id: None,
                })
                .await
                .unwrap();
        }
        store
            .create_event(CalendarEventInput {
                kind: CalendarEventKind::Tournament,
                title: "Autumn Open".into(),
                start_date: day(89),
                end_date: day(89),
                start_time: None,
                end_time: None,
                location: String::new(),
                note: String::new(),
                repeat_weekly: false,
                repeat_until: None,
                skipped_days: Vec::new(),
            })
            .await
            .unwrap();
        let mut tools = tools_of(&store, "turn-1");
        let period = |from: u64, to: u64| json!({ "start_date": day(from), "end_date": day(to) });
        let long = text_of(&mut tools, TRAINING_LOG, period(0, 89)).await;
        assert!(long.len() <= MAX_TOOL_RESULT_BYTES);
        assert!(long.contains("Autumn Open"), "{long}");
        assert!(!long.contains("cut to fit"), "{long}");
        let rest = |items: &str, total: usize| -> (usize, String) {
            let line = long
                .lines()
                .find(|line| line.contains(&format!(" of {total} {items} shown;")))
                .unwrap_or_else(|| panic!("no rest line for {items}: {long}"));
            let shown = line[1..].split(' ').next().unwrap().parse().unwrap();
            let named = line.trim_end_matches(".)").rsplit(' ').next().unwrap();
            (shown, named.to_owned())
        };

        assert!(long.contains("tasks shown; for the rest ask for a shorter period from "));
        assert!(
            long.contains("sessions shown; for the rest ask for a shorter period that ends on ")
        );
        // Tasks run forwards, sessions backwards; the day named is the last one shown.
        let (tasks, from) = rest("tasks", 180);
        assert_eq!(long.matches("- [ ] ").count(), tasks);
        assert_eq!(from, day((tasks as u64 - 1) / 2));
        let (sessions, to) = rest("sessions", 90);
        assert_eq!(long.matches("min, no area)").count(), sessions);
        assert_eq!(to, day(90 - sessions as u64));

        // A week holds everything, without a word about a rest.
        let week = text_of(&mut tools, TRAINING_LOG, period(83, 89)).await;
        assert_eq!(week.matches("- [ ] ").count(), 14);
        assert_eq!(week.matches("min, no area)").count(), 7);
        assert!(
            week.contains("Autumn Open") && !week.contains("shown;"),
            "{week}"
        );

        // A weekly date names the week it leaves out once, not on every line.
        let club = store
            .create_event(CalendarEventInput {
                kind: CalendarEventKind::Club,
                title: "Club night".into(),
                start_date: day(300),
                end_date: day(300),
                start_time: None,
                end_time: None,
                location: String::new(),
                note: String::new(),
                repeat_weekly: true,
                repeat_until: Some(day(328)),
                skipped_days: vec![day(314)],
            })
            .await
            .unwrap();
        let weekly = text_of(&mut tools, TRAINING_LOG, period(300, 328)).await;
        assert_eq!(weekly.matches("Club night").count(), 4, "{weekly}");
        assert_eq!(weekly.matches(&club.id).count(), 4);
        assert_eq!(
            weekly.matches(&format!("left out on {}", day(314))).count(),
            1
        );

        // More sessions than the store hands out are named, also when all of those fit.
        for index in 0..MAX_TRAINING_LOG_SESSIONS + 5 {
            store
                .create_session_note(CreateTrainingSessionNoteInput {
                    date: day(200 + u64::from(index) / 10),
                    minutes: 5,
                    area_id: None,
                    material_id: None,
                    text: String::new(),
                    task_id: None,
                })
                .await
                .unwrap();
        }
        let many = text_of(&mut tools, TRAINING_LOG, period(200, 230)).await;
        assert!(many.contains("(100 of 105 sessions shown;"), "{many}");
        // Its texts are short, so nothing is said about cut ones.
        assert!(!many.contains(CUT_LOG_TEXTS_LINE) && !long.contains(CUT_LOG_TEXTS_LINE));
    }

    /// f-20261224-100: a period whose texts do not fit shows their beginnings and says so, and a
    /// day's own log shows each text and comment whole.
    #[tokio::test]
    async fn the_training_log_shows_long_texts_whole_or_says_that_they_go_on() {
        use crate::coach::notebook::{
            calendar::CreateTrainingTasksInput, CreateTrainingSessionNoteInput, EditBase,
        };
        let (store, _dir) = test_notebook();
        let day = |index: usize| format!("2026-11-{:02}", index + 1);
        let long = |what: &str, index: usize| format!("{}{what} {index} TAIL", "я".repeat(790));
        for index in 0..20 {
            store
                .create_session_note(CreateTrainingSessionNoteInput {
                    date: day(index),
                    minutes: 30,
                    area_id: None,
                    material_id: None,
                    text: long("session", index),
                    task_id: None,
                })
                .await
                .unwrap();
            let task = store
                .create_tasks(CreateTrainingTasksInput {
                    date: day(index),
                    title: "Tactics".into(),
                    minutes: None,
                    area_id: None,
                    material_id: None,
                    repeat: None,
                    activity: None,
                })
                .await
                .unwrap()
                .remove(0);
            store
                .set_task_comment(task.id, long("comment", index), EditBase::Replace)
                .await
                .unwrap();
        }
        let mut tools = tools_of(&store, "turn-1");
        let period =
            |from: usize, to: usize| json!({ "start_date": day(from), "end_date": day(to) });
        let month = text_of(&mut tools, TRAINING_LOG, period(0, 19)).await;
        assert!(month.len() <= MAX_TOOL_RESULT_BYTES);
        assert!(month.contains(CUT_LOG_TEXTS_LINE), "{month}");
        assert!(month.contains('…') && !month.contains("TAIL"), "{month}");
        let one = text_of(&mut tools, TRAINING_LOG, period(7, 7)).await;
        assert!(one.contains(&long("session", 7)), "{one}");
        assert!(one.contains(&long("comment", 7)), "{one}");
        assert!(
            !one.contains(CUT_LOG_TEXTS_LINE) && !one.contains('…'),
            "{one}"
        );
        // A single day with more than fits has no shorter period to ask for.
        for index in 100..115 {
            store
                .create_session_note(CreateTrainingSessionNoteInput {
                    date: day(7),
                    minutes: 5,
                    area_id: None,
                    material_id: None,
                    text: long("session", index),
                    task_id: None,
                })
                .await
                .unwrap();
        }
        let full = text_of(&mut tools, TRAINING_LOG, period(7, 7)).await;
        assert!(
            full.contains(CUT_DAY_TEXTS_LINE) && !full.contains("TAIL"),
            "{full}"
        );
        assert!(!full.contains(CUT_LOG_TEXTS_LINE), "{full}");
    }

    #[test]
    fn propose_plan_is_described_as_a_card_and_no_tool_says_it_is_in_the_editor() {
        let spec = tool_specs()
            .into_iter()
            .find(|spec| spec.name == PROPOSE_PLAN)
            .expect("propose_plan is one of the personal tools");
        assert_eq!(
            spec.description,
            "Propose a training plan. The proposal appears as a card under your answer; the \
             player opens it to review, change and save it. Stores nothing. A later valid call in \
             the same turn replaces the earlier proposal."
        );
        let all = tool_specs()
            .into_iter()
            .chain(crate::coach::personal_games::tool_specs())
            .chain(crate::coach::personal_materials::tool_specs());
        for spec in all {
            assert!(
                !spec.description.contains("in the plan editor"),
                "{}: {}",
                spec.name,
                spec.description
            );
        }
    }

    #[test]
    fn a_passage_runs_from_the_start_of_one_anchor_to_the_end_of_the_other() {
        let message = "Intro. # Chapter\nBody text.\nThe end. Outro.";
        assert_eq!(
            passage_between(message, "# Chapter", "The end."),
            Ok("# Chapter\nBody text.\nThe end.")
        );
        // Identical and forward-overlapping anchors are valid.
        assert_eq!(passage_between(message, "Body", "Body"), Ok("Body"));
        assert_eq!(
            passage_between(message, "Body text", "text."),
            Ok("Body text.")
        );
        // An end anchor ending inside or before the start anchor is refused.
        assert!(passage_between(message, "# Chapter\nBody", "# Chapter").is_err());
        assert!(passage_between(message, "Outro", "Intro").is_err());
        assert!(passage_between(message, "", "Outro").is_err());
        assert!(passage_between(message, &"x".repeat(201), "Outro").is_err());
    }

    #[test]
    fn a_background_page_ends_on_a_character_boundary() {
        assert_eq!(background_page("abc", 0), Some(("abc", None)));
        assert_eq!(background_page("abc", 1), Some(("bc", None)));
        assert_eq!(background_page("abc", 3), None);
        let long = "ä".repeat(MAX_BACKGROUND_READ_BYTES);
        let (page, next) = background_page(&long, 0).unwrap();
        assert_eq!(page.len(), MAX_BACKGROUND_READ_BYTES);
        assert_eq!(next, Some(MAX_BACKGROUND_READ_BYTES / 2));
    }

    fn exchange(question: &str, answer: &str) -> Exchange {
        Exchange {
            question: question.into(),
            lookups: None,
            body: question.into(),
            answer: answer.into(),
        }
    }

    #[test]
    fn picture_note_suffix_is_stripped_from_earlier_player_words() {
        assert_eq!(super::super::strip_picture_note("1.e4"), "1.e4");
        assert_eq!(
            super::super::strip_picture_note(
                "1.e4\n\n(The player attached 1 picture to this question.)"
            ),
            "1.e4"
        );
        assert_eq!(
            super::super::strip_picture_note(
                "1.e4\n\n(The player attached 3 pictures to this question.)"
            ),
            "1.e4"
        );
        // A question of pictures alone holds no words of the player.
        for pictures in 1..=3 {
            let alone = super::super::with_picture_note("", pictures);
            assert!(alone.starts_with("(The player attached "), "{alone}");
            assert_eq!(super::super::strip_picture_note(&alone), "");
        }
    }

    #[test]
    fn copyable_messages_are_newest_first_player_then_each_exchange_coach_then_player() {
        let pictured = "oldest\n\n(The player attached 1 picture to this question.)";
        let messages = copyable_messages(
            "now",
            &[
                exchange(pictured, "c-old"),
                exchange("newest-done", &crate::coach::with_stopped_note("c-new")),
                exchange("failed", &crate::coach::with_failed_note("c-failed")),
                exchange("wordless", &crate::coach::with_failed_note("")),
            ],
        );
        assert_eq!(
            messages
                .iter()
                .map(|m| (m.speaker, m.text.as_str()))
                .collect::<Vec<_>>(),
            vec![
                (CopySpeaker::Player, "now"),
                (CopySpeaker::Coach, ""),
                (CopySpeaker::Player, "wordless"),
                (CopySpeaker::Coach, "c-failed"),
                (CopySpeaker::Player, "failed"),
                (CopySpeaker::Coach, "c-new"),
                (CopySpeaker::Player, "newest-done"),
                (CopySpeaker::Coach, "c-old"),
                (CopySpeaker::Player, "oldest"),
            ]
        );
    }

    #[test]
    fn passage_takes_the_first_matching_message_and_refuses_duplicate_anchors_there() {
        let messages = copyable_messages(
            "this turn has none of the anchors",
            &[
                exchange("unique foo then bar here", "c-old"),
                exchange("foo twice foo then bar", "c-new"),
            ],
        );
        let err = material_text(
            &messages,
            Some(TextSource::Passage),
            Some(CopySpeaker::Player),
            None,
            Some("foo"),
            Some("bar"),
            None,
        )
        .unwrap_err();
        assert!(err.contains("more than once"), "{err}");
        assert_eq!(
            material_text(
                &messages,
                Some(TextSource::Passage),
                Some(CopySpeaker::Player),
                None,
                Some("unique foo"),
                Some("bar here"),
                None,
            )
            .unwrap()
            .as_deref(),
            Some("unique foo then bar here")
        );
        let empty_anchor = material_text(
            &messages,
            Some(TextSource::Passage),
            Some(CopySpeaker::Player),
            None,
            Some(""),
            Some("bar"),
            None,
        )
        .unwrap_err();
        assert!(
            empty_anchor.contains("each anchor holds 1 to 200 characters"),
            "{empty_anchor}"
        );
        let long_anchor = material_text(
            &messages,
            Some(TextSource::Passage),
            Some(CopySpeaker::Player),
            None,
            Some(&"x".repeat(201)),
            Some("bar"),
            None,
        )
        .unwrap_err();
        assert!(
            long_anchor.contains("each anchor holds 1 to 200 characters"),
            "{long_anchor}"
        );
    }

    #[test]
    fn whole_message_counts_back_on_the_filtered_list() {
        let messages = copyable_messages(
            "now",
            &[
                exchange("p-old", "c-old"),
                exchange("p-mid", "c-mid"),
                exchange("p-new", "c-new"),
            ],
        );
        assert_eq!(
            material_text(
                &messages,
                Some(TextSource::WholeMessage),
                Some(CopySpeaker::Player),
                Some(2),
                None,
                None,
                None,
            )
            .unwrap()
            .as_deref(),
            Some("p-mid")
        );
        let coach = material_text(
            &messages,
            Some(TextSource::WholeMessage),
            Some(CopySpeaker::Coach),
            None,
            None,
            None,
            None,
        )
        .unwrap_err();
        assert!(coach.contains("without message"), "{coach}");
        assert_eq!(
            material_text(
                &messages,
                Some(TextSource::WholeMessage),
                Some(CopySpeaker::Coach),
                Some(0),
                None,
                None,
                None,
            )
            .unwrap()
            .as_deref(),
            Some("c-new")
        );
        let missing = material_text(
            &messages,
            Some(TextSource::WholeMessage),
            Some(CopySpeaker::Coach),
            Some(9),
            None,
            None,
            None,
        )
        .unwrap_err();
        assert!(missing.contains("no message at that index"), "{missing}");
        assert_eq!(
            material_text(
                &messages,
                Some(TextSource::Passage),
                Some(CopySpeaker::Coach),
                None,
                Some("c-mid"),
                Some("c-mid"),
                None,
            )
            .unwrap()
            .as_deref(),
            Some("c-mid")
        );
        let empty_coach = material_text(
            &copyable_messages("now", &[]),
            Some(TextSource::Passage),
            Some(CopySpeaker::Coach),
            None,
            Some("now"),
            Some("now"),
            None,
        )
        .unwrap_err();
        assert!(
            empty_coach.contains("no message of the Coach"),
            "{empty_coach}"
        );
        let split = material_text(
            &messages,
            Some(TextSource::Passage),
            None,
            None,
            Some("p-new"),
            Some("c-old"),
            None,
        )
        .unwrap_err();
        assert!(split.contains("not in the same message"), "{split}");
        let ends_missing = material_text(
            &messages,
            Some(TextSource::Passage),
            Some(CopySpeaker::Player),
            None,
            Some("p-new"),
            Some("absent-end"),
            None,
        )
        .unwrap_err();
        assert!(
            ends_missing.contains("ends_with is not in the message"),
            "{ends_missing}"
        );
    }

    #[test]
    fn composed_body_is_bounded_at_the_note_limit() {
        let ok = "x".repeat(MAX_BODY_BYTES);
        assert_eq!(
            material_text(
                &[],
                Some(TextSource::Composed),
                None,
                None,
                None,
                None,
                Some(&ok),
            )
            .unwrap()
            .as_deref(),
            Some(ok.as_str())
        );
        let over = "x".repeat(MAX_BODY_BYTES + 1);
        let err = material_text(
            &[],
            Some(TextSource::Composed),
            None,
            None,
            None,
            None,
            Some(&over),
        )
        .unwrap_err();
        assert!(err.contains("16 KiB"), "{err}");
        for (body, needle) in [
            (None, "needs body"),
            (Some(""), "16 KiB"),
            (Some("   "), "the text is empty"),
            (Some("a\0b"), "16 KiB"),
        ] {
            let err = material_text(
                &[],
                Some(TextSource::Composed),
                None,
                None,
                None,
                None,
                body,
            )
            .unwrap_err();
            assert!(err.contains(needle), "{err} missing {needle}");
        }
        for (source, from, message, begins, ends, body, needle) in [
            (None, None, None, None, None, Some("takeaway"), "need text"),
            (
                Some(TextSource::Passage),
                None,
                Some(2),
                Some("a"),
                Some("b"),
                None,
                "begins_with and ends_with",
            ),
            (
                Some(TextSource::Composed),
                Some(CopySpeaker::Player),
                None,
                None,
                None,
                Some("takeaway"),
                "composed text uses body only",
            ),
            (
                Some(TextSource::WholeMessage),
                None,
                None,
                Some("a"),
                None,
                Some("body"),
                "whole_message does not take body or anchors",
            ),
        ] {
            let err = material_text(&[], source, from, message, begins, ends, body).unwrap_err();
            assert!(err.contains(needle), "{err} missing {needle}");
        }
        assert_eq!(
            material_text(&[], None, None, None, None, None, None).unwrap(),
            None
        );
    }

    fn test_notebook() -> (Arc<NotebookStore>, tempfile::TempDir) {
        use std::sync::atomic::{AtomicI64, Ordering};
        let dir = tempfile::tempdir().unwrap();
        let counter = Arc::new(AtomicI64::new(1_700_000_000_000));
        let clock = Arc::new(move || counter.fetch_add(1_000, Ordering::SeqCst));
        let store = NotebookStore::for_test(
            crate::infra::path_authority::AppDataDir::for_test(dir.path()),
            true,
            crate::coach::notebook::MAX_ENTRIES,
            clock,
        );
        (store, dir)
    }

    fn call(name: &str, arguments: serde_json::Value) -> ToolCall {
        ToolCall {
            id: "c".into(),
            name: name.into(),
            arguments: arguments.to_string(),
            extra_content: None,
        }
    }

    async fn tool_json(
        tools: &mut PersonalTools,
        name: &str,
        arguments: serde_json::Value,
    ) -> serde_json::Value {
        let out = tools
            .execute(&call(name, arguments), &mut |_| {})
            .await
            .unwrap();
        serde_json::from_str(&out).unwrap()
    }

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

    fn tools_of(store: &Arc<NotebookStore>, turn: &str) -> PersonalTools {
        PersonalTools::new(
            Arc::clone(store),
            Arc::new(MaterialFileStore::new()),
            turn.into(),
        )
    }

    async fn briefing_of(store: &Arc<NotebookStore>) -> String {
        crate::coach::personal_briefing::build_briefing(
            store,
            &MaterialFileStore::new(),
            chrono::NaiveDate::from_ymd_opt(2026, 12, 24).unwrap(),
            "en-US",
            &crate::coach::personal::PersonalGamesDigest::None,
        )
        .await
        .unwrap()
    }

    async fn text_of(
        tools: &mut PersonalTools,
        name: &str,
        arguments: serde_json::Value,
    ) -> String {
        tools
            .execute(&call(name, arguments), &mut |_| {})
            .await
            .unwrap()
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

    /// f-20261224-68: a full week in the whole briefing: both weeks' own totals come first.
    #[tokio::test]
    async fn twenty_sessions_this_week_leave_last_weeks_totals_in_the_briefing() {
        let (store, _dir) = test_notebook();
        for (date, count) in [("2026-12-22", 20), ("2026-12-16", 2)] {
            for i in 0..count {
                store
                    .create_session_note(crate::coach::notebook::CreateTrainingSessionNoteInput {
                        date: date.into(),
                        minutes: 10,
                        area_id: None,
                        material_id: None,
                        text: format!("{i:02} {}", "s".repeat(120)),
                        task_id: None,
                    })
                    .await
                    .unwrap();
            }
        }
        let briefing = briefing_of(&store).await;
        let place = |text: &str| {
            briefing
                .find(text)
                .unwrap_or_else(|| panic!("{text} is missing: {briefing}"))
        };
        let this_week =
            place("This week (2026-12-21 to 2026-12-27): 200 min logged across 20 session(s)");
        let last_week =
            place("Last week (2026-12-14 to 2026-12-20): 20 min logged across 2 session(s)");
        let newest = place("- 2026-12-22 (10 min, no area): 19 s");
        assert!(this_week < last_week && last_week < newest);
        assert!(!briefing.contains("- 2026-12-16"));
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

    /// f-20261224-68: the briefing keeps the areas and questions of a plan with a long note, and
    /// one tool returns the whole plan, also at all its bounds.
    #[tokio::test]
    async fn a_long_plan_note_leaves_areas_and_questions_and_reads_whole() {
        use crate::coach::notebook::{EditBase, SaveTrainingAreaInput, SaveTrainingPlanInput};
        let (store, _dir) = test_notebook();
        let mut tools = tools_of(&store, "turn-1");
        assert_eq!(
            text_of(&mut tools, READ_TRAINING_PLAN, json!({})).await,
            "No training plan saved."
        );
        let plan = |areas: Vec<String>, questions: Vec<String>, goal: String, note: String| {
            SaveTrainingPlanInput {
                goal,
                note,
                first_weekday: 1,
                areas: areas
                    .into_iter()
                    .map(|name| SaveTrainingAreaInput {
                        id: None,
                        name,
                        weekly_target_minutes: Some(MAX_WEEKLY_TARGET_MINUTES),
                    })
                    .collect(),
                weekly_questions: questions.clone(),
                monthly_questions: questions,
            }
        };
        let numbered = |name: &str, count: usize| -> Vec<String> {
            (0..count).map(|i| format!("{name} {i}")).collect()
        };
        let note = format!("{} END", "д".repeat((MAX_PLAN_NOTE_BYTES - 4) / 2));
        store
            .save_training_plan(
                plan(
                    numbered("Area", 5),
                    numbered("Question", 2),
                    "Reach 1800".into(),
                    note.clone(),
                ),
                EditBase::Replace,
            )
            .await
            .unwrap();
        let briefing = briefing_of(&store).await;
        for kept in [
            "First weekday of week: Monday",
            "- Area 4: 10080 min/week",
            "Weekly review questions:\n- Question 0\n- Question 1",
            "Monthly review questions:\n- Question 0\n- Question 1",
            "Goal: Reach 1800",
            "read all of it with read_training_plan.)\n</training_plan>",
        ] {
            assert!(briefing.contains(kept), "{kept} is missing");
        }
        assert!(!briefing.contains("END"));
        let whole = text_of(&mut tools, READ_TRAINING_PLAN, json!({})).await;
        assert!(whole.contains(&format!("Note: {note}\n</training_plan>")));
        let refused = tool_json(&mut tools, READ_TRAINING_PLAN, json!({ "offset": 1 })).await;
        assert!(refused["error"].as_str().unwrap().contains("takes none"));

        // Every text at its bound, in characters of four bytes.
        let widest = |tail: usize, chars: usize| format!("{}{tail:02}", "🙂".repeat(chars - 2));
        store
            .save_training_plan(
                plan(
                    (0..MAX_TRAINING_AREAS)
                        .map(|i| widest(i, MAX_TRAINING_AREA_NAME_CHARS))
                        .collect(),
                    (0..MAX_REVIEW_QUESTIONS_PER_PERIOD)
                        .map(|i| widest(i, MAX_REVIEW_QUESTION_CHARS))
                        .collect(),
                    "g".repeat(MAX_PLAN_GOAL_BYTES),
                    format!("{}END", "n".repeat(MAX_PLAN_NOTE_BYTES - 3)),
                ),
                EditBase::Replace,
            )
            .await
            .unwrap();
        let whole = text_of(&mut tools, READ_TRAINING_PLAN, json!({})).await;
        assert!(whole.ends_with("nEND\n</training_plan>"));
        assert!(whole.len() <= MAX_TOOL_RESULT_BYTES);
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

    /// f-20261224-69: the materials page the same way; an edit between two pages moves nothing.
    #[tokio::test]
    async fn a_material_edited_between_two_pages_stays_where_it_is() {
        use crate::coach::notebook::{
            CreateTrainingMaterialInput, EditBase, UpdateTrainingMaterialInput,
        };
        let (store, _dir) = test_notebook();
        let mut created = Vec::new();
        for i in 0..MAX_MATERIALS_PER_CALL + 2 {
            let material = store
                .create_material(CreateTrainingMaterialInput {
                    title: format!("Video {i}"),
                    kind: None,
                    area_id: None,
                    location: None,
                    note: String::new(),
                    source: None,
                    series: None,
                    status: None,
                })
                .await
                .unwrap();
            created.push(material);
        }
        // The status goes before the age: an old active one leads, the newest, completed, is last.
        let newest = &created[MAX_MATERIALS_PER_CALL + 1];
        for (material, status) in [
            (&created[1], TrainingMaterialStatus::Active),
            (newest, TrainingMaterialStatus::Completed),
        ] {
            store
                .set_material_status(material.id.clone(), Some(status))
                .await
                .unwrap();
        }
        let mut tools = tools_of(&store, "turn-1");
        let first = text_of(&mut tools, MATERIALS, json!({})).await;
        assert!(first.contains("Showing 1–100 of 102. Go on from offset 100."));
        assert!(
            first.contains(&format!("<materials_result>\n- [{}]", created[1].id)),
            "{first}"
        );
        assert!(!first.contains(&created[0].id));
        store
            .update_material(
                UpdateTrainingMaterialInput {
                    id: created[0].id.clone(),
                    title: "Video 0".into(),
                    kind: None,
                    area_id: None,
                    location: None,
                    note: "Edited".into(),
                    source: None,
                    series: None,
                    status: None,
                },
                EditBase::Replace,
            )
            .await
            .unwrap();
        let second = text_of(&mut tools, MATERIALS, json!({ "offset": 100 })).await;
        let place = |id: &str| second.find(id).unwrap_or_else(|| panic!("{second}"));
        assert!(place(&created[0].id) < place(&newest.id), "{second}");
    }

    /// f-20261224-85: no tool takes an object the model cannot see the form of.
    #[test]
    fn every_object_in_a_tool_schema_names_its_fields() {
        fn check(tool: &str, path: &str, schema: &serde_json::Value) {
            match schema {
                serde_json::Value::Object(fields) => {
                    if !path.is_empty() && fields.get("type") == Some(&json!("object")) {
                        assert!(
                            fields
                                .get("properties")
                                .and_then(|properties| properties.as_object())
                                .is_some_and(|properties| !properties.is_empty()),
                            "{tool}{path} is an object without fields"
                        );
                    }
                    for (name, value) in fields {
                        check(tool, &format!("{path}.{name}"), value);
                    }
                }
                serde_json::Value::Array(items) => {
                    for item in items {
                        check(tool, &format!("{path}[]"), item);
                    }
                }
                _ => {}
            }
        }
        for spec in tool_specs()
            .into_iter()
            .chain(crate::coach::training_write_tools::tool_specs(true))
        {
            check(spec.name, "", &spec.parameters);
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
