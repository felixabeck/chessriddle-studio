//! The Coach writes the player's training side directly (Coach write access, area 3):
//! `write_plan`, `write_calendar` (tasks, dates, logged sessions), `write_review`,
//! `edit_material`, `sort_materials` and `write_puzzle_notes`. Offered only while the player lets the Coach write training; the store
//! (`notebook::coach_training`) applies the ownership rules and records every change for undo.

use std::{borrow::Cow, collections::HashSet, sync::Arc};

use serde::Deserialize;
use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use super::{
    backend::{ToolCall, ToolSpec},
    conversation_text::{material_text, CopySpeaker, CopyableMessage, TextSource},
    error::CoachError,
    game_note_tools::short_title,
    material_file::{MaterialFileStore, MaterialStoreError, TextReplacement},
    material_parts::{parts_from_text, MaterialFileKind},
    notebook::{
        calendar::{
            format_date, with_week_restored, with_week_skipped, CalendarEvent, CalendarEventInput,
            CalendarEventKind, TrainingTask, MAX_TASK_GAMES, MAX_TASK_MINUTES,
        },
        coach_training::{
            CoachAreaChange, CoachDeletedItem, CoachMaterialPatch, CoachMaterialSort,
            CoachPlanPatch, CoachPlanWrite, CoachPuzzleNoteWrite, CoachReviewAnswer,
            CoachReviewWrite, CoachSessionPatch, CoachTaskPatch, CoachTextMode,
            CoachTrainingOutcome, CoachTrainingRefusal, MAX_COACH_SORTED_MATERIALS_PER_TURN,
        },
        parse_calendar_date, truncate_chars, CoachChangeKind, NotebookEntryWriter, NotebookError,
        NotebookStore, SaveTrainingAreaInput, SaveTrainingPlanInput, TrainingActivity,
        TrainingMaterial, TrainingMaterialStatus, TrainingReviewPeriodKind, TrainingSessionNote,
        ACTIVITY_KEYS, MAX_ID_CHARS, MAX_REVIEW_QUESTIONS_PER_PERIOD, MAX_REVIEW_RATING_LINES,
        MAX_REVIEW_RATING_VALUE, MAX_TRAINING_AREAS, MAX_TRAINING_MATERIALS,
        MAX_WEEKLY_TARGET_MINUTES,
    },
    personal::PersonalActivity,
    personal_tools::{parse_status, resolve_area},
    practice_sessions::{
        is_valid_session_id, PracticeSessionStore, PracticeStoreError, MAX_NOTE_CHARS,
    },
    puzzle_notes::{copy_old_notes, judged_attempt},
    tool_result::{
        bound_tool_result, error_result, invalid_arguments, tool_arguments, written_items_result,
    },
};

pub(crate) const WRITE_PLAN: &str = "write_plan";
pub(crate) const WRITE_CALENDAR: &str = "write_calendar";
pub(crate) const WRITE_REVIEW: &str = "write_review";
pub(crate) const EDIT_MATERIAL: &str = "edit_material";
pub(crate) const SORT_MATERIALS: &str = "sort_materials";
pub(crate) const WRITE_PUZZLE_NOTES: &str = "write_puzzle_notes";
/// Most ids without a material that a `sort_materials` result names.
const MAX_UNKNOWN_IDS_NAMED: usize = 20;
/// Most changes a `sort_materials` result names one by one.
const MAX_SORT_CHANGES_LISTED: usize = 40;
/// Most notes on puzzles one call writes.
const MAX_PUZZLE_NOTES_PER_CALL: usize = 20;
/// The operations one `write_calendar` call makes at most: six weeks of one task a day.
pub(crate) const MAX_CALENDAR_OPS: usize = 42;

// What a task, a date and a logged session are written with.
const TASK_FIELDS: &[&str] = &[
    "date",
    "title",
    "minutes",
    "area",
    "material_id",
    "activity",
    "games",
];
const DATE_FIELDS: &[&str] = &[
    "kind",
    "title",
    "start_date",
    "end_date",
    "start_time",
    "end_time",
    "location",
    "note",
    "repeat_weekly",
    "repeat_until",
];
const SESSION_FIELDS: &[&str] = &["date", "minutes", "area", "material_id", "text", "task_id"];
const ID: &[&str] = &["id"];

/// Operations or modes by name, each with the groups of fields it takes.
type FieldTable = [(&'static str, &'static [&'static [&'static str]])];

/// The operations of `write_calendar` and the fields each one takes beside `op` and
/// `player_agreed`. The model sees every field on every operation, so one that an operation would
/// ignore is refused by name.
const CALENDAR_OP_FIELDS: [(&str, &[&[&str]]); 14] = [
    ("add_task", &[TASK_FIELDS]),
    ("change_task", &[ID, TASK_FIELDS]),
    ("tick_task", &[ID, &["done", "minutes"]]),
    ("comment_task", &[ID, &["text", "mode"]]),
    ("delete_task", &[ID]),
    ("add_date", &[DATE_FIELDS]),
    ("change_date", &[ID, DATE_FIELDS, &["mode"]]),
    ("skip_week", &[ID, &["date"]]),
    ("restore_week", &[ID, &["date"]]),
    ("delete_date", &[ID]),
    ("log_session", &[SESSION_FIELDS]),
    ("change_session", &[ID, SESSION_FIELDS, &["mode"]]),
    ("delete_session", &[ID]),
    ("set_auto_log", &[&["on", "fast_games"]]),
];

const PLAN_FIELDS: &[&str] = &[
    "goal",
    "note",
    "first_weekday",
    "weekly_questions",
    "monthly_questions",
];

/// The modes of `write_plan` and the fields each one takes beside `mode` and `player_agreed`.
const PLAN_MODE_FIELDS: [(&str, &[&[&str]]); 2] = [
    ("create", &[PLAN_FIELDS, &["areas"]]),
    (
        "patch",
        &[
            PLAN_FIELDS,
            &["note_add", "areas_add", "areas_change", "areas_remove"],
        ],
    ),
];

const PLAYER_AGREED: &str = "true only after the player asked for exactly this change or agreed \
                             to it in this conversation; needed to change or delete what the \
                             player wrote.";

const SOURCE: &str = "Where the material comes from, such as a course platform, publisher or \
                      author (up to 100 characters); '' removes it.";
const SERIES: &str = "The series within the source (up to 100 characters); '' removes it.";
const STATUS: &str = "active: the player works through it now; library: the player has it and is \
                      not working through it; completed; '' removes the status.";
const STATUSES: [&str; 4] = ["active", "library", "completed", ""];

/// The tool specifications, offered only while the player lets the Coach write training.
pub(crate) fn tool_specs(writes_training: bool) -> Vec<ToolSpec> {
    if !writes_training {
        return Vec::new();
    }
    vec![
        plan_spec(),
        calendar_spec(),
        review_spec(),
        material_spec(),
        sort_spec(),
        puzzle_notes_spec(),
    ]
}

fn plan_spec() -> ToolSpec {
    let activities = json!({
        "type": "array", "items": { "type": "string", "enum": ACTIVITY_KEYS },
        "description": "What Studio logs by itself into this area when no task says otherwise. An activity belongs to one area: giving it to one takes it from the other."
    });
    let area = json!({
        "type": "object",
        "properties": {
            "name": { "type": "string", "description": "1 to 64 characters." },
            "weekly_target_minutes": { "type": "integer", "minimum": 0, "maximum": MAX_WEEKLY_TARGET_MINUTES },
            "activities": activities.clone()
        },
        "required": ["name"],
        "additionalProperties": false
    });
    let questions = json!({
        "type": "array",
        "maxItems": MAX_REVIEW_QUESTIONS_PER_PERIOD,
        "items": { "type": "string" },
        "description": "The whole list (1 to 200 characters each); replaces the current one."
    });
    ToolSpec {
        name: WRITE_PLAN,
        description: "Write the player's training plan directly. mode 'create' writes a whole \
                      plan (replacing the player's own plan needs player_agreed); mode 'patch' \
                      changes only the parts given: goal, note, first weekday, areas to add, \
                      change or remove (by their names in the stored plan), and the weekly or \
                      monthly review questions. To add to the plan's note, use note_add: note \
                      replaces all of it. When the briefing cuts the plan, read it with \
                      read_training_plan before you replace the goal or the note. create takes \
                      areas; patch takes note_add, areas_add, areas_change and areas_remove; a \
                      field of the other mode is refused. The \
                      result is the stored plan and the change id, or 'unchanged' when the plan \
                      already was as asked.",
        parameters: json!({
            "type": "object",
            "properties": {
                "mode": { "type": "string", "enum": PLAN_MODE_FIELDS.map(|(mode, _)| mode) },
                "goal": { "type": "string", "description": "Up to 2 KiB." },
                "note": { "type": "string", "description": "The whole note, up to 4 KiB; replaces the current one." },
                "note_add": {
                    "type": "string",
                    "description": "mode patch: a paragraph added after the stored note, which stays as it is; 4 KiB together."
                },
                "first_weekday": {
                    "type": "integer", "minimum": 1, "maximum": 7,
                    "description": "The weekday a training week starts on, 1 = Monday."
                },
                "areas": {
                    "type": "array", "maxItems": MAX_TRAINING_AREAS, "items": area.clone(),
                    "description": "mode create: the plan's areas."
                },
                "areas_add": { "type": "array", "maxItems": MAX_TRAINING_AREAS, "items": area },
                "areas_change": {
                    "type": "array",
                    "maxItems": MAX_TRAINING_AREAS,
                    "items": {
                        "type": "object",
                        "properties": {
                            "name": { "type": "string", "description": "The area's name in the stored plan." },
                            "new_name": { "type": "string" },
                            "weekly_target_minutes": {
                                "type": ["integer", "null"], "minimum": 0, "maximum": MAX_WEEKLY_TARGET_MINUTES,
                                "description": "null removes the target."
                            },
                            "activities": activities
                        },
                        "required": ["name"],
                        "additionalProperties": false
                    }
                },
                "areas_remove": {
                    "type": "array", "maxItems": MAX_TRAINING_AREAS, "items": { "type": "string" }
                },
                "weekly_questions": questions.clone(),
                "monthly_questions": questions,
                "player_agreed": { "type": "boolean", "description": PLAYER_AGREED }
            },
            "required": ["mode"],
            "additionalProperties": false
        }),
    }
}

fn calendar_spec() -> ToolSpec {
    ToolSpec {
        name: WRITE_CALENDAR,
        description: "Write the player's calendar and training log directly, 1 to 42 \
                      operations per call. op: add_task (date, title, minutes?, area?, \
                      material_id?, activity?, games?), change_task (id and the fields to change), \
                      tick_task (id, done, minutes? it took), comment_task (id, text, mode?), delete_task (id), \
                      add_date (kind, title, start_date, end_date?, start_time?, end_time?, \
                      location?, note?, repeat_weekly?, repeat_until?), change_date (id and the \
                      fields to change, mode? for note), skip_week and restore_week (id, date), \
                      delete_date (id), log_session \
                      (date, minutes, area?, material_id?, text?, task_id?), change_session (id and the fields to \
                      change, mode? for text), delete_session (id), set_auto_log (on?, fast_games?). A field \
                      its operation does not take is refused. Ids come from training_log. A weekly date is one item \
                      under one id: change_date and delete_date act on all its weeks, past and \
                      coming. When a single week falls out, use skip_week with the day in that \
                      week the date falls on; restore_week puts it back. A change_date after \
                      which the date no longer falls on such a day drops it from \
                      skipped_days. change_date with start_date \
                      alone moves the whole date and keeps its length; a weekly date then has no \
                      weeks before the new start_date, so for a change from some week on end the \
                      series with repeat_until and add a new one. Only a date of one day has \
                      times or repeats weekly. minutes 0, area '', material_id '', activity '', games 0 and task_id \
                      '' remove the value. activity is what Studio \
                      logs by itself and counts toward the task. A task for a certain number of games \
                      ('play one rapid game') takes activity online_games and games: it is ticked \
                      after that many games, however short; minutes stays the time you plan. \
                      Without games, and for every other activity, it is ticked once the logged \
                      minutes reach its minutes. add_task takes no day before \
                      today: training already done is a session, never a task added afterwards. task_id names a task of the \
                      session's own day that the session counts toward; the session takes the \
                      task's area and material where it has none. set_auto_log switches \
                      Studio's automatic logging on or off, and with fast_games whether online \
                      blitz and bullet games count too; it is a \
                      setting, not undone from the change list, and the player can switch it \
                      back on the Training page. The result says per operation what was done or \
                      refused, with the change id; 'unchanged' means the item already was \
                      as asked.",
        parameters: json!({
            "type": "object",
            "properties": {
                "operations": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": MAX_CALENDAR_OPS,
                    "items": {
                        "type": "object",
                        "properties": {
                            "op": {
                                "type": "string",
                                "enum": CALENDAR_OP_FIELDS.map(|(op, _)| op)
                            },
                            "id": { "type": "string" },
                            "date": { "type": "string", "description": "YYYY-MM-DD." },
                            "title": { "type": "string" },
                            "minutes": { "type": "integer", "minimum": 0, "maximum": MAX_TASK_MINUTES },
                            "area": { "type": "string", "description": "A plan area by name." },
                            "material_id": { "type": "string" },
                            "done": { "type": "boolean" },
                            "text": { "type": "string" },
                            "mode": {
                                "type": "string",
                                "enum": ["add", "replace"],
                                "description": "How comment_task and change_session write text and change_date writes note. add, the default: a new line after the stored text, which stays as it is. replace: takes the place of all of it, so read it whole in training_log first; '' then clears it. A date's note is not shown to you."
                            },
                            "kind": { "type": "string", "enum": ["tournament", "club", "other"] },
                            "start_date": { "type": "string" },
                            "end_date": { "type": "string" },
                            "start_time": { "type": "string", "description": "HH:MM." },
                            "end_time": { "type": "string", "description": "HH:MM." },
                            "location": { "type": "string" },
                            "note": { "type": "string" },
                            "repeat_weekly": { "type": "boolean" },
                            "repeat_until": { "type": "string" },
                            "activity": {
                                "type": "string",
                                "enum": std::iter::once("").chain(ACTIVITY_KEYS).collect::<Vec<_>>(),
                                "description": "practice: repertoire practice; chessriddle: ChessRiddle tactics; offline_puzzles; endgames: the endgame trainer; coordinates; online_games: games on a connected account; game_analysis: work on the player's own finished games in Studio."
                            },
                            "games": { "type": "integer", "minimum": 0, "maximum": MAX_TASK_GAMES, "description": "How many online games complete the task. Only with activity online_games." },
                            "task_id": { "type": "string" },
                            "on": { "type": "boolean" },
                            "fast_games": { "type": "boolean" },
                            "player_agreed": { "type": "boolean", "description": PLAYER_AGREED }
                        },
                        "required": ["op"],
                        "additionalProperties": false
                    }
                }
            },
            "required": ["operations"],
            "additionalProperties": false
        }),
    }
}

fn review_spec() -> ToolSpec {
    ToolSpec {
        name: WRITE_REVIEW,
        description: "Save a weekly or monthly review directly: the review of the period that \
                      contains date is created, or its named answers and ratings changed. Name \
                      a question by its text or its number in the plan. When the plan asks no \
                      questions for the period, leave question out for the one free answer, or \
                      give each answer a heading of its own as its question (one line, up to 200 \
                      characters). A review holds up to 8 answers. Write only what the \
                      player said in this conversation, in their words, summarised; never an \
                      answer or a rating they did not give. mode 'add' adds to an answer, \
                      'replace' replaces it (the player's own answer only with player_agreed); \
                      an answer the review already holds needs one of them. \
                      Facts from the training log are added by Studio.",
        parameters: json!({
            "type": "object",
            "properties": {
                "period": { "type": "string", "enum": ["week", "month"] },
                "date": { "type": "string", "description": "A day of the period, YYYY-MM-DD." },
                "answers": {
                    "type": "array",
                    "maxItems": MAX_REVIEW_QUESTIONS_PER_PERIOD,
                    "items": {
                        "type": "object",
                        "properties": {
                            "question": { "type": "string" },
                            "answer": { "type": "string", "description": "Up to 4 KiB." },
                            "mode": { "type": "string", "enum": ["add", "replace"] }
                        },
                        "required": ["answer"],
                        "additionalProperties": false
                    }
                },
                "ratings": {
                    "type": "array",
                    "maxItems": MAX_REVIEW_RATING_LINES,
                    "items": {
                        "type": "object",
                        "properties": {
                            "label": { "type": "string" },
                            "value": { "type": "integer", "minimum": 0, "maximum": MAX_REVIEW_RATING_VALUE }
                        },
                        "required": ["label", "value"],
                        "additionalProperties": false
                    },
                    "description": "Monthly only: the numbers the player gave, such as a rating."
                },
                "player_agreed": { "type": "boolean", "description": PLAYER_AGREED }
            },
            "required": ["period", "date"],
            "additionalProperties": false
        }),
    }
}

fn material_spec() -> ToolSpec {
    ToolSpec {
        name: EDIT_MATERIAL,
        description: "Change one of the player's training materials by id: title, kind, area, \
                      source, series, status, location (where to resume: a page, chapter or lesson), note \
                      ('add' or 'replace'), and its text, copied from a message of the running \
                      conversation or composed like create_material's (only a text file is \
                      replaced). The location, status and an added note need no agreement; \
                      the rest of the player's material needs player_agreed.",
        parameters: json!({
            "type": "object",
            "properties": {
                "id": { "type": "string" },
                "title": { "type": "string" },
                "kind": { "type": "string" },
                "area": { "type": "string", "description": "A plan area by name; '' removes it." },
                "source": { "type": "string", "description": SOURCE },
                "series": { "type": "string", "description": SERIES },
                "status": { "type": "string", "enum": STATUSES, "description": STATUS },
                "location": { "type": "string", "description": "'' removes it." },
                "note": { "type": "string" },
                "note_mode": { "type": "string", "enum": ["add", "replace"] },
                "text": { "type": "string", "enum": ["whole_message", "passage", "composed"] },
                "from": { "type": "string", "enum": ["player", "coach"] },
                "message": { "type": "integer", "minimum": 0 },
                "begins_with": { "type": "string" },
                "ends_with": { "type": "string" },
                "body": { "type": "string" },
                "player_agreed": { "type": "boolean", "description": PLAYER_AGREED }
            },
            "required": ["id"],
            "additionalProperties": false
        }),
    }
}

