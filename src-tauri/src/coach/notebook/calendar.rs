//! The training calendar (step 20, feedback rows 43, 44, 46): tasks on days that the player ticks
//! off and comments, and dates (tournaments, club evenings, other dates) the player enters and the
//! Coach reads when it plans.
//!
//! Tasks are rows, one per day: a repeat creates one row per day it falls on, sharing a series id,
//! so every day keeps its own tick and comment. A ticked task with minutes counts as logged
//! training through the `TrainingLoggedMinutes` view, beside the session notes, while no session
//! note is attached to it (#21: then its entries' real minutes count instead).
//!
//! A weekly date is one row with a rule expanded on read; an occurrence has no state of its own. The
//! weeks it leaves out are days in the row (`SkippedDays`), always days the rule falls on.
//! Dates leave the machine only as an .ics file the player saves, or through the add-event page
//! of Google Calendar that the player opens in the browser (built in the renderer).
//!
//! `save_training_plan` and `delete_material` clear a removed area or material on tasks explicitly,
//! as they do on session notes. Foreign keys are enforced in `notebook.db3` (the bundled SQLite is
//! built with `SQLITE_DEFAULT_FOREIGN_KEYS=1`), which the automatic log's links rely on.
//!
//! A task can name the trainer whose sessions count toward it (`Activity`, #21); its logged minutes
//! are the entries attached to it, and `auto_log::refresh_task_progress` keeps its tick.

use std::{collections::BTreeMap, collections::BTreeSet, collections::HashMap, sync::Arc};

use chrono::{DateTime, Datelike, Days, NaiveDate, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use specta::Type;
use uuid::Uuid;

use super::auto_log;
use super::{
    activity_column,
    coach_training::{mark_player_write, BrokenRule, OwnedTable},
    ensure_training_row_exists, escape_markdown_inline, map_native_export_error,
    maybe_run_daily_backup, parse_calendar_date, training_row_exists, truncate_chars,
    validate_bounded_text, validate_id, validate_optional_id, validate_optional_short,
    validate_required_short, EditBase, NotebookError, NotebookStore, StoreOpError,
    TrainingActivity, TrainingRefTable, MAX_SESSION_MINUTES,
};
use crate::StudioState;

/// Most tasks in the notebook.
pub(crate) const MAX_TRAINING_TASKS: usize = 20_000;
/// Most tasks on one day.
pub(crate) const MAX_TASKS_PER_DAY: usize = 30;
/// Most tasks one create (a repeat) writes: twelve weeks, every day.
pub(crate) const MAX_TASKS_PER_CREATE: usize = 84;
/// Most days between a repeat's first day and its last day (`MAX_TASKS_PER_CREATE` days).
pub(crate) const MAX_TASK_REPEAT_SPAN_DAYS: i64 = MAX_TASKS_PER_CREATE as i64 - 1;
/// Most characters of a task's title.
pub(crate) const MAX_TASK_TITLE_CHARS: usize = 200;
/// Most minutes of one task.
pub(crate) const MAX_TASK_MINUTES: u32 = 1_440;
/// Most online games one task asks for.
pub(crate) const MAX_TASK_GAMES: u32 = 20;
/// Most bytes of a task's comment.
pub(crate) const MAX_TASK_COMMENT_BYTES: usize = 2 * 1024;

/// Most tasks one Coach proposal holds, and one add of a proposal's tasks writes.
pub(crate) const MAX_PROPOSED_TASKS: usize = 42;

/// Most dates in the notebook.
pub(crate) const MAX_CALENDAR_EVENTS: usize = 2_000;
/// Most characters of a date's title.
pub(crate) const MAX_EVENT_TITLE_CHARS: usize = 200;
/// Most characters of a date's place.
pub(crate) const MAX_EVENT_LOCATION_CHARS: usize = 200;
/// Most bytes of a date's note.
pub(crate) const MAX_EVENT_NOTE_BYTES: usize = 4 * 1024;
/// Most days between a date's first and last day (a date spans at most 31 days).
pub(crate) const MAX_EVENT_SPAN_DAYS: i64 = 30;

/// Most weeks one weekly date leaves out.
pub(crate) const MAX_SKIPPED_DAYS: usize = 200;

/// Most days between the first and the last day one calendar read covers. Shared with the Coach's
/// `training_log` tool, so a range the Coach may ask about is always one the store answers.
pub(crate) const MAX_CALENDAR_RANGE_DAYS: i64 = 92;
/// Most occurrences one calendar read returns; more set `truncated`.
pub(crate) const MAX_CALENDAR_OCCURRENCES: usize = 2_000;

/// How long a timed date without an end time lasts, in the .ics file and in the Google link.
pub(crate) const DEFAULT_EVENT_MINUTES: i64 = 60;

/// Schema 8: tasks, dates, and the view every sum of logged training reads.
pub(super) const V8_ADDITIONS_SQL: &str = "\
    CREATE TABLE TrainingTasks ( \
        Id TEXT PRIMARY KEY NOT NULL, \
        Date TEXT NOT NULL, \
        Title TEXT NOT NULL, \
        Minutes INTEGER CHECK (Minutes IS NULL OR (Minutes >= 1 AND Minutes <= 1440)), \
        AreaId TEXT REFERENCES TrainingAreas(Id) ON DELETE SET NULL, \
        MaterialId TEXT REFERENCES TrainingMaterials(Id) ON DELETE SET NULL, \
        Done INTEGER NOT NULL DEFAULT 0 CHECK (Done IN (0, 1)), \
        Comment TEXT NOT NULL DEFAULT '', \
        SeriesId TEXT, \
        SortOrder INTEGER NOT NULL, \
        CreatedAt INTEGER NOT NULL, \
        UpdatedAt INTEGER NOT NULL \
    ); \
    CREATE INDEX TrainingTasksByDate ON TrainingTasks(Date, SortOrder); \
    CREATE INDEX TrainingTasksBySeries ON TrainingTasks(SeriesId, Date); \
    CREATE INDEX TrainingTasksByArea ON TrainingTasks(AreaId); \
    CREATE INDEX TrainingTasksByMaterial ON TrainingTasks(MaterialId); \
    CREATE TABLE CalendarEvents ( \
        Id TEXT PRIMARY KEY NOT NULL, \
        Kind TEXT NOT NULL CHECK (Kind IN ('tournament', 'club', 'other')), \
        Title TEXT NOT NULL, \
        StartDate TEXT NOT NULL, \
        EndDate TEXT NOT NULL, \
        StartTime TEXT, \
        EndTime TEXT, \
        Location TEXT NOT NULL DEFAULT '', \
        Note TEXT NOT NULL DEFAULT '', \
        RepeatWeekly INTEGER NOT NULL DEFAULT 0 CHECK (RepeatWeekly IN (0, 1)), \
        RepeatUntil TEXT, \
        CreatedAt INTEGER NOT NULL, \
        UpdatedAt INTEGER NOT NULL \
    ); \
    CREATE INDEX CalendarEventsByStart ON CalendarEvents(StartDate); \
    CREATE VIEW TrainingLoggedMinutes AS \
        SELECT Date, Minutes, AreaId, MaterialId FROM TrainingSessionNotes \
        UNION ALL \
        SELECT Date, Minutes, AreaId, MaterialId FROM TrainingTasks \
            WHERE Done = 1 AND Minutes IS NOT NULL;";

/// Schema 23: the days a weekly date is left out on, oldest first, joined by
/// [`SKIPPED_DAYS_SEPARATOR`].
pub(super) const V23_ADDITIONS_SQL: &str = "\
    ALTER TABLE CalendarEvents ADD COLUMN SkippedDays TEXT NOT NULL DEFAULT '';";

const SKIPPED_DAYS_SEPARATOR: &str = " ";

/// Schema 27: how many online games complete a task; without a number its minutes do.
pub(super) const V27_ADDITIONS_SQL: &str = "\
    ALTER TABLE TrainingTasks ADD COLUMN Games INTEGER \
        CHECK (Games IS NULL OR (Games >= 1 AND Games <= 20));";

const DAYS_PER_WEEK: u8 = 7;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/// One task on one day.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrainingTask {
    pub(crate) id: String,
    pub(crate) date: String,
    pub(crate) title: String,
    pub(crate) minutes: Option<u32>,
    pub(crate) area_id: Option<String>,
    pub(crate) area_name: Option<String>,
    pub(crate) material_id: Option<String>,
    pub(crate) material_title: Option<String>,
    pub(crate) done: bool,
    pub(crate) comment: String,
    /// The trainer whose sessions count toward this task (#21).
    pub(crate) activity: Option<TrainingActivity>,
    /// How many online games complete the task, however long they take; `None` goes by `minutes`.
    pub(crate) games: Option<u32>,
    /// The online games Studio logged toward this task.
    pub(crate) logged_games: u32,
    /// The minutes of the log entries attached to this task; `None` without one.
    pub(crate) logged_minutes: Option<u32>,
    /// The minutes the player says the ticked task took; `None` counts its planned ones.
    pub(crate) done_minutes: Option<u32>,
    /// The id the tasks of one repeat share; `None` for a single task.
    pub(crate) series_id: Option<String>,
    /// The Coach wrote this task and the player has not changed it since (area 3).
    pub(crate) coach_written: bool,
    pub(crate) created_at: f64,
    pub(crate) updated_at: f64,
}

/// A repeat: the weekdays (ISO, 1 = Monday .. 7 = Sunday) from the task's date up to `until`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TaskRepeat {
    pub(crate) weekdays: Vec<u8>,
    pub(crate) until: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CreateTrainingTasksInput {
    pub(crate) date: String,
    pub(crate) title: String,
    pub(crate) minutes: Option<u32>,
    pub(crate) area_id: Option<String>,
    pub(crate) material_id: Option<String>,
    pub(crate) repeat: Option<TaskRepeat>,
    /// The trainer whose sessions count toward the task (#21).
    #[serde(default)]
    #[specta(optional)]
    pub(crate) activity: Option<TrainingActivity>,
    /// How many online games complete the task; only with the activity `OnlineGames`.
    #[serde(default)]
    #[specta(optional)]
    pub(crate) games: Option<u32>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpdateTrainingTaskInput {
    pub(crate) id: String,
    pub(crate) date: String,
    pub(crate) title: String,
    pub(crate) minutes: Option<u32>,
    pub(crate) area_id: Option<String>,
    pub(crate) material_id: Option<String>,
    /// The trainer whose sessions count toward the task (#21). Required: an edit sends
    /// the trainer it keeps, so an omitted field never clears it.
    pub(crate) activity: Option<TrainingActivity>,
    /// How many online games complete the task; only with the activity `OnlineGames`. Required, as
    /// the activity is.
    pub(crate) games: Option<u32>,
}

/// One task the player kept from a Coach proposal (step 20, D).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AddProposedTaskInput {
    pub(crate) date: String,
    pub(crate) title: String,
    pub(crate) minutes: Option<u32>,
    pub(crate) area_id: Option<String>,
    pub(crate) material_id: Option<String>,
    /// The trainer whose sessions count toward the task (#21).
    #[serde(default)]
    #[specta(optional)]
    pub(crate) activity: Option<TrainingActivity>,
    /// How many online games complete the task; only with the activity `OnlineGames`.
    #[serde(default)]
    #[specta(optional)]
    pub(crate) games: Option<u32>,
}

/// Which tasks a delete removes.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum TaskDeleteScope {
    /// Only this task.
    One,
    /// This task and the later tasks of its repeat (only this task when it has none).
    ThisAndLater,
}

#[derive(
    Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize, Type,
)]
#[serde(rename_all = "camelCase")]
pub(crate) enum CalendarEventKind {
    Tournament,
    Club,
    Other,
}

impl CalendarEventKind {
    pub(crate) fn as_db(self) -> &'static str {
        match self {
            Self::Tournament => "tournament",
            Self::Club => "club",
            Self::Other => "other",
        }
    }

    pub(crate) fn from_db(raw: &str) -> Option<Self> {
        match raw {
            "tournament" => Some(Self::Tournament),
            "club" => Some(Self::Club),
            "other" => Some(Self::Other),
            _ => None,
        }
    }

    /// The English name the export and the Coach read.
    pub(crate) fn label(self) -> &'static str {
        match self {
            Self::Tournament => "Tournament",
            Self::Club => "Club evening",
            Self::Other => "Other",
        }
    }
}

/// A date the player entered: a tournament, a club evening, or another date.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CalendarEvent {
    pub(crate) id: String,
    pub(crate) kind: CalendarEventKind,
    pub(crate) title: String,
    pub(crate) start_date: String,
    pub(crate) end_date: String,
    /// `HH:MM`, only on a one-day date.
    pub(crate) start_time: Option<String>,
    /// `HH:MM`, only with a start time and after it.
    pub(crate) end_time: Option<String>,
    pub(crate) location: String,
    pub(crate) note: String,
    /// Every week on the weekday of `start_date` (only a one-day date repeats).
    pub(crate) repeat_weekly: bool,
    /// The last day a weekly date can fall on; `None` repeats without end.
    pub(crate) repeat_until: Option<String>,
    /// The days a weekly date is left out on, oldest first.
    pub(crate) skipped_days: Vec<String>,
    /// The Coach wrote this date and the player has not changed it since (area 3).
    pub(crate) coach_written: bool,
    pub(crate) created_at: f64,
    pub(crate) updated_at: f64,
}

