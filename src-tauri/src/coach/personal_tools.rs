//! Tools for the personal Coach turn (C4) over the notebook's training records: `training_log`,
//! `reviews`, `materials`, `create_material`, `read_training_plan`, the profile and the background.
//! Proposal tools: `propose_plan` and `propose_tasks` (store nothing; attach a validated proposal
//! to the answer). [`PersonalTools`] also runs the note tools of [`super::notebook_note_tools`].
//!
//! Each validates its arguments, returns an error result to the model on invalid arguments,
//! refusals or store failures, ends the turn as [`CoachError::Cancelled`] on store cancellation,
//! fences user-authored text as data, and bounds every tool result to 24 KiB.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use async_trait::async_trait;
use serde::Deserialize;
use serde_json::json;
use tokio_util::sync::CancellationToken;

use super::{
    backend::{ToolCall, ToolSpec, MAX_TOOL_ARGUMENT_BYTES},
    conversation_text::{
        material_text, selected_text, CopySpeaker, CopyableMessage, TextSelection, TextSource,
    },
    error::CoachError,
    game_note_tools::ReviewSourceInput,
    lines::GameLine,
    material_file::{MaterialFileStore, MaterialStoreError},
    material_parts::{parts_from_text, MaterialFileKind},
    model_loop::{ToolExecutor, WithoutWords},
    notebook::{
        all_materials_with_files,
        calendar::{
            format_occurrence_lines, format_task_line, validate_task_games, CalendarRangeQuery,
            MAX_PROPOSED_TASKS, MAX_TASK_GAMES, MAX_TASK_TITLE_CHARS,
        },
        names_an_activity_twice, parse_calendar_date,
        profile::{
            background_version, validate_profile_text, BackgroundSave, BackgroundWrite,
            ProfileField, ProfileTextProblem, MAX_BACKGROUND_CHARS, MAX_PROFILE_FIELD_CHARS,
        },
        CoachCreateMaterialInput, NotebookError, NotebookStore, TrainingActivity, TrainingMaterial,
        TrainingMaterialStatus, TrainingMinutesSummaryQuery, TrainingPlanState,
        TrainingReviewPeriodKind, TrainingSessionNoteListQuery, TrainingSessionNoteListResult,
        ACTIVITY_KEYS, MAX_COACH_CHANGES_PER_TURN, MAX_PLAN_GOAL_BYTES, MAX_PLAN_NOTE_BYTES,
        MAX_REVIEW_QUESTIONS_PER_PERIOD, MAX_REVIEW_QUESTION_CHARS, MAX_TRAINING_AREAS,
        MAX_TRAINING_AREA_NAME_CHARS, MAX_TRAINING_MATERIALS, MAX_WEEKLY_TARGET_MINUTES,
    },
    notebook_note_tools::{
        read_specs, write_specs, ARCHIVE_NOTE, CHANGE_NOTE, READ_NOTEBOOK, SEARCH_NOTEBOOK,
        WRITE_NOTE,
    },
    personal::{
        PersonalActivity, PersonalPlanProposal, PersonalTasksProposal, ProposedTask,
        ProposedTrainingArea,
    },
    personal_briefing::{
        defused_len, format_material_lines, format_session_note_line, format_training_plan,
        format_training_review, yours, ReviewFormat, ATTACHED_FILES_UNREADABLE_LINE, PLAN_TAG,
        STORE_UNREADABLE_LINE,
    },
    personal_databases::{LookupDatabases, LookupList},
    personal_game_links::ResolvedTurnGames,
    prompt,
    review_cache::ReviewCache,
    tool_result::{
        bound_tool_result, error_result, invalid_arguments, longest_end, map_store_error,
        map_write_store_error, paged_tool_result, tool_arguments, whole_lines_with_end, WriteOp,
        MAX_TOOL_RESULT_BYTES,
    },
};

pub(crate) const TRAINING_LOG: &str = "training_log";
pub(crate) const REVIEWS: &str = "reviews";
pub(crate) const MATERIALS: &str = "materials";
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
/// Most days after today a proposed task may fall on (nine weeks).
pub(crate) const MAX_PROPOSED_TASK_DAYS_AHEAD: u64 = 62;
/// Most minutes of one proposed task.
pub(crate) const MAX_PROPOSED_TASK_MINUTES: u32 = 240;
/// Most characters of a task proposal's reason.
pub(crate) const MAX_PROPOSAL_REASON_CHARS: usize = 300;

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