fn puzzle_notes_spec() -> ToolSpec {
    ToolSpec {
        name: WRITE_PUZZLE_NOTES,
        description: "Write, change or remove the notes on the player's judged ChessRiddle \
                      puzzles, the ones the player writes with \"What happened?\" in the trainer, \
                      1 to 20 per call. training_overview and practice_sessions show the notes \
                      and name each puzzle by session and attempt. Fields left out stay as they \
                      are, '' clears one. The result says per note what was done or refused, with \
                      the change id. undo_changes takes it back.",
        parameters: json!({
            "type": "object",
            "properties": {
                "notes": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": MAX_PUZZLE_NOTES_PER_CALL,
                    "items": {
                        "type": "object",
                        "properties": {
                            "session": { "type": "string", "description": "The session's id, the first part of [[puzzle:<session>:<attempt>]]." },
                            "attempt": { "type": "integer", "minimum": 1, "description": "The attempt's number in the session, the last part of that mark." },
                            "text": { "type": "string", "description": "The whole note, at most 500 characters." },
                            "kind": { "type": "string", "description": "One of the player's kinds of mistake by its name; only on a puzzle that was not solved." },
                            "remove": { "type": "boolean", "description": "true removes the note; then without text and kind." }
                        },
                        "required": ["session", "attempt"],
                        "additionalProperties": false
                    }
                },
                "player_agreed": { "type": "boolean", "description": PLAYER_AGREED }
            },
            "required": ["notes"],
            "additionalProperties": false
        }),
    }
}

fn sort_spec() -> ToolSpec {
    ToolSpec {
        name: SORT_MATERIALS,
        description: "Give many training materials their source, series and status in one call: \
                      each group names the materials by id and the fields they all get; a field \
                      left out stays as it is. First tell the player in words how you would sort \
                      them; call this only after the player agreed, and then with player_agreed. \
                      One call takes a whole collection, up to 200 changed materials per answer. \
                      A refusal changes nothing. undo_changes takes the whole sorting back, or \
                      single materials by the change_id the result lists for the first ones.",
        parameters: json!({
            "type": "object",
            "properties": {
                "groups": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": MAX_TRAINING_MATERIALS,
                    "items": {
                        "type": "object",
                        "properties": {
                            "ids": {
                                "type": "array",
                                "minItems": 1,
                                "maxItems": MAX_TRAINING_MATERIALS,
                                "items": { "type": "string" },
                                "description": "Material ids; each id in one group only."
                            },
                            "source": { "type": "string", "description": SOURCE },
                            "series": { "type": "string", "description": SERIES },
                            "status": { "type": "string", "enum": STATUSES, "description": STATUS }
                        },
                        "required": ["ids"],
                        "additionalProperties": false
                    }
                },
                "player_agreed": { "type": "boolean", "description": PLAYER_AGREED }
            },
            "required": ["groups"],
            "additionalProperties": false
        }),
    }
}

// ---------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AreaArg {
    name: String,
    #[serde(default)]
    weekly_target_minutes: Option<u32>,
    #[serde(default)]
    activities: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AreaChangeArg {
    name: String,
    #[serde(default)]
    new_name: Option<String>,
    /// Absent keeps the target, `null` removes it.
    #[serde(default, deserialize_with = "present")]
    weekly_target_minutes: Option<Option<u32>>,
    #[serde(default)]
    activities: Option<Vec<String>>,
}

