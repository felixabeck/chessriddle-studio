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
use serde_json::json;

use super::{
    backend::{ToolCall, ToolSpec},
    conversation::Exchange,
    error::CoachError,
    material_file::{parts_from_text, MaterialFileKind, MaterialFileStore, MaterialStoreError},
    model_loop::ToolExecutor,
    notebook::{
        calendar::{
            format_occurrence_lines, format_task_line, CalendarRangeQuery, MAX_PROPOSED_TASKS,
            MAX_TASK_TITLE_CHARS,
        },
        list_materials_with_files, parse_calendar_date,
        profile::{
            validate_profile_text, BackgroundMode, BackgroundSave, ProfileField,
            MAX_BACKGROUND_CHARS, MAX_PROFILE_FIELD_CHARS,
        },
        CoachChangeEntryInput, CoachCreateMaterialInput, CoachEntryOutcome, CoachEntryRefusal,
        CoachWriteEntryInput, GameNote, NotebookEntry, NotebookEntryKind, NotebookError,
        NotebookStore, PersonalReadItem, PersonalSearchKind, TrainingMaterialListQuery,
        TrainingMinutesSummaryQuery, TrainingReviewPeriodKind, TrainingSessionNoteListQuery,
        MAX_BODY_BYTES, MAX_COACH_READ_IDS, MAX_GROUP_CHARS, MAX_ID_CHARS, MAX_PAGE_LIMIT,
        MAX_PLAN_GOAL_BYTES, MAX_PLAN_NOTE_BYTES, MAX_REVIEW_QUESTIONS_PER_PERIOD,
        MAX_REVIEW_QUESTION_CHARS, MAX_SEARCH_CHARS, MAX_TITLE_CHARS, MAX_TRAINING_AREAS,
        MAX_TRAINING_AREA_NAME_CHARS, MAX_TRAINING_MATERIALS, MAX_WEEKLY_TARGET_MINUTES,
        MAX_WHEN_TO_USE_CHARS,
    },
    personal::{
        PersonalActivity, PersonalPlanProposal, PersonalTasksProposal, ProposedTask,
        ProposedTrainingArea,
    },
    personal_briefing::{
        defused_len, format_material_lines, format_session_note_line, format_training_review,
        truncate_for_fence, ReviewFormat, ATTACHED_FILES_UNREADABLE_LINE, STORE_UNREADABLE_LINE,
    },
    prompt,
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
pub(crate) const CREATE_MATERIAL: &str = "create_material";
/// Most bytes of background text one `read_background` call returns (step 21, B).
pub(crate) const MAX_BACKGROUND_READ_BYTES: usize = 20 * 1024;
/// Most characters of a `create_material` anchor (step 21, C).
pub(crate) const MAX_MATERIAL_ANCHOR_CHARS: usize = 200;
/// Most days after today a proposed task may fall on (nine weeks).
pub(crate) const MAX_PROPOSED_TASK_DAYS_AHEAD: u64 = 62;
/// Most minutes of one proposed task.
pub(crate) const MAX_PROPOSED_TASK_MINUTES: u32 = 240;
/// Most characters of a task proposal's reason.
pub(crate) const MAX_PROPOSAL_REASON_CHARS: usize = 300;

/// The bytes all active Coach notes (title and body) may hold together (step 18, B): the
/// briefing's bound for the notes part, so every note the Coach keeps is in every briefing.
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
/// Maximum characters of a session note's text in `training_log` (C4).
pub(crate) const MAX_SESSION_NOTE_CHARS: usize = 300;
/// Maximum reviews returned by `reviews` (C4).
pub(crate) const MAX_REVIEWS_PER_CALL: u32 = 4;
/// Maximum materials returned by one `materials` call (step 3c).
pub(crate) const MAX_MATERIALS_PER_CALL: u32 = 50;
/// Maximum characters of a material's note in a `materials` result (step 3c).
pub(crate) const MAX_TOOL_MATERIAL_NOTE_CHARS: usize = 600;

const RESULT_CUT_LINE: &str = "\n(Result was cut to fit the size limit.)";
const ITEM_CUT_LINE: &str = "\n(Item was cut to fit the size limit.)";

pub(crate) fn tool_specs() -> Vec<ToolSpec> {
    vec![
        ToolSpec {
            name: SEARCH_NOTEBOOK,
            description: "Search the player's notebook entries and game notes by text, or list \
                          the newest of them when no query is given, optionally filtered by kind. \
                          Returns up to 20 items with id, kind, title, group and a short snippet.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "Text to search for in titles, bodies, groups and game notes. \
                                        Leave it out to list the newest items."
                    },
                    "kind": {
                        "type": "string",
                        "enum": ["principle", "lesson", "note", "coachNote", "procedure", "gameNote"],
                        "description": "Optional kind filter."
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
                          calendar dates (YYYY-MM-DD, at most 92 days apart).",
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
            description: "Read the player's training materials, up to 50 per call: identifier, \
                          title, kind, training area, finished or not, the time logged with each \
                          (minutes, sessions, newest session date), `file: <n> parts` when a \
                          file is attached, and the note. Unfinished materials come first, newest \
                          change first.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "include_finished": {
                        "type": "boolean",
                        "description": "Whether finished materials are listed too (default true)."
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
                          (kind: coachNote, principle, note or procedure; lessons cannot be \
                          written). Keep each note short and about one thing. A procedure needs \
                          when_to_use.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "kind": {
                        "type": "string",
                        "enum": ["coachNote", "principle", "note", "procedure"],
                        "description": "Entry kind: coachNote, principle, note or procedure."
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
                          in this conversation. A lesson's position and line stay as they are. A \
                          procedure also takes when_to_use.",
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
                          agreed in this conversation. A principle in the player's focus is \
                          refused.",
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
                          time management, their strengths, their weaknesses, or anything else \
                          that matters for coaching them. Replaces the field's text; an empty text \
                          clears it. Use it when the player tells you something new about \
                          themselves; what you measured in their games belongs in a note of yours.",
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
                        "description": "The field's new text in the player's words (up to 600 characters; empty clears it)."
                    }
                },
                "required": ["field", "text"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: SAVE_BACKGROUND,
            description: "Save the player's message of this turn, exactly as they wrote it, as \
                          their chess background: the long account of their chess they want you \
                          to keep, such as answers to a questionnaire, a self-assessment, their \
                          history, training and goals. Read it later with read_background. You \
                          do not retype the text: the message is copied. At most once per turn.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "mode": {
                        "type": "string",
                        "enum": ["replace", "append"],
                        "description": "replace: the message supersedes the saved background; append: the message adds to it."
                    }
                },
                "required": ["mode"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: READ_BACKGROUND,
            description: "Read the player's chess background, the long account of their chess \
                          they gave you, from a character offset. Returns up to 20 KiB of text, \
                          the total number of characters, and next_offset when more remains.",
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
struct SearchNotebookArgs {
    #[serde(default)]
    query: Option<String>,
    #[serde(default)]
    kind: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReadNotebookArgs {
    ids: Vec<String>,
}

fn default_include_finished() -> bool {
    true
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MaterialsArgs {
    #[serde(default = "default_include_finished")]
    include_finished: bool,
    #[serde(default)]
    offset: u32,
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
    note: Option<String>,
    #[serde(default)]
    text: Option<MaterialTextSource>,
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

/// Where a Coach material's text comes from: a message of the running conversation, whole or
/// between two anchors, or text the Coach composed (step 21, C; package A).
#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum MaterialTextSource {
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
            text: exchange.answer.clone(),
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

fn check_material_anchor(anchor: &str) -> Result<(), String> {
    let chars = anchor.chars().count();
    if chars == 0 || chars > MAX_MATERIAL_ANCHOR_CHARS {
        Err(format!(
            "each anchor holds 1 to {MAX_MATERIAL_ANCHOR_CHARS} characters"
        ))
    } else {
        Ok(())
    }
}

/// The passage of `message` from the start of `begins_with` to the end of `ends_with` (step 21,
/// C). Each anchor must occur exactly once; `ends_with` must start at or after the start of
/// `begins_with` and end at or after its end. The error is the refusal's reason.
pub(crate) fn passage_between<'a>(
    message: &'a str,
    begins_with: &str,
    ends_with: &str,
) -> Result<&'a str, String> {
    check_material_anchor(begins_with)?;
    check_material_anchor(ends_with)?;
    let only = |anchor: &str, name: &str| -> Result<usize, String> {
        let mut found = message.match_indices(anchor).map(|(index, _)| index);
        match (found.next(), found.next()) {
            (Some(index), None) => Ok(index),
            (None, _) => Err(format!("{name} is not in the message")),
            (Some(_), Some(_)) => Err(format!(
                "{name} occurs more than once in the message; give more words"
            )),
        }
    };
    let start = only(begins_with, "begins_with")?;
    let end_start = only(ends_with, "ends_with")?;
    let end = end_start + ends_with.len();
    if end_start < start || end < start + begins_with.len() {
        return Err("ends_with must come after begins_with".to_owned());
    }
    Ok(&message[start..end])
}

fn composed_body(body: Option<&str>) -> Result<String, String> {
    let Some(body) = body else {
        return Err(error_result("Refused: text composed needs body."));
    };
    if body.is_empty() || body.len() > MAX_BODY_BYTES || body.contains('\0') {
        return Err(error_result(
            "Refused: composed text must be 1 to 16 KiB and contain no NUL characters.",
        ));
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
    if let Err(reason) = check_material_anchor(begins_with).and(check_material_anchor(ends_with)) {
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
    source: Option<MaterialTextSource>,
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
        Some(MaterialTextSource::Composed) if has_copy => "composed text uses body only",
        Some(MaterialTextSource::Passage) if has_body || message.is_some() => {
            "passage uses begins_with and ends_with"
        }
        Some(MaterialTextSource::WholeMessage)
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
    source: Option<MaterialTextSource>,
    from: Option<CopySpeaker>,
    message: Option<u32>,
    begins_with: Option<&str>,
    ends_with: Option<&str>,
    body: Option<&str>,
) -> Result<Option<String>, String> {
    if let Some(refusal) =
        unused_text_field_refusal(source, from, message, begins_with, ends_with, body)
    {
        return Err(refusal);
    }
    match source {
        None => Ok(None),
        Some(MaterialTextSource::Composed) => composed_body(body).map(Some),
        Some(MaterialTextSource::WholeMessage) => {
            whole_message_text(messages, from, message).map(Some)
        }
        Some(MaterialTextSource::Passage) => {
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

/// The tasks and the dates of a calendar read as lines, for the `training_log` tool.
fn format_calendar_lines(
    calendar: &crate::coach::notebook::calendar::CalendarRange,
) -> Vec<String> {
    let mut lines = Vec::new();
    if calendar.tasks.is_empty() {
        lines.push("Tasks: none planned in this period.".to_owned());
    } else {
        lines.push("Tasks ([x] done):".to_owned());
        // Each line carries the item's id, which `write_calendar` names it by (area 3).
        for task in &calendar.tasks {
            lines.push(format!(
                "- {}{} [id {}]",
                format_task_line(task, MAX_SESSION_NOTE_CHARS),
                if task.coach_written { " (yours)" } else { "" },
                task.id
            ));
        }
    }
    if calendar.occurrences.is_empty() {
        lines.push("Dates: none in this period.".to_owned());
    } else {
        lines.push("Dates:".to_owned());
        for occurrence in &calendar.occurrences {
            let Some(event) = calendar
                .events
                .iter()
                .find(|event| event.id == occurrence.event_id)
            else {
                continue;
            };
            for line in format_occurrence_lines(&calendar.events, [occurrence]) {
                lines.push(format!(
                    "- {line}{} [id {}]",
                    if event.coach_written { " (yours)" } else { "" },
                    event.id
                ));
            }
        }
        if calendar.truncated {
            lines.push("(More dates fall in this period than shown.)".to_owned());
        }
    }
    lines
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

fn format_entry_full(entry: &NotebookEntry) -> String {
    let mut lines = Vec::new();
    lines.push(format!("ID: {}", entry.id));
    lines.push(format!("Kind: {}", entry.kind.as_str()));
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
        NotebookError::Full => Ok(error_result(match op {
            WriteOp::Create => {
                "Refused: at most 6 notebook changes are allowed in one turn, or the notebook is full."
            }
            WriteOp::Modify => "Refused: at most 6 notebook changes are allowed in one turn.",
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
        CoachEntryOutcome::Done(entry) => write_result(status, &entry),
        CoachEntryOutcome::Refused(CoachEntryRefusal::Archived) => error_result(
            "Refused: the entry is archived. Only active entries can be changed or archived.",
        ),
        CoachEntryOutcome::Refused(CoachEntryRefusal::InFocus) => error_result(
            "Refused: this principle is in the player's focus, which is theirs to change. Ask the \
             player to take it out of focus first.",
        ),
    }
}

fn write_result(status: &str, entry: &NotebookEntry) -> String {
    json!({
        "status": status,
        "id": entry.id,
        "kind": entry.kind.as_str(),
        "title": entry.title,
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

fn validate_note_fields(title: &str, body: &str, group: Option<&str>) -> Result<String, String> {
    let trimmed_title = title.trim();
    if trimmed_title.is_empty()
        || trimmed_title.chars().count() > MAX_TITLE_CHARS
        || trimmed_title.chars().any(char::is_control)
    {
        return Err(error_result(
            "Invalid arguments: title must be 1 to 200 characters without control characters.",
        ));
    }
    if body.len() > MAX_BODY_BYTES || body.contains('\0') {
        return Err(error_result(
            "Invalid arguments: body must be at most 16 KiB and contain no NUL characters.",
        ));
    }
    if let Some(raw_group) = group {
        let trimmed_group = raw_group.trim();
        if trimmed_group.chars().count() > MAX_GROUP_CHARS
            || trimmed_group.chars().any(char::is_control)
        {
            return Err(error_result(
                "Invalid arguments: group must be at most 64 characters without control characters.",
            ));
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
    /// The player's message of this turn, which `save_background` copies; `None` where a turn
    /// has none to save.
    question: Option<String>,
    /// Newest-first copyable messages of the running conversation.
    copy_messages: Vec<CopyableMessage>,
    /// The turn's local date, which a task proposal's days are checked against.
    today: chrono::NaiveDate,
    plan_proposal: Option<PersonalPlanProposal>,
    tasks_proposal: Option<PersonalTasksProposal>,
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
            question: None,
            copy_messages: Vec::new(),
            today: chrono::Local::now().date_naive(),
            plan_proposal: None,
            tasks_proposal: None,
        }
    }

    /// The turn's local date, for checking the days of a task proposal.
    pub(crate) fn with_today(mut self, today: chrono::NaiveDate) -> Self {
        self.today = today;
        self
    }

    /// The player's message of this turn, for `save_background`. When no copyable list was set,
    /// this turn's question is also the only copyable message.
    pub(crate) fn with_question(mut self, question: String) -> Self {
        if self.copy_messages.is_empty() {
            self.copy_messages = vec![CopyableMessage {
                speaker: CopySpeaker::Player,
                text: question.clone(),
            }];
        }
        self.question = Some(question);
        self
    }

    /// The newest-first copyable messages `create_material` searches.
    pub(crate) fn with_copy_messages(mut self, messages: Vec<CopyableMessage>) -> Self {
        self.copy_messages = messages;
        self
    }

    /// The plan and the tasks the Coach proposed in this turn (the last valid call of each).
    pub(crate) fn into_proposals(
        self,
    ) -> (Option<PersonalPlanProposal>, Option<PersonalTasksProposal>) {
        (self.plan_proposal, self.tasks_proposal)
    }

    async fn run_search_notebook(
        &self,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        let args: SearchNotebookArgs = match serde_json::from_str(arguments) {
            Ok(args) => args,
            Err(_) => {
                return Ok(error_result(
                    "Invalid arguments: expected { query?: string, kind?: string }.",
                ))
            }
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
            .search_notebook_for_coach(query.map(str::to_owned), kind, MAX_SEARCH_HITS)
            .await
        {
            Ok(hits) if hits.is_empty() => Ok(if query.is_some() {
                "No matching entries or game notes found."
            } else {
                "No entries or game notes found."
            }
            .to_owned()),
            Ok(hits) => {
                let mut lines = Vec::with_capacity(hits.len());
                for hit in hits {
                    let group_part = hit
                        .group
                        .as_deref()
                        .filter(|g| !g.is_empty())
                        .map(|g| format!(" [group: {g}]"))
                        .unwrap_or_default();
                    let archived_part = if hit.archived { " [archived]" } else { "" };
                    let snippet = hit.snippet.trim();
                    if snippet.is_empty() {
                        lines.push(format!(
                            "- [{}] ({}) {}{}{}",
                            hit.id,
                            hit.kind.as_str(),
                            hit.title,
                            group_part,
                            archived_part
                        ));
                    } else {
                        lines.push(format!(
                            "- [{}] ({}) {}{}{}: {}",
                            hit.id,
                            hit.kind.as_str(),
                            hit.title,
                            group_part,
                            archived_part,
                            snippet
                        ));
                    }
                }
                Ok(bound_tool_result(
                    "search_notebook_result",
                    &lines.join("\n"),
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
        let args: ReadNotebookArgs = match serde_json::from_str(arguments) {
            Ok(args) => args,
            Err(_) => {
                return Ok(error_result(
                    "Invalid arguments: expected { ids: string[] } with 1 to 6 identifiers.",
                ))
            }
        };
        if args.ids.is_empty() || args.ids.len() > MAX_COACH_READ_IDS {
            return Ok(error_result(
                "Invalid arguments: ids must contain 1 to 6 identifiers.",
            ));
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
                        PersonalReadItem::Entry(entry) => parts.push(format_entry_full(&entry)),
                        PersonalReadItem::GameNote {
                            note,
                            category_names,
                        } => parts.push(format_game_note_full(&note, &category_names)),
                        PersonalReadItem::NotFound(id) => {
                            parts.push(format!("ID: {id}\nNot found."))
                        }
                    }
                }
                Ok(bound_tool_result(
                    "read_notebook_result",
                    &parts.join("\n\n---\n\n"),
                ))
            }
            Err(err) => map_store_error(err, &self.turn_id, READ_NOTEBOOK),
        }
    }

    async fn run_training_log(
        &self,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        let args: TrainingLogArgs = match serde_json::from_str(arguments) {
            Ok(args) => args,
            Err(_) => return Ok(error_result(
                "Invalid arguments: expected { start_date: 'YYYY-MM-DD', end_date: 'YYYY-MM-DD' }.",
            )),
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
        let history_line = if summary.session_count == 0 {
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
            "Period: {} to {} — {} minutes logged across {} session(s) and ticked task(s).",
            args.start_date, args.end_date, summary.total_minutes, summary.session_count
        ));
        lines.extend(history_line);
        if plan_read_failed {
            lines.push(
                "Note: the training plan could not be read, so area names are unavailable."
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
        if !sessions.notes.is_empty() {
            lines.push("Sessions:".to_owned());
            for note in &sessions.notes {
                let area_label = match note.area_id.as_deref() {
                    Some(id) => area_names
                        .get(id)
                        .cloned()
                        .unwrap_or_else(|| format!("area {id}")),
                    None => "no area".to_owned(),
                };
                lines.push(format!(
                    "{}{} [id {}]",
                    format_session_note_line(note, &area_label, MAX_SESSION_NOTE_CHARS),
                    if note.coach_written { " (yours)" } else { "" },
                    note.id
                ));
            }
            if sessions.total > sessions.notes.len() as u32 {
                lines.push(format!(
                    "(Showing {} of {} sessions in this period.)",
                    sessions.notes.len(),
                    sessions.total
                ));
            }
        }
        // Step 20: the period's tasks and dates; a failed read says so instead of "none".
        match self
            .notebook
            .list_calendar(CalendarRangeQuery {
                start_date: args.start_date.clone(),
                end_date: args.end_date.clone(),
            })
            .await
        {
            Ok(calendar) => {
                lines.extend(format_calendar_lines(&calendar));
            }
            Err(NotebookError::Cancelled) => return Err(CoachError::Cancelled),
            Err(err) => {
                log::warn!(
                    "personal_coach: tool store read failed (turn_id={}, tool={TRAINING_LOG}, part=calendar): {err:?}",
                    self.turn_id
                );
                lines.push(format!("Tasks and dates: {STORE_UNREADABLE_LINE}"));
            }
        }
        Ok(bound_tool_result("training_log_result", &lines.join("\n")))
    }

    async fn run_materials(
        &self,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        let args = match serde_json::from_str::<MaterialsArgs>(arguments) {
            Ok(args) if (args.offset as usize) < MAX_TRAINING_MATERIALS => args,
            _ => {
                return Ok(error_result(
                    "Invalid arguments: expected { include_finished?: boolean, offset?: integer from 0 to 499 }.",
                ))
            }
        };
        on_activity(PersonalActivity::looking_up(None));
        let list = match list_materials_with_files(
            &self.notebook,
            &self.files,
            TrainingMaterialListQuery {
                include_finished: args.include_finished,
                limit: MAX_MATERIALS_PER_CALL,
                offset: args.offset,
            },
        )
        .await
        {
            Ok(list) => list,
            Err(err) => return map_store_error(err, &self.turn_id, MATERIALS),
        };
        let totals = match self.notebook.material_totals().await {
            Ok(totals) => totals,
            Err(err) => return map_store_error(err, &self.turn_id, MATERIALS),
        };
        if list.materials.is_empty() {
            return Ok(bound_tool_result(
                "materials_result",
                &format!("No materials at this offset ({} in all).", list.total),
            ));
        }
        let mut lines = format_material_lines(&list, &totals, MAX_TOOL_MATERIAL_NOTE_CHARS);
        let first = args.offset as usize + 1;
        let last = args.offset as usize + list.materials.len();
        lines.push(format!("Showing {first}–{last} of {}.", list.total));
        Ok(bound_tool_result_with_tail(
            "materials_result",
            &lines.join("\n"),
            list.files_unavailable
                .then_some(ATTACHED_FILES_UNREADABLE_LINE),
        ))
    }

    async fn run_reviews(
        &self,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        let args: ReviewsArgs = match serde_json::from_str(arguments) {
            Ok(args) => args,
            Err(_) => {
                return Ok(error_result(
                    "Invalid arguments: expected { period: 'week' | 'month', limit?: 1..4 }.",
                ))
            }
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
        let args: WriteNoteArgs = match serde_json::from_str(arguments) {
            Ok(args) => args,
            Err(_) => {
                return Ok(error_result(
                    "Invalid arguments: expected { kind: 'coachNote' | 'principle' | 'note' | 'procedure', title: string, body: string, group?: string, when_to_use?: string }.",
                ))
            }
        };
        let kind = match args.kind.as_str() {
            "coachNote" => NotebookEntryKind::CoachNote,
            "principle" => NotebookEntryKind::Principle,
            "note" => NotebookEntryKind::Note,
            "procedure" => NotebookEntryKind::Procedure,
            "lesson" => {
                return Ok(error_result(
                    "Refused: the Coach cannot write lessons; kind must be coachNote, principle, note or procedure.",
                ))
            }
            _ => {
                return Ok(error_result(
                    "Invalid arguments: kind must be coachNote, principle, note or procedure.",
                ))
            }
        };
        if let Some(refusal) = when_to_use_refusal(kind, args.when_to_use.as_deref()) {
            return Ok(refusal);
        }
        let trimmed_title =
            match validate_note_fields(&args.title, &args.body, args.group.as_deref()) {
                Ok(title) => title,
                Err(err_json) => return Ok(err_json),
            };
        if kind == NotebookEntryKind::CoachNote {
            if let Some(refusal) = self
                .notes_budget_refusal(None, args.title.trim().len() + args.body.len())
                .await?
            {
                return Ok(refusal);
            }
        }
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
            })
            .await
        {
            Ok(entry) => Ok(write_result("written", &entry)),
            Err(err) => map_write_store_error(err, WriteOp::Create, &self.turn_id, WRITE_NOTE),
        }
    }

    async fn run_change_note(
        &self,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        let args: ChangeNoteArgs = match serde_json::from_str(arguments) {
            Ok(args) => args,
            Err(_) => {
                return Ok(error_result(
                    "Invalid arguments: expected { id: string, title: string, body: string, group?: string, when_to_use?: string }.",
                ))
            }
        };
        if let Err(err_json) = validate_entry_id(&args.id) {
            return Ok(err_json);
        }
        match self.notebook.get_entry(args.id.clone()).await {
            Ok(Some(entry)) => {
                if let Some(refusal) = when_to_use_refusal(entry.kind, args.when_to_use.as_deref())
                {
                    return Ok(refusal);
                }
            }
            Ok(None) => {}
            Err(err) => {
                return map_write_store_error(err, WriteOp::Modify, &self.turn_id, CHANGE_NOTE)
            }
        }
        let trimmed_title =
            match validate_note_fields(&args.title, &args.body, args.group.as_deref()) {
                Ok(title) => title,
                Err(err_json) => return Ok(err_json),
            };
        if let Some(refusal) = self
            .notes_budget_refusal(Some(&args.id), args.title.trim().len() + args.body.len())
            .await?
        {
            return Ok(refusal);
        }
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
        let args: ArchiveNoteArgs = match serde_json::from_str(arguments) {
            Ok(args) => args,
            Err(_) => {
                return Ok(error_result("Invalid arguments: expected { id: string }."));
            }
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

    /// The refusal a write of `new_bytes` (title and body) gets when it would push the active Coach
    /// notes past [`MAX_COACH_NOTES_BUDGET_BYTES`] (step 18, B); `replacing` names the note a
    /// change replaces. A change that does not grow the total is never refused, and a change of
    /// an entry that is not a Coach note is outside the budget.
    async fn notes_budget_refusal(
        &self,
        replacing: Option<&str>,
        new_bytes: usize,
    ) -> Result<Option<String>, CoachError> {
        let notes = match self
            .notebook
            .list_coach_notes_by_recency(MAX_PAGE_LIMIT)
            .await
        {
            Ok(notes) => notes,
            Err(err) => return map_store_error(err, &self.turn_id, "notes_budget").map(Some),
        };
        let bytes = |entry: &NotebookEntry| entry.title.len() + entry.body.len();
        let used: usize = notes.iter().map(bytes).sum();
        let replaced = match replacing {
            None => 0,
            Some(id) => match notes.iter().find(|entry| entry.id == id) {
                Some(entry) => bytes(entry),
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
                     bytes together and would hold {total}. Merge notes about the same topic with \
                     change_note, shorten them, or archive notes that no longer hold, then try again."
                ),
                "used_bytes": used,
                "largest": largest.into_iter().take(BUDGET_REFUSAL_NOTES).map(item).collect::<Vec<_>>(),
                "least_recently_updated": oldest,
            })
            .to_string(),
        ))
    }

    async fn run_update_profile(
        &self,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        let invalid = || {
            error_result(&format!(
                "Invalid arguments: expected {{ field: 'style' | 'mentalGame' | 'timeManagement' | \
                 'strengths' | 'weaknesses' | 'other', text: string of up to \
                 {MAX_PROFILE_FIELD_CHARS} characters without control characters other than line \
                 breaks and tabs }}."
            ))
        };
        let Ok(args) = serde_json::from_str::<UpdateProfileArgs>(arguments) else {
            return Ok(invalid());
        };
        // The background has its own tool, which copies the player's message.
        let Some(field) = ProfileField::parse_short(&args.field) else {
            return Ok(invalid());
        };
        if validate_profile_text(field, &args.text).is_err() {
            return Ok(invalid());
        }
        on_activity(PersonalActivity::noting(Some(field.label())));
        match self
            .notebook
            .coach_update_profile(self.turn_id.clone(), field, args.text)
            .await
        {
            Ok(()) => Ok(json!({ "status": "changed", "field": field.as_str() }).to_string()),
            Err(err) => map_write_store_error(err, WriteOp::Modify, &self.turn_id, UPDATE_PROFILE),
        }
    }

    async fn run_save_background(
        &self,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        let Ok(args) = serde_json::from_str::<SaveBackgroundArgs>(arguments) else {
            return Ok(error_result(
                "Invalid arguments: expected { mode: 'replace' | 'append' }.",
            ));
        };
        let Some(question) = self.question.clone() else {
            return Ok(error_result(
                "Refused: this turn has no message of the player to save.",
            ));
        };
        let field = ProfileField::Background;
        on_activity(PersonalActivity::noting(Some(field.label())));
        match self
            .notebook
            .coach_save_background(self.turn_id.clone(), args.mode, question)
            .await
        {
            Ok(BackgroundSave::Saved { chars }) => Ok(json!({
                "status": "saved",
                "field": field.as_str(),
                "characters": chars,
            })
            .to_string()),
            Ok(BackgroundSave::AlreadySaved) => Ok(error_result(
                "Refused: the background was already saved in this turn.",
            )),
            Ok(BackgroundSave::TooLong { chars }) => Ok(error_result(&format!(
                "Refused: the background would hold {chars} characters, more than \
                 {MAX_BACKGROUND_CHARS}. Nothing was saved. Tell the player, who can shorten it on \
                 the Profile page or save this message with mode 'replace'."
            ))),
            Ok(BackgroundSave::Empty) => Ok(error_result(
                "Refused: the player's message holds no text to save.",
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
        let Ok(args) = serde_json::from_str::<ReadBackgroundArgs>(arguments) else {
            return Ok(error_result(&format!(
                "Invalid arguments: expected {{ offset?: integer from 0 to {MAX_BACKGROUND_CHARS} }}."
            )));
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
        let mut body = format!("Characters {} of {total}", args.offset);
        if let Some(next) = next_offset {
            body.push_str(&format!("; more from next_offset {next}"));
        }
        body.push_str(":\n");
        body.push_str(&prompt::fenced("player_background", text));
        Ok(bound_tool_result("background", &body))
    }

    /// Creates a training material, optionally with text copied from the running conversation or
    /// composed by the Coach as its file (step 21, C). The material and its change record are
    /// written first; a file that cannot be stored takes both back again.
    async fn run_create_material(
        &self,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        let Ok(args) = serde_json::from_str::<CreateMaterialArgs>(arguments) else {
            return Ok(error_result(
                "Invalid arguments: expected { title, kind?, area?, note?, text?: 'whole_message' | 'passage' | 'composed', from?: 'player' | 'coach', message?: integer, begins_with?, ends_with?, body? }.",
            ));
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
        on_activity(PersonalActivity::noting(Some(args.title.trim())));
        let created = match self
            .notebook
            .coach_create_material(CoachCreateMaterialInput {
                turn_id: self.turn_id.clone(),
                title: args.title,
                kind: args.kind,
                area_id,
                note: args.note.unwrap_or_default(),
            })
            .await
        {
            Ok(created) => created,
            Err(NotebookError::InvalidInput) => {
                return Ok(error_result(
                    "Refused: the title, kind or note exceeds the bounds of a training material, \
                     or the area no longer exists.",
                ))
            }
            Err(NotebookError::Full) => {
                return Ok(error_result(
                    "Refused: at most 6 notebook changes are allowed in one turn, or the player \
                     already has the most training materials Studio keeps (500).",
                ))
            }
            Err(err) => {
                return map_write_store_error(err, WriteOp::Create, &self.turn_id, CREATE_MATERIAL)
            }
        };
        let material = created.material;
        let Some(text) = text else {
            return Ok(
                json!({ "status": "created", "id": material.id, "title": material.title })
                    .to_string(),
            );
        };
        // The file store and, on its failure, the take-back run in their own task, so a turn that
        // is cancelled meanwhile cannot leave a material without its text (step 21, C).
        let files = Arc::clone(&self.files);
        let notebook = Arc::clone(&self.notebook);
        let turn_id = self.turn_id.clone();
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
                        .coach_discard_material(created.change_id, material_id.clone())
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
            Ok(Err((_, false))) => Ok(error_result(
                "The material was created, but its text could not be stored. Tell the player; \
                 they can undo the material or attach the text as a file.",
            )),
            Err(join) => {
                log::error!(
                    "personal_coach: material {logged_material} store task failed (turn_id={}): {join}",
                    self.turn_id
                );
                Ok(error_result(
                    "The material's text could not be stored. Tell the player; they can undo \
                     the material.",
                ))
            }
        }
    }

    /// Checks a task proposal against today, the plan's areas and the player's materials, and keeps
    /// it for the answer. Stores nothing. An invalid call keeps an earlier valid proposal.
    async fn run_propose_tasks(&mut self, arguments: &str) -> Result<String, CoachError> {
        let args: ProposeTasksArgs = match serde_json::from_str(arguments) {
            Ok(args) => args,
            Err(_) => {
                return Ok(error_result(
                    "Invalid arguments: expected { reason, tasks: [{ date: 'YYYY-MM-DD', title, minutes?, area?, material_id? }] }.",
                ))
            }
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
            tasks.push(ProposedTask {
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
        let args: ProposePlanArgs = match serde_json::from_str(arguments) {
            Ok(args) => args,
            Err(_) => {
                return Ok(error_result(
                    "Invalid arguments: expected { goal?, note?, areas?: [{ name, weekly_target_minutes? }], weekly_questions?, monthly_questions? }.",
                ))
            }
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
            coach_written: false,
            created_at: 0.0,
            updated_at: 0.0,
        };
        let lines = format_calendar_lines(&CalendarRange {
            occurrences: vec![CalendarOccurrence {
                event_id: "event-1".into(),
                start_date: "2026-12-16".into(),
                end_date: "2026-12-16".into(),
            }],
            events: vec![event],
            tasks: vec![task],
            truncated: false,
        });
        let task_line = lines.iter().find(|l| l.contains("Calculation")).unwrap();
        assert!(task_line.ends_with("(yours) [id task-1]"), "{task_line}");
        let event_line = lines.iter().find(|l| l.contains("Club evening")).unwrap();
        assert!(event_line.ends_with("[id event-1]") && !event_line.contains("(yours)"));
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
    }

    #[test]
    fn copyable_messages_are_newest_first_player_then_each_exchange_coach_then_player() {
        let pictured = "oldest\n\n(The player attached 1 picture to this question.)";
        let messages = copyable_messages(
            "now",
            &[
                exchange(pictured, "c-old"),
                exchange("newest-done", "c-new"),
            ],
        );
        assert_eq!(
            messages
                .iter()
                .map(|m| (m.speaker, m.text.as_str()))
                .collect::<Vec<_>>(),
            vec![
                (CopySpeaker::Player, "now"),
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
            Some(MaterialTextSource::Passage),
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
                Some(MaterialTextSource::Passage),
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
            Some(MaterialTextSource::Passage),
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
            Some(MaterialTextSource::Passage),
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
                Some(MaterialTextSource::WholeMessage),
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
            Some(MaterialTextSource::WholeMessage),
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
                Some(MaterialTextSource::WholeMessage),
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
            Some(MaterialTextSource::WholeMessage),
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
                Some(MaterialTextSource::Passage),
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
            Some(MaterialTextSource::Passage),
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
            Some(MaterialTextSource::Passage),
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
            Some(MaterialTextSource::Passage),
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
                Some(MaterialTextSource::Composed),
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
            Some(MaterialTextSource::Composed),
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
                Some(MaterialTextSource::Composed),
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
                Some(MaterialTextSource::Passage),
                None,
                Some(2),
                Some("a"),
                Some("b"),
                None,
                "begins_with and ends_with",
            ),
            (
                Some(MaterialTextSource::Composed),
                Some(CopySpeaker::Player),
                None,
                None,
                None,
                Some("takeaway"),
                "composed text uses body only",
            ),
            (
                Some(MaterialTextSource::WholeMessage),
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
}