impl CalendarEvent {
    /// What writes this date again as it is.
    pub(crate) fn to_input(&self) -> CalendarEventInput {
        CalendarEventInput {
            kind: self.kind,
            title: self.title.clone(),
            start_date: self.start_date.clone(),
            end_date: self.end_date.clone(),
            start_time: self.start_time.clone(),
            end_time: self.end_time.clone(),
            location: self.location.clone(),
            note: self.note.clone(),
            repeat_weekly: self.repeat_weekly,
            repeat_until: self.repeat_until.clone(),
            skipped_days: self.skipped_days.clone(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CalendarEventInput {
    pub(crate) kind: CalendarEventKind,
    pub(crate) title: String,
    pub(crate) start_date: String,
    pub(crate) end_date: String,
    pub(crate) start_time: Option<String>,
    pub(crate) end_time: Option<String>,
    pub(crate) location: String,
    pub(crate) note: String,
    pub(crate) repeat_weekly: bool,
    pub(crate) repeat_until: Option<String>,
    /// The days a weekly date is left out on; a day it does not fall on is dropped.
    pub(crate) skipped_days: Vec<String>,
}

/// One appearance of a date in a range: a weekly date appears once per week it does not leave out.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CalendarOccurrence {
    pub(crate) event_id: String,
    pub(crate) start_date: String,
    pub(crate) end_date: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CalendarRangeQuery {
    pub(crate) start_date: String,
    pub(crate) end_date: String,
}

/// What was trained on a day in one area, counted as the week's summary counts it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrainedMinutes {
    pub(crate) date: String,
    /// `None` is training without an area.
    pub(crate) area_id: Option<String>,
    pub(crate) minutes: u32,
    /// The part of `minutes` that counts toward no task.
    pub(crate) additional_minutes: u32,
}

/// What a range of days holds: the dates appearing in it (each once in `events`, every
/// appearance in `occurrences`, ordered by day and time) and its tasks (by day and order).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CalendarRange {
    pub(crate) events: Vec<CalendarEvent>,
    pub(crate) occurrences: Vec<CalendarOccurrence>,
    pub(crate) tasks: Vec<TrainingTask>,
    /// The minutes trained per day and area, for every pair that has any, oldest day first.
    pub(crate) trained: Vec<TrainedMinutes>,
    /// More than `MAX_CALENDAR_OCCURRENCES` occurrences fell in the range; the rest is left out.
    pub(crate) truncated: bool,
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/// `date` plus `days`; calendar dates stay within 1970..=2199, so the sum always exists.
fn plus_days(date: NaiveDate, days: u64) -> NaiveDate {
    date.checked_add_days(Days::new(days)).unwrap_or(date)
}

pub(crate) fn format_date(date: NaiveDate) -> String {
    date.format("%Y-%m-%d").to_string()
}

fn parse_date(raw: &str) -> Result<NaiveDate, NotebookError> {
    parse_calendar_date(raw).ok_or(NotebookError::InvalidInput)
}

/// Checks a calendar read's range: valid dates, start first, at most `MAX_CALENDAR_RANGE_DAYS`
/// apart.
pub(crate) fn validate_calendar_range(
    start: &str,
    end: &str,
) -> Result<(NaiveDate, NaiveDate), NotebookError> {
    let start = parse_date(start)?;
    let end = parse_date(end)?;
    let span = (end - start).num_days();
    if !(0..=MAX_CALENDAR_RANGE_DAYS).contains(&span) {
        return Err(NotebookError::InvalidInput);
    }
    Ok((start, end))
}

fn validate_task_minutes(minutes: Option<u32>) -> Result<Option<u32>, NotebookError> {
    match minutes {
        Some(m) if !(1..=MAX_TASK_MINUTES).contains(&m) => Err(NotebookError::InvalidInput),
        other => Ok(other),
    }
}

/// A number of games needs the activity whose games Studio logs.
pub(crate) fn validate_task_games(
    games: Option<u32>,
    activity: Option<TrainingActivity>,
) -> Result<Option<u32>, NotebookError> {
    match games {
        Some(games)
            if !(1..=MAX_TASK_GAMES).contains(&games)
                || activity != Some(TrainingActivity::OnlineGames) =>
        {
            Err(NotebookError::InvalidInput)
        }
        other => Ok(other),
    }
}

pub(super) struct ValidatedTaskFields {
    pub(super) date: NaiveDate,
    pub(super) title: String,
    pub(super) minutes: Option<u32>,
    pub(super) area_id: Option<String>,
    pub(super) material_id: Option<String>,
    pub(super) activity: Option<TrainingActivity>,
    pub(super) games: Option<u32>,
}

pub(super) fn validate_task_fields(
    date: &str,
    title: &str,
    minutes: Option<u32>,
    area_id: &Option<String>,
    material_id: &Option<String>,
    activity: Option<TrainingActivity>,
    games: Option<u32>,
) -> Result<ValidatedTaskFields, NotebookError> {
    Ok(ValidatedTaskFields {
        date: parse_date(date)?,
        title: validate_required_short(title, MAX_TASK_TITLE_CHARS)?,
        minutes: validate_task_minutes(minutes)?,
        area_id: validate_optional_id(area_id)?,
        material_id: validate_optional_id(material_id)?,
        activity,
        games: validate_task_games(games, activity)?,
    })
}

/// The days a create writes: the task's date alone, or every day of the repeat's weekdays from
/// the date to `until` (at most `MAX_TASKS_PER_CREATE`).
fn task_dates(
    first: NaiveDate,
    repeat: Option<&TaskRepeat>,
) -> Result<Vec<NaiveDate>, NotebookError> {
    let Some(repeat) = repeat else {
        return Ok(vec![first]);
    };
    let until = parse_date(&repeat.until)?;
    let span = (until - first).num_days();
    if !(0..=MAX_TASK_REPEAT_SPAN_DAYS).contains(&span) {
        return Err(NotebookError::InvalidInput);
    }
    if repeat.weekdays.is_empty() || repeat.weekdays.iter().any(|d| !(1..=7).contains(d)) {
        return Err(NotebookError::InvalidInput);
    }
    let weekdays: BTreeSet<u32> = repeat.weekdays.iter().map(|d| u32::from(*d)).collect();
    // `span` is checked above to be within 0..=MAX_TASK_REPEAT_SPAN_DAYS.
    let dates: Vec<NaiveDate> = (0..=span.unsigned_abs())
        .map(|offset| plus_days(first, offset))
        .filter(|day| weekdays.contains(&day.weekday().number_from_monday()))
        .collect();
    if dates.is_empty() {
        return Err(NotebookError::InvalidInput);
    }
    Ok(dates)
}

/// `HH:MM` from `00:00` to `23:59`, as minutes after midnight.
fn parse_time(raw: &str) -> Option<u32> {
    let bytes = raw.as_bytes();
    if bytes.len() != 5 || bytes[2] != b':' {
        return None;
    }
    let hours: u32 = raw.get(0..2)?.parse().ok()?;
    let minutes: u32 = raw.get(3..5)?.parse().ok()?;
    if !raw[0..2].bytes().all(|b| b.is_ascii_digit())
        || !raw[3..5].bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    (hours < 24 && minutes < 60).then_some(hours * 60 + minutes)
}

fn format_time(minutes: u32) -> String {
    format!("{:02}:{:02}", minutes / 60, minutes % 60)
}

/// The end of a timed one-day date: its end time, or `DEFAULT_EVENT_MINUTES` after the start,
/// cut at 23:59 of the same day. `None` for a date without a start time (all day).
pub(crate) fn effective_end_time(event: &CalendarEvent) -> Option<String> {
    let start = parse_time(event.start_time.as_deref()?)?;
    if let Some(end) = event.end_time.as_deref() {
        return Some(end.to_owned());
    }
    let last_minute = 23 * 60 + 59;
    Some(format_time(
        (i64::from(start) + DEFAULT_EVENT_MINUTES).min(last_minute) as u32,
    ))
}

#[derive(Debug)]
pub(super) struct ValidatedEvent {
    kind: CalendarEventKind,
    pub(super) title: String,
    start_date: String,
    end_date: String,
    start_time: Option<String>,
    end_time: Option<String>,
    location: String,
    note: String,
    repeat_weekly: bool,
    repeat_until: Option<String>,
    /// In the form of the column `SkippedDays`.
    skipped_days: String,
}

const RULE_TITLE: BrokenRule = "title is 1 to 200 characters.";
const RULE_START_DATE: BrokenRule = "start_date is a day as YYYY-MM-DD.";
const RULE_END_DATE: BrokenRule = "end_date is a day as YYYY-MM-DD.";
const RULE_SPAN: BrokenRule =
    "end_date is the last day: not before start_date and at most 30 days after it.";
const RULE_TIME: BrokenRule = "start_time and end_time are HH:MM, from 00:00 to 23:59.";
const RULE_TIMES_ON_LONG_DATE: BrokenRule =
    "Only a date of one day has a start_time and an end_time.";
const RULE_END_TIME_ALONE: BrokenRule = "end_time needs a start_time.";
const RULE_END_TIME_ORDER: BrokenRule =
    "end_time is later than start_time on the same day; give both when both change.";
const RULE_LOCATION: BrokenRule = "location is at most 200 characters.";
const RULE_NOTE: BrokenRule = "note is at most 4 KiB.";
const RULE_REPEAT_UNTIL: BrokenRule = "repeat_until is a day as YYYY-MM-DD.";
const RULE_REPEAT_ON_LONG_DATE: BrokenRule = "Only a date of one day repeats weekly.";
const RULE_UNTIL_WITHOUT_REPEAT: BrokenRule = "repeat_until needs repeat_weekly true.";
const RULE_UNTIL_ORDER: BrokenRule = "repeat_until is not before start_date.";
const RULE_SKIPPED_DAY: BrokenRule = "A day left out is a day as YYYY-MM-DD.";
const RULE_SKIPPED_COUNT: BrokenRule = "A weekly date leaves out at most 200 weeks.";
const RULE_NO_WEEK_LEFT: BrokenRule =
    "Every week of the date would be left out; delete the whole date instead.";
const RULE_NOT_A_WEEK_OF_IT: BrokenRule =
    "date is a day the weekly date falls on, from start_date to repeat_until.";
const RULE_WEEK_NOT_LEFT_OUT: BrokenRule = "The date does not leave out this day.";

pub(super) fn validate_event(input: &CalendarEventInput) -> Result<ValidatedEvent, BrokenRule> {
    let day = |raw: &str, rule: BrokenRule| parse_calendar_date(raw).ok_or(rule);
    let time = |raw: Option<&str>| match raw {
        None | Some("") => Ok(None),
        Some(raw) => parse_time(raw).map(Some).ok_or(RULE_TIME),
    };
    let title =
        validate_required_short(&input.title, MAX_EVENT_TITLE_CHARS).map_err(|_| RULE_TITLE)?;
    let start = day(&input.start_date, RULE_START_DATE)?;
    let end = day(&input.end_date, RULE_END_DATE)?;
    let span = (end - start).num_days();
    if !(0..=MAX_EVENT_SPAN_DAYS).contains(&span) {
        return Err(RULE_SPAN);
    }
    let one_day = span == 0;
    let start_time = time(input.start_time.as_deref())?;
    let end_time = time(input.end_time.as_deref())?;
    if !one_day && (start_time.is_some() || end_time.is_some()) {
        return Err(RULE_TIMES_ON_LONG_DATE);
    }
    match (start_time, end_time) {
        (None, Some(_)) => return Err(RULE_END_TIME_ALONE),
        (Some(s), Some(e)) if e <= s => return Err(RULE_END_TIME_ORDER),
        _ => {}
    }
    let location = validate_optional_short(&Some(input.location.clone()), MAX_EVENT_LOCATION_CHARS)
        .map_err(|_| RULE_LOCATION)?
        .unwrap_or_default();
    validate_bounded_text(&input.note, MAX_EVENT_NOTE_BYTES).map_err(|_| RULE_NOTE)?;
    let repeat_until = match input.repeat_until.as_deref() {
        None | Some("") => None,
        Some(raw) => Some(day(raw, RULE_REPEAT_UNTIL)?),
    };
    if input.repeat_weekly && !one_day {
        return Err(RULE_REPEAT_ON_LONG_DATE);
    }
    if repeat_until.is_some() && !input.repeat_weekly {
        return Err(RULE_UNTIL_WITHOUT_REPEAT);
    }
    if repeat_until.is_some_and(|until| until < start) {
        return Err(RULE_UNTIL_ORDER);
    }
    let mut skipped = BTreeSet::new();
    for raw in &input.skipped_days {
        let day = day(raw, RULE_SKIPPED_DAY)?;
        // A new weekday, first or last day can take the date off a day it left out.
        if input.repeat_weekly && falls_weekly_on(start, repeat_until, day) {
            skipped.insert(day);
        }
    }
    if repeat_until.is_some_and(|until| {
        skipped.len() as i64 > (until - start).num_days() / i64::from(DAYS_PER_WEEK)
    }) {
        return Err(RULE_NO_WEEK_LEFT);
    }
    if skipped.len() > MAX_SKIPPED_DAYS {
        return Err(RULE_SKIPPED_COUNT);
    }
    Ok(ValidatedEvent {
        kind: input.kind,
        title,
        start_date: format_date(start),
        end_date: format_date(end),
        start_time: start_time.map(format_time),
        end_time: end_time.map(format_time),
        location,
        note: input.note.clone(),
        repeat_weekly: input.repeat_weekly,
        repeat_until: repeat_until.map(format_date),
        skipped_days: skipped
            .into_iter()
            .map(format_date)
            .collect::<Vec<_>>()
            .join(SKIPPED_DAYS_SEPARATOR),
    })
}

/// Whether a weekly date from `start` to `until` (`None`: without end) falls on `day`, left out or
/// not.
fn falls_weekly_on(start: NaiveDate, until: Option<NaiveDate>, day: NaiveDate) -> bool {
    day >= start
        && until.is_none_or(|until| day <= until)
        && (day - start).num_days() % i64::from(DAYS_PER_WEEK) == 0
}

/// `event` with the week of `day` left out.
pub(crate) fn with_week_skipped(
    event: &CalendarEvent,
    day: &str,
) -> Result<CalendarEventInput, BrokenRule> {
    let falls_on_day = event.repeat_weekly
        && parse_calendar_date(&event.start_date)
            .zip(parse_calendar_date(day))
            .is_some_and(|(start, day)| {
                let until = event.repeat_until.as_deref().and_then(parse_calendar_date);
                falls_weekly_on(start, until, day)
            });
    if !falls_on_day {
        return Err(RULE_NOT_A_WEEK_OF_IT);
    }
    let mut input = event.to_input();
    input.skipped_days.push(day.to_owned());
    Ok(input)
}

/// `event` with the week of `day`, which it leaves out, back in the calendar.
pub(crate) fn with_week_restored(
    event: &CalendarEvent,
    day: &str,
) -> Result<CalendarEventInput, BrokenRule> {
    let mut input = event.to_input();
    input.skipped_days.retain(|skipped| skipped != day);
    if input.skipped_days.len() == event.skipped_days.len() {
        return Err(RULE_WEEK_NOT_LEFT_OUT);
    }
    Ok(input)
}

// ---------------------------------------------------------------------------
// Occurrences
// ---------------------------------------------------------------------------

/// Expands `events` into their appearances between `start` and `end` (inclusive), ordered by
/// day, time and id, at most `limit` of them; the flag says some were left out.
pub(crate) fn expand_occurrences(
    events: &[CalendarEvent],
    start: NaiveDate,
    end: NaiveDate,
    limit: usize,
) -> (Vec<CalendarOccurrence>, bool) {
    let mut found: Vec<(NaiveDate, Option<&str>, &str, NaiveDate)> = Vec::new();
    for event in events {
        let (Some(first), Some(last)) = (
            parse_calendar_date(&event.start_date),
            parse_calendar_date(&event.end_date),
        ) else {
            continue;
        };
        if !event.repeat_weekly {
            if first <= end && last >= start {
                found.push((first, event.start_time.as_deref(), &event.id, last));
            }
            continue;
        }
        let until = event
            .repeat_until
            .as_deref()
            .and_then(parse_calendar_date)
            .map_or(end, |until| until.min(end));
        let weeks_to_start: u64 = if first < start {
            (start - first)
                .num_days()
                .unsigned_abs()
                .div_ceil(DAYS_PER_WEEK.into())
        } else {
            0
        };
        let skipped: BTreeSet<NaiveDate> = event
            .skipped_days
            .iter()
            .filter_map(|day| parse_calendar_date(day))
            .collect();
        let mut day = plus_days(first, weeks_to_start * u64::from(DAYS_PER_WEEK));
        while day <= until {
            if !skipped.contains(&day) {
                found.push((day, event.start_time.as_deref(), &event.id, day));
            }
            day = plus_days(day, DAYS_PER_WEEK.into());
        }
    }
    found.sort();
    let truncated = found.len() > limit;
    let occurrences = found
        .into_iter()
        .take(limit)
        .map(|(first, _, id, last)| CalendarOccurrence {
            event_id: id.to_owned(),
            start_date: format_date(first),
            end_date: format_date(last),
        })
        .collect();
    (occurrences, truncated)
}

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

const TASK_SELECT: &str = "SELECT t.Id, t.Date, t.Title, t.Minutes, t.AreaId, a.Name, \
            t.MaterialId, m.Title, t.Done, t.Comment, t.SeriesId, t.CreatedAt, t.UpdatedAt, \
            t.Writer, t.Activity, \
            (SELECT SUM(n.Minutes) FROM TrainingSessionNotes n WHERE n.TaskId = t.Id), \
            t.DoneMinutes, t.Games, \
            (SELECT COUNT(*) FROM TrainingSessionNotes n \
                WHERE n.TaskId = t.Id AND n.Source = 'online_games') \
     FROM TrainingTasks t \
     LEFT JOIN TrainingAreas a ON a.Id = t.AreaId \
     LEFT JOIN TrainingMaterials m ON m.Id = t.MaterialId";

fn row_to_task(row: &rusqlite::Row<'_>) -> rusqlite::Result<TrainingTask> {
    let minutes: Option<i64> = row.get(3)?;
    let done: i64 = row.get(8)?;
    let created_at: i64 = row.get(11)?;
    let updated_at: i64 = row.get(12)?;
    let writer: String = row.get(13)?;
    let id: String = row.get(0)?;
    let logged: Option<i64> = row.get(15)?;
    let done_minutes: Option<i64> = row.get(16)?;
    let games: Option<i64> = row.get(17)?;
    let logged_games: i64 = row.get(18)?;
    Ok(TrainingTask {
        activity: activity_column(row.get(14)?, "task", &id),
        games: games.and_then(|games| u32::try_from(games).ok()),
        logged_games: u32::try_from(logged_games).unwrap_or(u32::MAX),
        logged_minutes: logged.and_then(|minutes| u32::try_from(minutes).ok()),
        done_minutes: done_minutes.and_then(|minutes| u32::try_from(minutes).ok()),
        id,
        date: row.get(1)?,
        title: row.get(2)?,
        minutes: minutes.and_then(|m| u32::try_from(m).ok()),
        area_id: row.get(4)?,
        area_name: row.get(5)?,
        material_id: row.get(6)?,
        material_title: row.get(7)?,
        done: done != 0,
        comment: row.get(9)?,
        series_id: row.get(10)?,
        coach_written: writer == "coach",
        created_at: created_at as f64,
        updated_at: updated_at as f64,
    })
}

pub(super) fn fetch_task(conn: &Connection, id: &str) -> rusqlite::Result<Option<TrainingTask>> {
    conn.query_row(&format!("{TASK_SELECT} WHERE t.Id = ?1"), [id], row_to_task)
        .optional()
}

pub(super) fn fetch_task_or_not_found(
    conn: &Connection,
    id: &str,
) -> Result<TrainingTask, StoreOpError<NotebookError>> {
    fetch_task(conn, id)?.ok_or(StoreOpError::Domain(NotebookError::NotFound))
}

fn fetch_tasks_between(
    conn: &Connection,
    start: &str,
    end: &str,
    cancel: &tokio_util::sync::CancellationToken,
) -> Result<Vec<TrainingTask>, StoreOpError<NotebookError>> {
    let mut stmt = conn.prepare(&format!(
        "{TASK_SELECT} WHERE t.Date >= ?1 AND t.Date <= ?2 \
         ORDER BY t.Date ASC, t.SortOrder ASC, t.Id ASC"
    ))?;
    collect_rows(&mut stmt, params![start, end], row_to_task, cancel)
}

/// Reads every row of `stmt` through `map`, stopping when `cancel` fires.
fn collect_rows<T>(
    stmt: &mut rusqlite::Statement<'_>,
    params: impl rusqlite::Params,
    map: fn(&rusqlite::Row<'_>) -> rusqlite::Result<T>,
    cancel: &tokio_util::sync::CancellationToken,
) -> Result<Vec<T>, StoreOpError<NotebookError>> {
    let rows = stmt.query_map(params, map)?;
    let mut out = Vec::new();
    for row in rows {
        if cancel.is_cancelled() {
            return Err(StoreOpError::Cancelled);
        }
        out.push(row?);
    }
    Ok(out)
}

const EVENT_SELECT: &str = "SELECT Id, Kind, Title, StartDate, EndDate, StartTime, EndTime, \
            Location, Note, RepeatWeekly, RepeatUntil, CreatedAt, UpdatedAt, Writer, SkippedDays \
     FROM CalendarEvents";

fn row_to_event(row: &rusqlite::Row<'_>) -> rusqlite::Result<CalendarEvent> {
    let kind: String = row.get(1)?;
    let repeat: i64 = row.get(9)?;
    let created_at: i64 = row.get(11)?;
    let updated_at: i64 = row.get(12)?;
    let writer: String = row.get(13)?;
    let skipped_days: String = row.get(14)?;
    Ok(CalendarEvent {
        id: row.get(0)?,
        // The column's CHECK admits only the three kinds; an unknown text reads as "other".
        kind: CalendarEventKind::from_db(&kind).unwrap_or(CalendarEventKind::Other),
        title: row.get(2)?,
        start_date: row.get(3)?,
        end_date: row.get(4)?,
        start_time: row.get(5)?,
        end_time: row.get(6)?,
        location: row.get(7)?,
        note: row.get(8)?,
        repeat_weekly: repeat != 0,
        repeat_until: row.get(10)?,
        skipped_days: skipped_days
            .split_terminator(SKIPPED_DAYS_SEPARATOR)
            .map(str::to_owned)
            .collect(),
        coach_written: writer == "coach",
        created_at: created_at as f64,
        updated_at: updated_at as f64,
    })
}

pub(super) fn fetch_event(conn: &Connection, id: &str) -> rusqlite::Result<Option<CalendarEvent>> {
    conn.query_row(&format!("{EVENT_SELECT} WHERE Id = ?1"), [id], row_to_event)
        .optional()
}

fn collect_events(
    stmt: &mut rusqlite::Statement<'_>,
    params: impl rusqlite::Params,
    cancel: &tokio_util::sync::CancellationToken,
) -> Result<Vec<CalendarEvent>, StoreOpError<NotebookError>> {
    collect_rows(stmt, params, row_to_event, cancel)
}

/// Reads the dates and tasks of a validated range (also used by the Coach's briefing and tools).
pub(super) fn read_calendar_range(
    conn: &Connection,
    start: NaiveDate,
    end: NaiveDate,
    cancel: &tokio_util::sync::CancellationToken,
) -> Result<CalendarRange, StoreOpError<NotebookError>> {
    let (start_s, end_s) = (format_date(start), format_date(end));
    let mut stmt = conn.prepare(&format!(
        "{EVENT_SELECT} \
         WHERE StartDate <= ?2 AND ( \
             (RepeatWeekly = 0 AND EndDate >= ?1) \
             OR (RepeatWeekly = 1 AND (RepeatUntil IS NULL OR RepeatUntil >= ?1))) \
         ORDER BY StartDate ASC, Id ASC"
    ))?;
    let candidates = collect_events(&mut stmt, params![&start_s, &end_s], cancel)?;
    let (occurrences, truncated) =
        expand_occurrences(&candidates, start, end, MAX_CALENDAR_OCCURRENCES);
    let shown: BTreeSet<&str> = occurrences.iter().map(|o| o.event_id.as_str()).collect();
    let events = candidates
        .iter()
        .filter(|event| shown.contains(event.id.as_str()))
        .cloned()
        .collect();
    let tasks = fetch_tasks_between(conn, &start_s, &end_s, cancel)?;
    let trained = conn
        .prepare(
            "SELECT l.Date, l.AreaId, SUM(l.Minutes), \
                 (SELECT COALESCE(SUM(n.Minutes), 0) FROM TrainingSessionNotes n \
                  WHERE n.Date = l.Date AND n.AreaId IS l.AreaId AND n.TaskId IS NULL) \
             FROM TrainingLoggedMinutes l \
             WHERE l.Date >= ?1 AND l.Date <= ?2 \
             GROUP BY l.Date, l.AreaId ORDER BY l.Date ASC, l.AreaId ASC",
        )?
        .query_map(params![&start_s, &end_s], |row| {
            let minutes = |value: i64| u32::try_from(value.max(0)).unwrap_or(u32::MAX);
            Ok(TrainedMinutes {
                date: row.get(0)?,
                area_id: row.get(1)?,
                minutes: minutes(row.get(2)?),
                additional_minutes: minutes(row.get(3)?),
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(CalendarRange {
        events,
        occurrences,
        tasks,
        trained,
        truncated,
    })
}

fn count_tasks(conn: &Connection) -> rusqlite::Result<i64> {
    conn.query_row("SELECT COUNT(*) FROM TrainingTasks", [], |row| row.get(0))
}

fn count_tasks_on(conn: &Connection, date: &str, except_id: Option<&str>) -> rusqlite::Result<i64> {
    conn.query_row(
        "SELECT COUNT(*) FROM TrainingTasks WHERE Date = ?1 AND Id IS NOT ?2",
        params![date, except_id],
        |row| row.get(0),
    )
}

fn next_sort_order(conn: &Connection, date: &str) -> rusqlite::Result<i64> {
    conn.query_row(
        "SELECT COALESCE(MAX(SortOrder), -1) + 1 FROM TrainingTasks WHERE Date = ?1",
        [date],
        |row| row.get(0),
    )
}

/// Checks that `new_per_day` more tasks fit on their days and in the notebook (`Full` otherwise).
pub(super) fn ensure_task_capacity(
    conn: &Connection,
    new_per_day: &BTreeMap<String, usize>,
) -> Result<(), StoreOpError<NotebookError>> {
    let new_total: usize = new_per_day.values().sum();
    if count_tasks(conn)? as usize + new_total > MAX_TRAINING_TASKS {
        return Err(StoreOpError::Domain(NotebookError::Full));
    }
    for (date, added) in new_per_day {
        if count_tasks_on(conn, date, None)? as usize + added > MAX_TASKS_PER_DAY {
            return Err(StoreOpError::Domain(NotebookError::Full));
        }
    }
    Ok(())
}

pub(super) struct NewTask<'a> {
    pub(super) date: String,
    pub(super) title: &'a str,
    pub(super) minutes: Option<u32>,
    pub(super) area_id: Option<&'a str>,
    pub(super) material_id: Option<&'a str>,
    pub(super) series_id: Option<&'a str>,
    pub(super) activity: Option<TrainingActivity>,
    pub(super) games: Option<u32>,
}

/// Adds a task after the others of its day; sessions of its trainer already logged that day count
/// toward it.
pub(super) fn insert_task(
    conn: &Connection,
    task: &NewTask<'_>,
    now: i64,
) -> rusqlite::Result<String> {
    let id = Uuid::new_v4().to_string();
    let sort_order = next_sort_order(conn, &task.date)?;
    conn.execute(
        "INSERT INTO TrainingTasks ( \
            Id, Date, Title, Minutes, AreaId, MaterialId, Done, Comment, SeriesId, SortOrder, \
            CreatedAt, UpdatedAt, Activity, Games \
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, '', ?7, ?8, ?9, ?9, ?10, ?11)",
        params![
            &id,
            &task.date,
            task.title,
            task.minutes.map(i64::from),
            task.area_id,
            task.material_id,
            task.series_id,
            sort_order,
            now,
            task.activity.map(TrainingActivity::key),
            task.games,
        ],
    )?;
    if let Some(activity) = task.activity {
        auto_log::attach_untouched_entries(conn, activity, &task.date, now)?;
    }
    Ok(id)
}

/// Checks that a task's area and material exist (`InvalidInput` otherwise).
pub(super) fn ensure_task_refs(
    conn: &Connection,
    fields: &ValidatedTaskFields,
) -> Result<(), StoreOpError<NotebookError>> {
    if let Some(area_id) = &fields.area_id {
        ensure_training_row_exists(conn, TrainingRefTable::Areas, area_id)?;
    }
    if let Some(material_id) = &fields.material_id {
        ensure_training_row_exists(conn, TrainingRefTable::Materials, material_id)?;
    }
    Ok(())
}

/// Changes a task's day, title, minutes, area, material, activity and games inside the caller's transaction (the
/// player's edit and the Coach's share it); its tick and comment stay.
pub(super) fn update_task_tx(
    conn: &Connection,
    id: &str,
    fields: &ValidatedTaskFields,
    now: i64,
) -> Result<TrainingTask, StoreOpError<NotebookError>> {
    let existing = fetch_task_or_not_found(conn, id)?;
    let date = format_date(fields.date);
    if date != existing.date && count_tasks_on(conn, &date, Some(id))? as usize >= MAX_TASKS_PER_DAY
    {
        return Err(StoreOpError::Domain(NotebookError::Full));
    }
    ensure_task_refs(conn, fields)?;
    let sort_order: i64 = if date == existing.date {
        conn.query_row(
            "SELECT SortOrder FROM TrainingTasks WHERE Id = ?1",
            [id],
            |row| row.get(0),
        )?
    } else {
        next_sort_order(conn, &date)?
    };
    conn.execute(
        "UPDATE TrainingTasks SET Date = ?2, Title = ?3, Minutes = ?4, AreaId = ?5, \
            MaterialId = ?6, SortOrder = ?7, UpdatedAt = ?8, Activity = ?9, Games = ?10 \
         WHERE Id = ?1",
        params![
            id,
            &date,
            &fields.title,
            fields.minutes.map(i64::from),
            fields.area_id.as_deref(),
            fields.material_id.as_deref(),
            sort_order,
            now,
            fields.activity.map(TrainingActivity::key),
            fields.games,
        ],
    )?;
    // Before the day: what a wrong trainer attached goes without the task's area and material.
    if fields.activity != existing.activity {
        auto_log::detach_notes_of_other_activities(conn, id, fields.activity, &BTreeSet::new())?;
    }
    // A session counts toward a task of its own day only: a task moved to another day leaves its
    // entries behind (#21).
    detach_notes_off_date(conn, id, &date)?;
    auto_log::refresh_task_progress(conn, [id], now)?;
    if let Some(activity) = fields.activity {
        auto_log::attach_untouched_entries(conn, activity, &date, now)?;
    }
    fetch_task_or_not_found(conn, id)
}

/// Detaches the log entries of task `id` that are not on `date`.
pub(super) fn detach_notes_off_date(
    conn: &Connection,
    id: &str,
    date: &str,
) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE TrainingSessionNotes SET TaskId = NULL WHERE TaskId = ?1 AND Date <> ?2",
        params![id, date],
    )?;
    Ok(())
}

/// Ticks a task off or back on inside the caller's transaction. `minutes` are the ones it took,
/// only with a tick; without them a tick keeps those given before, and an untick forgets them. A
/// task a session counts toward takes none: that session's minutes count.
pub(super) fn set_task_done_tx(
    conn: &Connection,
    id: &str,
    done: bool,
    minutes: Option<u32>,
    now: i64,
) -> Result<TrainingTask, StoreOpError<NotebookError>> {
    if minutes.is_some_and(|minutes| !done || !(1..=MAX_SESSION_MINUTES).contains(&minutes)) {
        return Err(StoreOpError::Domain(NotebookError::InvalidInput));
    }
    let task = fetch_task_or_not_found(conn, id)?;
    if minutes.is_some() && task.logged_minutes.is_some() {
        return Err(StoreOpError::Domain(NotebookError::InvalidInput));
    }
    conn.execute(
        "UPDATE TrainingTasks SET Done = ?2, AutoDone = ?4, UpdatedAt = ?3, \
             DoneMinutes = CASE WHEN ?2 = 1 THEN COALESCE(?5, DoneMinutes) END \
         WHERE Id = ?1",
        params![
            id,
            i64::from(done),
            now,
            if done {
                auto_log::AUTO_TICK_ALLOWED
            } else {
                auto_log::UNTICKED_BY_HAND
            },
            minutes,
        ],
    )?;
    fetch_task_or_not_found(conn, id)
}

/// Writes a task's comment inside the caller's transaction (empty clears it).
pub(super) fn set_task_comment_tx(
    conn: &Connection,
    id: &str,
    comment: &str,
    now: i64,
) -> Result<TrainingTask, StoreOpError<NotebookError>> {
    validate_bounded_text(comment, MAX_TASK_COMMENT_BYTES).map_err(StoreOpError::Domain)?;
    fetch_task_or_not_found(conn, id)?;
    conn.execute(
        "UPDATE TrainingTasks SET Comment = ?2, UpdatedAt = ?3 WHERE Id = ?1",
        params![id, comment, now],
    )?;
    fetch_task_or_not_found(conn, id)
}

/// Adds a date inside the caller's transaction (`Full` past `MAX_CALENDAR_EVENTS`).
pub(super) fn insert_event_tx(
    conn: &Connection,
    id: &str,
    event: &ValidatedEvent,
    now: i64,
) -> Result<CalendarEvent, StoreOpError<NotebookError>> {
    let count: i64 = conn.query_row("SELECT COUNT(*) FROM CalendarEvents", [], |row| row.get(0))?;
    if count as usize >= MAX_CALENDAR_EVENTS {
        return Err(StoreOpError::Domain(NotebookError::Full));
    }
    conn.execute(
        "INSERT INTO CalendarEvents ( \
            Id, Kind, Title, StartDate, EndDate, StartTime, EndTime, Location, Note, \
            RepeatWeekly, RepeatUntil, CreatedAt, UpdatedAt, SkippedDays \
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?12, ?13)",
        params![
            id,
            event.kind.as_db(),
            &event.title,
            &event.start_date,
            &event.end_date,
            event.start_time.as_deref(),
            event.end_time.as_deref(),
            &event.location,
            &event.note,
            i64::from(event.repeat_weekly),
            event.repeat_until.as_deref(),
            now,
            &event.skipped_days,
        ],
    )?;
    fetch_event(conn, id)?.ok_or(StoreOpError::Domain(NotebookError::NotFound))
}

/// Changes a date inside the caller's transaction (a weekly date changes for every week).
pub(super) fn update_event_tx(
    conn: &Connection,
    id: &str,
    event: &ValidatedEvent,
    now: i64,
) -> Result<CalendarEvent, StoreOpError<NotebookError>> {
    if fetch_event(conn, id)?.is_none() {
        return Err(StoreOpError::Domain(NotebookError::NotFound));
    }
    conn.execute(
        "UPDATE CalendarEvents SET Kind = ?2, Title = ?3, StartDate = ?4, EndDate = ?5, \
            StartTime = ?6, EndTime = ?7, Location = ?8, Note = ?9, RepeatWeekly = ?10, \
            RepeatUntil = ?11, UpdatedAt = ?12, SkippedDays = ?13 \
         WHERE Id = ?1",
        params![
            id,
            event.kind.as_db(),
            &event.title,
            &event.start_date,
            &event.end_date,
            event.start_time.as_deref(),
            event.end_time.as_deref(),
            &event.location,
            &event.note,
            i64::from(event.repeat_weekly),
            event.repeat_until.as_deref(),
            now,
            &event.skipped_days,
        ],
    )?;
    fetch_event(conn, id)?.ok_or(StoreOpError::Domain(NotebookError::NotFound))
}

// ---------------------------------------------------------------------------
// The store
// ---------------------------------------------------------------------------

impl NotebookStore {
    /// The dates and tasks between two days (at most `MAX_CALENDAR_RANGE_DAYS` apart).
    pub(crate) async fn list_calendar(
        self: &Arc<Self>,
        query: CalendarRangeQuery,
    ) -> Result<CalendarRange, NotebookError> {
        let (start, end) = validate_calendar_range(&query.start_date, &query.end_date)?;
        self.run_db("list_calendar", move |open, _max_entries, cancel| {
            read_calendar_range(&open.connection, start, end, cancel)
        })
        .await
    }

    /// Adds one task, or one per day of a repeat (sharing a series id), in one transaction.
    pub(crate) async fn create_tasks(
        self: &Arc<Self>,
        input: CreateTrainingTasksInput,
    ) -> Result<Vec<TrainingTask>, NotebookError> {
        let fields = validate_task_fields(
            &input.date,
            &input.title,
            input.minutes,
            &input.area_id,
            &input.material_id,
            input.activity,
            input.games,
        )?;
        let dates = task_dates(fields.date, input.repeat.as_ref())?;
        let series_id = input.repeat.is_some().then(|| Uuid::new_v4().to_string());
        let now = self.now_ms();
        let today = self.local_now().date();

        self.run_db("create_tasks", move |open, _max_entries, cancel| {
            let mut per_day = BTreeMap::new();
            for date in &dates {
                *per_day.entry(format_date(*date)).or_insert(0) += 1;
            }
            ensure_task_capacity(&open.connection, &per_day)?;
            if let Some(area_id) = &fields.area_id {
                ensure_training_row_exists(&open.connection, TrainingRefTable::Areas, area_id)?;
            }
            if let Some(material_id) = &fields.material_id {
                ensure_training_row_exists(
                    &open.connection,
                    TrainingRefTable::Materials,
                    material_id,
                )?;
            }

            maybe_run_daily_backup(open, today, cancel);

            let tx = open.connection.unchecked_transaction()?;
            let mut ids = Vec::with_capacity(dates.len());
            for date in &dates {
                ids.push(insert_task(
                    &tx,
                    &NewTask {
                        date: format_date(*date),
                        title: &fields.title,
                        minutes: fields.minutes,
                        area_id: fields.area_id.as_deref(),
                        material_id: fields.material_id.as_deref(),
                        series_id: series_id.as_deref(),
                        activity: fields.activity,
                        games: fields.games,
                    },
                    now,
                )?);
            }
            let mut created = Vec::with_capacity(ids.len());
            for id in &ids {
                created.push(fetch_task_or_not_found(&tx, id)?);
            }
            tx.commit()?;
            Ok(created)
        })
        .await
    }

    /// Changes one task's day, title, minutes, area and material; its tick and comment stay. `base`
    /// is the task as the player's dialog loaded it ([`super::ensure_edit_base`]).
    pub(crate) async fn update_task(
        self: &Arc<Self>,
        input: UpdateTrainingTaskInput,
        base: EditBase,
    ) -> Result<TrainingTask, NotebookError> {
        validate_id(&input.id)?;
        let fields = validate_task_fields(
            &input.date,
            &input.title,
            input.minutes,
            &input.area_id,
            &input.material_id,
            input.activity,
            input.games,
        )?;
        let now = self.now_ms();
        let today = self.local_now().date();

        self.run_db("update_task", move |open, _max_entries, cancel| {
            let stored = fetch_task_or_not_found(&open.connection, &input.id)?;
            super::ensure_edit_base(base, Some(stored.updated_at))?;
            maybe_run_daily_backup(open, today, cancel);
            let tx = open.connection.unchecked_transaction()?;
            update_task_tx(&tx, &input.id, &fields, now)?;
            mark_player_write(&tx, OwnedTable::Tasks, &input.id)?;
            let task = fetch_task_or_not_found(&tx, &input.id)?;
            tx.commit()?;
            Ok(task)
        })
        .await
    }

    /// Ticks a task off or back on.
    pub(crate) async fn set_task_done(
        self: &Arc<Self>,
        id: String,
        done: bool,
        minutes: Option<u32>,
    ) -> Result<TrainingTask, NotebookError> {
        validate_id(&id)?;
        let now = self.now_ms();
        let today = self.local_now().date();
        self.run_db("set_task_done", move |open, _max_entries, cancel| {
            fetch_task_or_not_found(&open.connection, &id)?;
            maybe_run_daily_backup(open, today, cancel);
            let tx = open.connection.unchecked_transaction()?;
            set_task_done_tx(&tx, &id, done, minutes, now)?;
            mark_player_write(&tx, OwnedTable::Tasks, &id)?;
            let task = fetch_task_or_not_found(&tx, &id)?;
            tx.commit()?;
            Ok(task)
        })
        .await
    }

    /// Writes a task's comment (empty clears it). `base` is the task as the player's comment field
    /// opened it ([`super::ensure_edit_base`]), so a Coach addition made while the player typed is
    /// refused with `Conflict`, not replaced.
    pub(crate) async fn set_task_comment(
        self: &Arc<Self>,
        id: String,
        comment: String,
        base: EditBase,
    ) -> Result<TrainingTask, NotebookError> {
        validate_id(&id)?;
        validate_bounded_text(&comment, MAX_TASK_COMMENT_BYTES)?;
        let now = self.now_ms();
        let today = self.local_now().date();
        self.run_db("set_task_comment", move |open, _max_entries, cancel| {
            let stored = fetch_task_or_not_found(&open.connection, &id)?;
            super::ensure_edit_base(base, Some(stored.updated_at))?;
            maybe_run_daily_backup(open, today, cancel);
            let tx = open.connection.unchecked_transaction()?;
            set_task_comment_tx(&tx, &id, &comment, now)?;
            mark_player_write(&tx, OwnedTable::Tasks, &id)?;
            let task = fetch_task_or_not_found(&tx, &id)?;
            tx.commit()?;
            Ok(task)
        })
        .await
    }

    /// Deletes a task, or it and the later tasks of its repeat.
    pub(crate) async fn delete_task(
        self: &Arc<Self>,
        id: String,
        scope: TaskDeleteScope,
    ) -> Result<(), NotebookError> {
        validate_id(&id)?;
        let today = self.local_now().date();
        self.run_db("delete_task", move |open, _max_entries, cancel| {
            let task = fetch_task_or_not_found(&open.connection, &id)?;
            maybe_run_daily_backup(open, today, cancel);
            let tx = open.connection.unchecked_transaction()?;
            match (scope, task.series_id.as_deref()) {
                (TaskDeleteScope::ThisAndLater, Some(series_id)) => {
                    tx.execute(
                        "DELETE FROM TrainingTasks WHERE SeriesId = ?1 AND Date >= ?2",
                        params![series_id, &task.date],
                    )?;
                }
                _ => {
                    tx.execute("DELETE FROM TrainingTasks WHERE Id = ?1", [&id])?;
                }
            }
            tx.commit()?;
            Ok(())
        })
        .await
    }

    /// Adds the tasks the player kept from a Coach proposal, all or none: every task is checked
    /// again, an area no longer in the plan and a removed material become none, and the per-day and
    /// total caps are checked for the whole batch first (`Full`, nothing written).
    pub(crate) async fn add_proposed_tasks(
        self: &Arc<Self>,
        tasks: Vec<AddProposedTaskInput>,
    ) -> Result<Vec<TrainingTask>, NotebookError> {
        if tasks.is_empty() || tasks.len() > MAX_PROPOSED_TASKS {
            return Err(NotebookError::InvalidInput);
        }
        let mut checked = Vec::with_capacity(tasks.len());
        for task in &tasks {
            checked.push(validate_task_fields(
                &task.date,
                &task.title,
                task.minutes,
                &task.area_id,
                &task.material_id,
                task.activity,
                task.games,
            )?);
        }
        let now = self.now_ms();
        let today = self.local_now().date();

        self.run_db("add_proposed_tasks", move |open, _max_entries, cancel| {
            let mut per_day = BTreeMap::new();
            for task in &checked {
                *per_day.entry(format_date(task.date)).or_insert(0) += 1;
            }
            ensure_task_capacity(&open.connection, &per_day)?;
            let exists = |table: TrainingRefTable, id: &str| {
                training_row_exists(&open.connection, table, id)
            };
            let mut kept = Vec::with_capacity(checked.len());
            for task in checked {
                let area_id = match task.area_id {
                    Some(id) if exists(TrainingRefTable::Areas, &id)? => Some(id),
                    _ => None,
                };
                let material_id = match task.material_id {
                    Some(id) if exists(TrainingRefTable::Materials, &id)? => Some(id),
                    _ => None,
                };
                kept.push((
                    task.date,
                    task.title,
                    task.minutes,
                    area_id,
                    material_id,
                    task.activity,
                    task.games,
                ));
            }

            maybe_run_daily_backup(open, today, cancel);

            let tx = open.connection.unchecked_transaction()?;
            let mut ids = Vec::with_capacity(kept.len());
            for (date, title, minutes, area_id, material_id, activity, games) in &kept {
                ids.push(insert_task(
                    &tx,
                    &NewTask {
                        date: format_date(*date),
                        title,
                        minutes: *minutes,
                        area_id: area_id.as_deref(),
                        material_id: material_id.as_deref(),
                        series_id: None,
                        activity: *activity,
                        games: *games,
                    },
                    now,
                )?);
            }
            let mut created = Vec::with_capacity(ids.len());
            for id in &ids {
                created.push(fetch_task_or_not_found(&tx, id)?);
            }
            tx.commit()?;
            Ok(created)
        })
        .await
    }

    /// Adds a date.
    pub(crate) async fn create_event(
        self: &Arc<Self>,
        input: CalendarEventInput,
    ) -> Result<CalendarEvent, NotebookError> {
        let event = validate_event(&input).map_err(|_| NotebookError::InvalidInput)?;
        let id = Uuid::new_v4().to_string();
        let now = self.now_ms();
        let today = self.local_now().date();
        self.run_db("create_event", move |open, _max_entries, cancel| {
            maybe_run_daily_backup(open, today, cancel);
            let tx = open.connection.unchecked_transaction()?;
            let created = insert_event_tx(&tx, &id, &event, now)?;
            tx.commit()?;
            Ok(created)
        })
        .await
    }

    /// Changes a date (a weekly date changes for every week). `base` is the date as the player's
    /// dialog loaded it ([`super::ensure_edit_base`]).
    pub(crate) async fn update_event(
        self: &Arc<Self>,
        id: String,
        input: CalendarEventInput,
        base: EditBase,
    ) -> Result<CalendarEvent, NotebookError> {
        validate_id(&id)?;
        let event = validate_event(&input).map_err(|_| NotebookError::InvalidInput)?;
        let now = self.now_ms();
        let today = self.local_now().date();
        self.run_db("update_event", move |open, _max_entries, cancel| {
            let stored = fetch_event(&open.connection, &id)?
                .ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
            super::ensure_edit_base(base, Some(stored.updated_at))?;
            maybe_run_daily_backup(open, today, cancel);
            let tx = open.connection.unchecked_transaction()?;
            update_event_tx(&tx, &id, &event, now)?;
            mark_player_write(&tx, OwnedTable::Events, &id)?;
            let updated =
                fetch_event(&tx, &id)?.ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
            tx.commit()?;
            Ok(updated)
        })
        .await
    }

    /// Leaves one week out of a weekly date; the last week that is left takes the date with it.
    pub(crate) async fn skip_event_day(
        self: &Arc<Self>,
        id: String,
        day: String,
    ) -> Result<(), NotebookError> {
        validate_id(&id)?;
        let now = self.now_ms();
        let today = self.local_now().date();
        self.run_db("skip_event_day", move |open, _max_entries, cancel| {
            let stored = fetch_event(&open.connection, &id)?
                .ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
            maybe_run_daily_backup(open, today, cancel);
            let tx = open.connection.unchecked_transaction()?;
            match with_week_skipped(&stored, &day).and_then(|input| validate_event(&input)) {
                Ok(event) => {
                    update_event_tx(&tx, &id, &event, now)?;
                    mark_player_write(&tx, OwnedTable::Events, &id)?;
                }
                Err(RULE_NO_WEEK_LEFT) => {
                    tx.execute("DELETE FROM CalendarEvents WHERE Id = ?1", [&id])?;
                }
                Err(_) => return Err(StoreOpError::Domain(NotebookError::InvalidInput)),
            }
            tx.commit()?;
            Ok(())
        })
        .await
    }

    /// Deletes a date (a weekly date with all its weeks).
    pub(crate) async fn delete_event(self: &Arc<Self>, id: String) -> Result<(), NotebookError> {
        validate_id(&id)?;
        let today = self.local_now().date();
        self.run_db("delete_event", move |open, _max_entries, cancel| {
            if fetch_event(&open.connection, &id)?.is_none() {
                return Err(StoreOpError::Domain(NotebookError::NotFound));
            }
            maybe_run_daily_backup(open, today, cancel);
            let tx = open.connection.unchecked_transaction()?;
            tx.execute("DELETE FROM CalendarEvents WHERE Id = ?1", [&id])?;
            tx.commit()?;
            Ok(())
        })
        .await
    }

    /// Every date as an .ics calendar.
    pub(crate) async fn export_calendar_ics(self: &Arc<Self>) -> Result<String, NotebookError> {
        let stamp = DateTime::<Utc>::from_timestamp_millis(self.now_ms()).unwrap_or_default();
        self.run_db("export_calendar_ics", move |open, _max_entries, cancel| {
            let mut stmt = open
                .connection
                .prepare(&format!("{EVENT_SELECT} ORDER BY StartDate ASC, Id ASC"))?;
            let events = collect_events(&mut stmt, [], cancel)?;
            Ok(build_ics(&events, stamp))
        })
        .await
    }
}

/// Reads every date and task for the notebook's markdown export.
pub(super) fn read_all_for_export(
    conn: &Connection,
    cancel: &tokio_util::sync::CancellationToken,
) -> Result<(Vec<CalendarEvent>, Vec<TrainingTask>), StoreOpError<NotebookError>> {
    let mut stmt = conn.prepare(&format!(
        "{EVENT_SELECT} ORDER BY StartDate DESC, StartTime ASC, Id ASC"
    ))?;
    let events = collect_events(&mut stmt, [], cancel)?;
    let mut stmt = conn.prepare(&format!(
        "{TASK_SELECT} ORDER BY t.Date DESC, t.SortOrder ASC, t.Id ASC"
    ))?;
    let tasks = collect_rows(&mut stmt, [], row_to_task, cancel)?;
    Ok((events, tasks))
}

// ---------------------------------------------------------------------------
// .ics (RFC 5545)
// ---------------------------------------------------------------------------

fn ics_escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            ';' => out.push_str("\\;"),
            ',' => out.push_str("\\,"),
            '\n' => out.push_str("\\n"),
            '\r' => {}
            c if c.is_control() => {}
            c => out.push(c),
        }
    }
    out
}

/// Folds a content line at 75 octets (continuation lines start with a space), never inside a
/// character, and ends it with CRLF.
fn push_folded(out: &mut String, line: &str) {
    let mut limit = 75;
    let mut used = 0;
    for c in line.chars() {
        let len = c.len_utf8();
        if used + len > limit {
            out.push_str("\r\n ");
            used = 0;
            limit = 74;
        }
        out.push(c);
        used += len;
    }
    out.push_str("\r\n");
}

fn ics_date(raw: &str) -> String {
    raw.replace('-', "")
}

fn ics_date_time(date: &str, time: &str) -> String {
    format!("{}T{}00", ics_date(date), time.replace(':', ""))
}

/// Every date as one VCALENDAR: all-day dates with an exclusive end day, timed dates in floating
/// local time (the player's own wall clock), weekly dates with an RRULE and an EXDATE per week left
/// out.
pub(crate) fn build_ics(events: &[CalendarEvent], stamp: DateTime<Utc>) -> String {
    let mut out = String::new();
    push_folded(&mut out, "BEGIN:VCALENDAR");
    push_folded(&mut out, "VERSION:2.0");
    push_folded(&mut out, "PRODID:-//ChessRiddle Studio//Coach calendar//EN");
    push_folded(&mut out, "CALSCALE:GREGORIAN");
    let dtstamp = stamp.format("%Y%m%dT%H%M%SZ").to_string();
    for event in events {
        push_folded(&mut out, "BEGIN:VEVENT");
        push_folded(&mut out, &format!("UID:{}@chessriddle-studio", event.id));
        push_folded(&mut out, &format!("DTSTAMP:{dtstamp}"));
        match (event.start_time.as_deref(), effective_end_time(event)) {
            (Some(start), Some(end)) => {
                push_folded(
                    &mut out,
                    &format!("DTSTART:{}", ics_date_time(&event.start_date, start)),
                );
                push_folded(
                    &mut out,
                    &format!("DTEND:{}", ics_date_time(&event.start_date, &end)),
                );
            }
            _ => {
                let end_exclusive = parse_calendar_date(&event.end_date)
                    .map(|d| format_date(plus_days(d, 1)))
                    .unwrap_or_else(|| event.end_date.clone());
                push_folded(
                    &mut out,
                    &format!("DTSTART;VALUE=DATE:{}", ics_date(&event.start_date)),
                );
                push_folded(
                    &mut out,
                    &format!("DTEND;VALUE=DATE:{}", ics_date(&end_exclusive)),
                );
            }
        }
        if event.repeat_weekly {
            let rule = match (event.repeat_until.as_deref(), event.start_time.is_some()) {
                (Some(until), true) => {
                    format!("RRULE:FREQ=WEEKLY;UNTIL={}T235959", ics_date(until))
                }
                (Some(until), false) => format!("RRULE:FREQ=WEEKLY;UNTIL={}", ics_date(until)),
                (None, _) => "RRULE:FREQ=WEEKLY".to_owned(),
            };
            push_folded(&mut out, &rule);
            for day in &event.skipped_days {
                // The value has the type of DTSTART, or the calendar ignores it.
                let line = match event.start_time.as_deref() {
                    Some(start) => format!("EXDATE:{}", ics_date_time(day, start)),
                    None => format!("EXDATE;VALUE=DATE:{}", ics_date(day)),
                };
                push_folded(&mut out, &line);
            }
        }
        push_folded(&mut out, &format!("SUMMARY:{}", ics_escape(&event.title)));
        if !event.location.is_empty() {
            push_folded(
                &mut out,
                &format!("LOCATION:{}", ics_escape(&event.location)),
            );
        }
        if !event.note.trim().is_empty() {
            push_folded(
                &mut out,
                &format!("DESCRIPTION:{}", ics_escape(event.note.trim())),
            );
        }
        push_folded(
            &mut out,
            &format!("CATEGORIES:{}", ics_escape(event.kind.label())),
        );
        push_folded(&mut out, "END:VEVENT");
    }
    push_folded(&mut out, "END:VCALENDAR");
    out
}

// ---------------------------------------------------------------------------
// Markdown export and the Coach's lines
// ---------------------------------------------------------------------------

/// One line per occurrence, in the order given, each by [`format_event_line`] (a weekly date by the
/// day it falls on); an occurrence whose date is not in `events` is left out. The first line of a
/// weekly date names the weeks it leaves out, at most [`MAX_SKIPPED_DAYS_NAMED`]. Shared by the
/// briefing's calendar part and the `training_log` tool.
pub(crate) fn format_occurrence_lines<'a>(
    events: &[CalendarEvent],
    occurrences: impl IntoIterator<Item = &'a CalendarOccurrence>,
) -> Vec<String> {
    let by_id: HashMap<&str, &CalendarEvent> = events
        .iter()
        .map(|event| (event.id.as_str(), event))
        .collect();
    let mut named: BTreeSet<&str> = BTreeSet::new();
    occurrences
        .into_iter()
        .filter_map(|occurrence| {
            let event = by_id.get(occurrence.event_id.as_str())?;
            let day = event
                .repeat_weekly
                .then_some(occurrence.start_date.as_str());
            let mut line = format_event_line(event, day);
            if named.insert(&event.id) {
                line.push_str(&skipped_days_text(event, MAX_SKIPPED_DAYS_NAMED));
            }
            Some(line)
        })
        .collect()
}

/// Most weeks left out that the Coach's lines name: the latest.
const MAX_SKIPPED_DAYS_NAMED: usize = 10;

/// The latest `limit` weeks a date leaves out, as the end of its line; empty when it leaves out none.
fn skipped_days_text(event: &CalendarEvent, limit: usize) -> String {
    let skipped = &event.skipped_days;
    if skipped.is_empty() {
        return String::new();
    }
    let latest = &skipped[skipped.len().saturating_sub(limit)..];
    format!(" · left out on {}", latest.join(", "))
}

/// One date as a line: day(s), time, kind, title, place, repeat. Shared by the export, the
/// briefing and the `training_log` tool. `day` names one appearance of a weekly date.
pub(crate) fn format_event_line(event: &CalendarEvent, day: Option<&str>) -> String {
    let mut line = match day {
        Some(day) => day.to_owned(),
        None if event.end_date != event.start_date => {
            format!("{} to {}", event.start_date, event.end_date)
        }
        None => event.start_date.clone(),
    };
    if let (Some(start), Some(end)) = (event.start_time.as_deref(), event.end_time.as_deref()) {
        line.push_str(&format!(" {start}–{end}"));
    } else if let Some(start) = event.start_time.as_deref() {
        line.push_str(&format!(" {start}"));
    }
    line.push_str(&format!(" · {}: {}", event.kind.label(), event.title));
    if !event.location.is_empty() {
        line.push_str(&format!(" · {}", event.location));
    }
    if event.repeat_weekly {
        match event.repeat_until.as_deref() {
            Some(until) => line.push_str(&format!(" · every week until {until}")),
            None => line.push_str(" · every week"),
        }
    }
    line
}

/// One task as a line: tick, day, title, minutes, area, material, trainer, the games it asks for and
/// the minutes logged toward it (#21), comment cut to `comment_chars`.
pub(crate) fn format_task_line(task: &TrainingTask, comment_chars: usize) -> String {
    let mut line = format!(
        "[{}] {} {}",
        if task.done { "x" } else { " " },
        task.date,
        task.title
    );
    if let Some(minutes) = task.minutes {
        line.push_str(&format!(" · {minutes} min"));
    }
    if let Some(area) = task.area_name.as_deref().filter(|s| !s.is_empty()) {
        line.push_str(&format!(" · {area}"));
    }
    if let Some(material) = task.material_title.as_deref().filter(|s| !s.is_empty()) {
        line.push_str(&format!(" · {material}"));
    }
    if let Some(activity) = task.activity {
        line.push_str(&format!(" · activity: {}", activity.label()));
    }
    if let Some(games) = task.games {
        line.push_str(&format!(
            " · games: {} of {games} played",
            task.logged_games
        ));
    }
    if let Some(logged) = task.logged_minutes {
        match task.minutes {
            Some(planned) if task.games.is_none() => {
                line.push_str(&format!(" · {logged} of {planned} min logged"));
            }
            _ => line.push_str(&format!(" · {logged} min logged")),
        }
    }
    if let Some(minutes) = task.done_minutes.filter(|_| task.logged_minutes.is_none()) {
        line.push_str(&format!(" · took {minutes} min"));
    }
    let comment = task.comment.trim();
    if !comment.is_empty() {
        let one_line = comment.replace("\r\n", " ").replace(['\r', '\n'], " ");
        line.push_str(&format!(": {}", truncate_chars(&one_line, comment_chars)));
    }
    line
}

/// Appends the "Calendar" and "Tasks" sections of the notebook's markdown export.
pub(super) fn append_markdown_calendar(
    out: &mut String,
    events: &[CalendarEvent],
    tasks: &[TrainingTask],
) {
    if !events.is_empty() {
        out.push_str("## Calendar\n\n");
        for event in events {
            out.push_str("- ");
            out.push_str(&escape_markdown_inline(&format!(
                "{}{}",
                format_event_line(event, None),
                skipped_days_text(event, usize::MAX)
            )));
            if !event.note.trim().is_empty() {
                out.push_str(": ");
                out.push_str(&super::indent_list_item_text(event.note.trim()));
            }
            out.push('\n');
        }
        out.push('\n');
    }
    if !tasks.is_empty() {
        out.push_str("## Tasks\n\n");
        let mut current_month: Option<&str> = None;
        for task in tasks {
            let month = task.date.get(0..7).unwrap_or(&task.date);
            if current_month != Some(month) {
                if current_month.is_some() {
                    out.push('\n');
                }
                out.push_str("### ");
                out.push_str(&escape_markdown_inline(month));
                out.push_str("\n\n");
                current_month = Some(month);
            }
            out.push_str("- ");
            out.push_str(&escape_markdown_inline(&format_task_line(task, usize::MAX)));
            out.push('\n');
        }
        out.push('\n');
    }
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_list_calendar(
    query: CalendarRangeQuery,
    state: tauri::State<'_, StudioState>,
) -> Result<CalendarRange, NotebookError> {
    state.notebook.list_calendar(query).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_create_tasks(
    input: CreateTrainingTasksInput,
    state: tauri::State<'_, StudioState>,
) -> Result<Vec<TrainingTask>, NotebookError> {
    state.notebook.create_tasks(input).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_update_task(
    input: UpdateTrainingTaskInput,
    base: EditBase,
    state: tauri::State<'_, StudioState>,
) -> Result<TrainingTask, NotebookError> {
    state.notebook.update_task(input, base).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_set_task_done(
    id: String,
    done: bool,
    minutes: Option<u32>,
    state: tauri::State<'_, StudioState>,
) -> Result<TrainingTask, NotebookError> {
    state.notebook.set_task_done(id, done, minutes).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_set_task_comment(
    id: String,
    comment: String,
    base: EditBase,
    state: tauri::State<'_, StudioState>,
) -> Result<TrainingTask, NotebookError> {
    state.notebook.set_task_comment(id, comment, base).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_delete_task(
    id: String,
    scope: TaskDeleteScope,
    state: tauri::State<'_, StudioState>,
) -> Result<(), NotebookError> {
    state.notebook.delete_task(id, scope).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_add_proposed_tasks(
    tasks: Vec<AddProposedTaskInput>,
    state: tauri::State<'_, StudioState>,
) -> Result<Vec<TrainingTask>, NotebookError> {
    state.notebook.add_proposed_tasks(tasks).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_create_event(
    input: CalendarEventInput,
    state: tauri::State<'_, StudioState>,
) -> Result<CalendarEvent, NotebookError> {
    state.notebook.create_event(input).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_update_event(
    id: String,
    input: CalendarEventInput,
    base: EditBase,
    state: tauri::State<'_, StudioState>,
) -> Result<CalendarEvent, NotebookError> {
    state.notebook.update_event(id, input, base).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_skip_event_day(
    id: String,
    day: String,
    state: tauri::State<'_, StudioState>,
) -> Result<(), NotebookError> {
    state.notebook.skip_event_day(id, day).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_delete_event(
    id: String,
    state: tauri::State<'_, StudioState>,
) -> Result<(), NotebookError> {
    state.notebook.delete_event(id).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_export_calendar(
    app: tauri::AppHandle,
    state: tauri::State<'_, StudioState>,
) -> Result<(), NotebookError> {
    let ics = state.notebook.export_calendar_ics().await?;
    crate::workspace_commands::save_native_export(
        &app,
        &state.operations,
        "notebook_export_calendar",
        "chess-dates.ics",
        "ics",
        ics.as_bytes(),
    )
    .await
    .map_err(|error| map_native_export_error("calendar", error))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::coach::notebook::{
        tests::test_store, CreateTrainingMaterialInput, CreateTrainingSessionNoteInput,
        SaveTrainingAreaInput, SaveTrainingPlanInput, TrainingMinutesSummaryQuery,
        NOTEBOOK_FILE_NAME,
    };

    fn task(date: &str, title: &str, minutes: Option<u32>) -> CreateTrainingTasksInput {
        CreateTrainingTasksInput {
            games: None,
            date: date.into(),
            title: title.into(),
            minutes,
            area_id: None,
            material_id: None,
            repeat: None,
            activity: None,
        }
    }

    fn event(kind: CalendarEventKind, start: &str, end: &str) -> CalendarEventInput {
        CalendarEventInput {
            kind,
            title: "Open".into(),
            start_date: start.into(),
            end_date: end.into(),
            start_time: None,
            end_time: None,
            location: String::new(),
            note: String::new(),
            repeat_weekly: false,
            repeat_until: None,
            skipped_days: Vec::new(),
        }
    }

    fn stored_event(id: &str, input: &CalendarEventInput) -> CalendarEvent {
        let v = validate_event(input).unwrap();
        CalendarEvent {
            id: id.into(),
            kind: v.kind,
            title: v.title,
            start_date: v.start_date,
            end_date: v.end_date,
            start_time: v.start_time,
            end_time: v.end_time,
            location: v.location,
            note: v.note,
            repeat_weekly: v.repeat_weekly,
            repeat_until: v.repeat_until,
            skipped_days: v
                .skipped_days
                .split_whitespace()
                .map(str::to_owned)
                .collect(),
            coach_written: false,
            created_at: 0.0,
            updated_at: 0.0,
        }
    }

    fn day(raw: &str) -> NaiveDate {
        parse_calendar_date(raw).unwrap()
    }

    /// Total and without-area minutes, then the session and ticked-task counts.
    async fn minutes(store: &Arc<NotebookStore>, start: &str, end: &str) -> (u32, u32, u32, u32) {
        let s = store
            .training_minutes_summary(TrainingMinutesSummaryQuery {
                start_date: start.into(),
                end_date: end.into(),
            })
            .await
            .unwrap();
        (
            s.total_minutes,
            s.without_area_minutes,
            s.session_count,
            s.done_task_count,
        )
    }

    async fn plan_with_area(store: &Arc<NotebookStore>, names: &[&str]) -> Vec<String> {
        let plan = store
            .save_training_plan(
                SaveTrainingPlanInput {
                    goal: String::new(),
                    note: String::new(),
                    first_weekday: 1,
                    areas: names
                        .iter()
                        .map(|name| SaveTrainingAreaInput {
                            id: None,
                            name: (*name).into(),
                            weekly_target_minutes: None,
                            activities: Vec::new(),
                        })
                        .collect(),
                    weekly_questions: vec![],
                    monthly_questions: vec![],
                },
                EditBase::Replace,
            )
            .await
            .unwrap();
        plan.areas.into_iter().map(|a| a.id).collect()
    }

    #[tokio::test]
    async fn a_ticked_task_with_minutes_counts_as_logged_training() {
        let (store, _dir) = test_store().await;
        let a = store
            .create_tasks(task("2026-12-07", "Tactics", Some(30)))
            .await
            .unwrap()
            .remove(0);
        let b = store
            .create_tasks(task("2026-12-08", "Read", None))
            .await
            .unwrap()
            .remove(0);
        assert_eq!(
            minutes(&store, "2026-12-07", "2026-12-13").await,
            (0, 0, 0, 0)
        );

        let ticked = store.set_task_done(a.id.clone(), true, None).await.unwrap();
        assert!(ticked.done);
        // A ticked task without minutes counts nothing.
        store.set_task_done(b.id.clone(), true, None).await.unwrap();
        assert_eq!(
            minutes(&store, "2026-12-07", "2026-12-13").await,
            (30, 30, 0, 1)
        );

        // A logged session beside the ticked task counts as a session, the task stays a task.
        let note = store
            .create_session_note(CreateTrainingSessionNoteInput {
                date: "2026-12-09".into(),
                minutes: 20,
                area_id: None,
                material_id: None,
                text: "Endgame drill".into(),
                task_id: None,
            })
            .await
            .unwrap();
        assert_eq!(
            minutes(&store, "2026-12-07", "2026-12-13").await,
            (50, 50, 1, 1)
        );
        store.delete_session_note(note.id).await.unwrap();

        // A session attached to the ticked task replaces it: one session, no task, its minutes.
        let attached = store
            .create_session_note(CreateTrainingSessionNoteInput {
                date: "2026-12-07".into(),
                minutes: 25,
                area_id: None,
                material_id: None,
                text: "Tactics set".into(),
                task_id: Some(a.id.clone()),
            })
            .await
            .unwrap();
        assert_eq!(
            minutes(&store, "2026-12-07", "2026-12-13").await,
            (25, 25, 1, 0)
        );
        store.delete_session_note(attached.id).await.unwrap();

        // A ticked task outside the range is not counted.
        let later = store
            .create_tasks(task("2026-12-14", "Later", Some(15)))
            .await
            .unwrap()
            .remove(0);
        store
            .set_task_done(later.id.clone(), true, None)
            .await
            .unwrap();
        assert_eq!(
            minutes(&store, "2026-12-07", "2026-12-13").await,
            (30, 30, 0, 1)
        );
        store.set_task_done(later.id, false, None).await.unwrap();

        store
            .set_task_done(a.id.clone(), false, None)
            .await
            .unwrap();
        assert_eq!(
            minutes(&store, "2026-12-07", "2026-12-13").await,
            (0, 0, 0, 0)
        );

        // The Coach's "nearest logged day" sees ticked tasks too.
        store.set_task_done(a.id, true, None).await.unwrap();
        assert_eq!(
            store
                .session_dates_around("2026-12-14", "2026-12-20")
                .await
                .unwrap(),
            (Some("2026-12-07".to_owned()), None)
        );
    }

    #[tokio::test]
    async fn deleting_an_area_or_a_material_clears_it_on_tasks() {
        let (store, _dir) = test_store().await;
        let areas = plan_with_area(&store, &["Tactics", "Endgames"]).await;
        let material = store
            .create_material(CreateTrainingMaterialInput {
                title: "Woodpecker".into(),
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
        let mut input = task("2026-12-07", "Cycle", Some(45));
        input.area_id = Some(areas[0].clone());
        input.material_id = Some(material.id.clone());
        let created = store.create_tasks(input).await.unwrap().remove(0);
        assert_eq!(created.area_name.as_deref(), Some("Tactics"));
        assert_eq!(created.material_title.as_deref(), Some("Woodpecker"));
        store
            .set_task_done(created.id.clone(), true, None)
            .await
            .unwrap();
        assert_eq!(
            minutes(&store, "2026-12-07", "2026-12-07").await,
            (45, 0, 0, 1)
        );

        // Keep only "Endgames": the task's area is cleared, its minutes have no area now.
        store
            .save_training_plan(
                SaveTrainingPlanInput {
                    goal: String::new(),
                    note: String::new(),
                    first_weekday: 1,
                    areas: vec![SaveTrainingAreaInput {
                        id: Some(areas[1].clone()),
                        name: "Endgames".into(),
                        weekly_target_minutes: None,
                        activities: Vec::new(),
                    }],
                    weekly_questions: vec![],
                    monthly_questions: vec![],
                },
                EditBase::Replace,
            )
            .await
            .unwrap();
        store.delete_material(material.id).await.unwrap();
        let range = store
            .list_calendar(CalendarRangeQuery {
                start_date: "2026-12-07".into(),
                end_date: "2026-12-07".into(),
            })
            .await
            .unwrap();
        assert_eq!(range.tasks[0].area_id, None);
        assert_eq!(range.tasks[0].material_id, None);
        assert_eq!(
            minutes(&store, "2026-12-07", "2026-12-07").await,
            (45, 45, 0, 1)
        );
    }

    #[tokio::test]
    async fn a_repeat_writes_one_task_per_weekday_and_deletes_from_a_day_on() {
        let (store, _dir) = test_store().await;
        let mut input = task("2026-12-07", "Puzzles", Some(15)); // a Monday
        input.repeat = Some(TaskRepeat {
            weekdays: vec![1, 3, 5],
            until: "2026-12-20".into(),
        });
        let created = store.create_tasks(input).await.unwrap();
        let dates: Vec<&str> = created.iter().map(|t| t.date.as_str()).collect();
        assert_eq!(
            dates,
            [
                "2026-12-07",
                "2026-12-09",
                "2026-12-11",
                "2026-12-14",
                "2026-12-16",
                "2026-12-18"
            ]
        );
        let series = created[0].series_id.clone().expect("a repeat has a series");
        assert!(created
            .iter()
            .all(|t| t.series_id.as_deref() == Some(&series)));

        // Each day has its own tick and comment.
        store
            .set_task_comment(created[1].id.clone(), "Hard set".into(), EditBase::Replace)
            .await
            .unwrap();
        store
            .delete_task(created[0].id.clone(), TaskDeleteScope::One)
            .await
            .unwrap();
        store
            .delete_task(created[3].id.clone(), TaskDeleteScope::ThisAndLater)
            .await
            .unwrap();
        let range = store
            .list_calendar(CalendarRangeQuery {
                start_date: "2026-12-01".into(),
                end_date: "2026-12-31".into(),
            })
            .await
            .unwrap();
        let left: Vec<(&str, &str)> = range
            .tasks
            .iter()
            .map(|t| (t.date.as_str(), t.comment.as_str()))
            .collect();
        assert_eq!(left, [("2026-12-09", "Hard set"), ("2026-12-11", "")]);
    }

    #[tokio::test]
    async fn task_bounds_and_caps() {
        let (store, dir) = test_store().await;
        let bad_repeat = |weekdays: Vec<u8>, until: &str| {
            let mut input = task("2026-12-07", "x", None);
            input.repeat = Some(TaskRepeat {
                weekdays,
                until: until.into(),
            });
            input
        };
        for input in [
            task("2026-12-07", "  ", None),
            task("2026-12-07", "x", Some(0)),
            task("2026-12-07", "x", Some(1_441)),
            task("2026-02-30", "x", None),
            bad_repeat(vec![], "2026-12-20"),
            bad_repeat(vec![8], "2026-12-20"),
            bad_repeat(vec![1], "2026-12-06"),
            // A Sunday-only repeat over Monday..Saturday falls on no day.
            bad_repeat(vec![7], "2026-12-12"),
            // 85 days: one more than a create may write.
            bad_repeat(vec![1, 2, 3, 4, 5, 6, 7], "2027-03-01"),
        ] {
            assert_eq!(
                store.create_tasks(input.clone()).await,
                Err(NotebookError::InvalidInput),
                "{input:?}"
            );
        }
        // Twelve weeks every day is the most one create writes.
        let created = store
            .create_tasks(bad_repeat(vec![1, 2, 3, 4, 5, 6, 7], "2027-02-28"))
            .await
            .unwrap();
        assert_eq!(created.len(), MAX_TASKS_PER_CREATE);

        // At most 30 tasks per day: 1 exists on 2026-12-07, 29 more fit.
        for n in 0..(MAX_TASKS_PER_DAY - 1) {
            store
                .create_tasks(task("2026-12-07", &format!("t{n}"), None))
                .await
                .unwrap();
        }
        assert_eq!(
            store
                .create_tasks(task("2026-12-07", "one more", None))
                .await,
            Err(NotebookError::Full)
        );
        // Moving a task onto a full day is refused too.
        let other = store
            .create_tasks(task("2026-12-08", "move me", None))
            .await
            .unwrap()
            .remove(0);
        assert_eq!(
            store
                .update_task(
                    UpdateTrainingTaskInput {
                        games: None,
                        id: other.id.clone(),
                        date: "2026-12-07".into(),
                        title: "move me".into(),
                        minutes: None,
                        area_id: None,
                        material_id: None,
                        activity: None,
                    },
                    EditBase::Replace
                )
                .await,
            Err(NotebookError::Full)
        );
        assert_eq!(
            store
                .set_task_comment(
                    other.id.clone(),
                    "x".repeat(MAX_TASK_COMMENT_BYTES + 1),
                    EditBase::Replace
                )
                .await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store.set_task_done("missing".into(), true, None).await,
            Err(NotebookError::NotFound)
        );

        // The notebook holds at most 20,000 tasks.
        {
            let conn = Connection::open(dir.path().join("coach").join(NOTEBOOK_FILE_NAME)).unwrap();
            let have: i64 = conn
                .query_row("SELECT COUNT(*) FROM TrainingTasks", [], |r| r.get(0))
                .unwrap();
            conn.execute(
                "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?1) \
                 INSERT INTO TrainingTasks (Id, Date, Title, SortOrder, CreatedAt, UpdatedAt) \
                 SELECT 'bulk-' || i, '2025-01-01', 'Bulk', i, 0, 0 FROM n",
                [MAX_TRAINING_TASKS as i64 - have],
            )
            .unwrap();
        }
        assert_eq!(
            store
                .create_tasks(task("2026-12-20", "past the cap", None))
                .await,
            Err(NotebookError::Full)
        );
    }

    #[tokio::test]
    async fn updating_a_task_keeps_its_tick_and_comment() {
        let (store, _dir) = test_store().await;
        let t = store
            .create_tasks(task("2026-12-07", "Tactics", Some(30)))
            .await
            .unwrap()
            .remove(0);
        store.set_task_done(t.id.clone(), true, None).await.unwrap();
        store
            .set_task_comment(
                t.id.clone(),
                "Line 2\nwith a break".into(),
                EditBase::Replace,
            )
            .await
            .unwrap();
        let moved = store
            .update_task(
                UpdateTrainingTaskInput {
                    games: None,
                    id: t.id.clone(),
                    date: "2026-12-09".into(),
                    title: "Tactics (set B)".into(),
                    minutes: Some(40),
                    area_id: None,
                    material_id: None,
                    activity: None,
                },
                EditBase::Replace,
            )
            .await
            .unwrap();
        assert_eq!(moved.date, "2026-12-09");
        assert_eq!(moved.title, "Tactics (set B)");
        assert!(moved.done);
        assert_eq!(moved.comment, "Line 2\nwith a break");
        let cleared = store
            .set_task_comment(t.id, String::new(), EditBase::Replace)
            .await
            .unwrap();
        assert_eq!(cleared.comment, "");
    }

    /// f-20261211-05: the task and date dialogs refuse a save based on an older load (the Coach's
    /// changes store through the same `update_task_tx` / `update_event_tx`).
    #[tokio::test]
    async fn task_and_date_saves_based_on_an_older_load_are_refused() {
        let (store, _dir) = test_store().await;
        let t = store
            .create_tasks(task("2026-12-07", "Tactics", Some(30)))
            .await
            .unwrap()
            .remove(0);
        let task_input = |title: &str| UpdateTrainingTaskInput {
            games: None,
            id: t.id.clone(),
            date: "2026-12-07".into(),
            title: title.into(),
            minutes: Some(30),
            area_id: None,
            material_id: None,
            activity: None,
        };
        let loaded = EditBase::Loaded {
            updated_at: t.updated_at,
        };
        store
            .update_task(task_input("Tactics (Coach)"), loaded)
            .await
            .unwrap();
        assert_eq!(
            store.update_task(task_input("Mine"), loaded).await,
            Err(NotebookError::Conflict)
        );

        let club = store
            .create_event(event(CalendarEventKind::Club, "2026-12-10", "2026-12-10"))
            .await
            .unwrap();
        let loaded = EditBase::Loaded {
            updated_at: club.updated_at,
        };
        let mut changed = event(CalendarEventKind::Club, "2026-12-10", "2026-12-10");
        changed.note = "Coach note.".into();
        store
            .update_event(club.id.clone(), changed, loaded)
            .await
            .unwrap();
        let mut mine = event(CalendarEventKind::Club, "2026-12-10", "2026-12-10");
        mine.note = "Mine.".into();
        assert_eq!(
            store.update_event(club.id.clone(), mine, loaded).await,
            Err(NotebookError::Conflict)
        );
        let range = store
            .list_calendar(CalendarRangeQuery {
                start_date: "2026-12-07".into(),
                end_date: "2026-12-10".into(),
            })
            .await
            .unwrap();
        assert_eq!(range.events[0].note, "Coach note.");
        assert_eq!(range.tasks[0].title, "Tactics (Coach)");
    }

    #[test]
    fn event_validation() {
        let ok = |input: CalendarEventInput| validate_event(&input).is_ok();
        let mut timed = event(CalendarEventKind::Club, "2026-12-10", "2026-12-10");
        timed.start_time = Some("19:00".into());
        assert!(ok(timed.clone()));
        timed.end_time = Some("22:30".into());
        assert!(ok(timed.clone()));
        timed.end_time = Some("18:00".into());
        assert!(!ok(timed.clone()), "an end before the start");
        timed.start_time = None;
        assert!(!ok(timed), "an end time without a start time");

        let mut multi = event(CalendarEventKind::Tournament, "2026-12-10", "2026-12-12");
        assert!(ok(multi.clone()));
        multi.start_time = Some("09:00".into());
        assert!(!ok(multi.clone()), "times only on a one-day date");
        multi.start_time = None;
        multi.repeat_weekly = true;
        assert!(!ok(multi), "only a one-day date repeats");

        let long = event(CalendarEventKind::Tournament, "2026-12-01", "2027-01-01");
        assert!(!ok(long), "at most 31 days");
        let backwards = event(CalendarEventKind::Other, "2026-12-10", "2026-12-09");
        assert!(!ok(backwards));

        let mut weekly = event(CalendarEventKind::Club, "2026-12-10", "2026-12-10");
        weekly.repeat_until = Some("2027-03-01".into());
        assert!(!ok(weekly.clone()), "until without repeat");
        weekly.repeat_weekly = true;
        assert!(ok(weekly.clone()));
        weekly.repeat_until = Some("2026-12-09".into());
        assert!(!ok(weekly));

        for bad in ["7:00", "24:00", "12:60", "ab:cd", "+1:00", "12:5x"] {
            let mut input = event(CalendarEventKind::Club, "2026-12-10", "2026-12-10");
            input.start_time = Some(bad.into());
            assert!(!ok(input), "{bad}");
        }
        let mut place = event(CalendarEventKind::Club, "2026-12-10", "2026-12-10");
        place.location = "x".repeat(MAX_EVENT_LOCATION_CHARS + 1);
        assert!(!ok(place));
        let mut note = event(CalendarEventKind::Club, "2026-12-10", "2026-12-10");
        note.note = "x".repeat(MAX_EVENT_NOTE_BYTES + 1);
        assert!(!ok(note));
    }

    /// The rules are written out for the model; their numbers are the checks' own.
    #[test]
    fn the_rules_of_a_date_name_the_bounds_that_are_checked() {
        for (rule, bound) in [
            (RULE_TITLE, format!("1 to {MAX_EVENT_TITLE_CHARS} ")),
            (RULE_SPAN, format!("at most {MAX_EVENT_SPAN_DAYS} days")),
            (
                RULE_LOCATION,
                format!("at most {MAX_EVENT_LOCATION_CHARS} "),
            ),
            (
                RULE_NOTE,
                format!("at most {} KiB", MAX_EVENT_NOTE_BYTES / 1024),
            ),
        ] {
            assert!(rule.contains(&bound), "{rule} / {bound}");
        }
    }

    #[test]
    fn a_weekly_date_appears_on_each_week_of_the_range_until_its_end() {
        let mut club = event(CalendarEventKind::Club, "2026-11-05", "2026-11-05"); // Thursday
        club.repeat_weekly = true;
        club.repeat_until = Some("2026-12-17".into());
        let mut tournament = event(CalendarEventKind::Tournament, "2026-11-28", "2026-12-02");
        tournament.title = "Open".into();
        let events = vec![
            stored_event("club", &club),
            stored_event("open", &tournament),
            stored_event(
                "later",
                &event(CalendarEventKind::Other, "2027-01-05", "2027-01-05"),
            ),
        ];
        let (found, truncated) =
            expand_occurrences(&events, day("2026-12-01"), day("2026-12-31"), 100);
        assert!(!truncated);
        let got: Vec<(&str, &str, &str)> = found
            .iter()
            .map(|o| {
                (
                    o.event_id.as_str(),
                    o.start_date.as_str(),
                    o.end_date.as_str(),
                )
            })
            .collect();
        assert_eq!(
            got,
            [
                ("open", "2026-11-28", "2026-12-02"),
                ("club", "2026-12-03", "2026-12-03"),
                ("club", "2026-12-10", "2026-12-10"),
                ("club", "2026-12-17", "2026-12-17"),
            ]
        );
        // The first day of the range is itself a week of the date.
        let (found, _) = expand_occurrences(&events, day("2026-12-10"), day("2026-12-10"), 100);
        assert_eq!(found.len(), 1);
        let (found, truncated) =
            expand_occurrences(&events, day("2026-12-01"), day("2026-12-31"), 2);
        assert!(truncated);
        assert_eq!(found.len(), 2);
    }

    /// Thursdays from 2026-12-03 to 2026-12-31, five weeks.
    fn december_club(skipped: &[&str]) -> CalendarEventInput {
        let mut club = event(CalendarEventKind::Club, "2026-12-03", "2026-12-03");
        club.start_time = Some("19:30".into());
        club.repeat_weekly = true;
        club.repeat_until = Some("2026-12-31".into());
        club.skipped_days = skipped.iter().map(|day| (*day).to_owned()).collect();
        club
    }

    #[test]
    fn a_weekly_date_keeps_only_the_left_out_days_it_falls_on() {
        let kept = |input: &CalendarEventInput| validate_event(input).map(|v| v.skipped_days);
        // Out of order, twice, a Friday, before the first and after the last week.
        let mut club = december_club(&[
            "2026-12-24",
            "2026-12-10",
            "2026-12-24",
            "2026-12-25",
            "2026-11-26",
            "2027-01-07",
        ]);
        assert_eq!(kept(&club).unwrap(), "2026-12-10 2026-12-24");
        club.repeat_until = Some("2026-12-17".into());
        assert_eq!(kept(&club).unwrap(), "2026-12-10");
        club.repeat_weekly = false;
        club.repeat_until = None;
        assert_eq!(kept(&club).unwrap(), "");
        assert_eq!(kept(&december_club(&["24.12.2026"])), Err(RULE_SKIPPED_DAY));

        let mut two_weeks = december_club(&["2026-12-03"]);
        two_weeks.repeat_until = Some("2026-12-16".into());
        assert_eq!(kept(&two_weeks).unwrap(), "2026-12-03");
        two_weeks.skipped_days.push("2026-12-10".into());
        assert_eq!(kept(&two_weeks), Err(RULE_NO_WEEK_LEFT));

        let mut endless = december_club(&[]);
        endless.repeat_until = None;
        endless.skipped_days = (0..MAX_SKIPPED_DAYS as u64)
            .map(|week| format_date(plus_days(day("2026-12-03"), week * 7)))
            .collect();
        assert!(kept(&endless).is_ok());
        endless.skipped_days.push(format_date(plus_days(
            day("2026-12-03"),
            7 * MAX_SKIPPED_DAYS as u64,
        )));
        assert_eq!(kept(&endless), Err(RULE_SKIPPED_COUNT));
        // Past the bound too, the last week that is left is named as such.
        endless.repeat_until = endless.skipped_days.last().cloned();
        assert_eq!(kept(&endless), Err(RULE_NO_WEEK_LEFT));
    }

    /// f-20261224-51
    #[tokio::test]
    async fn a_left_out_week_is_gone_from_the_calendar_and_every_export() {
        let (store, _dir) = test_store().await;
        let december = || CalendarRangeQuery {
            start_date: "2026-12-01".into(),
            end_date: "2026-12-31".into(),
        };
        let days = |range: &CalendarRange| -> Vec<String> {
            range
                .occurrences
                .iter()
                .map(|o| o.start_date.clone())
                .collect()
        };
        let club = store.create_event(december_club(&[])).await.unwrap();
        assert!(!store
            .export_calendar_ics()
            .await
            .unwrap()
            .contains("EXDATE"));
        for wrong in ["2026-12-25", "2027-01-07", "24 December"] {
            assert_eq!(
                store.skip_event_day(club.id.clone(), wrong.into()).await,
                Err(NotebookError::InvalidInput),
                "{wrong}"
            );
        }
        for _ in 0..2 {
            store
                .skip_event_day(club.id.clone(), "2026-12-24".into())
                .await
                .unwrap();
        }
        let range = store.list_calendar(december()).await.unwrap();
        assert_eq!(
            days(&range),
            ["2026-12-03", "2026-12-10", "2026-12-17", "2026-12-31"]
        );
        assert_eq!(range.events[0].skipped_days, ["2026-12-24"]);
        let ics = store.export_calendar_ics().await.unwrap();
        assert!(ics.contains(
            "RRULE:FREQ=WEEKLY;UNTIL=20261231T235959\r\nEXDATE:20261224T193000\r\nSUMMARY"
        ));
        let markdown = store.export_markdown().await.unwrap();
        assert!(markdown.contains("every week until 2026-12-31 · left out on 2026-12-24\n"));

        // An edit without the day puts the week back.
        store
            .update_event(club.id.clone(), december_club(&[]), EditBase::Replace)
            .await
            .unwrap();
        let range = store.list_calendar(december()).await.unwrap();
        assert_eq!(days(&range).len(), 5);
    }

    #[tokio::test]
    async fn leaving_out_the_last_week_deletes_the_date() {
        let (store, _dir) = test_store().await;
        let input = december_club(&["2026-12-03", "2026-12-10", "2026-12-17", "2026-12-24"]);
        let club = store.create_event(input).await.unwrap();
        store
            .skip_event_day(club.id.clone(), "2026-12-31".into())
            .await
            .unwrap();
        assert_eq!(
            store.delete_event(club.id).await,
            Err(NotebookError::NotFound)
        );
    }

    #[tokio::test]
    async fn a_v22_notebook_keeps_its_weekly_dates_whole() {
        let dir = tempfile::tempdir().unwrap();
        let coach_dir = dir.path().join("coach");
        std::fs::create_dir_all(&coach_dir).unwrap();
        let schema = super::super::schema::notebook_schema_sql(22);
        Connection::open(coach_dir.join(NOTEBOOK_FILE_NAME))
            .unwrap()
            .execute_batch(&format!(
                "{schema} INSERT INTO CalendarEvents (Id, Kind, Title, StartDate, EndDate, \
                 RepeatWeekly, CreatedAt, UpdatedAt) \
                 VALUES ('club', 'club', 'Club', '2026-12-03', '2026-12-03', 1, 1, 1);"
            ))
            .unwrap();
        let store = crate::coach::notebook::tests::make_store(&dir, true, 100);
        let weeks = || async {
            let query = CalendarRangeQuery {
                start_date: "2026-12-03".into(),
                end_date: "2026-12-17".into(),
            };
            store.list_calendar(query).await.unwrap().occurrences.len()
        };
        assert_eq!(weeks().await, 3);
        let backup = coach_dir
            .join(super::super::BACKUPS_DIR_NAME)
            .join(super::super::schema::migration_backup_name(23));
        let version = |path: std::path::PathBuf| -> i32 {
            Connection::open(path)
                .unwrap()
                .query_row("PRAGMA user_version", [], |row| row.get(0))
                .unwrap()
        };
        assert_eq!(version(backup), 22);
        assert_eq!(
            version(coach_dir.join(NOTEBOOK_FILE_NAME)),
            super::super::schema::SCHEMA_VERSION
        );
        store
            .skip_event_day("club".into(), "2026-12-10".into())
            .await
            .unwrap();
        assert_eq!(weeks().await, 2);
    }

    #[tokio::test]
    async fn the_calendar_lists_dates_and_tasks_of_a_range_of_at_most_92_days() {
        let (store, _dir) = test_store().await;
        let mut club = event(CalendarEventKind::Club, "2026-12-03", "2026-12-03");
        club.repeat_weekly = true;
        club.start_time = Some("19:30".into());
        let club = store.create_event(club).await.unwrap();
        store
            .create_event(event(
                CalendarEventKind::Tournament,
                "2027-05-01",
                "2027-05-03",
            ))
            .await
            .unwrap();
        store
            .create_tasks(task("2026-12-05", "Prepare", Some(20)))
            .await
            .unwrap();
        let range = store
            .list_calendar(CalendarRangeQuery {
                start_date: "2026-12-01".into(),
                end_date: "2026-12-14".into(),
            })
            .await
            .unwrap();
        assert_eq!(range.events.len(), 1);
        assert_eq!(range.events[0].id, club.id);
        assert_eq!(range.occurrences.len(), 2);
        assert_eq!(range.tasks.len(), 1);
        assert!(!range.truncated);

        assert!(store
            .list_calendar(CalendarRangeQuery {
                start_date: "2026-12-01".into(),
                end_date: "2027-03-03".into(), // 92 days apart
            })
            .await
            .is_ok());
        assert_eq!(
            store
                .list_calendar(CalendarRangeQuery {
                    start_date: "2026-12-01".into(),
                    end_date: "2027-03-04".into(),
                })
                .await,
            Err(NotebookError::InvalidInput)
        );

        let mut changed = event(CalendarEventKind::Club, "2026-12-04", "2026-12-04");
        changed.title = "Club (Friday)".into();
        let updated = store
            .update_event(club.id.clone(), changed, EditBase::Replace)
            .await
            .unwrap();
        assert_eq!(updated.title, "Club (Friday)");
        assert!(!updated.repeat_weekly);
        store.delete_event(club.id.clone()).await.unwrap();
        assert_eq!(
            store.delete_event(club.id).await,
            Err(NotebookError::NotFound)
        );
    }

    /// The days' columns stand above the week's rows, so both count every minute in the same area:
    /// a session keeps its own area also under a task, and a ticked task counts without a session.
    #[tokio::test]
    async fn the_calendar_counts_each_day_by_area_like_the_weeks_summary() {
        let (store, dir) = test_store().await;
        store
            .create_tasks(task("2026-12-05", "Linked", Some(20)))
            .await
            .unwrap();
        {
            let conn = Connection::open(dir.path().join("coach").join(NOTEBOOK_FILE_NAME)).unwrap();
            conn.execute_batch(
                "INSERT INTO TrainingAreas (Id, Name, NameLower, SortOrder) VALUES \
                     ('fix', 'Own fix', 'own fix', 90), ('study', 'Own study', 'own study', 91); \
                 INSERT INTO TrainingTasks (Id, Date, Title, Minutes, AreaId, Done, SortOrder, CreatedAt, UpdatedAt) \
                     VALUES ('ticked', '2026-12-05', 'Ticked', 30, 'study', 1, 5, 0, 0), \
                            ('open', '2026-12-05', 'Open', 50, 'study', 0, 6, 0, 0); \
                 INSERT INTO TrainingSessionNotes (Id, Date, Minutes, AreaId, Text, CreatedAt, UpdatedAt, TaskId) VALUES \
                     ('a', '2026-12-05', 25, 'fix', '', 0, 0, (SELECT Id FROM TrainingTasks WHERE Title = 'Linked')), \
                     ('b', '2026-12-05', 10, 'study', '', 0, 0, NULL), \
                     ('c', '2026-12-05', 7, NULL, '', 0, 0, NULL), \
                     ('d', '2026-12-06', 4, 'study', '', 0, 0, NULL), \
                     ('e', '2026-12-08', 99, 'study', '', 0, 0, NULL);",
            )
            .unwrap();
        }
        let range = store
            .list_calendar(CalendarRangeQuery {
                start_date: "2026-12-05".into(),
                end_date: "2026-12-07".into(),
            })
            .await
            .unwrap();
        let rows: Vec<_> = range
            .trained
            .iter()
            .map(|row| {
                (
                    row.date.as_str(),
                    row.area_id.as_deref(),
                    row.minutes,
                    row.additional_minutes,
                )
            })
            .collect();
        assert_eq!(
            rows,
            [
                ("2026-12-05", None, 7, 7),
                ("2026-12-05", Some("fix"), 25, 0),
                ("2026-12-05", Some("study"), 40, 10),
                ("2026-12-06", Some("study"), 4, 4),
            ]
        );
        let summary = store
            .training_minutes_summary(super::super::training::TrainingMinutesSummaryQuery {
                start_date: "2026-12-05".into(),
                end_date: "2026-12-07".into(),
            })
            .await
            .unwrap();
        for area in &summary.by_area {
            let minutes: u32 = range
                .trained
                .iter()
                .filter(|row| row.area_id.as_ref() == Some(&area.area_id))
                .map(|row| row.minutes)
                .sum();
            assert_eq!(minutes, area.minutes, "{}", area.area_id);
        }
        assert_eq!(
            (summary.by_area.len(), summary.without_area_minutes),
            (2, 7)
        );
    }

    #[tokio::test]
    async fn the_notebook_holds_at_most_2000_dates() {
        let (store, dir) = test_store().await;
        store
            .create_event(event(CalendarEventKind::Other, "2026-12-01", "2026-12-01"))
            .await
            .unwrap();
        {
            let conn = Connection::open(dir.path().join("coach").join(NOTEBOOK_FILE_NAME)).unwrap();
            conn.execute(
                "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?1) \
                 INSERT INTO CalendarEvents (Id, Kind, Title, StartDate, EndDate, CreatedAt, UpdatedAt) \
                 SELECT 'bulk-' || i, 'other', 'Bulk', '2025-01-01', '2025-01-01', 0, 0 FROM n",
                [MAX_CALENDAR_EVENTS as i64 - 1],
            )
            .unwrap();
        }
        assert_eq!(
            store
                .create_event(event(CalendarEventKind::Other, "2026-12-02", "2026-12-02"))
                .await,
            Err(NotebookError::Full)
        );
    }

    #[test]
    fn a_timed_date_without_an_end_lasts_an_hour_cut_at_midnight() {
        let mut input = event(CalendarEventKind::Club, "2026-12-10", "2026-12-10");
        assert_eq!(effective_end_time(&stored_event("a", &input)), None);
        input.start_time = Some("19:00".into());
        assert_eq!(
            effective_end_time(&stored_event("a", &input)).as_deref(),
            Some("20:00")
        );
        input.start_time = Some("23:30".into());
        assert_eq!(
            effective_end_time(&stored_event("a", &input)).as_deref(),
            Some("23:59")
        );
        input.end_time = Some("23:45".into());
        assert_eq!(
            effective_end_time(&stored_event("a", &input)).as_deref(),
            Some("23:45")
        );
    }

    #[test]
    fn the_ics_file_follows_rfc_5545() {
        let stamp = DateTime::<Utc>::from_timestamp(1_765_000_000, 0).unwrap();
        let mut open = event(CalendarEventKind::Tournament, "2026-12-27", "2026-12-31");
        open.title = "Open, Hamburg; Round 1\\2".into();
        open.location = "Hotel am See".into();
        open.note = "Line one\nLine two".into();
        let mut club = event(CalendarEventKind::Club, "2026-12-03", "2026-12-03");
        club.start_time = Some("19:30".into());
        club.repeat_weekly = true;
        club.repeat_until = Some("2027-03-25".into());
        club.title = "Vereinsabend Schachfreunde Ölbergstraße Süd mit sehr langem Namen für den Zeilenumbruch".into();
        let mut weekly_all_day = event(CalendarEventKind::Other, "2026-12-06", "2026-12-06");
        weekly_all_day.repeat_weekly = true;
        weekly_all_day.skipped_days = vec!["2026-12-20".into(), "2026-12-27".into()];
        let ics = build_ics(
            &[
                stored_event("open-1", &open),
                stored_event("club-1", &club),
                stored_event("sunday-1", &weekly_all_day),
            ],
            stamp,
        );
        assert!(ics.starts_with("BEGIN:VCALENDAR\r\nVERSION:2.0\r\n"));
        assert!(ics.ends_with("END:VCALENDAR\r\n"));
        assert!(
            !ics.replace("\r\n", "").contains('\n'),
            "only CRLF line ends"
        );
        for line in ics.split("\r\n") {
            assert!(line.len() <= 75, "folded at 75 octets: {line:?}");
        }
        let unfolded = ics.replace("\r\n ", "");
        assert!(unfolded.contains("UID:open-1@chessriddle-studio\r\n"));
        assert!(unfolded.contains("DTSTAMP:20251206T054640Z\r\n"));
        assert!(unfolded.contains("DTSTART;VALUE=DATE:20261227\r\nDTEND;VALUE=DATE:20270101\r\n"));
        assert!(unfolded.contains("SUMMARY:Open\\, Hamburg\\; Round 1\\\\2\r\n"));
        assert!(unfolded.contains("LOCATION:Hotel am See\r\n"));
        assert!(unfolded.contains("DESCRIPTION:Line one\\nLine two\r\n"));
        assert!(unfolded.contains("CATEGORIES:Tournament\r\n"));
        assert!(unfolded.contains("DTSTART:20261203T193000\r\nDTEND:20261203T203000\r\n"));
        assert!(unfolded.contains("RRULE:FREQ=WEEKLY;UNTIL=20270325T235959\r\n"));
        assert!(unfolded.contains(&format!("SUMMARY:{}\r\n", club.title)));
        assert!(unfolded.contains(
            "DTSTART;VALUE=DATE:20261206\r\nDTEND;VALUE=DATE:20261207\r\nRRULE:FREQ=WEEKLY\r\n\
             EXDATE;VALUE=DATE:20261220\r\nEXDATE;VALUE=DATE:20261227\r\n"
        ));
    }

    #[tokio::test]
    async fn the_markdown_export_lists_dates_and_tasks() {
        let (store, _dir) = test_store().await;
        let mut club = event(CalendarEventKind::Club, "2026-12-03", "2026-12-03");
        club.title = "Club night".into();
        club.repeat_weekly = true;
        club.start_time = Some("19:30".into());
        store.create_event(club).await.unwrap();
        let t = store
            .create_tasks(task("2026-12-05", "Endgame drill", Some(25)))
            .await
            .unwrap()
            .remove(0);
        store.set_task_done(t.id.clone(), true, None).await.unwrap();
        store
            .set_task_comment(t.id, "Lucena twice".into(), EditBase::Replace)
            .await
            .unwrap();
        let md = store.export_markdown().await.unwrap();
        assert!(md.contains(
            "## Calendar\n\n- 2026-12-03 19:30 · Club evening: Club night · every week\n"
        ));
        assert!(md.contains("## Tasks\n\n### 2026-12\n\n- \\[x\\] 2026-12-05 Endgame drill · 25 min: Lucena twice\n"));
    }

    #[test]
    fn task_and_date_lines_for_the_coach() {
        let mut open = event(CalendarEventKind::Tournament, "2026-12-27", "2026-12-31");
        open.location = "Hamburg".into();
        assert_eq!(
            format_event_line(&stored_event("o", &open), None),
            "2026-12-27 to 2026-12-31 · Tournament: Open · Hamburg"
        );
        let mut club = event(CalendarEventKind::Club, "2026-12-03", "2026-12-03");
        club.start_time = Some("19:30".into());
        club.end_time = Some("23:00".into());
        club.repeat_weekly = true;
        assert_eq!(
            format_event_line(&stored_event("c", &club), Some("2026-12-10")),
            "2026-12-10 19:30–23:00 · Club evening: Open · every week"
        );
        // The weeks left out stand once, on the first line of the date, and only the latest ones.
        club.skipped_days = (2..14)
            .map(|week| format_date(plus_days(day("2026-12-03"), week * 7)))
            .collect();
        let events = [stored_event("c", &club)];
        let (found, _) = expand_occurrences(&events, day("2026-12-01"), day("2026-12-31"), 10);
        assert_eq!(
            format_occurrence_lines(&events, &found),
            [
                "2026-12-03 19:30–23:00 · Club evening: Open · every week · left out on \
                 2026-12-31, 2027-01-07, 2027-01-14, 2027-01-21, 2027-01-28, 2027-02-04, \
                 2027-02-11, 2027-02-18, 2027-02-25, 2027-03-04",
                "2026-12-10 19:30–23:00 · Club evening: Open · every week",
            ]
        );
        let t = TrainingTask {
            games: None,
            logged_games: 0,
            id: "t".into(),
            date: "2026-12-05".into(),
            title: "Tactics".into(),
            minutes: Some(30),
            area_id: None,
            area_name: Some("Tactics area".into()),
            material_id: None,
            material_title: None,
            done: false,
            comment: "abcdef\nghi".into(),
            series_id: None,
            created_at: 0.0,
            updated_at: 0.0,
            coach_written: false,
            activity: None,
            logged_minutes: None,
            done_minutes: None,
        };
        assert_eq!(
            format_task_line(&t, 4),
            "[ ] 2026-12-05 Tactics · 30 min · Tactics area: abcd…"
        );
        // A number of games decides, so the minutes are not shown as a share of the plan.
        let played = TrainingTask {
            activity: Some(TrainingActivity::OnlineGames),
            games: Some(2),
            logged_games: 1,
            logged_minutes: Some(4),
            comment: String::new(),
            ..t
        };
        assert_eq!(
            format_task_line(&played, 4),
            "[ ] 2026-12-05 Tactics · 30 min · Tactics area · activity: online game · \
             games: 1 of 2 played · 4 min logged"
        );
    }

    #[tokio::test]
    async fn every_sum_of_logged_training_reads_ticked_tasks() {
        let (store, _dir) = test_store().await;
        let material = store
            .create_material(CreateTrainingMaterialInput {
                title: "Endgame manual".into(),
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
        let with_material = |date: &str, minutes: Option<u32>| {
            let mut input = task(date, "Read", minutes);
            input.material_id = Some(material.id.clone());
            input
        };
        let ticked = store
            .create_tasks(with_material("2026-12-08", Some(35)))
            .await
            .unwrap()
            .remove(0);
        store.set_task_done(ticked.id, true, None).await.unwrap();
        // Neither an unticked task nor a ticked one without minutes counts.
        store
            .create_tasks(with_material("2026-12-09", Some(50)))
            .await
            .unwrap();
        let no_minutes = store
            .create_tasks(with_material("2026-12-10", None))
            .await
            .unwrap()
            .remove(0);
        store
            .set_task_done(no_minutes.id, true, None)
            .await
            .unwrap();

        let totals = store.material_totals().await.unwrap();
        assert_eq!(totals.by_material.len(), 1);
        assert_eq!(totals.by_material[0].minutes, 35);
        assert_eq!(totals.by_material[0].sessions, 1);
        assert_eq!(totals.by_material[0].last_date, "2026-12-08");

        let facts = store
            .training_review_offer_facts(crate::coach::notebook::TrainingReviewOfferFactsQuery {
                week_start_date: "2026-12-07".into(),
                week_end_date: "2026-12-13".into(),
                month_start_date: "2026-11-01".into(),
                month_end_date: "2026-11-30".into(),
            })
            .await
            .unwrap();
        assert!(facts.has_week_session_note);
        assert!(!facts.has_month_session_note);
        let december = store
            .training_review_offer_facts(crate::coach::notebook::TrainingReviewOfferFactsQuery {
                week_start_date: "2026-11-30".into(),
                week_end_date: "2026-12-06".into(),
                month_start_date: "2026-12-01".into(),
                month_end_date: "2026-12-31".into(),
            })
            .await
            .unwrap();
        assert!(!december.has_week_session_note);
        assert!(december.has_month_session_note);

        // The nearest logged day after an empty range is a ticked task too.
        assert_eq!(
            store
                .session_dates_around("2026-12-01", "2026-12-05")
                .await
                .unwrap(),
            (None, Some("2026-12-08".to_owned()))
        );
    }

    #[tokio::test]
    async fn a_task_naming_an_unknown_area_or_material_is_refused() {
        let (store, _dir) = test_store().await;
        let mut unknown_area = task("2026-12-07", "x", None);
        unknown_area.area_id = Some("no-such-area".into());
        let mut unknown_material = task("2026-12-07", "x", None);
        unknown_material.material_id = Some("no-such-material".into());
        for input in [unknown_area, unknown_material] {
            assert_eq!(
                store.create_tasks(input).await,
                Err(NotebookError::InvalidInput)
            );
        }
        let created = store
            .create_tasks(task("2026-12-07", "x", None))
            .await
            .unwrap()
            .remove(0);
        for (area_id, material_id) in [
            (Some("no-such-area".to_owned()), None),
            (None, Some("no-such-material".to_owned())),
        ] {
            assert_eq!(
                store
                    .update_task(
                        UpdateTrainingTaskInput {
                            games: None,
                            id: created.id.clone(),
                            date: "2026-12-07".into(),
                            title: "x".into(),
                            minutes: None,
                            area_id,
                            material_id,
                            activity: None,
                        },
                        EditBase::Replace
                    )
                    .await,
                Err(NotebookError::InvalidInput)
            );
        }
    }

    #[tokio::test]
    async fn an_edit_on_a_full_day_keeps_the_task_in_its_place() {
        let (store, _dir) = test_store().await;
        let mut ids = Vec::new();
        for n in 0..MAX_TASKS_PER_DAY {
            ids.push(
                store
                    .create_tasks(task("2026-12-07", &format!("t{n}"), None))
                    .await
                    .unwrap()
                    .remove(0)
                    .id,
            );
        }
        let edited = store
            .update_task(
                UpdateTrainingTaskInput {
                    games: None,
                    id: ids[3].clone(),
                    date: "2026-12-07".into(),
                    title: "renamed".into(),
                    minutes: Some(10),
                    area_id: None,
                    material_id: None,
                    activity: None,
                },
                EditBase::Replace,
            )
            .await
            .unwrap();
        assert_eq!(edited.title, "renamed");
        let range = store
            .list_calendar(CalendarRangeQuery {
                start_date: "2026-12-07".into(),
                end_date: "2026-12-07".into(),
            })
            .await
            .unwrap();
        assert_eq!(range.tasks[3].id, ids[3]);
        assert_eq!(range.tasks[3].title, "renamed");
    }

    #[tokio::test]
    async fn the_store_exports_every_date_as_ics() {
        let (store, _dir) = test_store().await;
        let mut open = event(CalendarEventKind::Tournament, "2026-12-27", "2026-12-31");
        open.title = "Christmas Open".into();
        let open = store.create_event(open).await.unwrap();
        let mut club = event(CalendarEventKind::Club, "2026-12-03", "2026-12-03");
        club.title = "Club night".into();
        club.repeat_weekly = true;
        store.create_event(club).await.unwrap();
        let ics = store.export_calendar_ics().await.unwrap();
        assert_eq!(ics.matches("BEGIN:VEVENT").count(), 2);
        assert!(ics.contains(&format!("UID:{}@chessriddle-studio", open.id)));
        assert!(ics.contains("SUMMARY:Christmas Open"));
        assert!(ics.contains("SUMMARY:Club night"));
        // Dates come in start order: the club evening first.
        assert!(ics.find("Club night").unwrap() < ics.find("Christmas Open").unwrap());
    }
}