pub(crate) fn tool_specs() -> Vec<ToolSpec> {
    let mut specs = read_specs();
    specs.extend([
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
                                    "enum": ACTIVITY_KEYS,
                                    "description": "What Studio logs by itself and counts toward the task: a trainer, online_games (a game on a connected account) or game_analysis (work on an own finished game in Studio); leave out for other training."
                                },
                                "games": {
                                    "type": "integer",
                                    "minimum": 1,
                                    "maximum": MAX_TASK_GAMES,
                                    "description": "How many online games complete the task, however short they are; only with activity online_games. Leave out when the minutes decide."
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
    ]);
    specs.extend(write_specs());
    specs.extend([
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
                                },
                                "activities": {
                                    "type": "array",
                                    "items": { "type": "string", "enum": ACTIVITY_KEYS },
                                    "description": "What Studio logs by itself into this area when no task says otherwise; each activity in one area only."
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
    ]);
    specs
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReadTrainingPlanArgs {}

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
    #[serde(default)]
    games: Option<u32>,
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
    #[serde(default)]
    activities: Vec<String>,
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
        let Some(activities) = area
            .activities
            .iter()
            .map(|key| TrainingActivity::from_key(key))
            .collect::<Option<Vec<_>>>()
        else {
            return Err(error_result(&format!(
                "Invalid arguments: activities are of {}.",
                ACTIVITY_KEYS.join(", ")
            )));
        };
        areas.push(ProposedTrainingArea {
            name: trimmed.to_owned(),
            weekly_target_minutes: area.weekly_target_minutes,
            activities,
        });
    }
    if names_an_activity_twice(areas.iter().map(|area| area.activities.as_slice())) {
        return Err(error_result(
            "Invalid arguments: an activity belongs to one area only.",
        ));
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
    pub(super) notebook: Arc<NotebookStore>,
    /// The files attached to materials, for the `materials` tool's `file` mark (F8).
    files: Arc<MaterialFileStore>,
    pub(super) turn_id: String,
    /// Newest-first copyable messages of the running conversation.
    copy_messages: Vec<CopyableMessage>,
    /// The turn's local date, which a task proposal's days are checked against.
    today: chrono::NaiveDate,
    plan_proposal: Option<PersonalPlanProposal>,
    tasks_proposal: Option<PersonalTasksProposal>,
    pub(super) lookup: LookupList,
    pub(super) review_cache: Option<Arc<ReviewCache>>,
    pub(super) rules_version: u32,
    pub(super) review_sources: Vec<ReviewSourceInput>,
    pub(super) lookup_access: Option<Arc<dyn LookupDatabases>>,
    pub(super) board_line: Option<GameLine>,
    pub(super) resolved_games: Option<ResolvedTurnGames>,
    pub(super) cancellation: CancellationToken,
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
        self.with_copy_messages(super::conversation_text::copyable_messages(&question, &[]))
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
        // #21: whether Studio logs training by itself.
        match self.notebook.auto_log_settings().await {
            Ok(settings) => lines.push(format!(
                "Automatic logging of training: {}; online blitz and bullet games: {} (write_calendar set_auto_log changes it).",
                if settings.on { "on" } else { "off" },
                if settings.fast_games { "counted" } else { "not counted" },
            )),
            Err(NotebookError::Cancelled) => return Err(CoachError::Cancelled),
            Err(err) => {
                log::warn!(
                    "personal_coach: tool store read failed (turn_id={}, tool={TRAINING_LOG}, part=auto_log): {err:?}",
                    self.turn_id
                );
                lines.push(format!(
                    "Automatic logging of training: {STORE_UNREADABLE_LINE}"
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
             material_id?, activity?, games? }] }.",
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
                Some(key) => match TrainingActivity::from_key(key) {
                    Some(surface) => Some(surface),
                    None => {
                        return Ok(error_result(&format!(
                            "Unknown activity {key:?}: use one of {}, or leave it out.",
                            ACTIVITY_KEYS.join(", ")
                        )))
                    }
                },
            };
            if validate_task_games(task.games, activity).is_err() {
                return Ok(error_result(&format!(
                    "Invalid task games: 1 to {MAX_TASK_GAMES}, only with activity online_games."
                )));
            }
            tasks.push(ProposedTask {
                activity,
                games: task.games,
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
            "expected { goal?, note?, areas?: [{ name, weekly_target_minutes?, activities? }], \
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
pub(super) mod tests {
    use super::*;

    /// Area 3: every task and date line carries the id `write_calendar` names it by, and the
    /// Coach's own items say so.
    #[test]
    fn calendar_lines_carry_the_ids_write_calendar_names() {
        use crate::coach::notebook::calendar::{
            CalendarEvent, CalendarEventKind, CalendarOccurrence, CalendarRange, TrainingTask,
        };
        let task = TrainingTask {
            games: None,
            logged_games: 0,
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
            done_minutes: None,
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
                trained: Vec::new(),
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
                trained: Vec::new(),
                truncated: true,
            },
            usize::MAX,
        );
        assert!(dates.heading.contains("more than can be listed"));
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
                        games: None,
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
                    games: None,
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
    fn a_proposed_plan_takes_known_activities_each_in_one_area() {
        let propose = |first: &[&str], second: &[&str]| {
            validate_plan_proposal(
                serde_json::from_value(json!({ "areas": [
                    { "name": "Study", "activities": first },
                    { "name": "Fix", "activities": second }
                ] }))
                .unwrap(),
            )
        };
        let plan = propose(&["practice"], &["game_analysis"]).unwrap();
        assert_eq!(plan.areas[1].activities, [TrainingActivity::GameAnalysis]);
        assert!(propose(&["chess"], &[])
            .unwrap_err()
            .contains("activities are of"));
        assert!(propose(&["practice"], &["practice"])
            .unwrap_err()
            .contains("one area only"));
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

    pub(in crate::coach) fn test_notebook() -> (Arc<NotebookStore>, tempfile::TempDir) {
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

    pub(in crate::coach) fn call(name: &str, arguments: serde_json::Value) -> ToolCall {
        ToolCall {
            id: "c".into(),
            name: name.into(),
            arguments: arguments.to_string(),
            extra_content: None,
        }
    }

    pub(in crate::coach) async fn tool_json(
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

    pub(in crate::coach) fn tools_of(store: &Arc<NotebookStore>, turn: &str) -> PersonalTools {
        PersonalTools::new(
            Arc::clone(store),
            Arc::new(MaterialFileStore::new()),
            turn.into(),
        )
    }

    pub(in crate::coach) async fn briefing_of(store: &Arc<NotebookStore>) -> String {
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

    pub(in crate::coach) async fn text_of(
        tools: &mut PersonalTools,
        name: &str,
        arguments: serde_json::Value,
    ) -> String {
        tools
            .execute(&call(name, arguments), &mut |_| {})
            .await
            .unwrap()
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
                        activities: Vec::new(),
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
}