/// A present field, `null` included, as `Some`: tells "remove" from "keep".
fn present<'de, D, T>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PlanArgs {
    mode: String,
    #[serde(default)]
    goal: Option<String>,
    #[serde(default)]
    note: Option<String>,
    #[serde(default)]
    note_add: Option<String>,
    #[serde(default)]
    first_weekday: Option<u8>,
    #[serde(default)]
    areas: Vec<AreaArg>,
    #[serde(default)]
    areas_add: Vec<AreaArg>,
    #[serde(default)]
    areas_change: Vec<AreaChangeArg>,
    #[serde(default)]
    areas_remove: Vec<String>,
    #[serde(default)]
    weekly_questions: Option<Vec<String>>,
    #[serde(default)]
    monthly_questions: Option<Vec<String>>,
    #[serde(default)]
    player_agreed: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CalendarArgs {
    operations: Vec<CalendarOp>,
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct CalendarOp {
    op: String,
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    date: Option<String>,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    minutes: Option<u32>,
    #[serde(default)]
    area: Option<String>,
    #[serde(default)]
    material_id: Option<String>,
    #[serde(default)]
    done: Option<bool>,
    #[serde(default)]
    text: Option<String>,
    #[serde(default)]
    mode: Option<String>,
    #[serde(default)]
    kind: Option<String>,
    #[serde(default)]
    start_date: Option<String>,
    #[serde(default)]
    end_date: Option<String>,
    #[serde(default)]
    start_time: Option<String>,
    #[serde(default)]
    end_time: Option<String>,
    #[serde(default)]
    location: Option<String>,
    #[serde(default)]
    note: Option<String>,
    #[serde(default)]
    repeat_weekly: Option<bool>,
    #[serde(default)]
    repeat_until: Option<String>,
    #[serde(default)]
    activity: Option<String>,
    #[serde(default)]
    games: Option<u32>,
    #[serde(default)]
    task_id: Option<String>,
    #[serde(default)]
    on: Option<bool>,
    #[serde(default)]
    fast_games: Option<bool>,
    #[serde(default)]
    player_agreed: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReviewAnswerArg {
    #[serde(default)]
    question: String,
    answer: String,
    #[serde(default)]
    mode: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RatingArg {
    label: String,
    value: u32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReviewArgs {
    period: String,
    date: String,
    #[serde(default)]
    answers: Vec<ReviewAnswerArg>,
    #[serde(default)]
    ratings: Vec<RatingArg>,
    #[serde(default)]
    player_agreed: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MaterialArgs {
    id: String,
    #[serde(default)]
    title: Option<String>,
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
    location: Option<String>,
    #[serde(default)]
    note: Option<String>,
    #[serde(default)]
    note_mode: Option<String>,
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
    player_agreed: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SortGroupArg {
    ids: Vec<String>,
    #[serde(default)]
    source: Option<String>,
    #[serde(default)]
    series: Option<String>,
    #[serde(default)]
    status: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SortArgs {
    groups: Vec<SortGroupArg>,
    #[serde(default)]
    player_agreed: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PuzzleNoteArg {
    session: String,
    attempt: u32,
    #[serde(default)]
    text: Option<String>,
    #[serde(default)]
    kind: Option<String>,
    #[serde(default)]
    remove: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PuzzleNotesArgs {
    notes: Vec<PuzzleNoteArg>,
    #[serde(default)]
    player_agreed: bool,
}

/// The groups to sort as the store takes them, or the refusal the model reads: every group sets
/// something, every status is known and no id is named twice.
fn sort_groups(args: Vec<SortGroupArg>) -> Result<Vec<CoachMaterialSort>, String> {
    let mut seen = HashSet::new();
    let mut groups = Vec::with_capacity(args.len());
    for group in args {
        let status = group.status.as_deref().map(parse_status).transpose()?;
        if group.source.is_none() && group.series.is_none() && status.is_none() {
            return Err(error_result(
                "Every group sets at least one of source, series and status.",
            ));
        }
        let mut ids = Vec::with_capacity(group.ids.len());
        for id in group.ids {
            let id = id.trim().to_owned();
            if !seen.insert(id.clone()) {
                return Err(error_result(&format!(
                    "The id {} is named twice; name each material in one group only.",
                    truncate_chars(&id, MAX_ID_CHARS)
                )));
            }
            ids.push(id);
        }
        groups.push(CoachMaterialSort {
            ids,
            source: clearable(group.source),
            series: clearable(group.series),
            status,
        });
    }
    if seen.is_empty() || seen.len() > MAX_TRAINING_MATERIALS {
        return Err(error_result(&format!(
            "Name 1 to {MAX_TRAINING_MATERIALS} materials by id."
        )));
    }
    Ok(groups)
}

fn text_mode(raw: &str) -> Option<CoachTextMode> {
    match raw.trim() {
        "add" => Some(CoachTextMode::Add),
        "replace" => Some(CoachTextMode::Replace),
        _ => None,
    }
}

/// [`text_mode`] of an optional field, which adds when it is left out.
fn text_mode_or_add(raw: Option<&str>) -> Option<CoachTextMode> {
    raw.map_or(Some(CoachTextMode::Add), text_mode)
}

/// An optional text the model clears with `''`.
fn clearable(raw: Option<String>) -> Option<Option<String>> {
    raw.map(|value| {
        let trimmed = value.trim();
        (!trimmed.is_empty()).then(|| trimmed.to_owned())
    })
}

/// Why a call cannot be taken when `given`, its JSON object, names fields that `name` (one of
/// `table`'s operations or modes) would ignore; `None` when it uses them all. `null` counts as not
/// given, and an unknown `name` is the caller's to refuse. `name_field` is the field that holds
/// `name`.
fn ignored_fields_refusal(
    table: &FieldTable,
    name_field: &str,
    name: &str,
    given: &Value,
) -> Option<String> {
    let has = |groups: &[&[&str]], field: &str| groups.iter().any(|group| group.contains(&field));
    let (_, takes) = table.iter().find(|(entry, _)| *entry == name)?;
    let ignored: Vec<String> = given
        .as_object()?
        .iter()
        .filter(|(field, value)| {
            !value.is_null()
                && ![name_field, "player_agreed"].contains(&field.as_str())
                && !has(takes, field)
        })
        .map(|(field, _)| {
            // The two names of a day are easily taken for each other.
            let twin = match field.as_str() {
                "date" => "start_date",
                "start_date" => "date",
                _ => "",
            };
            if has(takes, twin) {
                return format!("{field} (use {twin})");
            }
            let owners: Vec<&str> = table
                .iter()
                .filter(|(_, groups)| has(groups, field))
                .map(|(entry, _)| *entry)
                .collect();
            format!("{field} (it belongs to {})", owners.join(", "))
        })
        .collect();
    (!ignored.is_empty()).then(|| {
        format!(
            "{name} does not take {}. Nothing was written for it.",
            ignored.join(", ")
        )
    })
}

fn refusal_text(refusal: &CoachTrainingRefusal) -> Cow<'static, str> {
    let text = match refusal {
        CoachTrainingRefusal::PlayersItem => {
            "The player wrote this. Change or delete it only after the player asked for exactly \
             this change or agreed to it in this conversation, and then with player_agreed; or \
             add to it."
        }
        CoachTrainingRefusal::TurnLimit => {
            "This answer has made the most training changes one answer may; continue in the next."
        }
        CoachTrainingRefusal::NotFound => "There is no such item; read training_log for the ids.",
        CoachTrainingRefusal::Full => {
            "The calendar, the day or the notebook holds the most it can."
        }
        CoachTrainingRefusal::Invalid => {
            "The values are outside the item's bounds, or name an area or material that does \
             not exist."
        }
        CoachTrainingRefusal::Breaks(rule) => rule,
        CoachTrainingRefusal::Unchanged => "Everything already was as asked; nothing was written.",
        CoachTrainingRefusal::PlanExists => {
            "The player has a plan of their own: patch it, or replace it with player_agreed after \
             the player agreed."
        }
        CoachTrainingRefusal::NoPlan => "There is no plan yet; create one.",
        CoachTrainingRefusal::AreaRenamedAndRemoved => {
            "The patch renames an area and removes it too: name it in areas_change or in \
             areas_remove, by its name in the stored plan."
        }
        CoachTrainingRefusal::TaskNotOnDay => {
            "A session counts toward a task of its own day only: task_id names no task on the \
             session's date. Read training_log for the day's tasks, or leave task_id out."
        }
        CoachTrainingRefusal::UnknownQuestion(questions) if questions.is_empty() => {
            "A number names a question of the plan, and the plan asks none for this period: leave \
             question out for the one free answer, or name an answer by its heading."
        }
        CoachTrainingRefusal::UnknownQuestion(questions) => {
            let listed: Vec<String> = questions
                .iter()
                .enumerate()
                .map(|(index, question)| format!("{}. {question}", index + 1))
                .collect();
            return Cow::Owned(format!(
                "The plan does not ask this question for the period. Name one of its questions by \
                 its text or number: {}",
                listed.join(" ")
            ));
        }
    };
    Cow::Borrowed(text)
}

fn task_value(task: &TrainingTask) -> Value {
    json!({
        "id": task.id, "date": task.date, "title": task.title, "minutes": task.minutes,
        "area": task.area_name, "done": task.done, "comment": task.comment,
        "activity": task.activity.map(TrainingActivity::key),
        "games": task.games, "logged_games": task.logged_games,
        "logged_minutes": task.logged_minutes, "done_minutes": task.done_minutes,
    })
}

fn event_value(event: &CalendarEvent) -> Value {
    let mut value = json!({
        "id": event.id, "kind": event.kind.as_db(), "title": event.title,
        "start_date": event.start_date, "end_date": event.end_date,
        "start_time": event.start_time, "end_time": event.end_time,
        "repeat_weekly": event.repeat_weekly, "repeat_until": event.repeat_until,
        "skipped_days": event.skipped_days,
    });
    if event.repeat_weekly {
        value["weeks"] = json!(match &event.repeat_until {
            Some(until) => format!(
                "one item for every week from {} until {until}",
                event.start_date
            ),
            None => format!(
                "one item for every week from {}, without an end",
                event.start_date
            ),
        });
    }
    value
}

/// What a delete took away. A date is read back whole, so the answer can say what is gone.
fn deleted_value(deleted: &CoachDeletedItem) -> Value {
    let mut value = json!({ "deleted": deleted.title });
    if let Some(event) = &deleted.event {
        value["removed"] = event_value(event);
        if event.repeat_weekly {
            value["effect"] = json!("The weekly date is gone with all its weeks, past and coming.");
        }
    }
    value
}

/// The date `op` makes of the stored one. A new first day alone moves the last day with it. Times,
/// and the end of a repeat, that the call did not name go when the new date cannot have them: they
/// are leftovers of the old one (times on a longer date, the end of a repeat switched off), while a
/// value the call did name is checked and refused.
fn changed_event(
    current: &CalendarEvent,
    kind: Option<CalendarEventKind>,
    mode: CoachTextMode,
    op: CalendarOp,
) -> CalendarEventInput {
    let start_date = op.start_date.unwrap_or_else(|| current.start_date.clone());
    let end_date = op
        .end_date
        .unwrap_or_else(|| moved_last_day(current, &start_date));
    let repeat_weekly = op.repeat_weekly.unwrap_or(current.repeat_weekly);
    let start_time = clearable(op.start_time).unwrap_or_else(|| {
        (start_date == end_date)
            .then(|| current.start_time.clone())
            .flatten()
    });
    let end_time = clearable(op.end_time).unwrap_or_else(|| {
        start_time
            .is_some()
            .then(|| current.end_time.clone())
            .flatten()
    });
    let repeat_until = clearable(op.repeat_until).unwrap_or_else(|| {
        repeat_weekly
            .then(|| current.repeat_until.clone())
            .flatten()
    });
    CalendarEventInput {
        kind: kind.unwrap_or(current.kind),
        title: op.title.unwrap_or_else(|| current.title.clone()),
        start_date,
        end_date,
        start_time,
        end_time,
        location: op.location.unwrap_or_else(|| current.location.clone()),
        note: match op.note {
            Some(note) => mode.written(&current.note, note),
            None => current.note.clone(),
        },
        repeat_weekly,
        repeat_until,
        skipped_days: current.skipped_days.clone(),
    }
}

/// The last day of `current` once its first day is `start_date`: as many days later as before. A
/// `start_date` that is no day comes back as it is, for the check to refuse.
fn moved_last_day(current: &CalendarEvent, start_date: &str) -> String {
    let day = parse_calendar_date;
    let moved = match (
        day(&current.start_date),
        day(&current.end_date),
        day(start_date),
    ) {
        (Some(first), Some(last), Some(start)) => start.checked_add_signed(last - first),
        _ => None,
    };
    moved.map_or_else(|| start_date.to_owned(), format_date)
}

fn session_value(note: &TrainingSessionNote) -> Value {
    json!({
        "id": note.id, "date": note.date, "minutes": note.minutes, "area": note.area_name,
        "text": note.text, "task_id": note.task_id,
        "source": note.source.map(TrainingActivity::key), "exercises": note.exercises,
        "subject": note.subject,
        "solved_elsewhere": note.solved_elsewhere,
    })
}

/// The material as the model reads it back. Its location is part of it only when the model set it
/// in this call: where a material is kept may be a path or an address with a token, and is never
/// sent otherwise (as in `format_material_line`).
fn material_value(material: &TrainingMaterial, location_was_set: bool) -> Value {
    let mut value = json!({
        "id": material.id, "title": material.title, "kind": material.kind,
        "source": material.source, "series": material.series,
        "status": material.status.map(TrainingMaterialStatus::as_db),
        "note": material.note,
    });
    if location_was_set {
        value["location"] = json!(material.location);
    }
    value
}

/// What the spawned part of `edit_material` came to.
enum EditDone {
    Edited {
        result: Box<Result<CoachTrainingOutcome<TrainingMaterial>, NotebookError>>,
        /// A replaced text went back after a refused or failed edit (always true otherwise).
        taken_back: bool,
    },
    NotText,
    TextFailed(MaterialStoreError),
}

/// What one write came to, as the result reads it.
enum Written {
    Value(Value),
    StoreFailed(NotebookError),
}

fn outcome<T>(
    result: Result<CoachTrainingOutcome<T>, NotebookError>,
    read_back: impl FnOnce(&T) -> Value,
) -> Result<Written, CoachError> {
    match result {
        Ok(Ok(done)) => Ok(Written::Value(json!({
            "outcome": "done",
            "change_id": done.change_id,
            "item": read_back(&done.item),
        }))),
        Ok(Err(refusal)) => Ok(Written::Value(refusal_value(
            &refusal,
            &refusal_text(&refusal),
        ))),
        Err(NotebookError::Cancelled) => Err(CoachError::Cancelled),
        Err(NotebookError::InvalidInput) => Ok(Written::Value(json!({
            "outcome": "refused",
            "reason": refusal_text(&CoachTrainingRefusal::Invalid),
        }))),
        Err(err) => Ok(Written::StoreFailed(err)),
    }
}

/// A write the store did not do. One that asked for what already is there is `unchanged`, not
/// refused.
fn refusal_value(refusal: &CoachTrainingRefusal, reason: &str) -> Value {
    let outcome = match refusal {
        CoachTrainingRefusal::Unchanged => "unchanged",
        _ => "refused",
    };
    json!({ "outcome": outcome, "reason": reason })
}

fn refused(reason: &str) -> Written {
    Written::Value(json!({ "outcome": "refused", "reason": reason }))
}

/// What was asked of a puzzle's note cannot be done, in words for the model.
fn puzzle_note_refusal(refusal: &CoachTrainingRefusal) -> String {
    match refusal {
        CoachTrainingRefusal::NotFound => "No judged ChessRiddle puzzle, or no note to remove, is \
             stored under this session and attempt. training_overview and practice_sessions name \
             them."
            .to_owned(),
        CoachTrainingRefusal::Full => "The notebook holds the most notes it can.".to_owned(),
        CoachTrainingRefusal::Invalid => format!(
            "A note has a text of up to {MAX_NOTE_CHARS} characters, or one of the player's kinds \
             of mistake by its name, or both. A solved puzzle takes a text alone. Use remove to \
             take a note away."
        ),
        other => refusal_text(other).into_owned(),
    }
}

// ---------------------------------------------------------------------------
// The tools
// ---------------------------------------------------------------------------

pub(crate) struct TrainingWriteTools {
    notebook: Arc<NotebookStore>,
    files: Arc<MaterialFileStore>,
    /// Holds the puzzles a note is about.
    practice: Option<Arc<PracticeSessionStore>>,
    turn_id: String,
    writes_training: bool,
    /// Newest-first copyable messages of the running conversation.
    copy_messages: Vec<CopyableMessage>,
    cancellation: CancellationToken,
}

impl TrainingWriteTools {
    pub(crate) fn new(
        notebook: Arc<NotebookStore>,
        files: Arc<MaterialFileStore>,
        turn_id: String,
        writes_training: bool,
        question: Option<String>,
        cancellation: CancellationToken,
    ) -> Self {
        Self {
            notebook,
            files,
            practice: None,
            turn_id,
            writes_training,
            copy_messages: question
                .map(|text| {
                    vec![CopyableMessage {
                        speaker: CopySpeaker::Player,
                        text,
                    }]
                })
                .unwrap_or_default(),
            cancellation,
        }
    }

    /// The newest-first copyable messages `edit_material` searches.
    pub(crate) fn with_copy_messages(mut self, messages: Vec<CopyableMessage>) -> Self {
        self.copy_messages = messages;
        self
    }

    pub(crate) fn with_practice(mut self, practice: Option<Arc<PracticeSessionStore>>) -> Self {
        self.practice = practice;
        self
    }

    /// Runs `call` when it is one of these tools; `None` otherwise. A call while the player does
    /// not let the Coach write training is refused.
    pub(crate) async fn execute(
        &self,
        call: &ToolCall,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Option<Result<String, CoachError>> {
        let name = call.name.as_str();
        if ![
            WRITE_PLAN,
            WRITE_CALENDAR,
            WRITE_REVIEW,
            EDIT_MATERIAL,
            SORT_MATERIALS,
            WRITE_PUZZLE_NOTES,
        ]
        .contains(&name)
        {
            return None;
        }
        if !self.writes_training {
            return Some(Ok(error_result(
                "The player has switched off writing the training side for the Coach.",
            )));
        }
        on_activity(PersonalActivity::noting(None));
        Some(match name {
            WRITE_PLAN => self.write_plan(&call.arguments).await,
            WRITE_CALENDAR => self.write_calendar(&call.arguments).await,
            WRITE_REVIEW => self.write_review(&call.arguments).await,
            SORT_MATERIALS => self.sort_materials(&call.arguments).await,
            WRITE_PUZZLE_NOTES => self.write_puzzle_notes(&call.arguments).await,
            _ => self.edit_material(&call.arguments).await,
        })
    }

    fn check_cancelled(&self) -> Result<(), CoachError> {
        if self.cancellation.is_cancelled() {
            Err(CoachError::Cancelled)
        } else {
            Ok(())
        }
    }

    /// The plan's areas as (id, name); none without a plan.
    async fn areas(&self) -> Result<Vec<(String, String)>, NotebookError> {
        Ok(self
            .notebook
            .get_training_plan()
            .await?
            .plan
            .map(|plan| plan.areas.into_iter().map(|a| (a.id, a.name)).collect())
            .unwrap_or_default())
    }

    fn finish(&self, tag: &str, written: Written) -> String {
        match written {
            Written::Value(value) => bound_tool_result(
                tag,
                &serde_json::to_string_pretty(&value).unwrap_or_default(),
            ),
            Written::StoreFailed(err) => {
                log::warn!(
                    "personal_coach: {tag} failed (turn_id={}): the notebook store failed: {err:?}",
                    self.turn_id
                );
                error_result("The notebook could not be written; nothing was written.")
            }
        }
    }

    async fn write_plan(&self, arguments: &str) -> Result<String, CoachError> {
        let args: PlanArgs = match tool_arguments(
            arguments,
            "expected { mode: 'create' | 'patch', goal?, note?, \
                 note_add?, first_weekday?, areas?, areas_add?, areas_change?, areas_remove?, \
                 weekly_questions?, monthly_questions?, player_agreed? }.",
        ) {
            Ok(args) => args,
            Err(refusal) => return Ok(refusal),
        };
        let given = serde_json::from_str::<Value>(arguments).unwrap_or_default();
        if let Some(reason) =
            ignored_fields_refusal(&PLAN_MODE_FIELDS, "mode", args.mode.trim(), &given)
        {
            return Ok(self.finish("write_plan_result", refused(&reason)));
        }
        let known = |keys: &[String]| -> Option<Vec<TrainingActivity>> {
            keys.iter()
                .map(|key| TrainingActivity::from_key(key.trim()))
                .collect()
        };
        let all_known = args
            .areas
            .iter()
            .chain(&args.areas_add)
            .map(|area| &area.activities)
            .chain(
                args.areas_change
                    .iter()
                    .filter_map(|change| change.activities.as_ref()),
            )
            .all(|keys| known(keys).is_some());
        if !all_known {
            return Ok(self.finish(
                "write_plan_result",
                refused(&format!("activities are of {}.", ACTIVITY_KEYS.join(", "))),
            ));
        }
        let area = |a: AreaArg| SaveTrainingAreaInput {
            id: None,
            name: a.name,
            weekly_target_minutes: a.weekly_target_minutes,
            activities: known(&a.activities).unwrap_or_default(),
        };
        let write = match args.mode.trim() {
            "create" => CoachPlanWrite::Create(SaveTrainingPlanInput {
                goal: args.goal.unwrap_or_default(),
                note: args.note.unwrap_or_default(),
                first_weekday: args.first_weekday.unwrap_or(1),
                areas: args.areas.into_iter().map(area).collect(),
                weekly_questions: args.weekly_questions.unwrap_or_default(),
                monthly_questions: args.monthly_questions.unwrap_or_default(),
            }),
            "patch" => CoachPlanWrite::Patch(CoachPlanPatch {
                goal: args.goal,
                note: args.note,
                note_add: args.note_add,
                first_weekday: args.first_weekday,
                areas_add: args.areas_add.into_iter().map(area).collect(),
                areas_change: args
                    .areas_change
                    .into_iter()
                    .map(|change| CoachAreaChange {
                        name: change.name,
                        new_name: change.new_name,
                        weekly_target_minutes: change.weekly_target_minutes,
                        activities: change.activities.as_deref().and_then(known),
                    })
                    .collect(),
                areas_remove: args.areas_remove,
                weekly_questions: args.weekly_questions,
                monthly_questions: args.monthly_questions,
            }),
            _ => return Ok(error_result("mode is 'create' or 'patch'.")),
        };
        self.check_cancelled()?;
        let result = self
            .notebook
            .coach_write_plan(self.turn_id.clone(), write, args.player_agreed)
            .await;
        let written = outcome(result, |written| {
            let plan = &written.plan;
            let mut value = json!({
                "goal": plan.goal,
                "note": plan.note,
                "first_weekday": plan.first_weekday,
                "areas": plan.areas.iter().map(|a| json!({
                    "name": a.name, "weekly_target_minutes": a.weekly_target_minutes,
                    "activities": a.activities.iter().map(|activity| activity.key()).collect::<Vec<_>>(),
                })).collect::<Vec<_>>(),
                "weekly_questions": plan.weekly_questions.iter().map(|q| &q.text).collect::<Vec<_>>(),
                "monthly_questions": plan.monthly_questions.iter().map(|q| &q.text).collect::<Vec<_>>(),
            });
            // Only a write that removed an area says so, with the names, so the stored note above
            // is never mistaken for this warning (2026-12-21 Coach feedback).
            if !written.removed_areas.is_empty() {
                value["removed_areas"] = json!({
                    "names": written.removed_areas,
                    "effect": "These areas are cleared from their tasks, sessions and materials; an undo brings the areas and those links back.",
                });
            }
            value
        })?;
        Ok(self.finish("write_plan_result", written))
    }

    async fn write_calendar(&self, arguments: &str) -> Result<String, CoachError> {
        let args: CalendarArgs = match tool_arguments(
            arguments,
            "expected { operations: [{ op, ... }] } with the fields the \
                 description names.",
        ) {
            Ok(args) => args,
            Err(refusal) => return Ok(refusal),
        };
        if args.operations.is_empty() || args.operations.len() > MAX_CALENDAR_OPS {
            return Ok(error_result(&format!(
                "Give 1 to {MAX_CALENDAR_OPS} operations per call."
            )));
        }
        let given = serde_json::from_str::<Value>(arguments).unwrap_or_default();
        let needs_areas = args
            .operations
            .iter()
            .any(|op| op.area.as_deref().is_some_and(|a| !a.trim().is_empty()));
        let areas = if needs_areas {
            match self.areas().await {
                Ok(areas) => areas,
                Err(NotebookError::Cancelled) => return Err(CoachError::Cancelled),
                Err(err) => {
                    return Ok(self.finish("write_calendar_result", Written::StoreFailed(err)))
                }
            }
        } else {
            Vec::new()
        };
        let total = args.operations.len();
        let mut items = Vec::with_capacity(total);
        for (index, op) in args.operations.into_iter().enumerate() {
            // A stopped turn writes nothing more, also between the operations of one call.
            self.check_cancelled()?;
            let name = op.op.clone();
            let id = op.id.clone();
            let ignored = ignored_fields_refusal(
                &CALENDAR_OP_FIELDS,
                "op",
                &name,
                &given["operations"][index],
            );
            let written = match ignored {
                Some(reason) => refused(&reason),
                None => self.calendar_op(op, &areas).await?,
            };
            match written {
                Written::Value(mut value) => {
                    value["op"] = json!(name);
                    // A new item's identifier stays when a long result leaves the item itself out.
                    let id = id.map_or_else(|| value["item"]["id"].clone(), Value::from);
                    if !id.is_null() {
                        value["id"] = id;
                    }
                    items.push(value);
                }
                Written::StoreFailed(err) => {
                    log::warn!(
                        "personal_coach: write_calendar stopped (turn_id={}): the notebook store failed: {err:?}",
                        self.turn_id
                    );
                    items.push(json!({ "op": name, "outcome": "notAttempted",
                        "reason": "The notebook could not be written; nothing more was written." }));
                    for _ in index + 1..total {
                        items.push(json!({ "outcome": "notAttempted" }));
                    }
                    break;
                }
            }
        }
        Ok(written_items_result(
            "write_calendar_result",
            "operations",
            "item",
            items,
        ))
    }

    async fn calendar_op(
        &self,
        op: CalendarOp,
        areas: &[(String, String)],
    ) -> Result<Written, CoachError> {
        let turn = self.turn_id.clone();
        let store = &self.notebook;
        // `None` keeps the area, `Some(None)` removes it.
        let area = match op.area.as_deref() {
            None => None,
            Some(name) if name.trim().is_empty() => Some(None),
            Some(name) => match resolve_area(areas, Some(name)) {
                Ok(found) => Some(found.map(|(id, _)| id)),
                Err(_) => return Ok(refused("The area is not one of the plan's areas.")),
            },
        };
        let material = clearable(op.material_id.clone());
        // `None` keeps the trainer, `Some(None)` removes it.
        let activity = match op.activity.as_deref().map(str::trim) {
            None => None,
            Some("") => Some(None),
            Some(key) => match TrainingActivity::from_key(key) {
                Some(surface) => Some(Some(surface)),
                None => return Ok(refused("activity is not one Studio logs by itself.")),
            },
        };
        let task_link = clearable(op.task_id.clone());
        let Some(mode) = text_mode_or_add(op.mode.as_deref()) else {
            return Ok(refused("mode is 'add' or 'replace'."));
        };
        let need_id = || op.id.clone().filter(|id| !id.trim().is_empty());
        Ok(match op.op.as_str() {
            "add_task" => {
                let (Some(date), Some(title)) = (op.date, op.title) else {
                    return Ok(refused("add_task needs date and title."));
                };
                outcome(
                    store
                        .coach_add_task(
                            turn,
                            date,
                            title,
                            op.minutes.filter(|m| *m > 0),
                            area.flatten(),
                            material.flatten(),
                            activity.flatten(),
                            op.games.filter(|games| *games > 0),
                        )
                        .await,
                    task_value,
                )?
            }
            "change_task" => {
                let Some(id) = need_id() else {
                    return Ok(refused("change_task needs id."));
                };
                let patch = CoachTaskPatch {
                    date: op.date,
                    title: op.title,
                    minutes: op.minutes.map(|m| (m > 0).then_some(m)),
                    area_id: area,
                    material_id: material,
                    activity,
                    games: op.games.map(|games| (games > 0).then_some(games)),
                };
                outcome(
                    store
                        .coach_change_task(turn, id, patch, op.player_agreed)
                        .await,
                    task_value,
                )?
            }
            "tick_task" => {
                let (Some(id), Some(done)) = (need_id(), op.done) else {
                    return Ok(refused("tick_task needs id and done."));
                };
                outcome(
                    store.coach_tick_task(turn, id, done, op.minutes).await,
                    task_value,
                )?
            }
            "comment_task" => {
                let (Some(id), Some(text)) = (need_id(), op.text) else {
                    return Ok(refused("comment_task needs id and text."));
                };
                outcome(
                    store
                        .coach_comment_task(turn, id, text, mode, op.player_agreed)
                        .await,
                    task_value,
                )?
            }
            "delete_task" | "delete_date" | "delete_session" => {
                let Some(id) = need_id() else {
                    return Ok(refused("A delete needs id."));
                };
                let kind = match op.op.as_str() {
                    "delete_task" => CoachChangeKind::Task,
                    "delete_date" => CoachChangeKind::Event,
                    _ => CoachChangeKind::SessionNote,
                };
                outcome(
                    store
                        .coach_delete_item(turn, kind, id, op.player_agreed)
                        .await,
                    deleted_value,
                )?
            }
            "add_date" => {
                let (Some(title), Some(start_date)) = (op.title.clone(), op.start_date.clone())
                else {
                    return Ok(refused("add_date needs title and start_date."));
                };
                let Some(kind) = event_kind(op.kind.as_deref().unwrap_or("other")) else {
                    return Ok(refused("kind is tournament, club or other."));
                };
                let input = CalendarEventInput {
                    kind,
                    title,
                    end_date: op.end_date.clone().unwrap_or_else(|| start_date.clone()),
                    start_date,
                    start_time: op.start_time,
                    end_time: op.end_time,
                    location: op.location.unwrap_or_default(),
                    note: op.note.unwrap_or_default(),
                    repeat_weekly: op.repeat_weekly.unwrap_or(false),
                    repeat_until: op.repeat_until,
                    skipped_days: Vec::new(),
                };
                outcome(store.coach_add_event(turn, input).await, event_value)?
            }
            "change_date" => {
                let Some(id) = need_id() else {
                    return Ok(refused("change_date needs id."));
                };
                let kind = match op.kind.as_deref().map(event_kind) {
                    None => None,
                    Some(Some(kind)) => Some(kind),
                    Some(None) => return Ok(refused("kind is tournament, club or other.")),
                };
                let agreed = op.player_agreed;
                let merge =
                    move |current: &CalendarEvent| Ok(changed_event(current, kind, mode, op));
                outcome(
                    store.coach_change_event(turn, id, merge, agreed).await,
                    event_value,
                )?
            }
            "skip_week" | "restore_week" => {
                let (Some(id), Some(day)) = (need_id(), op.date) else {
                    return Ok(refused("skip_week and restore_week need id and date."));
                };
                let change = if op.op == "skip_week" {
                    with_week_skipped
                } else {
                    with_week_restored
                };
                let merge = move |current: &CalendarEvent| change(current, &day);
                outcome(
                    store
                        .coach_change_event(turn, id, merge, op.player_agreed)
                        .await,
                    event_value,
                )?
            }
            "log_session" => {
                let (Some(date), Some(minutes)) = (op.date, op.minutes) else {
                    return Ok(refused("log_session needs date and minutes."));
                };
                outcome(
                    store
                        .coach_log_session(
                            turn,
                            date,
                            minutes,
                            area.flatten(),
                            material.flatten(),
                            op.text.unwrap_or_default(),
                            task_link.flatten(),
                        )
                        .await,
                    session_value,
                )?
            }
            "change_session" => {
                let Some(id) = need_id() else {
                    return Ok(refused("change_session needs id."));
                };
                let patch = CoachSessionPatch {
                    date: op.date,
                    minutes: op.minutes,
                    area_id: area,
                    material_id: material,
                    text: op.text.map(|text| (text, mode)),
                    task_id: task_link,
                };
                outcome(
                    store
                        .coach_change_session(turn, id, patch, op.player_agreed)
                        .await,
                    session_value,
                )?
            }
            "set_auto_log" => {
                if op.on.is_none() && op.fast_games.is_none() {
                    return Ok(refused("set_auto_log needs on or fast_games."));
                }
                match store.set_auto_log_settings(op.on, op.fast_games).await {
                    Ok(stored) => Written::Value(json!({
                        "outcome": "done",
                        "auto_log": stored.on,
                        "fast_games": stored.fast_games,
                        "note": "A setting: not in the change list; the player switches it on the \
                                 Training page.",
                    })),
                    Err(NotebookError::Cancelled) => return Err(CoachError::Cancelled),
                    Err(error) => refused(&format!(
                        "The notebook could not store the setting ({error})."
                    )),
                }
            }
            _ => refused("Unknown op; see the tool's description."),
        })
    }

    async fn write_review(&self, arguments: &str) -> Result<String, CoachError> {
        let args: ReviewArgs = match tool_arguments(
            arguments,
            "expected { period: 'week' | 'month', date, answers?: \
                 [{ question?, answer, mode? }], ratings?: [{ label, value }], player_agreed? }.",
        ) {
            Ok(args) => args,
            Err(refusal) => return Ok(refusal),
        };
        let period_kind = match args.period.trim() {
            "week" => TrainingReviewPeriodKind::Week,
            "month" => TrainingReviewPeriodKind::Month,
            _ => return Ok(error_result("period is 'week' or 'month'.")),
        };
        if period_kind == TrainingReviewPeriodKind::Week && !args.ratings.is_empty() {
            return Ok(error_result("Ratings belong to a monthly review."));
        }
        let mut answers = Vec::with_capacity(args.answers.len());
        for answer in args.answers {
            let mode = answer.mode.as_deref().map(text_mode);
            if mode == Some(None) {
                return Ok(error_result("mode is 'add' or 'replace'."));
            }
            answers.push(CoachReviewAnswer {
                question: answer.question,
                answer: answer.answer,
                mode: mode.flatten(),
            });
        }
        if answers.is_empty() && args.ratings.is_empty() {
            return Ok(error_result(
                "Give the answers or ratings the player gave; an empty review is not saved.",
            ));
        }
        self.check_cancelled()?;
        let result = self
            .notebook
            .coach_write_review(
                self.turn_id.clone(),
                CoachReviewWrite {
                    period_kind,
                    date: args.date,
                    answers,
                    ratings: args
                        .ratings
                        .into_iter()
                        .map(|r| (r.label, r.value))
                        .collect(),
                },
                args.player_agreed,
            )
            .await;
        let written = outcome(result, |review| {
            let by = |writer: NotebookEntryWriter| match writer {
                NotebookEntryWriter::Coach => "you",
                NotebookEntryWriter::User => "player",
            };
            json!({
                "start_date": review.start_date,
                "end_date": review.end_date,
                "answers": review.answers.iter().map(|a| json!({
                    "question": a.question, "answer": a.answer, "written_by": by(a.writer),
                })).collect::<Vec<_>>(),
                "ratings": review.ratings.iter().map(|r| json!({
                    "label": r.label, "value": r.value, "written_by": by(r.writer),
                })).collect::<Vec<_>>(),
            })
        })?;
        Ok(self.finish("write_review_result", written))
    }

    async fn sort_materials(&self, arguments: &str) -> Result<String, CoachError> {
        const TAG: &str = "sort_materials_result";
        let args: SortArgs = match tool_arguments(
            arguments,
            "expected { groups: [{ ids, source?, series?, status? }], \
                 player_agreed? }.",
        ) {
            Ok(args) => args,
            Err(refusal) => return Ok(refusal),
        };
        let groups = match sort_groups(args.groups) {
            Ok(groups) => groups,
            Err(refusal) => return Ok(refusal),
        };
        self.check_cancelled()?;
        let written = match self
            .notebook
            .coach_sort_materials(self.turn_id.clone(), groups, args.player_agreed)
            .await
        {
            Ok(Ok(sorted)) => {
                let mut value = json!({
                    "outcome": "done",
                    "changed": sorted.changed.len(),
                    "already_so": sorted.unchanged,
                    "changes": sorted
                        .changed
                        .iter()
                        .take(MAX_SORT_CHANGES_LISTED)
                        .map(|material| json!({
                            "id": material.id,
                            "title": short_title(&material.title),
                            "change_id": material.change_id,
                        }))
                        .collect::<Vec<_>>(),
                });
                let not_listed = sorted.changed.len().saturating_sub(MAX_SORT_CHANGES_LISTED);
                if not_listed > 0 {
                    value["changes_not_listed"] = json!(not_listed);
                }
                if !sorted.unknown.is_empty() {
                    // The count stands on its own: the look-up record keeps no lists of ids.
                    value["no_such_material"] = json!(sorted.unknown.len());
                    value["no_such_ids"] = json!(sorted
                        .unknown
                        .iter()
                        .take(MAX_UNKNOWN_IDS_NAMED)
                        .map(|id| truncate_chars(id, MAX_ID_CHARS))
                        .collect::<Vec<_>>());
                }
                Written::Value(value)
            }
            Ok(Err(CoachTrainingRefusal::TurnLimit)) => refused(&format!(
                "One answer sorts at most {MAX_COACH_SORTED_MATERIALS_PER_TURN} materials. \
                 Nothing was changed; name fewer and go on in the next answer."
            )),
            Ok(Err(CoachTrainingRefusal::NotFound)) => {
                refused("No material has any of these ids; read materials for the ids.")
            }
            Ok(Err(CoachTrainingRefusal::Invalid)) => {
                refused("A source or series is one line of at most 100 characters.")
            }
            Ok(Err(refusal)) => refused(&refusal_text(&refusal)),
            Err(NotebookError::Cancelled) => return Err(CoachError::Cancelled),
            Err(err) => Written::StoreFailed(err),
        };
        Ok(self.finish(TAG, written))
    }

    async fn write_puzzle_notes(&self, arguments: &str) -> Result<String, CoachError> {
        const TAG: &str = "write_puzzle_notes_result";
        let args: PuzzleNotesArgs = match tool_arguments(
            arguments,
            &format!(
                "expected {{ notes: [1 to {MAX_PUZZLE_NOTES_PER_CALL} of {{ session, attempt, \
                 text?, kind?, remove? }}], player_agreed? }}."
            ),
        ) {
            Ok(args) => args,
            Err(refusal) => return Ok(refusal),
        };
        if !(1..=MAX_PUZZLE_NOTES_PER_CALL).contains(&args.notes.len()) {
            return Ok(invalid_arguments(&format!(
                "give 1 to {MAX_PUZZLE_NOTES_PER_CALL} notes per call."
            )));
        }
        let Some(practice) = self.practice.as_deref() else {
            return Ok(self.finish(TAG, Written::StoreFailed(NotebookError::Unavailable)));
        };
        // Without the old notes a puzzle would seem to have none, and one could be written over.
        match copy_old_notes(practice, &self.notebook).await {
            Ok(()) => {}
            Err(NotebookError::Cancelled) => return Err(CoachError::Cancelled),
            Err(error) => return Ok(self.finish(TAG, Written::StoreFailed(error))),
        }
        let mut items = Vec::with_capacity(args.notes.len());
        let mut failed = false;
        for note in args.notes {
            let (session, attempt) = (note.session.clone(), note.attempt);
            let mut value = if failed {
                json!({ "outcome": "notAttempted" })
            } else {
                // A stopped turn writes nothing more, also between the notes of one call.
                self.check_cancelled()?;
                match self.puzzle_note(practice, note, args.player_agreed).await {
                    Ok(value) => value,
                    Err(NotebookError::Cancelled) => return Err(CoachError::Cancelled),
                    Err(error) => {
                        log::warn!(
                            "personal_coach: write_puzzle_notes stopped (turn_id={}): a store \
                             failed: {error}",
                            self.turn_id
                        );
                        failed = true;
                        json!({ "outcome": "failed", "reason": "Studio could not read or write \
                            its notes; this note and the ones after it were not changed." })
                    }
                }
            };
            value["session"] = json!(session);
            value["attempt"] = json!(attempt);
            items.push(value);
        }
        Ok(written_items_result(TAG, "notes", "note", items))
    }

    async fn puzzle_note(
        &self,
        practice: &PracticeSessionStore,
        note: PuzzleNoteArg,
        player_agreed: bool,
    ) -> Result<Value, NotebookError> {
        let refused = |refusal: CoachTrainingRefusal| {
            Ok(refusal_value(&refusal, &puzzle_note_refusal(&refusal)))
        };
        if !is_valid_session_id(&note.session) {
            return refused(CoachTrainingRefusal::NotFound);
        }
        let write = match (note.remove, note.text, note.kind) {
            (true, None, None) => CoachPuzzleNoteWrite::Remove,
            (false, text, kind) if text.is_some() || kind.is_some() => CoachPuzzleNoteWrite::Set {
                category: clearable(kind),
                text,
            },
            _ => return refused(CoachTrainingRefusal::Invalid),
        };
        let attempt = match judged_attempt(practice, &note.session, note.attempt).await {
            Ok(attempt) => attempt,
            Err(PracticeStoreError::NotFound) => return refused(CoachTrainingRefusal::NotFound),
            Err(error) => return Err(error.into()),
        };
        let done = match self
            .notebook
            .coach_write_puzzle_note(
                self.turn_id.clone(),
                (note.session, note.attempt),
                attempt,
                write,
                player_agreed,
            )
            .await?
        {
            Ok(done) => done,
            Err(refusal) => return refused(refusal),
        };
        let stored = done.item.and_then(|item| item.attempt.note);
        Ok(json!({
            "outcome": "done",
            "change_id": done.change_id,
            "note": stored.map(|note| json!({ "kind": note.category, "text": note.text })),
        }))
    }

    async fn edit_material(&self, arguments: &str) -> Result<String, CoachError> {
        let args: MaterialArgs = match tool_arguments(
            arguments,
            "expected { id, title?, kind?, area?, source?, series?, status?, location?, \
                 note?, note_mode?, text?: 'whole_message' | 'passage' | 'composed', from?: \
                 'player' | 'coach', message?: integer, begins_with?, ends_with?, body?, \
                 player_agreed? }.",
        ) {
            Ok(args) => args,
            Err(refusal) => return Ok(refusal),
        };
        let id = args.id.trim().to_owned();
        let note = match args.note {
            None => None,
            Some(text) => match text_mode_or_add(args.note_mode.as_deref()) {
                Some(mode) => Some((text, mode)),
                None => return Ok(error_result("note_mode is 'add' or 'replace'.")),
            },
        };
        let area_id = match args.area.as_deref() {
            None => None,
            Some(name) if name.trim().is_empty() => Some(None),
            Some(name) => {
                let areas = match self.areas().await {
                    Ok(areas) => areas,
                    Err(NotebookError::Cancelled) => return Err(CoachError::Cancelled),
                    Err(err) => {
                        return Ok(self.finish("edit_material_result", Written::StoreFailed(err)))
                    }
                };
                match resolve_area(&areas, Some(name)) {
                    Ok(found) => Some(found.map(|(id, _)| id)),
                    Err(refusal) => return Ok(refusal),
                }
            }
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
        let status = match args.status.as_deref().map(parse_status).transpose() {
            Ok(status) => status,
            Err(refusal) => return Ok(refusal),
        };
        let location_was_set = args.location.is_some();
        let mut patch = CoachMaterialPatch {
            title: args.title,
            kind: clearable(args.kind),
            area_id,
            location: clearable(args.location),
            note,
            source: clearable(args.source),
            series: clearable(args.series),
            status,
            text_replaced: None,
        };
        self.check_cancelled()?;
        let title = if text.is_some() {
            match self.material_title(&id).await {
                Ok(Some(title)) => Some(title),
                Ok(None) => {
                    return Ok(self.finish(
                        "edit_material_result",
                        refused(&refusal_text(&CoachTrainingRefusal::NotFound)),
                    ))
                }
                Err(NotebookError::Cancelled) => return Err(CoachError::Cancelled),
                Err(err) => {
                    return Ok(self.finish("edit_material_result", Written::StoreFailed(err)))
                }
            }
        } else {
            None
        };
        // The file store, the notebook edit and, on a refusal, the take-back run in their own
        // task, so a turn stopped meanwhile cannot leave the text replaced without its change
        // (D-files, like create_material).
        let files = Arc::clone(&self.files);
        let notebook = Arc::clone(&self.notebook);
        let turn_id = self.turn_id.clone();
        let agreed = args.player_agreed;
        let joined = tokio::spawn(async move {
            let mut kept = None;
            if let (Some(text), Some(title)) = (text, title) {
                let key = Uuid::new_v4().to_string();
                match files
                    .replace_text_keeping(
                        id.clone(),
                        key.clone(),
                        format!("{title}.txt"),
                        parts_from_text(&text, MaterialFileKind::Text),
                    )
                    .await
                {
                    Ok(TextReplacement::Replaced) => {
                        patch.text_replaced = Some(key.clone());
                        kept = Some(key);
                    }
                    Ok(TextReplacement::NotText) => return EditDone::NotText,
                    Err(error) => return EditDone::TextFailed(error),
                }
            }
            let result = notebook
                .coach_edit_material(turn_id, id.clone(), patch, agreed)
                .await;
            let taken_back = match (&result, kept) {
                (Ok(Ok(_)), _) | (_, None) => true,
                (_, Some(key)) => {
                    let back = matches!(files.swap_kept(id.clone(), key.clone()).await, Ok(true));
                    // The text is back; a kept copy that stays is only space, dropped by the bound.
                    if back && files.drop_kept(key).await.is_err() {
                        log::warn!(
                            "personal_coach: a kept material text of {id} stays after its take-back"
                        );
                    }
                    back
                }
            };
            EditDone::Edited {
                result: Box::new(result),
                taken_back,
            }
        })
        .await;
        let material_id = args.id.trim().to_owned();
        let (result, taken_back) =
            match joined {
                Ok(EditDone::Edited { result, taken_back }) => (*result, taken_back),
                Ok(EditDone::NotText) => return Ok(error_result(
                    "The material's file is a PDF, PGN or Word file; its text is not replaced. \
                     Ask the player to attach the new file.",
                )),
                Ok(EditDone::TextFailed(MaterialStoreError::Cancelled)) => {
                    return Err(CoachError::Cancelled)
                }
                Ok(EditDone::TextFailed(error)) => {
                    log::warn!(
                        "personal_coach: edit_material could not store the text (turn_id={}): {}",
                        self.turn_id,
                        error.category()
                    );
                    return Ok(error_result(
                        "The material's text could not be stored; nothing changed.",
                    ));
                }
                Err(join) => {
                    log::error!(
                        "personal_coach: edit_material task failed (turn_id={}): {join}",
                        self.turn_id
                    );
                    return Ok(error_result(
                        "The material could not be changed. Tell the player; they can check it in \
                     the Training section.",
                    ));
                }
            };
        if matches!(result, Err(NotebookError::Cancelled)) && taken_back {
            return Err(CoachError::Cancelled);
        }
        if !taken_back {
            log::warn!(
                "personal_coach: material {material_id} keeps the Coach's text after a refused edit (turn_id={})",
                self.turn_id
            );
            return Ok(error_result(
                "The change was not saved, but the material's new text could not be taken back. \
                 Tell the player; they can attach the text they want as a file.",
            ));
        }
        let written = outcome(result, |material| {
            material_value(material, location_was_set)
        })?;
        Ok(self.finish("edit_material_result", written))
    }

    /// A material's title; `None` when it does not exist.
    async fn material_title(&self, id: &str) -> Result<Option<String>, NotebookError> {
        Ok(self.notebook.material_titles().await?.remove(id))
    }
}

fn event_kind(raw: &str) -> Option<CalendarEventKind> {
    CalendarEventKind::from_db(raw.trim())
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicI64, Ordering};

    use super::super::{
        game_comments::undo_everywhere,
        game_note_tools::tests::parse_result,
        notebook::{
            calendar::CalendarRangeQuery, CoachUndoSelection, CreateTrainingMaterialInput,
            CreateTrainingReviewInput, CreateTrainingSessionNoteInput, TrainingReviewAnswer,
            MAX_ENTRIES,
        },
    };
    use super::*;
    use crate::{coach::notebook::EditBase, infra::path_authority::AppDataDir};

    const TURN: &str = "turn-tools";

    struct Fixture {
        _dir: tempfile::TempDir,
        notebook: Arc<NotebookStore>,
        files: Arc<MaterialFileStore>,
    }

    fn fixture() -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        let counter = Arc::new(AtomicI64::new(1_700_000_000_000));
        let clock = Arc::new(move || counter.fetch_add(1_000, Ordering::SeqCst));
        let notebook =
            NotebookStore::for_test(AppDataDir::for_test(dir.path()), true, MAX_ENTRIES, clock);
        let files = MaterialFileStore::for_test(AppDataDir::for_test(dir.path()));
        Fixture {
            _dir: dir,
            notebook,
            files,
        }
    }

    fn tools(
        fx: &Fixture,
        on: bool,
        question: &str,
        token: CancellationToken,
    ) -> TrainingWriteTools {
        TrainingWriteTools::new(
            Arc::clone(&fx.notebook),
            Arc::clone(&fx.files),
            TURN.into(),
            on,
            Some(question.into()),
            token,
        )
    }

    async fn call(tools: &TrainingWriteTools, name: &str, arguments: Value) -> Value {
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

    #[test]
    fn the_tools_are_offered_only_while_the_switch_is_on() {
        assert!(tool_specs(false).is_empty());
        let names: Vec<&str> = tool_specs(true).iter().map(|spec| spec.name).collect();
        assert_eq!(
            names,
            [
                WRITE_PLAN,
                WRITE_CALENDAR,
                WRITE_REVIEW,
                EDIT_MATERIAL,
                SORT_MATERIALS,
                WRITE_PUZZLE_NOTES,
            ]
        );
    }

    #[tokio::test]
    async fn a_call_while_switched_off_writes_nothing() {
        let fx = fixture();
        let off = tools(&fx, false, "", CancellationToken::new());
        let result = call(
            &off,
            WRITE_CALENDAR,
            json!({ "operations": [{ "op": "add_task", "date": "2026-12-17", "title": "x" }] }),
        )
        .await;
        assert!(result["error"].as_str().unwrap().contains("switched off"));
        assert!(fx
            .notebook
            .list_coach_changes(None)
            .await
            .unwrap()
            .is_empty());
    }

    #[tokio::test]
    async fn calendar_operations_report_each_outcome() {
        let fx = fixture();
        let on = tools(&fx, true, "", CancellationToken::new());
        let added = call(
            &on,
            WRITE_CALENDAR,
            json!({ "operations": [
                { "op": "add_task", "date": "2026-12-17", "title": "Calculation", "minutes": 30 },
                { "op": "add_task", "date": "2026-12-17", "title": "Bad area", "area": "Nope" },
                { "op": "log_session", "date": "2026-12-16", "minutes": 40, "text": "Endgames" },
                { "op": "change_task", "id": "missing-id", "title": "x" }
            ] }),
        )
        .await;
        let ops = added["operations"].as_array().unwrap();
        assert_eq!(ops[0]["outcome"], "done");
        assert_eq!(ops[1]["outcome"], "refused");
        assert_eq!(ops[2]["outcome"], "done");
        assert_eq!(ops[3]["outcome"], "refused");
        let task_id = ops[0]["item"]["id"].as_str().unwrap().to_owned();
        let moved = call(
            &on,
            WRITE_CALENDAR,
            json!({ "operations": [
                { "op": "change_task", "id": task_id, "date": "2026-12-19", "minutes": 0 }
            ] }),
        )
        .await;
        let item = &moved["operations"][0]["item"];
        assert_eq!(item["date"], "2026-12-19");
        assert!(item["minutes"].is_null(), "minutes 0 removes the length");
    }

    #[tokio::test]
    async fn the_coach_sets_a_tasks_trainer_links_a_session_and_switches_the_automatic_log() {
        let fx = fixture();
        let on = tools(&fx, true, "", CancellationToken::new());
        let added = call(
            &on,
            WRITE_CALENDAR,
            json!({ "operations": [
                { "op": "add_task", "date": "2026-12-17", "title": "Tactics", "minutes": 20,
                  "activity": "chessriddle" },
                { "op": "add_task", "date": "2026-12-17", "title": "x", "activity": "chess" }
            ] }),
        )
        .await;
        let ops = added["operations"].as_array().unwrap();
        assert_eq!(ops[0]["item"]["activity"], "chessriddle");
        assert_eq!(ops[1]["outcome"], "refused");
        let task_id = ops[0]["item"]["id"].as_str().unwrap().to_owned();

        let logged = call(
            &on,
            WRITE_CALENDAR,
            json!({ "operations": [
                { "op": "log_session", "date": "2026-12-17", "minutes": 8, "task_id": task_id },
                { "op": "log_session", "date": "2026-12-18", "minutes": 8, "task_id": task_id }
            ] }),
        )
        .await;
        let ops = logged["operations"].as_array().unwrap();
        assert_eq!(ops[0]["item"]["task_id"], task_id.as_str());
        assert_eq!(ops[1]["outcome"], "refused", "a task of another day");
        assert!(
            ops[1]["reason"].as_str().unwrap().contains("own day"),
            "{}",
            ops[1]
        );
        let session_id = ops[0]["item"]["id"].as_str().unwrap().to_owned();

        // Detached again with task_id '', and the trainer removed with activity ''.
        let changed = call(
            &on,
            WRITE_CALENDAR,
            json!({ "operations": [
                { "op": "change_session", "id": session_id, "task_id": "" },
                { "op": "change_task", "id": task_id, "activity": "" }
            ] }),
        )
        .await;
        let ops = changed["operations"].as_array().unwrap();
        assert!(ops[0]["item"]["task_id"].is_null());
        assert!(ops[1]["item"]["activity"].is_null());

        // A number of games goes with online games only, and leaves with that activity.
        let add = |activity: &str| {
            json!({ "op": "add_task", "date": "2026-12-17", "title": "Play one game",
                "minutes": 45, "activity": activity, "games": 1 })
        };
        let games = call(
            &on,
            WRITE_CALENDAR,
            json!({ "operations": [add("online_games"), add("game_analysis")] }),
        )
        .await;
        let ops = games["operations"].as_array().unwrap();
        assert_eq!(ops[0]["item"]["games"], 1);
        assert_eq!(ops[0]["item"]["logged_games"], 0);
        assert_eq!(ops[1]["outcome"], "refused");
        let play = ops[0]["item"]["id"].as_str().unwrap();
        let changed = call(
            &on,
            WRITE_CALENDAR,
            json!({ "operations": [
                { "op": "change_task", "id": play, "title": "Play two games", "games": 2 },
                { "op": "change_task", "id": play, "minutes": 30 },
                { "op": "change_task", "id": play, "games": 0 },
                { "op": "change_task", "id": play, "games": 3 },
                { "op": "change_task", "id": play, "activity": "game_analysis" }
            ] }),
        )
        .await;
        let ops = changed["operations"].as_array().unwrap();
        assert_eq!(ops[0]["item"]["games"], 2);
        assert_eq!(ops[1]["item"]["games"], 2, "what is not named stays");
        assert!(ops[2]["item"]["games"].is_null(), "0 removes the number");
        assert_eq!(ops[2]["item"]["activity"], "online_games");
        assert_eq!(ops[3]["item"]["games"], 3);
        assert!(ops[4]["item"]["games"].is_null());

        let off = call(
            &on,
            WRITE_CALENDAR,
            json!({ "operations": [{ "op": "set_auto_log", "on": false }] }),
        )
        .await;
        assert_eq!(off["operations"][0]["auto_log"], false);
        assert!(!fx.notebook.auto_log_on().await.unwrap());
    }

    #[tokio::test]
    async fn the_plan_and_the_log_switch_take_activities_and_fast_games() {
        let fx = fixture();
        let on = tools(&fx, true, "", CancellationToken::new());
        let areas = |study: Value, fix: Value| {
            json!({ "mode": "create", "goal": "g", "areas": [
                { "name": "Study", "activities": study },
                { "name": "Fix", "activities": fix }
            ] })
        };
        let unknown = call(&on, WRITE_PLAN, areas(json!(["chess"]), json!([]))).await;
        assert!(
            unknown.to_string().contains("activities are of"),
            "{unknown}"
        );
        let twice = areas(json!(["practice"]), json!(["practice"]));
        let twice = call(&on, WRITE_PLAN, twice).await;
        assert!(twice.to_string().contains("one area only"), "{twice}");

        let plan = areas(json!(["practice", "endgames"]), json!(["game_analysis"]));
        let written = call(&on, WRITE_PLAN, plan).await;
        assert_eq!(written["outcome"], "done", "{written}");
        // An activity given to one area leaves the other; an area without the field keeps its own.
        let patch = json!({ "mode": "patch", "player_agreed": true, "areas_change": [
            { "name": "Fix", "activities": ["game_analysis", "endgames"] },
            { "name": "Study", "weekly_target_minutes": 60 }
        ] });
        let patched = call(&on, WRITE_PLAN, patch).await;
        assert_eq!(patched["outcome"], "done", "{patched}");
        let plan = fx.notebook.get_training_plan().await.unwrap().plan.unwrap();
        let held: Vec<_> = plan
            .areas
            .iter()
            .map(|area| area.activities.clone())
            .collect();
        assert_eq!(
            held,
            [
                vec![TrainingActivity::Practice],
                vec![TrainingActivity::GameAnalysis, TrainingActivity::Endgames],
            ]
        );

        let empty = write_one_op(&on, json!({ "op": "set_auto_log" })).await;
        assert!(
            empty["reason"].as_str().unwrap().contains("fast_games"),
            "{empty}"
        );
        let fast = write_one_op(&on, json!({ "op": "set_auto_log", "fast_games": true })).await;
        assert_eq!(
            (&fast["auto_log"], &fast["fast_games"]),
            (&json!(true), &json!(true))
        );
    }

    #[tokio::test]
    async fn a_wrong_value_in_a_long_call_is_named_with_its_place() {
        let fx = fixture();
        let on = tools(&fx, true, "", CancellationToken::new());
        let note = |minutes: Value| json!({ "op": "add_task", "date": "2026-12-20", "title": "Endgames", "minutes": minutes });
        let refused = call(
            &on,
            WRITE_CALENDAR,
            json!({ "operations": [note(json!(30)), note(json!(30)), note(json!("30"))] }),
        )
        .await
        .to_string();
        assert!(
            refused.contains("operations[2].minutes: invalid type: string"),
            "{refused}"
        );
        let unknown = call(
            &on,
            WRITE_CALENDAR,
            json!({ "operations": [{ "op": "add_task", "minuts": 30 }] }),
        )
        .await
        .to_string();
        assert!(
            unknown.contains("operations[0].minuts: unknown field `minuts`"),
            "{unknown}"
        );
        let notes = call(&on, WRITE_PUZZLE_NOTES, json!({ "notes": [] })).await;
        let notes = notes.to_string();
        assert!(notes.contains("notes per call."), "{notes}");
        // Too many operations are no wrong type.
        let many = vec![note(json!(30)); MAX_CALENDAR_OPS + 1];
        let many = call(&on, WRITE_CALENDAR, json!({ "operations": many }))
            .await
            .to_string();
        assert!(many.contains("operations per call."), "{many}");
        assert!(!many.contains("expected {"), "{many}");
    }

    /// The result of a `write_calendar` call with `operation` alone.
    async fn write_one_op(on: &TrainingWriteTools, operation: Value) -> Value {
        let result = call(on, WRITE_CALENDAR, json!({ "operations": [operation] })).await;
        result["operations"][0].clone()
    }

    #[test]
    fn every_calendar_and_plan_field_the_model_sees_belongs_to_an_operation_or_mode() {
        let fields = |schema: &Value| -> HashSet<String> {
            schema["properties"]
                .as_object()
                .unwrap()
                .keys()
                .cloned()
                .collect()
        };
        let taken = |table: &FieldTable, name_field: &str| -> HashSet<String> {
            table
                .iter()
                .flat_map(|(_, groups)| groups.iter().copied().flatten())
                .chain(&[name_field, "player_agreed"])
                .map(|field| (*field).to_owned())
                .collect()
        };
        assert_eq!(
            fields(&calendar_spec().parameters["properties"]["operations"]["items"]),
            taken(&CALENDAR_OP_FIELDS, "op")
        );
        assert_eq!(
            fields(&plan_spec().parameters),
            taken(&PLAN_MODE_FIELDS, "mode")
        );
    }

    #[tokio::test]
    async fn a_field_of_another_operation_is_refused_by_name_and_writes_nothing() {
        let fx = fixture();
        let on = tools(&fx, true, "", CancellationToken::new());
        let task = json!({ "op": "add_task", "date": "2026-12-17", "title": "Tactics" });
        let mut stray = task.clone();
        stray["done"] = json!(true);
        stray["text"] = json!("Went well");
        let refused = write_one_op(&on, stray).await;
        assert_eq!(refused["outcome"], "refused");
        let reason = refused["reason"].as_str().unwrap();
        assert!(
            reason.contains("done (it belongs to tick_task)"),
            "{reason}"
        );
        assert!(
            reason.contains("text (it belongs to comment_task"),
            "{reason}"
        );

        // Control: without the stray fields, and with a field that is null, it is written.
        let mut plain = task;
        plain["done"] = Value::Null;
        let added = write_one_op(&on, plain).await;
        assert_eq!(added["outcome"], "done");
        let id = added["item"]["id"].as_str().unwrap();

        let ticked =
            write_one_op(&on, json!({ "op": "change_task", "id": id, "done": true })).await;
        assert_eq!(ticked["outcome"], "refused");
        assert!(ticked["reason"].as_str().unwrap().contains("tick_task"));
        assert_eq!(ticked["id"], id);

        let plan = json!({ "mode": "create", "goal": "Reach 1800" });
        let mut stray = plan.clone();
        stray["areas_add"] = json!([{ "name": "Tactics" }]);
        let refused = call(&on, WRITE_PLAN, stray).await;
        assert_eq!(refused["outcome"], "refused");
        assert!(refused["reason"]
            .as_str()
            .unwrap()
            .contains("areas_add (it belongs to patch)"));
        assert_eq!(call(&on, WRITE_PLAN, plan).await["outcome"], "done");
        let changes = fx.notebook.list_coach_changes(None).await.unwrap();
        assert_eq!(changes.len(), 2, "the task and the plan, nothing refused");
    }

    #[tokio::test]
    async fn a_moved_date_keeps_its_length_and_drops_what_it_can_no_longer_have() {
        let fx = fixture();
        let on = tools(&fx, true, "", CancellationToken::new());
        let sunday = write_one_op(
            &on,
            json!({ "op": "add_date", "kind": "tournament", "title": "Rapid",
                    "start_date": "2027-01-17", "start_time": "10:00", "end_time": "18:00" }),
        )
        .await;
        let id = sunday["item"]["id"].as_str().unwrap();
        for day in ["2027-01-10", "2027-01-24"] {
            let moved = write_one_op(
                &on,
                json!({ "op": "change_date", "id": id, "start_date": day }),
            )
            .await;
            assert_eq!(moved["outcome"], "done", "{moved}");
            assert_eq!(moved["item"]["start_date"], day);
            assert_eq!(moved["item"]["end_date"], day);
            assert_eq!(moved["item"]["start_time"], "10:00");
            assert_eq!(moved["item"]["end_time"], "18:00");
        }
        let by_date = write_one_op(
            &on,
            json!({ "op": "change_date", "id": id, "date": "2027-01-31" }),
        )
        .await;
        assert_eq!(by_date["outcome"], "refused");
        assert!(by_date["reason"]
            .as_str()
            .unwrap()
            .contains("use start_date"));

        // Control: both days named are stored as they are; the times go with the longer date.
        let longer = write_one_op(
            &on,
            json!({ "op": "change_date", "id": id, "start_date": "2027-01-23",
                    "end_date": "2027-01-24" }),
        )
        .await;
        assert_eq!(longer["item"]["start_date"], "2027-01-23");
        assert_eq!(longer["item"]["end_date"], "2027-01-24");
        assert!(longer["item"]["start_time"].is_null());
        assert!(longer["item"]["end_time"].is_null());
        let moved = write_one_op(
            &on,
            json!({ "op": "change_date", "id": id, "start_date": "2027-02-06" }),
        )
        .await;
        assert_eq!(moved["item"]["end_date"], "2027-02-07");
        // Times the call names on it are refused with the rule.
        let timed = write_one_op(
            &on,
            json!({ "op": "change_date", "id": id, "start_time": "10:00" }),
        )
        .await;
        assert_eq!(timed["outcome"], "refused");
        assert!(timed["reason"].as_str().unwrap().contains("one day"));
    }

    #[tokio::test]
    async fn a_weekly_date_says_that_a_change_or_delete_takes_every_week() {
        let fx = fixture();
        let on = tools(&fx, true, "", CancellationToken::new());
        let weekly = json!({ "op": "add_date", "kind": "club", "title": "Club night",
            "start_date": "2026-09-03", "start_time": "19:30", "repeat_weekly": true,
            "repeat_until": "2027-06-24" });
        let club = write_one_op(&on, weekly.clone()).await;
        let id = club["item"]["id"].as_str().unwrap();
        let once = write_one_op(
            &on,
            json!({ "op": "change_date", "id": id, "repeat_weekly": false }),
        )
        .await;
        assert_eq!(once["outcome"], "done", "{once}");
        assert_eq!(once["item"]["repeat_weekly"], false);
        assert!(once["item"]["repeat_until"].is_null());
        let deleted = write_one_op(&on, json!({ "op": "delete_date", "id": id })).await;
        assert!(deleted["item"].get("effect").is_none(), "{deleted}");

        let club = write_one_op(&on, weekly).await;
        let id = club["item"]["id"].as_str().unwrap();
        let deleted = write_one_op(&on, json!({ "op": "delete_date", "id": id })).await;
        let item = &deleted["item"];
        assert_eq!(item["deleted"], "Club night");
        assert!(item["effect"].as_str().unwrap().contains("all its weeks"));
        assert_eq!(item["removed"]["repeat_weekly"], true);
        assert_eq!(item["removed"]["start_date"], "2026-09-03");
        assert_eq!(item["removed"]["repeat_until"], "2027-06-24");
    }

    #[tokio::test]
    async fn a_changed_weekly_date_stays_weekly_and_refuses_a_named_value_it_cannot_have() {
        let fx = fixture();
        let on = tools(&fx, true, "", CancellationToken::new());
        let club = write_one_op(
            &on,
            json!({ "op": "add_date", "kind": "club", "title": "Club night",
                    "start_date": "2026-09-03", "start_time": "19:30", "end_time": "22:00",
                    "repeat_weekly": true, "repeat_until": "2027-06-24" }),
        )
        .await;
        let id = club["item"]["id"].as_str().unwrap();
        let moved = write_one_op(
            &on,
            json!({ "op": "change_date", "id": id, "title": "Club", "start_date": "2027-01-08" }),
        )
        .await;
        let item = &moved["item"];
        assert_eq!(item["title"], "Club");
        assert_eq!(item["end_date"], "2027-01-08");
        assert_eq!(item["repeat_weekly"], true);
        assert_eq!(item["repeat_until"], "2027-06-24");
        assert_eq!(item["end_time"], "22:00");
        assert_eq!(
            item["weeks"],
            "one item for every week from 2027-01-08 until 2027-06-24"
        );
        let untimed = write_one_op(
            &on,
            json!({ "op": "change_date", "id": id, "start_time": "" }),
        )
        .await;
        assert!(untimed["item"]["start_time"].is_null(), "{untimed}");
        assert!(untimed["item"]["end_time"].is_null());
        let endless = write_one_op(
            &on,
            json!({ "op": "change_date", "id": id, "repeat_until": "" }),
        )
        .await;
        assert_eq!(
            endless["item"]["weeks"],
            "one item for every week from 2027-01-08, without an end"
        );

        for (change, rule) in [
            (json!({ "end_time": "22:00" }), "needs a start_time"),
            (
                json!({ "repeat_weekly": false, "repeat_until": "2027-06-24" }),
                "needs repeat_weekly",
            ),
            (json!({ "end_date": "2027-01-09" }), "repeats weekly"),
        ] {
            let mut op = change;
            op["op"] = json!("change_date");
            op["id"] = json!(id);
            let refused = write_one_op(&on, op).await;
            assert_eq!(refused["outcome"], "refused", "{refused}");
            assert!(
                refused["reason"].as_str().unwrap().contains(rule),
                "{refused}"
            );
        }
        let added = write_one_op(
            &on,
            json!({ "op": "add_date", "title": "x", "start_date": "2027-01-09",
                    "end_date": "2027-01-08" }),
        )
        .await;
        assert!(added["reason"].as_str().unwrap().contains("last day"));
    }

    /// f-20261224-51
    #[tokio::test]
    async fn one_week_of_a_weekly_date_is_left_out_put_back_and_undone() {
        let fx = fixture();
        let on = tools(&fx, true, "", CancellationToken::new());
        let club = write_one_op(
            &on,
            json!({ "op": "add_date", "kind": "club", "title": "Club night",
                    "start_date": "2026-12-03", "repeat_weekly": true,
                    "repeat_until": "2026-12-31" }),
        )
        .await;
        let id = club["item"]["id"].as_str().unwrap();
        let op = |op: &str, date: &str| json!({ "op": op, "id": id, "date": date });
        let skipped = write_one_op(&on, op("skip_week", "2026-12-24")).await;
        assert_eq!(skipped["outcome"], "done", "{skipped}");
        assert_eq!(skipped["item"]["skipped_days"], json!(["2026-12-24"]));
        let again = write_one_op(&on, op("skip_week", "2026-12-24")).await;
        assert_eq!(again["outcome"], "unchanged", "{again}");
        // Another change of the date keeps the week out.
        let renamed = write_one_op(
            &on,
            json!({ "op": "change_date", "id": id, "title": "Club" }),
        )
        .await;
        assert_eq!(renamed["item"]["skipped_days"], json!(["2026-12-24"]));

        for (name, date, rule) in [
            ("skip_week", "2026-12-25", "falls on"),
            ("skip_week", "2027-01-07", "falls on"),
            ("restore_week", "2026-12-17", "does not leave out"),
            ("skip_week", "", "falls on"),
        ] {
            let refused = write_one_op(&on, op(name, date)).await;
            assert_eq!(refused["outcome"], "refused", "{refused}");
            assert!(refused["reason"].as_str().unwrap().contains(rule));
        }

        let no_day = write_one_op(&on, json!({ "op": "skip_week", "id": id })).await;
        assert_eq!(no_day["outcome"], "refused");
        assert!(no_day["reason"]
            .as_str()
            .unwrap()
            .contains("need id and date"));
        for (repeat, rule) in [
            (json!({ "repeat_weekly": false }), "falls on"),
            (
                json!({ "repeat_weekly": true, "repeat_until": "2026-12-05" }),
                "delete the whole date",
            ),
        ] {
            let mut add = repeat;
            add["op"] = json!("add_date");
            add["title"] = json!("Once");
            add["start_date"] = json!("2026-12-05");
            let added = write_one_op(&on, add).await;
            let refused = write_one_op(
                &on,
                json!({ "op": "skip_week", "id": added["item"]["id"], "date": "2026-12-05" }),
            )
            .await;
            assert_eq!(refused["outcome"], "refused", "{refused}");
            assert!(
                refused["reason"].as_str().unwrap().contains(rule),
                "{refused}"
            );
            let delete = json!({ "op": "delete_date", "id": added["item"]["id"] });
            assert_eq!(write_one_op(&on, delete).await["outcome"], "done");
        }

        let restored = write_one_op(&on, op("restore_week", "2026-12-24")).await;
        assert_eq!(restored["item"]["skipped_days"], json!([]), "{restored}");
        let change = restored["change_id"].as_str().unwrap().to_owned();
        fx.notebook.undo_coach_change(change).await.unwrap();
        let december = fx
            .notebook
            .list_calendar(CalendarRangeQuery {
                start_date: "2026-12-01".into(),
                end_date: "2026-12-31".into(),
            })
            .await
            .unwrap();
        assert_eq!(december.events[0].skipped_days, ["2026-12-24"]);
        assert_eq!(december.occurrences.len(), 4);
    }

    #[tokio::test]
    async fn every_operation_takes_all_its_own_fields() {
        let fx = fixture();
        let on = tools(&fx, true, "", CancellationToken::new());
        let plan = json!({ "goal": "g", "note": "n", "first_weekday": 1,
            "weekly_questions": ["q"], "monthly_questions": ["m"] });
        let mut create = plan.clone();
        create["mode"] = json!("create");
        create["areas"] = json!([{ "name": "Tactics" }, { "name": "Play" }]);
        assert_eq!(call(&on, WRITE_PLAN, create).await["outcome"], "done");
        let mut patch = plan;
        patch["mode"] = json!("patch");
        patch["areas_add"] = json!([{ "name": "Endgames" }]);
        patch["areas_change"] = json!([{ "name": "Tactics", "weekly_target_minutes": 60 }]);
        patch["areas_remove"] = json!(["Play"]);
        assert_eq!(call(&on, WRITE_PLAN, patch).await["outcome"], "done");

        let task = json!({ "date": "2026-12-17", "title": "t", "minutes": 20, "area": "Tactics",
            "material_id": "", "activity": "endgames" });
        let date = json!({ "kind": "club", "title": "d", "start_date": "2026-12-17",
            "end_date": "2026-12-17", "start_time": "19:00", "end_time": "20:00",
            "location": "l", "note": "n", "repeat_weekly": true, "repeat_until": "2027-01-07" });
        let session = json!({ "date": "2026-12-17", "minutes": 10, "area": "Tactics",
            "material_id": "", "text": "s", "task_id": "" });
        for (kind, add, fields, title) in [
            ("task", "add_task", task, "title"),
            ("date", "add_date", date, "title"),
            ("session", "log_session", session, "text"),
        ] {
            let mut op = fields.clone();
            op["op"] = json!(add);
            let added = write_one_op(&on, op).await;
            assert_eq!(added["outcome"], "done", "{added}");
            let id = added["item"]["id"].as_str().unwrap();
            let mut op = fields;
            op["op"] = json!(format!("change_{kind}"));
            op["id"] = json!(id);
            op[title] = json!("other");
            let changed = write_one_op(&on, op).await;
            assert_eq!(changed["outcome"], "done", "{changed}");
            if kind == "task" {
                let comment = json!({ "op": "comment_task", "id": id, "text": "c", "mode": "add" });
                assert_eq!(write_one_op(&on, comment).await["outcome"], "done");
            }
            let delete = json!({ "op": format!("delete_{kind}"), "id": id });
            assert_eq!(write_one_op(&on, delete).await["outcome"], "done");
        }
    }

    #[tokio::test]
    async fn a_patch_of_any_one_part_of_the_plan_is_a_change() {
        let fx = fixture();
        let on = tools(&fx, true, "", CancellationToken::new());
        call(&on, WRITE_PLAN, json!({ "mode": "create", "goal": "g" })).await;
        for (field, value) in [
            ("goal", json!("other")),
            ("note", json!("n")),
            ("first_weekday", json!(7)),
            ("weekly_questions", json!(["w"])),
            ("monthly_questions", json!(["m"])),
        ] {
            let mut patch = json!({ "mode": "patch" });
            patch[field] = value.clone();
            let patched = call(&on, WRITE_PLAN, patch).await;
            assert_eq!(patched["outcome"], "done", "{field}: {patched}");
            assert_eq!(patched["item"][field], value);
        }
        let area = json!({ "mode": "patch", "areas_add": [{ "name": "Tactics" }] });
        assert_eq!(call(&on, WRITE_PLAN, area.clone()).await["outcome"], "done");
        let target = json!({ "mode": "patch",
            "areas_change": [{ "name": "Tactics", "weekly_target_minutes": 60 }] });
        assert_eq!(call(&on, WRITE_PLAN, target).await["outcome"], "done");
    }

    /// f-20261224-68: the Coach adds to the plan's note without sending the stored text back.
    #[tokio::test]
    async fn note_add_puts_a_paragraph_after_the_stored_note() {
        let fx = fixture();
        let on = tools(&fx, true, "", CancellationToken::new());
        let patch = |fields: Value| {
            let mut patch = json!({ "mode": "patch" });
            for (field, value) in fields.as_object().unwrap() {
                patch[field] = value.clone();
            }
            patch
        };
        call(&on, WRITE_PLAN, json!({ "mode": "create", "goal": "g" })).await;
        let first = call(
            &on,
            WRITE_PLAN,
            patch(json!({ "note_add": "Mondays off." })),
        )
        .await;
        assert_eq!(first["item"]["note"], "Mondays off.", "{first}");
        let second = call(
            &on,
            WRITE_PLAN,
            patch(json!({ "note_add": " Friday is free.\n" })),
        )
        .await;
        assert_eq!(second["item"]["note"], "Mondays off.\n\nFriday is free.");
        let blank = call(&on, WRITE_PLAN, patch(json!({ "note_add": "  " }))).await;
        assert_eq!(blank["outcome"], "unchanged", "{blank}");

        let both = call(
            &on,
            WRITE_PLAN,
            patch(json!({ "note": "n", "note_add": "a" })),
        )
        .await;
        assert_eq!(both["outcome"], "refused");
        assert!(both["reason"]
            .as_str()
            .unwrap()
            .contains("only one of them"));
        let long = call(
            &on,
            WRITE_PLAN,
            patch(json!({ "note_add": "x".repeat(4_090) })),
        )
        .await;
        assert_eq!(long["outcome"], "refused");
        assert!(long["reason"].as_str().unwrap().contains("at most 4 KiB"));
        let created = call(
            &on,
            WRITE_PLAN,
            json!({ "mode": "create", "goal": "g", "note_add": "a" }),
        )
        .await;
        assert!(created["reason"]
            .as_str()
            .unwrap()
            .contains("note_add (it belongs to patch)"));
        let stored = fx.notebook.get_training_plan().await.unwrap().plan.unwrap();
        assert_eq!(stored.note, "Mondays off.\n\nFriday is free.");
    }

    /// f-20261224-100: what the Coach writes into a session's text, a task's comment or a date's
    /// note goes after the stored text unless it asks to replace it, so the part it never saw stays.
    #[tokio::test]
    async fn a_text_written_without_a_mode_is_added_and_the_stored_one_stays() {
        let fx = fixture();
        let on = tools(&fx, true, "", CancellationToken::new());
        let long = format!("{} and this is its end", "x".repeat(800));
        let session = fx
            .notebook
            .create_session_note(CreateTrainingSessionNoteInput {
                date: "2026-12-16".into(),
                minutes: 45,
                area_id: None,
                material_id: None,
                text: long.clone(),
                task_id: None,
            })
            .await
            .unwrap()
            .id;
        let change = |fields: Value| {
            let mut op = json!({ "op": "change_session", "id": session });
            for (field, value) in fields.as_object().unwrap() {
                op[field] = value.clone();
            }
            op
        };

        // An addition to the player's text needs no agreement; the rest of a change does.
        let added = write_one_op(&on, change(json!({ "text": "Also endgames." }))).await;
        assert_eq!(added["outcome"], "done", "{added}");
        let both = format!("{long}\nAlso endgames.");
        assert_eq!(added["item"]["text"], both.as_str());
        for (refused, reason) in [
            (
                json!({ "text": "Also x.", "minutes": 50 }),
                "The player wrote this",
            ),
            (
                json!({ "text": "Short.", "mode": "replace" }),
                "The player wrote this",
            ),
            (
                json!({ "text": "Short.", "mode": "append" }),
                "mode is 'add' or 'replace'",
            ),
        ] {
            let result = write_one_op(&on, change(refused)).await;
            assert!(
                result["reason"].as_str().unwrap().contains(reason),
                "{result}"
            );
        }
        let blank = write_one_op(&on, change(json!({ "text": " " }))).await;
        assert_eq!(blank["outcome"], "unchanged", "{blank}");
        let too_long = write_one_op(&on, change(json!({ "text": "y".repeat(1_500) }))).await;
        assert!(
            too_long["reason"]
                .as_str()
                .unwrap()
                .contains("at most 2 KiB"),
            "{too_long}"
        );
        let agreed = |fields: Value| {
            let mut op = change(fields);
            op["player_agreed"] = json!(true);
            op
        };
        let moved = write_one_op(&on, agreed(json!({ "minutes": 50 }))).await;
        assert_eq!(moved["item"]["text"], both.as_str());
        let replaced =
            write_one_op(&on, agreed(json!({ "text": "Short.", "mode": "replace" }))).await;
        assert_eq!(replaced["item"]["text"], "Short.");
        let cleared = write_one_op(&on, agreed(json!({ "text": "", "mode": "replace" }))).await;
        assert_eq!(cleared["item"]["text"], "");
        // Nothing is lost when no text is stored, so replacing needs no agreement.
        let filled = write_one_op(&on, change(json!({ "text": "New.", "mode": "replace" }))).await;
        assert_eq!(filled["item"]["text"], "New.", "{filled}");

        let task = write_one_op(
            &on,
            json!({ "op": "add_task", "date": "2026-12-16", "title": "Tactics" }),
        )
        .await;
        let task = task["item"]["id"].as_str().unwrap();
        let comment = |text: String| json!({ "op": "comment_task", "id": task, "text": text });
        write_one_op(&on, comment("Too fast.".into())).await;
        let second = write_one_op(&on, comment("Better at the end.".into())).await;
        assert_eq!(second["item"]["comment"], "Too fast.\nBetter at the end.");
        let too_long = write_one_op(&on, comment("y".repeat(2_040))).await;
        let reason = too_long["reason"].as_str().unwrap();
        assert!(reason.contains("comment is at most 2 KiB"), "{too_long}");
        // Text that breaks another rule is not told that it is too long.
        let broken = write_one_op(&on, comment("a\0b".into())).await;
        assert_eq!(broken["outcome"], "refused");
        assert!(
            !broken["reason"].as_str().unwrap().contains("2 KiB"),
            "{broken}"
        );

        let id = add_materials(&fx, 1).await.remove(0);
        let long_note = json!({ "id": id, "note": "y".repeat(2_049) });
        let too_long = call(&on, EDIT_MATERIAL, long_note).await;
        let reason = too_long["reason"].as_str().unwrap();
        assert!(reason.contains("note is at most 2 KiB"), "{too_long}");
        let short = |agreed: bool| json!({ "id": id, "note": "Short", "note_mode": "replace", "player_agreed": agreed });
        let filled = call(&on, EDIT_MATERIAL, json!({ "id": id, "note": "Chapter 2" })).await;
        assert_eq!(filled["outcome"], "done", "{filled}");
        let unasked = call(&on, EDIT_MATERIAL, short(false)).await;
        assert_eq!(unasked["outcome"], "refused", "{unasked}");
        let replaced = call(&on, EDIT_MATERIAL, short(true)).await;
        assert_eq!(replaced["item"]["note"], "Short", "{replaced}");

        // The Coach never reads a date's note, so it cannot know that it would replace one.
        let date = write_one_op(
            &on,
            json!({ "op": "add_date", "title": "Open", "start_date": "2026-12-19", "note": "Room 4" }),
        )
        .await;
        let date = date["item"]["id"].as_str().unwrap();
        let note = |mode: Option<&str>, text: &str| json!({ "op": "change_date", "id": date, "note": text, "mode": mode });
        let stored_note = || async {
            let day = CalendarRangeQuery {
                start_date: "2026-12-19".into(),
                end_date: "2026-12-19".into(),
            };
            let range = fx.notebook.list_calendar(day).await.unwrap();
            range.events[0].note.clone()
        };
        write_one_op(&on, note(None, "Bring a clock")).await;
        assert_eq!(stored_note().await, "Room 4\nBring a clock");
        write_one_op(&on, note(Some("replace"), "Room 5")).await;
        assert_eq!(stored_note().await, "Room 5");
    }

    /// f-20261224-100: a review's answer the briefing may have cut is not replaced by a write that
    /// does not say so.
    #[tokio::test]
    async fn a_stored_review_answer_is_changed_only_with_a_mode() {
        let fx = fixture();
        let on = tools(&fx, true, "", CancellationToken::new());
        let write = |answer: &str, mode: Option<&str>| {
            json!({ "period": "week", "date": "2026-12-10",
                    "answers": [{ "answer": answer, "mode": mode }] })
        };
        let first = call(&on, WRITE_REVIEW, write("A calm week.", None)).await;
        assert_eq!(first["outcome"], "done", "{first}");
        let unsaid = call(&on, WRITE_REVIEW, write("Two games lost.", None)).await;
        let reason = unsaid["reason"].as_str().unwrap();
        assert!(reason.contains("already holds another answer"), "{unsaid}");
        let unknown = call(&on, WRITE_REVIEW, write("x", Some("append"))).await;
        let error = unknown["error"].as_str().unwrap();
        assert!(error.contains("mode is 'add' or 'replace'"), "{unknown}");
        let twice = json!({ "period": "week", "date": "2026-12-01",
                            "answers": [{ "answer": "One.", "mode": "add" }, { "answer": "Two." }] });
        let twice = call(&on, WRITE_REVIEW, twice).await;
        let reason = twice["reason"].as_str().unwrap();
        assert!(reason.contains("go to the same question"), "{twice}");
        let added = call(&on, WRITE_REVIEW, write("Two games lost.", Some("add"))).await;
        let answer = |result: &Value| result["item"]["answers"][0]["answer"].clone();
        assert_eq!(answer(&added), "A calm week.\nTwo games lost.");
        let replaced = call(&on, WRITE_REVIEW, write("Short.", Some("replace"))).await;
        assert_eq!(answer(&replaced), "Short.");

        // The player's own answer sent back beside a new one stays the player's.
        fx.notebook
            .create_training_review(
                CreateTrainingReviewInput {
                    period_kind: TrainingReviewPeriodKind::Week,
                    start_date: "2026-11-16".into(),
                    end_date: "2026-11-22".into(),
                    answers: vec![TrainingReviewAnswer {
                        question: "Mood".into(),
                        answer: "Good.".into(),
                        writer: NotebookEntryWriter::User,
                    }],
                    ratings: vec![],
                    facts_json: None,
                },
                EditBase::Nothing,
            )
            .await
            .unwrap();
        let both = json!({ "period": "week", "date": "2026-11-18",
                           "answers": [{ "question": "Mood", "answer": "Good." },
                                       { "question": "Next", "answer": "Endgames." }] });
        let both = call(&on, WRITE_REVIEW, both).await;
        assert_eq!(
            both["item"]["answers"],
            json!([{ "question": "Mood", "answer": "Good.", "written_by": "player" },
                   { "question": "Next", "answer": "Endgames.", "written_by": "you" }]),
            "{both}"
        );
    }

    #[tokio::test]
    async fn a_material_and_a_review_written_again_as_they_are_record_nothing() {
        let fx = fixture();
        let on = tools(&fx, true, "", CancellationToken::new());
        let id = add_materials(&fx, 1).await.remove(0);
        for (name, write) in [
            (EDIT_MATERIAL, json!({ "id": id, "location": "page 12" })),
            (
                WRITE_REVIEW,
                json!({ "period": "week", "date": "2026-12-10",
                        "answers": [{ "answer": "A calm week." }] }),
            ),
        ] {
            assert_eq!(call(&on, name, write.clone()).await["outcome"], "done");
            let before = fx.notebook.list_coach_changes(None).await.unwrap();
            let again = call(&on, name, write).await;
            assert_eq!(again["outcome"], "unchanged", "{again}");
            let after = fx.notebook.list_coach_changes(None).await.unwrap();
            assert_eq!(after, before);
            assert!(after[0].can_undo);
        }
    }

    #[tokio::test]
    async fn a_change_that_changes_nothing_is_not_recorded_and_leaves_the_earlier_undo() {
        let fx = fixture();
        let on = tools(&fx, true, "", CancellationToken::new());
        let plan = json!({ "mode": "create", "goal": "Reach 1800",
            "areas": [{ "name": "Tactics" }], "weekly_questions": ["What went well?"] });
        call(&on, WRITE_PLAN, plan.clone()).await;
        let added = write_one_op(
            &on,
            json!({ "op": "add_task", "date": "2026-12-17", "title": "Tactics" }),
        )
        .await;
        let id = added["item"]["id"].as_str().unwrap();
        let session = write_one_op(
            &on,
            json!({ "op": "log_session", "date": "2026-12-17", "minutes": 20 }),
        )
        .await;
        let session = session["item"]["id"].as_str().unwrap();
        let date = write_one_op(
            &on,
            json!({ "op": "add_date", "title": "Lesson", "start_date": "2026-12-18" }),
        )
        .await;
        let date = date["item"]["id"].as_str().unwrap();
        let ticked = write_one_op(&on, json!({ "op": "tick_task", "id": id, "done": true })).await;
        assert_eq!(ticked["outcome"], "done");
        let before = fx.notebook.list_coach_changes(None).await.unwrap().len();
        for same in [
            json!({ "op": "tick_task", "id": id, "done": true }),
            json!({ "op": "change_task", "id": id, "title": "Tactics" }),
            json!({ "op": "comment_task", "id": id, "text": "", "mode": "replace" }),
            json!({ "op": "change_date", "id": date, "start_date": "2026-12-18" }),
            json!({ "op": "change_session", "id": session, "minutes": 20 }),
        ] {
            let result = write_one_op(&on, same).await;
            assert_eq!(result["outcome"], "unchanged", "{result}");
        }
        let same_plan = call(&on, WRITE_PLAN, plan).await;
        assert_eq!(same_plan["outcome"], "unchanged", "{same_plan}");
        assert_eq!(
            fx.notebook.list_coach_changes(None).await.unwrap().len(),
            before
        );
        fx.notebook
            .undo_coach_change(ticked["change_id"].as_str().unwrap().to_owned())
            .await
            .unwrap();
        let day = CalendarRangeQuery {
            start_date: "2026-12-17".into(),
            end_date: "2026-12-17".into(),
        };
        assert!(!fx.notebook.list_calendar(day).await.unwrap().tasks[0].done);
    }

    #[tokio::test]
    async fn a_review_without_plan_questions_takes_a_free_answer_and_one_with_them_lists_them() {
        let fx = fixture();
        let on = tools(&fx, true, "", CancellationToken::new());
        let free = call(
            &on,
            WRITE_REVIEW,
            json!({ "period": "week", "date": "2026-12-10",
                    "answers": [{ "answer": "A calm week." }] }),
        )
        .await;
        assert_eq!(free["outcome"], "done", "{free}");
        assert_eq!(
            free["item"]["answers"],
            json!([{ "question": "", "answer": "A calm week.", "written_by": "you" }])
        );
        let numbered = call(
            &on,
            WRITE_REVIEW,
            json!({ "period": "week", "date": "2026-12-10",
                    "answers": [{ "question": "2", "answer": "x" }] }),
        )
        .await;
        assert!(numbered["reason"]
            .as_str()
            .unwrap()
            .contains("the plan asks none"));
        call(
            &on,
            WRITE_PLAN,
            json!({ "mode": "create", "goal": "x",
                    "weekly_questions": ["What went well?", "What next?"] }),
        )
        .await;
        let unknown = call(
            &on,
            WRITE_REVIEW,
            json!({ "period": "week", "date": "2026-12-17",
                    "answers": [{ "question": "Mood", "answer": "Fine." }] }),
        )
        .await;
        assert_eq!(unknown["outcome"], "refused");
        let reason = unknown["reason"].as_str().unwrap();
        assert!(
            reason.contains("1. What went well? 2. What next?"),
            "{reason}"
        );
    }

    #[tokio::test]
    async fn the_plan_result_returns_the_stored_note_and_names_only_removed_areas() {
        let fx = fixture();
        let on = tools(&fx, true, "", CancellationToken::new());
        let created = call(
            &on,
            WRITE_PLAN,
            json!({ "mode": "create", "goal": "Reach 1800",
                    "areas": [{ "name": "Tactics", "weekly_target_minutes": 120 },
                              { "name": "Endgames" }] }),
        )
        .await;
        assert_eq!(created["outcome"], "done");
        assert!(created["item"].get("removed_areas").is_none());

        let patched = call(
            &on,
            WRITE_PLAN,
            json!({ "mode": "patch", "note": "Tactics first: most losses were tactical." }),
        )
        .await;
        assert_eq!(
            patched["item"]["note"],
            "Tactics first: most losses were tactical."
        );
        assert!(patched["item"].get("removed_areas").is_none());

        let refused = call(
            &on,
            WRITE_PLAN,
            json!({ "mode": "patch", "areas_remove": ["Tactics"],
                    "areas_change": [{ "name": "Tactics", "new_name": "Puzzles" }] }),
        )
        .await;
        assert_eq!(refused["outcome"], "refused");
        assert_eq!(
            refused["reason"],
            *refusal_text(&CoachTrainingRefusal::AreaRenamedAndRemoved)
        );

        // A whole plan written again keeps the areas it names (and their links), and names the
        // one it leaves out.
        let task = call(
            &on,
            WRITE_CALENDAR,
            json!({ "operations": [
                { "op": "add_task", "date": "2026-12-17", "title": "Puzzles", "area": "Tactics" }
            ] }),
        )
        .await;
        assert_eq!(task["operations"][0]["outcome"], "done");
        let replaced = call(
            &on,
            WRITE_PLAN,
            json!({ "mode": "create", "goal": "Reach 1800", "note": "New note",
                    "areas": [{ "name": "tactics", "weekly_target_minutes": 90 }] }),
        )
        .await;
        assert_eq!(replaced["item"]["note"], "New note");
        assert_eq!(
            replaced["item"]["removed_areas"]["names"],
            json!(["Endgames"])
        );
        let tasks = fx
            .notebook
            .list_calendar(CalendarRangeQuery {
                start_date: "2026-12-17".into(),
                end_date: "2026-12-17".into(),
            })
            .await
            .unwrap()
            .tasks;
        assert_eq!(tasks[0].area_name.as_deref(), Some("tactics"));
    }

    #[tokio::test]
    async fn a_stopped_turn_writes_no_further_operation() {
        let fx = fixture();
        let token = CancellationToken::new();
        token.cancel();
        let stopped = tools(&fx, true, "", token);
        let result = stopped
            .execute(
                &ToolCall {
                    id: "c".into(),
                    name: WRITE_CALENDAR.into(),
                    arguments: json!({ "operations": [
                        { "op": "add_task", "date": "2026-12-17", "title": "x" }
                    ] })
                    .to_string(),
                    extra_content: None,
                },
                &mut |_| {},
            )
            .await
            .unwrap();
        assert!(matches!(result, Err(CoachError::Cancelled)));
        assert!(fx
            .notebook
            .list_coach_changes(None)
            .await
            .unwrap()
            .is_empty());
    }

    #[tokio::test]
    async fn a_weekly_review_takes_no_ratings_and_an_empty_one_is_not_saved() {
        let fx = fixture();
        let on = tools(&fx, true, "", CancellationToken::new());
        let weekly = call(
            &on,
            WRITE_REVIEW,
            json!({ "period": "week", "date": "2026-12-10",
                    "ratings": [{ "label": "FIDE", "value": 1800 }] }),
        )
        .await;
        assert!(weekly["error"].as_str().unwrap().contains("monthly"));
        let empty = call(
            &on,
            WRITE_REVIEW,
            json!({ "period": "month", "date": "2026-12-10" }),
        )
        .await;
        assert!(empty["error"].as_str().unwrap().contains("empty review"));
    }

    #[tokio::test]
    async fn a_replaced_material_text_is_undone_with_its_details() {
        let fx = fixture();
        let material = fx
            .notebook
            .create_material(CreateTrainingMaterialInput {
                title: "Endgame notes".into(),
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
        let question = "Please store this: Lucena position, build a bridge.";
        let on = tools(&fx, true, question, CancellationToken::new());
        let refused = call(
            &on,
            EDIT_MATERIAL,
            json!({ "id": material.id, "text": "whole_message" }),
        )
        .await;
        assert_eq!(
            refused["outcome"], "refused",
            "the player's material needs agreement"
        );
        assert!(
            fx.files
                .summary(material.id.clone(), &CancellationToken::new())
                .await
                .unwrap()
                .is_none(),
            "a refused edit leaves no text behind"
        );
        let edited = call(
            &on,
            EDIT_MATERIAL,
            json!({ "id": material.id, "text": "passage", "begins_with": "Lucena",
                    "ends_with": "bridge.", "location": "Chapter 3", "player_agreed": true }),
        )
        .await;
        assert_eq!(edited["outcome"], "done");
        assert_eq!(edited["item"]["location"], "Chapter 3");
        let outcome = undo_everywhere(
            &fx.notebook,
            &fx.files,
            None,
            &[],
            CoachUndoSelection::Turn(TURN.into()),
            &CancellationToken::new(),
        )
        .await
        .unwrap();
        assert_eq!(outcome.undone(), 1);
        assert!(fx
            .files
            .summary(material.id.clone(), &CancellationToken::new())
            .await
            .unwrap()
            .is_none());
        let titles = fx.notebook.material_titles().await.unwrap();
        assert_eq!(
            titles.get(&material.id).map(String::as_str),
            Some("Endgame notes")
        );
    }

    #[tokio::test]
    async fn edit_material_copies_the_third_newest_player_message_through_the_shared_helper() {
        use crate::coach::conversation::Exchange;
        use crate::coach::conversation_text::copyable_messages;
        let fx = fixture();
        let id = material_with_text(&fx, "Old text.").await;
        let third = "THIRD-START shared helper passage THIRD-END";
        let exchanges = [
            Exchange {
                question: "oldest".into(),
                lookups: None,
                body: "oldest".into(),
                answer: "c-old".into(),
            },
            Exchange {
                question: third.into(),
                lookups: None,
                body: third.into(),
                answer: "c-mid".into(),
            },
            Exchange {
                question: "newest done".into(),
                lookups: None,
                body: "newest done".into(),
                answer: "c-new".into(),
            },
        ];
        let on = tools(&fx, true, "this turn", CancellationToken::new())
            .with_copy_messages(copyable_messages("this turn", &exchanges));
        let edited = call(
            &on,
            EDIT_MATERIAL,
            json!({
                "id": id,
                "text": "passage",
                "from": "player",
                "begins_with": "THIRD-START",
                "ends_with": "THIRD-END",
                "player_agreed": true
            }),
        )
        .await;
        assert_eq!(edited["outcome"], "done", "{edited}");
        assert_eq!(file_text(&fx, &id).await.as_deref(), Some(third));
        let whole = call(
            &on,
            EDIT_MATERIAL,
            json!({
                "id": id,
                "text": "whole_message",
                "from": "player",
                "message": 2,
                "player_agreed": true
            }),
        )
        .await;
        assert_eq!(whole["outcome"], "done", "{whole}");
        assert_eq!(file_text(&fx, &id).await.as_deref(), Some(third));
        let composed = call(
            &on,
            EDIT_MATERIAL,
            json!({
                "id": id,
                "text": "composed",
                "body": "Coach takeaway.",
                "player_agreed": true
            }),
        )
        .await;
        assert_eq!(composed["outcome"], "done", "{composed}");
        assert_eq!(
            file_text(&fx, &id).await.as_deref(),
            Some("Coach takeaway.")
        );
        let unused_body = call(
            &on,
            EDIT_MATERIAL,
            json!({
                "id": id,
                "body": "takeaway",
                "player_agreed": true
            }),
        )
        .await;
        assert!(
            unused_body["error"]
                .as_str()
                .unwrap_or("")
                .contains("need text"),
            "{unused_body}"
        );
        let composed_copy = call(
            &on,
            EDIT_MATERIAL,
            json!({
                "id": id,
                "text": "composed",
                "body": "takeaway",
                "from": "player",
                "player_agreed": true
            }),
        )
        .await;
        assert!(
            composed_copy["error"]
                .as_str()
                .unwrap_or("")
                .contains("composed text uses body only"),
            "{composed_copy}"
        );
        let whole_anchor = call(
            &on,
            EDIT_MATERIAL,
            json!({
                "id": id,
                "text": "whole_message",
                "begins_with": "THIRD-START",
                "player_agreed": true
            }),
        )
        .await;
        assert!(
            whole_anchor["error"]
                .as_str()
                .unwrap_or("")
                .contains("whole_message does not take body or anchors"),
            "{whole_anchor}"
        );
    }

    async fn file_text(fx: &Fixture, id: &str) -> Option<String> {
        let token = CancellationToken::new();
        let (_, part) = fx
            .files
            .read_part(id.to_owned(), 1, &token)
            .await
            .unwrap()?;
        part.map(|part| part.text)
    }

    async fn material_with_text(fx: &Fixture, text: &str) -> String {
        let id = fx
            .notebook
            .create_material(CreateTrainingMaterialInput {
                title: "Notes".into(),
                kind: None,
                area_id: None,
                location: None,
                note: String::new(),
                source: None,
                series: None,
                status: None,
            })
            .await
            .unwrap()
            .id;
        fx.files
            .store_file(
                id.clone(),
                "notes.txt".into(),
                text.len() as u64,
                parts_from_text(text, MaterialFileKind::Text),
            )
            .await
            .unwrap();
        id
    }

    async fn undo_turn(fx: &Fixture) -> super::super::notebook::CoachUndoOutcome {
        undo_everywhere(
            &fx.notebook,
            &fx.files,
            None,
            &[],
            CoachUndoSelection::Turn(TURN.into()),
            &CancellationToken::new(),
        )
        .await
        .unwrap()
    }

    #[tokio::test]
    async fn undo_puts_the_players_earlier_text_back() {
        let fx = fixture();
        let id = material_with_text(&fx, "Old text.").await;
        let on = tools(&fx, true, "New text.", CancellationToken::new());
        let edited = call(
            &on,
            EDIT_MATERIAL,
            json!({ "id": id, "text": "whole_message", "player_agreed": true }),
        )
        .await;
        assert_eq!(edited["outcome"], "done");
        assert_eq!(file_text(&fx, &id).await.as_deref(), Some("New text."));
        // A later change of the same material in the same answer is undone first.
        call(
            &on,
            EDIT_MATERIAL,
            json!({ "id": id, "status": "completed" }),
        )
        .await;
        let outcome = undo_turn(&fx).await;
        assert_eq!(outcome.undone(), 2, "{outcome:?}");
        assert_eq!(file_text(&fx, &id).await.as_deref(), Some("Old text."));
    }

    /// The Coach sets, changes and removes a note on a judged puzzle; each write is undone.
    #[tokio::test]
    async fn a_puzzles_note_is_written_changed_removed_and_undone() {
        use crate::coach::{
            practice_sessions::{
                append_session,
                tests::{recorded, riddle, solved, too_short},
            },
            puzzle_notes::{tests::note, write_note},
        };
        let fx = fixture();
        let practice = PracticeSessionStore::for_test(AppDataDir::for_test(fx._dir.path()));
        let at = 1_765_756_800_000.0;
        let attempts = vec![recorded(at, 7), solved(at + 1.0, 8), too_short(at + 2.0, 9)];
        append_session(&practice, riddle("r1"), attempts)
            .await
            .unwrap();
        fx.notebook
            .list_mistake_categories(vec!["Missed reply".into()])
            .await
            .unwrap();
        let tools = tools(&fx, true, "", CancellationToken::new())
            .with_practice(Some(Arc::clone(&practice)));
        let write = |notes: Value, agreed: bool| {
            let arguments = json!({ "notes": notes, "player_agreed": agreed });
            let tools = &tools;
            async move { call(tools, WRITE_PUZZLE_NOTES, arguments).await["notes"].clone() }
        };
        let stored = || async {
            let note = fx.notebook.puzzle_note("r1".into(), 1, None).await.unwrap();
            note.map(|note| {
                let note = note.attempt.note.unwrap();
                (note.category, note.text, note.writer)
            })
        };
        let undo = |change: &Value| {
            let id = change["change_id"].as_str().unwrap().to_owned();
            fx.notebook.undo_coach_change(id)
        };
        let missed = || Some("Missed reply".to_owned());
        let (coach, player) = (NotebookEntryWriter::Coach, NotebookEntryWriter::User);

        let done = write(
            json!([
                { "session": "r1", "attempt": 1, "text": " Saw it late ", "kind": "missed REPLY" },
                { "session": "r1", "attempt": 2, "text": "A guess", "kind": "Missed reply" },
                { "session": "r1", "attempt": 3, "text": "Short" },
                { "session": "gone", "attempt": 1, "text": "Unknown" },
                { "session": "r1", "attempt": 1, "kind": "No such kind" },
                { "session": "r1", "attempt": 1 },
                { "session": "r1", "attempt": 2, "remove": true }
            ]),
            false,
        )
        .await;
        assert_eq!(done[0]["outcome"], "done", "{done}");
        for refused in 1..=6 {
            assert_eq!(done[refused]["outcome"], "refused", "{refused}: {done}");
        }
        assert_eq!(
            stored().await,
            Some((missed(), "Saw it late".into(), coach))
        );
        let again = write(
            json!([{ "session": "r1", "attempt": 1, "text": "Saw it late" }]),
            false,
        )
        .await;
        assert_eq!(again[0]["outcome"], "unchanged", "{again}");
        // A change keeps what it does not name; its undo and the first one's take both back.
        let changed = write(
            json!([{ "session": "r1", "attempt": 1, "text": "Saw it too late" }]),
            false,
        )
        .await;
        assert_eq!(
            stored().await,
            Some((missed(), "Saw it too late".into(), coach))
        );
        assert_eq!(undo(&done[0]).await, Err(NotebookError::InvalidInput));
        let listed = fx.notebook.list_coach_changes(None).await.unwrap();
        assert_eq!(listed[0].entry_kind, CoachChangeKind::PuzzleNote);
        assert_eq!(listed[0].entry_title, "#7");
        assert_eq!(
            listed
                .iter()
                .map(|change| change.can_undo)
                .collect::<Vec<_>>(),
            [true, false]
        );
        undo(&changed[0]).await.unwrap();
        assert_eq!(
            stored().await,
            Some((missed(), "Saw it late".into(), coach))
        );
        undo(&done[0]).await.unwrap();
        assert_eq!(stored().await, None);

        // The player's own note needs their agreement, and comes back whole.
        note(&practice, &fx.notebook, "r1", 1, None, "Mine").await;
        let mine = Some((None, "Mine".to_owned(), player));
        let remove = json!([{ "session": "r1", "attempt": 1, "remove": true }]);
        let refused = write(remove.clone(), false).await;
        assert!(refused[0]["reason"]
            .as_str()
            .unwrap()
            .contains("player_agreed"));
        assert_eq!(stored().await, mine);
        let removed = write(remove.clone(), true).await;
        assert_eq!(stored().await, None);
        undo(&removed[0]).await.unwrap();
        assert_eq!(stored().await, mine);
        // A note the player wrote since is not touched by an undo.
        let removed = write(remove, true).await;
        note(&practice, &fx.notebook, "r1", 1, None, "Mine again").await;
        assert!(undo(&removed[0]).await.is_err());
        let changed = write(
            json!([{ "session": "r1", "attempt": 1, "kind": "Missed reply" }]),
            true,
        )
        .await;
        note(&practice, &fx.notebook, "r1", 1, None, "Mine at last").await;
        assert!(undo(&changed[0]).await.is_err());
        assert_eq!(stored().await.unwrap().1, "Mine at last");
        let at = ("r1".to_owned(), 1);
        write_note(&practice, &fx.notebook, at, None, EditBase::Replace)
            .await
            .unwrap();

        // Empty and too long notes are refused; '' clears one field and keeps the other.
        let one = |note: Value| {
            let mut item = json!({ "session": "r1", "attempt": 1 });
            item.as_object_mut()
                .unwrap()
                .extend(note.as_object().unwrap().clone());
            write(json!([item]), true)
        };
        for refused in [json!({ "text": " " }), json!({ "text": "x".repeat(501) })] {
            assert_eq!(one(refused).await[0]["outcome"], "refused");
        }
        one(json!({ "text": "Both", "kind": "Missed reply" })).await;
        one(json!({ "kind": "" })).await;
        assert_eq!(stored().await, Some((None, "Both".into(), coach)));
        assert_eq!(one(json!({ "text": "" })).await[0]["outcome"], "refused");
        // Whose note it is shows in what the Coach reads and in the export.
        let packet = crate::coach::practice_sessions::feedback_packet(
            Some(&practice),
            &fx.notebook,
            "r1",
            "t",
            &CancellationToken::new(),
        )
        .await
        .unwrap();
        assert!(
            packet.contains("; your note for the player: Both"),
            "{packet}"
        );
        let export = fx.notebook.export_markdown_with_files(None).await.unwrap();
        assert!(export.contains(" · written by the Coach: Both"), "{export}");
        // The note outlives its attempt for the Coach as well.
        rusqlite::Connection::open(fx._dir.path().join("coach").join("practice-sessions.db3"))
            .unwrap()
            .execute("DELETE FROM PracticeAttempts WHERE Ord = 1", [])
            .unwrap();
        let gone = one(json!({ "text": "Kept" })).await;
        assert_eq!(gone[0]["outcome"], "done", "{gone}");
        assert_eq!(gone[0]["note"]["text"], "Kept");
        let gone = one(json!({ "remove": true })).await;
        assert_eq!(gone[0]["outcome"], "done", "{gone}");
        assert_eq!(one(json!({ "text": "x" })).await[0]["outcome"], "refused");
    }

    /// f-20261224-64: a full batch keeps every operation's outcome and the identifier of its item.
    #[tokio::test]
    async fn a_full_batch_of_long_sessions_comes_back_with_every_outcome_and_id() {
        let fx = fixture();
        let on = tools(&fx, true, "", CancellationToken::new());
        let operations: Vec<Value> = (0..MAX_CALENDAR_OPS)
            .map(|index| {
                json!({ "op": "log_session", "date": "2026-12-16", "minutes": 5,
                        "text": format!("{index} {}", "s".repeat(900)) })
            })
            .collect();
        let result = call(&on, WRITE_CALENDAR, json!({ "operations": operations })).await;
        let ops = result["operations"].as_array().unwrap();
        assert_eq!(ops.len(), MAX_CALENDAR_OPS, "{result}");
        assert!(ops
            .iter()
            .all(|op| op["outcome"] == "done" && op["id"].is_string()));
        assert_eq!(ops[0]["item"]["id"], ops[0]["id"]);
        assert!(ops[MAX_CALENDAR_OPS - 1]["item"].is_string(), "{result}");
    }

    /// What stops a note is told apart: the turn's cap, a store that cannot be read, a stopped turn
    /// and an old note that could not be copied.
    #[tokio::test]
    async fn a_puzzles_note_that_cannot_be_written_says_why_and_changes_nothing() {
        use crate::coach::practice_sessions::{
            append_session,
            tests::{recorded, riddle},
        };
        let fx = fixture();
        let practice = PracticeSessionStore::for_test(AppDataDir::for_test(fx._dir.path()));
        let attempts = vec![recorded(1_765_756_800_000.0, 7)];
        append_session(&practice, riddle("r1"), attempts)
            .await
            .unwrap();
        let note = |text: String| json!({ "session": "r1", "attempt": 1, "text": text });
        let with = |practice: &Arc<PracticeSessionStore>, token: &CancellationToken| {
            tools(&fx, true, "", token.clone()).with_practice(Some(Arc::clone(practice)))
        };
        let running = CancellationToken::new();
        let usable = with(&practice, &running);
        let stopped = CancellationToken::new();
        stopped.cancel();
        let call_of = |notes: Value| ToolCall {
            id: "c".into(),
            name: WRITE_PUZZLE_NOTES.into(),
            arguments: json!({ "notes": notes }).to_string(),
            extra_content: None,
        };
        let one = call_of(json!([note("x".into())]));
        let answer = with(&practice, &stopped).execute(&one, &mut |_| {}).await;
        assert!(matches!(answer, Some(Err(CoachError::Cancelled))));
        let stored = || async { fx.notebook.puzzle_note("r1".into(), 1, None).await.unwrap() };
        assert!(stored().await.is_none());

        for call_number in 0..3 {
            let notes: Vec<Value> = (0..20)
                .map(|index| note(format!("{call_number} {index}")))
                .collect();
            let done = call(&usable, WRITE_PUZZLE_NOTES, json!({ "notes": notes })).await;
            assert_eq!(done["notes"][19]["outcome"], "done", "{done}");
        }
        let full = call(
            &usable,
            WRITE_PUZZLE_NOTES,
            json!({ "notes": [note("x".into())] }),
        )
        .await;
        let reason = full["notes"][0]["reason"].as_str().unwrap();
        assert!(reason.contains("the most training changes"), "{reason}");

        // The old notes were copied, so only the attempt's read fails.
        let unreadable = with(&Arc::new(PracticeSessionStore::new()), &running);
        let notes = json!([note("x".into()), note("y".into())]);
        let failed = call(&unreadable, WRITE_PUZZLE_NOTES, json!({ "notes": notes })).await;
        assert_eq!(failed["notes"][0]["outcome"], "failed", "{failed}");
        assert_eq!(failed["notes"][1]["outcome"], "notAttempted", "{failed}");
        assert_eq!(stored().await.unwrap().attempt.note.unwrap().text, "2 19");
        fx.notebook.undo_coach_turn_for_test(TURN).await.unwrap();
        assert!(stored().await.is_none());

        // A note from before that cannot be copied is never written over.
        let db = |name: &str| {
            rusqlite::Connection::open(fx._dir.path().join("coach").join(name)).unwrap()
        };
        db("practice-sessions.db3")
            .execute(
                "UPDATE PracticeAttempts SET Note = '{\"text\":\"old\"}' WHERE Ord = 1",
                [],
            )
            .unwrap();
        db("notebook.db3")
            .execute_batch(
                "DELETE FROM NotebookMeta WHERE Key = 'puzzle_notes_copied'; \
                 CREATE TRIGGER refuse BEFORE INSERT ON PuzzleNotes \
                 BEGIN SELECT RAISE(ABORT, 'no'); END;",
            )
            .unwrap();
        let failed = usable.execute(&one, &mut |_| {}).await.unwrap().unwrap();
        assert!(failed.contains("nothing was written"), "{failed}");
        assert!(stored().await.is_none());
    }

    #[tokio::test]
    async fn an_overtaken_text_change_is_skipped_without_touching_the_file() {
        let fx = fixture();
        let id = material_with_text(&fx, "Old text.").await;
        let on = tools(&fx, true, "New text.", CancellationToken::new());
        call(
            &on,
            EDIT_MATERIAL,
            json!({ "id": id, "text": "whole_message", "player_agreed": true }),
        )
        .await;
        fx.notebook
            .set_material_status(id.clone(), Some(TrainingMaterialStatus::Completed))
            .await
            .unwrap();
        let outcome = undo_turn(&fx).await;
        assert_eq!(outcome.undone(), 0);
        assert_eq!(outcome.skipped(), 1);
        assert_eq!(file_text(&fx, &id).await.as_deref(), Some("New text."));
    }

    #[tokio::test]
    async fn a_text_change_whose_kept_file_dropped_is_not_offered_for_undo() {
        let fx = fixture();
        let id = material_with_text(&fx, "Old text.").await;
        let on = tools(&fx, true, "New text.", CancellationToken::new());
        let edited = call(
            &on,
            EDIT_MATERIAL,
            json!({ "id": id, "text": "whole_message", "player_agreed": true }),
        )
        .await;
        let change_id = edited["change_id"].as_str().unwrap().to_owned();
        let listed = super::super::notebook::list_coach_changes_with_files(
            &fx.notebook,
            &fx.files,
            Some(TURN.into()),
        )
        .await
        .unwrap();
        assert!(listed.iter().find(|c| c.id == change_id).unwrap().can_undo);
        let planned = fx
            .notebook
            .planned_coach_change(change_id.clone())
            .await
            .unwrap()
            .unwrap();
        let (_, key) = planned.material_text.unwrap();
        fx.files.drop_kept(key).await.unwrap();
        let listed = super::super::notebook::list_coach_changes_with_files(
            &fx.notebook,
            &fx.files,
            Some(TURN.into()),
        )
        .await
        .unwrap();
        assert!(!listed.iter().find(|c| c.id == change_id).unwrap().can_undo);
    }

    /// The single Undo of a change line (`notebook_undo_coach_change`): the text comes back; with
    /// its kept copy dropped the change reads as changed in the meantime, never as a failure.
    #[tokio::test]
    async fn the_single_undo_restores_a_text_and_refuses_one_whose_copy_dropped() {
        use super::super::game_comments::undo_one_everywhere;
        let fx = fixture();
        let id = material_with_text(&fx, "Old text.").await;
        let on = tools(&fx, true, "New text.", CancellationToken::new());
        let first = call(
            &on,
            EDIT_MATERIAL,
            json!({ "id": id, "text": "whole_message", "player_agreed": true }),
        )
        .await;
        let change = first["change_id"].as_str().unwrap().to_owned();
        undo_one_everywhere(
            &fx.notebook,
            &fx.files,
            None,
            &[],
            change,
            &CancellationToken::new(),
        )
        .await
        .unwrap();
        assert_eq!(file_text(&fx, &id).await.as_deref(), Some("Old text."));
        let second = call(
            &on,
            EDIT_MATERIAL,
            json!({ "id": id, "text": "whole_message", "player_agreed": true }),
        )
        .await;
        let change = second["change_id"].as_str().unwrap().to_owned();
        let planned = fx
            .notebook
            .planned_coach_change(change.clone())
            .await
            .unwrap()
            .unwrap();
        fx.files
            .drop_kept(planned.material_text.unwrap().1)
            .await
            .unwrap();
        let refused = undo_one_everywhere(
            &fx.notebook,
            &fx.files,
            None,
            &[],
            change,
            &CancellationToken::new(),
        )
        .await;
        assert_eq!(refused, Err(NotebookError::InvalidInput));
        assert_eq!(file_text(&fx, &id).await.as_deref(), Some("New text."));
    }

    async fn add_materials(fx: &Fixture, count: usize) -> Vec<String> {
        let mut ids = Vec::new();
        for i in 0..count {
            let material = fx
                .notebook
                .create_material(CreateTrainingMaterialInput {
                    title: format!("Course {i}"),
                    kind: Some("course".into()),
                    area_id: None,
                    location: None,
                    note: "Endgames · 2h".into(),
                    source: None,
                    series: None,
                    status: None,
                })
                .await
                .unwrap();
            ids.push(material.id);
        }
        ids
    }

    async fn materials(fx: &Fixture) -> Vec<TrainingMaterial> {
        let mut all = fx.notebook.all_materials().await.unwrap().materials;
        all.sort_by(|a, b| a.id.cmp(&b.id));
        all
    }

    /// The case the tool exists for: a collection of 99 in one call, taken back in one undo,
    /// except the one material the player changed in between.
    #[tokio::test]
    async fn ninety_nine_materials_are_sorted_in_one_call_and_taken_back_in_one_undo() {
        let fx = fixture();
        let ids = add_materials(&fx, 99).await;
        let before = materials(&fx).await;
        let on = tools(&fx, true, "", CancellationToken::new());
        let sorted = call(
            &on,
            SORT_MATERIALS,
            json!({
                "groups": [
                    { "ids": ids[..18], "source": "ChessMood", "series": "Minds", "status": "library" },
                    { "ids": ids[18..98], "source": " ChessMood ", "status": "library" },
                    { "ids": [ids[98], "no-such-id"], "status": "active" }
                ],
                "player_agreed": true
            }),
        )
        .await;
        assert_eq!(sorted["outcome"], "done");
        assert_eq!(sorted["changed"], 99);
        assert_eq!(sorted["already_so"], 0);
        assert_eq!(sorted["no_such_material"], 1);
        assert_eq!(sorted["no_such_ids"], json!(["no-such-id"]));
        let after = materials(&fx).await;
        let count = |source: Option<&str>, series: Option<&str>, status| {
            after
                .iter()
                .filter(|m| {
                    m.source.as_deref() == source
                        && m.series.as_deref() == series
                        && m.status == Some(status)
                })
                .count()
        };
        assert_eq!(
            count(
                Some("ChessMood"),
                Some("Minds"),
                TrainingMaterialStatus::Library
            ),
            18
        );
        assert_eq!(
            count(Some("ChessMood"), None, TrainingMaterialStatus::Library),
            80
        );
        assert_eq!(count(None, None, TrainingMaterialStatus::Active), 1);
        assert!(after.iter().all(|m| m.note == "Endgames · 2h"));

        // Sorting leaves the answer its other training changes.
        let edited = call(&on, EDIT_MATERIAL, json!({ "id": ids[0], "note": "More" })).await;
        assert_eq!(edited["item"]["note"], "Endgames · 2h\nMore", "{edited}");

        // The player's change of one material stays; every other one is as before.
        let players = fx
            .notebook
            .set_material_status(ids[5].clone(), Some(TrainingMaterialStatus::Completed))
            .await
            .unwrap();
        let undone = fx.notebook.undo_coach_turn_for_test(TURN).await.unwrap();
        assert_eq!(undone.undone(), 99);
        for (was, is) in before.iter().zip(materials(&fx).await) {
            if is.id == players.id {
                assert_eq!(is, players);
            } else {
                assert_eq!(&is, was);
            }
        }
    }

    #[tokio::test]
    async fn a_refused_sorting_changes_nothing() {
        let fx = fixture();
        let ids = add_materials(&fx, 3).await;
        let before = materials(&fx).await;
        let on = tools(&fx, true, "", CancellationToken::new());
        let agreed = |groups: Value| json!({ "groups": groups, "player_agreed": true });
        for (arguments, reason) in [
            (
                json!({ "groups": [{ "ids": ids, "source": "ChessMood" }] }),
                "The player wrote this",
            ),
            (
                agreed(json!([
                    { "ids": [ids[0]], "source": "A" },
                    { "ids": [ids[1], ids[0]], "source": "B" }
                ])),
                "named twice",
            ),
            (
                agreed(json!([{ "ids": [ids[0]], "source": "A" }, { "ids": [ids[1]] }])),
                "at least one of",
            ),
            (
                agreed(json!([{ "ids": ids, "status": "unfinished" }])),
                "status is 'active'",
            ),
            (
                agreed(json!([
                    { "ids": [ids[0]], "source": "A" },
                    { "ids": [ids[1]], "series": "x".repeat(101) }
                ])),
                "at most 100 characters",
            ),
            (
                agreed(json!([{ "ids": ["gone"], "source": "A" }])),
                "No material has",
            ),
            (agreed(json!([])), "Name 1 to 500"),
            (json!({ "groups": "all" }), "Invalid arguments"),
        ] {
            let result = call(&on, SORT_MATERIALS, arguments).await;
            assert_ne!(result["outcome"], "done");
            assert!(result.to_string().contains(reason), "{result}");
            assert_eq!(materials(&fx).await, before, "{reason}");
        }
        assert!(fx
            .notebook
            .list_coach_changes(None)
            .await
            .unwrap()
            .is_empty());
    }

    #[tokio::test]
    async fn sorting_records_only_changes_and_stops_at_its_own_cap() {
        let fx = fixture();
        let ids = add_materials(&fx, MAX_COACH_SORTED_MATERIALS_PER_TURN + 1).await;
        let on = tools(&fx, true, "", CancellationToken::new());
        let sort = |ids: &[String], source: &str| json!({ "groups": [{ "ids": ids, "source": source }], "player_agreed": true });
        // One more than the cap is refused whole.
        let refused = call(&on, SORT_MATERIALS, sort(&ids, "A")).await;
        assert!(refused["reason"].as_str().unwrap().contains("at most 200"));
        assert!(fx
            .notebook
            .list_coach_changes(None)
            .await
            .unwrap()
            .is_empty());

        let first = call(&on, SORT_MATERIALS, sort(&ids[..199], "A")).await;
        assert_eq!(first["changed"], 199);
        // The first changes are listed by id, so one material can be taken back alone.
        let listed = first["changes"].as_array().unwrap();
        assert_eq!(listed.len(), MAX_SORT_CHANGES_LISTED);
        assert_eq!(
            first["changes_not_listed"],
            199 - MAX_SORT_CHANGES_LISTED,
            "{first}"
        );
        assert_eq!(listed[2]["id"], ids[2].as_str());
        // Materials that are so already cost nothing of the cap.
        let again = call(&on, SORT_MATERIALS, sort(&ids[..200], "A")).await;
        assert_eq!(
            (&again["changed"], &again["already_so"]),
            (&json!(1), &json!(199))
        );
        let over = call(&on, SORT_MATERIALS, sort(&ids[..1], "")).await;
        assert_eq!(over["outcome"], "refused");

        let third = listed[2]["change_id"].as_str().unwrap().to_owned();
        let undone = fx.notebook.undo_coach_changes(vec![third]).await.unwrap();
        assert_eq!(undone.undone(), 1);
        let unsorted: Vec<String> = materials(&fx)
            .await
            .into_iter()
            .filter(|m| ids[..199].contains(&m.id) && m.source.is_none())
            .map(|m| m.id)
            .collect();
        assert_eq!(unsorted, [ids[2].clone()]);

        // The rest of the answer is undone by ids too, more than 160 at once.
        let changes = fx
            .notebook
            .list_coach_changes(Some(TURN.into()))
            .await
            .unwrap();
        assert_eq!(changes.len(), 200);
        let undone = fx
            .notebook
            .undo_coach_changes(
                changes
                    .into_iter()
                    .filter(|change| !change.undone)
                    .map(|change| change.id)
                    .collect(),
            )
            .await
            .unwrap();
        assert_eq!(undone.undone(), 199);
        assert!(materials(&fx).await.iter().all(|m| m.source.is_none()));
    }

    #[tokio::test]
    async fn sorting_clears_the_fields_given_empty_and_leaves_out_ones_as_they_are() {
        let fx = fixture();
        let ids = add_materials(&fx, 2).await;
        let on = tools(&fx, true, "", CancellationToken::new());
        let sort = |group: Value| json!({ "groups": [group], "player_agreed": true });
        let all = json!({ "ids": ids, "source": "S", "series": "T", "status": "active" });
        assert_eq!(call(&on, SORT_MATERIALS, sort(all)).await["changed"], 2);
        for (field, expected) in [
            ("status", (Some("S"), Some("T"), None)),
            ("series", (Some("S"), None, None)),
            ("source", (None, None, None)),
        ] {
            let cleared = call(&on, SORT_MATERIALS, sort(json!({ "ids": ids, field: "" }))).await;
            assert_eq!(cleared["changed"], 2, "{field}");
            for m in materials(&fx).await {
                assert_eq!(
                    (m.source.as_deref(), m.series.as_deref(), m.status),
                    expected,
                    "{field}"
                );
            }
        }
    }

    /// The privacy text promises that a material's location is never sent: the result of an edit
    /// holds it only when the Coach itself set it.
    #[tokio::test]
    async fn an_edit_never_sends_the_players_location_back() {
        let fx = fixture();
        let material = fx
            .notebook
            .create_material(CreateTrainingMaterialInput {
                title: "Manual".into(),
                kind: None,
                area_id: None,
                location: Some("/home/player/secret/manual.pdf".into()),
                note: String::new(),
                source: None,
                series: None,
                status: None,
            })
            .await
            .unwrap();
        let on = tools(&fx, true, "", CancellationToken::new());
        for change in [
            json!({ "id": material.id, "status": "active" }),
            json!({ "id": material.id, "note": "More", "note_mode": "add" }),
        ] {
            let edited = call(&on, EDIT_MATERIAL, change).await;
            assert_eq!(edited["outcome"], "done");
            assert!(!edited.to_string().contains("secret"), "{edited}");
            assert!(edited["item"].get("location").is_none(), "{edited}");
        }
        assert_eq!(
            materials(&fx).await[0].location.as_deref(),
            Some("/home/player/secret/manual.pdf")
        );
        let set = call(
            &on,
            EDIT_MATERIAL,
            json!({ "id": material.id, "location": "Chapter 3" }),
        )
        .await;
        assert_eq!(set["item"]["location"], "Chapter 3");
        let cleared = call(
            &on,
            EDIT_MATERIAL,
            json!({ "id": material.id, "location": "" }),
        )
        .await;
        assert_eq!(cleared["item"].get("location"), Some(&Value::Null));
    }

    #[tokio::test]
    async fn edit_material_needs_agreement_for_source_and_series_but_not_for_the_status() {
        let fx = fixture();
        let id = add_materials(&fx, 1).await.remove(0);
        let on = tools(&fx, true, "", CancellationToken::new());
        for field in ["source", "series"] {
            let refused = call(&on, EDIT_MATERIAL, json!({ "id": id, field: "ChessMood" })).await;
            assert_eq!(refused["outcome"], "refused", "{field}");
        }
        let status = call(&on, EDIT_MATERIAL, json!({ "id": id, "status": "active" })).await;
        assert_eq!(status["item"]["status"], "active");
        let agreed = call(
            &on,
            EDIT_MATERIAL,
            json!({ "id": id, "source": "ChessMood", "series": "Minds", "player_agreed": true }),
        )
        .await;
        assert_eq!(agreed["item"]["source"], "ChessMood");
        assert_eq!(agreed["item"]["series"], "Minds");
        assert_eq!(agreed["item"]["status"], "active");
        let cleared = call(
            &on,
            EDIT_MATERIAL,
            json!({ "id": id, "source": "", "status": "", "player_agreed": true }),
        )
        .await;
        assert_eq!(cleared["item"]["source"], Value::Null);
        assert_eq!(cleared["item"]["status"], Value::Null);
        assert_eq!(cleared["item"]["series"], "Minds");
    }
}
