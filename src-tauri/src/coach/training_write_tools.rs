//! The Coach writes the player's training side directly (Coach write access, area 3):
//! `write_plan`, `write_calendar` (tasks, dates, logged sessions), `write_review`,
//! `edit_material` and `sort_materials`. Offered only while the player lets the Coach write training; the store
//! (`notebook::coach_training`) applies the ownership rules and records every change for undo.

use std::{collections::HashSet, sync::Arc};

use serde::Deserialize;
use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use super::{
    backend::{ToolCall, ToolSpec},
    error::CoachError,
    material_file::{
        parts_from_text, MaterialFileKind, MaterialFileStore, MaterialStoreError, TextReplacement,
    },
    notebook::{
        calendar::{
            CalendarEvent, CalendarEventInput, CalendarEventKind, TrainingTask, MAX_TASK_MINUTES,
        },
        coach_training::{
            CoachAreaChange, CoachMaterialPatch, CoachMaterialSort, CoachPlanPatch, CoachPlanWrite,
            CoachReviewAnswer, CoachReviewWrite, CoachSessionPatch, CoachTaskPatch, CoachTextMode,
            CoachTrainingOutcome, CoachTrainingRefusal, MAX_COACH_SORTED_MATERIALS_PER_TURN,
        },
        truncate_chars, CoachChangeKind, NotebookEntryWriter, NotebookError, NotebookStore,
        SaveTrainingAreaInput, SaveTrainingPlanInput, TrainingMaterial, TrainingMaterialStatus,
        TrainingReviewPeriodKind, TrainingSessionNote, MAX_ID_CHARS,
        MAX_REVIEW_QUESTIONS_PER_PERIOD, MAX_REVIEW_RATING_LINES, MAX_REVIEW_RATING_VALUE,
        MAX_TRAINING_AREAS, MAX_TRAINING_MATERIALS, MAX_WEEKLY_TARGET_MINUTES,
    },
    personal::PersonalActivity,
    personal_tools::{
        bound_tool_result, error_result, material_text, parse_status, resolve_area, CopySpeaker,
        CopyableMessage, TextSource,
    },
    practice_sessions::PracticeSurface,
};

pub(crate) const WRITE_PLAN: &str = "write_plan";
pub(crate) const WRITE_CALENDAR: &str = "write_calendar";
pub(crate) const WRITE_REVIEW: &str = "write_review";
pub(crate) const EDIT_MATERIAL: &str = "edit_material";
pub(crate) const SORT_MATERIALS: &str = "sort_materials";
/// Most ids without a material that a `sort_materials` result names.
const MAX_UNKNOWN_IDS_NAMED: usize = 20;
/// The operations one `write_calendar` call makes at most: six weeks of one task a day.
pub(crate) const MAX_CALENDAR_OPS: usize = 42;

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
    ]
}

fn plan_spec() -> ToolSpec {
    let area = json!({
        "type": "object",
        "properties": {
            "name": { "type": "string", "description": "1 to 64 characters." },
            "weekly_target_minutes": { "type": "integer", "minimum": 0, "maximum": MAX_WEEKLY_TARGET_MINUTES }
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
                      change (by current name) or remove (by name), and the weekly or monthly \
                      review questions. The result is the stored plan and the change id.",
        parameters: json!({
            "type": "object",
            "properties": {
                "mode": { "type": "string", "enum": ["create", "patch"] },
                "goal": { "type": "string", "description": "Up to 2 KiB." },
                "note": { "type": "string", "description": "Up to 4 KiB." },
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
                            "name": { "type": "string", "description": "The area's current name." },
                            "new_name": { "type": "string" },
                            "weekly_target_minutes": {
                                "type": ["integer", "null"], "minimum": 0, "maximum": MAX_WEEKLY_TARGET_MINUTES,
                                "description": "null removes the target."
                            }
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
                      material_id?, activity?), change_task (id and the fields to change), \
                      tick_task (id, \
                      done), comment_task (id, text, mode 'add' or 'replace'), delete_task (id), \
                      add_date (kind, title, start_date, end_date?, start_time?, end_time?, \
                      location?, note?, repeat_weekly?, repeat_until?), change_date (id and the \
                      fields to change), delete_date (id), log_session (date, minutes, area?, \
                      material_id?, text?, task_id?), change_session (id and the fields to \
                      change), delete_session (id), set_auto_log (on). Ids come from \
                      training_log. minutes 0, area '', material_id '', activity '' and task_id \
                      '' remove the value. activity is the trainer whose finished sessions Studio \
                      logs by itself and counts toward the task. task_id names a task of the \
                      session's own day that the session counts toward. set_auto_log switches \
                      Studio's automatic logging of finished sessions on or off; it is a \
                      setting, not undone from the change list, and the player can switch it \
                      back on the Training page. The result says per operation what was done or \
                      refused, with the change id.",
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
                                "enum": [
                                    "add_task", "change_task", "tick_task", "comment_task",
                                    "delete_task", "add_date", "change_date", "delete_date",
                                    "log_session", "change_session", "delete_session",
                                    "set_auto_log"
                                ]
                            },
                            "id": { "type": "string" },
                            "date": { "type": "string", "description": "YYYY-MM-DD." },
                            "title": { "type": "string" },
                            "minutes": { "type": "integer", "minimum": 0, "maximum": MAX_TASK_MINUTES },
                            "area": { "type": "string", "description": "A plan area by name." },
                            "material_id": { "type": "string" },
                            "done": { "type": "boolean" },
                            "text": { "type": "string" },
                            "mode": { "type": "string", "enum": ["add", "replace"] },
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
                                "enum": ["", "practice", "chessriddle", "offline_puzzles", "endgames", "coordinates"],
                                "description": "practice: repertoire practice; chessriddle: ChessRiddle tactics; offline_puzzles; endgames: the endgame trainer; coordinates."
                            },
                            "task_id": { "type": "string" },
                            "on": { "type": "boolean" },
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
                      a question by its text or its number in the plan. Write only what the \
                      player said in this conversation, in their words, summarised; never an \
                      answer or a rating they did not give. mode 'add' adds to an answer, \
                      'replace' replaces it (the player's own answer only with player_agreed). \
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
                        "required": ["question", "answer"],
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

fn sort_spec() -> ToolSpec {
    ToolSpec {
        name: SORT_MATERIALS,
        description: "Give many training materials their source, series and status in one call: \
                      each group names the materials by id and the fields they all get; a field \
                      left out stays as it is. First tell the player in words how you would sort \
                      them; call this only after the player agreed, and then with player_agreed. \
                      One call takes a whole collection, up to 200 changed materials per answer. \
                      A refusal changes nothing. undo_changes takes the whole sorting back.",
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
    task_id: Option<String>,
    #[serde(default)]
    on: Option<bool>,
    #[serde(default)]
    player_agreed: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReviewAnswerArg {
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

fn text_mode(raw: Option<&str>, default: CoachTextMode) -> Option<CoachTextMode> {
    match raw.map(str::trim) {
        None => Some(default),
        Some("add") => Some(CoachTextMode::Add),
        Some("replace") => Some(CoachTextMode::Replace),
        Some(_) => None,
    }
}

/// An optional text the model clears with `''`.
fn clearable(raw: Option<String>) -> Option<Option<String>> {
    raw.map(|value| {
        let trimmed = value.trim();
        (!trimmed.is_empty()).then(|| trimmed.to_owned())
    })
}

fn refusal_text(refusal: CoachTrainingRefusal) -> &'static str {
    match refusal {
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
        CoachTrainingRefusal::PlanExists => {
            "The player has a plan of their own: patch it, or replace it with player_agreed after \
             the player agreed."
        }
        CoachTrainingRefusal::NoPlan => "There is no plan yet; create one.",
        CoachTrainingRefusal::TaskNotOnDay => {
            "A session counts toward a task of its own day only: task_id names no task on the \
             session's date. Read training_log for the day's tasks, or leave task_id out."
        }
    }
}

fn task_value(task: &TrainingTask) -> Value {
    json!({
        "id": task.id, "date": task.date, "title": task.title, "minutes": task.minutes,
        "area": task.area_name, "done": task.done, "comment": task.comment,
        "activity": task.activity.map(PracticeSurface::key),
        "logged_minutes": task.logged_minutes,
    })
}

fn event_value(event: &CalendarEvent) -> Value {
    json!({
        "id": event.id, "kind": event.kind.as_db(), "title": event.title,
        "start_date": event.start_date, "end_date": event.end_date,
        "start_time": event.start_time, "repeat_weekly": event.repeat_weekly,
    })
}

fn session_value(note: &TrainingSessionNote) -> Value {
    json!({
        "id": note.id, "date": note.date, "minutes": note.minutes, "area": note.area_name,
        "text": note.text, "task_id": note.task_id,
        "source": note.source.map(PracticeSurface::key), "exercises": note.exercises,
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
        Ok(Err(refusal)) => Ok(Written::Value(json!({
            "outcome": "refused",
            "reason": refusal_text(refusal),
        }))),
        Err(NotebookError::Cancelled) => Err(CoachError::Cancelled),
        Err(NotebookError::InvalidInput) => Ok(Written::Value(json!({
            "outcome": "refused",
            "reason": refusal_text(CoachTrainingRefusal::Invalid),
        }))),
        Err(err) => Ok(Written::StoreFailed(err)),
    }
}

fn refused(reason: &str) -> Written {
    Written::Value(json!({ "outcome": "refused", "reason": reason }))
}

// ---------------------------------------------------------------------------
// The tools
// ---------------------------------------------------------------------------

pub(crate) struct TrainingWriteTools {
    notebook: Arc<NotebookStore>,
    files: Arc<MaterialFileStore>,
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
        let Ok(args) = serde_json::from_str::<PlanArgs>(arguments) else {
            return Ok(error_result(
                "Invalid arguments: expected { mode: 'create' | 'patch', goal?, note?, \
                 first_weekday?, areas?, areas_add?, areas_change?, areas_remove?, \
                 weekly_questions?, monthly_questions?, player_agreed? }.",
            ));
        };
        let area = |a: AreaArg| SaveTrainingAreaInput {
            id: None,
            name: a.name,
            weekly_target_minutes: a.weekly_target_minutes,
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
                first_weekday: args.first_weekday,
                areas_add: args.areas_add.into_iter().map(area).collect(),
                areas_change: args
                    .areas_change
                    .into_iter()
                    .map(|change| CoachAreaChange {
                        name: change.name,
                        new_name: change.new_name,
                        weekly_target_minutes: change.weekly_target_minutes,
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
                })).collect::<Vec<_>>(),
                "weekly_questions": plan.weekly_questions.iter().map(|q| &q.text).collect::<Vec<_>>(),
                "monthly_questions": plan.monthly_questions.iter().map(|q| &q.text).collect::<Vec<_>>(),
            });
            // Only a write that removed an area says so, with the names, so the stored note above
            // is never mistaken for this warning (2026-12-21 Coach feedback).
            if !written.removed_areas.is_empty() {
                value["removed_areas"] = json!({
                    "names": written.removed_areas,
                    "effect": "These areas are cleared from their tasks, sessions and materials; an undo brings the areas back, not those links.",
                });
            }
            value
        })?;
        Ok(self.finish("write_plan_result", written))
    }

    async fn write_calendar(&self, arguments: &str) -> Result<String, CoachError> {
        let Ok(args) = serde_json::from_str::<CalendarArgs>(arguments) else {
            return Ok(error_result(
                "Invalid arguments: expected { operations: [{ op, ... }] } with the fields the \
                 description names.",
            ));
        };
        if args.operations.is_empty() || args.operations.len() > MAX_CALENDAR_OPS {
            return Ok(error_result(&format!(
                "Give 1 to {MAX_CALENDAR_OPS} operations per call."
            )));
        }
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
            match self.calendar_op(op, &areas).await? {
                Written::Value(mut value) => {
                    value["op"] = json!(name);
                    if let Some(id) = id {
                        value["id"] = json!(id);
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
        Ok(bound_tool_result(
            "write_calendar_result",
            &serde_json::to_string_pretty(&json!({ "operations": items })).unwrap_or_default(),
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
            Some(key) => match PracticeSurface::from_key(key) {
                Some(surface) => Some(Some(surface)),
                None => return Ok(refused("activity is not one of the trainers.")),
            },
        };
        let task_link = clearable(op.task_id.clone());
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
                outcome(store.coach_tick_task(turn, id, done).await, task_value)?
            }
            "comment_task" => {
                let (Some(id), Some(text)) = (need_id(), op.text) else {
                    return Ok(refused("comment_task needs id and text."));
                };
                let Some(mode) = text_mode(op.mode.as_deref(), CoachTextMode::Add) else {
                    return Ok(refused("mode is 'add' or 'replace'."));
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
                    |title| json!({ "deleted": title }),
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
                let merge = move |current: &CalendarEvent| CalendarEventInput {
                    kind: kind.unwrap_or(current.kind),
                    title: op.title.unwrap_or_else(|| current.title.clone()),
                    start_date: op.start_date.unwrap_or_else(|| current.start_date.clone()),
                    end_date: op.end_date.unwrap_or_else(|| current.end_date.clone()),
                    start_time: clearable(op.start_time)
                        .unwrap_or_else(|| current.start_time.clone()),
                    end_time: clearable(op.end_time).unwrap_or_else(|| current.end_time.clone()),
                    location: op.location.unwrap_or_else(|| current.location.clone()),
                    note: op.note.unwrap_or_else(|| current.note.clone()),
                    repeat_weekly: op.repeat_weekly.unwrap_or(current.repeat_weekly),
                    repeat_until: clearable(op.repeat_until)
                        .unwrap_or_else(|| current.repeat_until.clone()),
                };
                outcome(
                    store.coach_change_event(turn, id, merge, agreed).await,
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
                    text: op.text,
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
                let Some(on) = op.on else {
                    return Ok(refused("set_auto_log needs on."));
                };
                match store.set_auto_log(on).await {
                    Ok(stored) => Written::Value(json!({
                        "outcome": "done",
                        "auto_log": stored,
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
        let Ok(args) = serde_json::from_str::<ReviewArgs>(arguments) else {
            return Ok(error_result(
                "Invalid arguments: expected { period: 'week' | 'month', date, answers?: \
                 [{ question, answer, mode? }], ratings?: [{ label, value }], player_agreed? }.",
            ));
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
            let Some(mode) = text_mode(answer.mode.as_deref(), CoachTextMode::Replace) else {
                return Ok(error_result("mode is 'add' or 'replace'."));
            };
            answers.push(CoachReviewAnswer {
                question: answer.question,
                answer: answer.answer,
                mode,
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
        let Ok(args) = serde_json::from_str::<SortArgs>(arguments) else {
            return Ok(error_result(
                "Invalid arguments: expected { groups: [{ ids, source?, series?, status? }], \
                 player_agreed? }.",
            ));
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
                    "changed": sorted.changed,
                    "already_so": sorted.unchanged,
                });
                if !sorted.unknown.is_empty() {
                    value["no_such_material"] = json!({
                        "count": sorted.unknown.len(),
                        "ids": sorted
                            .unknown
                            .iter()
                            .take(MAX_UNKNOWN_IDS_NAMED)
                            .map(|id| truncate_chars(id, MAX_ID_CHARS))
                            .collect::<Vec<_>>(),
                    });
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
            Ok(Err(refusal)) => refused(refusal_text(refusal)),
            Err(NotebookError::Cancelled) => return Err(CoachError::Cancelled),
            Err(err) => Written::StoreFailed(err),
        };
        Ok(self.finish(TAG, written))
    }

    async fn edit_material(&self, arguments: &str) -> Result<String, CoachError> {
        let Ok(args) = serde_json::from_str::<MaterialArgs>(arguments) else {
            return Ok(error_result(
                "Invalid arguments: expected { id, title?, kind?, area?, source?, series?, status?, location?, \
                 note?, note_mode?, text?: 'whole_message' | 'passage' | 'composed', from?: \
                 'player' | 'coach', message?: integer, begins_with?, ends_with?, body?, \
                 player_agreed? }.",
            ));
        };
        let id = args.id.trim().to_owned();
        let note = match args.note {
            None => None,
            Some(text) => match text_mode(args.note_mode.as_deref(), CoachTextMode::Add) {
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
                        refused(refusal_text(CoachTrainingRefusal::NotFound)),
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
            MAX_ENTRIES,
        },
    };
    use super::*;
    use crate::infra::path_authority::AppDataDir;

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
        use crate::coach::personal_tools::copyable_messages;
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
        assert_eq!(sorted["no_such_material"]["ids"], json!(["no-such-id"]));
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
        assert_eq!(edited["outcome"], "done");

        // The player's change of one material stays; every other one is as before.
        let players = fx
            .notebook
            .set_material_status(ids[5].clone(), Some(TrainingMaterialStatus::Completed))
            .await
            .unwrap();
        let undone = fx
            .notebook
            .undo_coach_changes(CoachUndoSelection::Turn(TURN.into()))
            .await
            .unwrap();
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
        // Materials that are so already cost nothing of the cap.
        let again = call(&on, SORT_MATERIALS, sort(&ids[..200], "A")).await;
        assert_eq!(
            (&again["changed"], &again["already_so"]),
            (&json!(1), &json!(199))
        );
        let over = call(&on, SORT_MATERIALS, sort(&ids[..1], "")).await;
        assert_eq!(over["outcome"], "refused");

        // The whole answer is undone by ids too, more than 160 at once.
        let changes = fx
            .notebook
            .list_coach_changes(Some(TURN.into()))
            .await
            .unwrap();
        assert_eq!(changes.len(), 200);
        let undone = fx
            .notebook
            .undo_coach_changes(CoachUndoSelection::Ids(
                changes.into_iter().map(|change| change.id).collect(),
            ))
            .await
            .unwrap();
        assert_eq!(undone.undone(), 200);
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
