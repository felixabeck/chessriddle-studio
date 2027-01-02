//! The Coach writes the player's training side directly (Coach write access, area 3): the plan,
//! calendar tasks and dates, logged sessions, weekly and monthly reviews, material details, and
//! notes on puzzles.
//!
//! Every Coach write is one change in `CoachChanges`, undone like the other kinds:
//! - an item the Coach adds is `written`, carries `Writer = 'coach'` and its change id as mark
//!   (`CoachChangeId`); its undo deletes it;
//! - a change is `changed` with the whole item before it in `PreviousRow` (for the plan: the plan
//!   row, its areas and its questions, and for an area the change removes the ids of the tasks,
//!   sessions and materials linked to it); its undo puts that snapshot back;
//! - a delete is `deleted` with the item in `PreviousRow`; its undo inserts it again.
//!
//! A player write to an item clears the mark and makes the item the player's for good
//! ([`mark_player_write`]): from then on the Coach's change of it is no longer undone, and a
//! Coach change or delete of it needs the player's agreement in the conversation
//! (`player_agreed`). Ticking a task and adding to a comment or a material's note need none.
//!
//! The Coach's writes go through the same transaction-level helpers as the player's commands
//! (`calendar::update_task_tx`, `insert_session_note_tx`, `write_training_plan_tx`, ...), so the
//! bounds and checks are the same.

use std::{
    collections::{BTreeSet, HashSet},
    sync::Arc,
};

use chrono::{Datelike, Days, NaiveDate};
use rusqlite::{params, types::Value as SqlValue, Connection, OptionalExtension};
use serde_json::{Map, Value};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use super::{
    auto_log,
    calendar::{
        detach_notes_off_date, ensure_task_capacity, ensure_task_refs, fetch_event, fetch_task,
        format_date, insert_event_tx, insert_task, set_task_comment_tx, set_task_done_tx,
        update_event_tx, update_task_tx, validate_event, validate_task_fields, CalendarEvent,
        CalendarEventInput, NewTask, TrainingTask, MAX_TASK_COMMENT_BYTES,
    },
    ensure_as_left, fetch_all_mistake_categories, fetch_material_by_id, fetch_session_note_by_id,
    fetch_training_plan, insert_session_note_tx, kept_moves, link_stored_areas,
    maybe_run_daily_backup, names_an_activity_twice, parse_calendar_date, puzzle_notes,
    record_coach_change, update_material_tx, update_session_note_tx, validate_id,
    validate_material_fields, validate_optional_short, validate_review_answers,
    validate_review_ratings, validate_session_note_fields, validate_training_plan_input,
    write_training_plan_tx, CoachChangeAction, CoachChangeKind, KeptRepertoireMove, MaterialFields,
    NewCoachChange, NotebookEntryWriter, NotebookError, NotebookStore, PuzzleNote,
    SaveTrainingAreaInput, SaveTrainingPlanInput, StoreOpError, StoredCoachChangeRow,
    TrainingActivity, TrainingMaterial, TrainingMaterialStatus, TrainingPlan, TrainingReviewAnswer,
    TrainingReviewPeriodKind, TrainingReviewQuestion, TrainingReviewRatingLine,
    TrainingSessionNote, UndoStop, AREA_LINK_TABLES, MATERIAL_LINK_TABLES,
    MAX_MATERIAL_GROUP_CHARS, MAX_MATERIAL_NOTE_BYTES, MAX_PLAN_NOTE_BYTES, MAX_SESSION_TEXT_BYTES,
};
use crate::coach::{
    practice_sessions::{valid_note, AttemptRow, PracticeAttemptNote, PracticeAttemptResult},
    puzzle_records::puzzle_label,
};

/// Most training changes (plan, tasks, dates, sessions, reviews, material edits, puzzle notes,
/// repertoire moves kept on purpose) the Coach makes in one turn: a week of tasks with comments, dates and a review fit.
pub(crate) const MAX_COACH_TRAINING_CHANGES_PER_TURN: usize = 60;

/// Most materials the Coach sorts (source, series, status) in one turn, apart from the cap above: a
/// large collection fits one answer, and an answer at every cap still fits the change log.
pub(crate) const MAX_COACH_SORTED_MATERIALS_PER_TURN: usize = 200;

/// Snapshot note of a change made by [`NotebookStore::coach_sort_materials`]; such changes count
/// against [`MAX_COACH_SORTED_MATERIALS_PER_TURN`] only.
const SORTED_KEY: &str = "_sorted";

/// The `EntryKind`s of training changes, as an SQL list (material edits are counted beside them
/// by their action).
pub(super) const TRAINING_KINDS_SQL: &str =
    "('plan', 'task', 'event', 'sessionNote', 'review', 'puzzleNote', 'keptMove')";

/// Most characters of a change record's title taken from an item's text.
const MAX_CHANGE_TITLE_CHARS: usize = 80;

/// The `entry_id` of the plan's change records.
pub(crate) const PLAN_ENTRY_ID: &str = "plan";

/// A training table a Coach write marks and a player write clears.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum OwnedTable {
    Plan,
    Tasks,
    Events,
    SessionNotes,
    Reviews,
    Materials,
    PuzzleNotes,
    KeptMoves,
}

impl OwnedTable {
    fn table(self) -> &'static str {
        match self {
            Self::Plan => "TrainingPlan",
            Self::Tasks => "TrainingTasks",
            Self::Events => "CalendarEvents",
            Self::SessionNotes => "TrainingSessionNotes",
            Self::Reviews => "TrainingReviews",
            Self::Materials => "TrainingMaterials",
            Self::PuzzleNotes => "PuzzleNotes",
            Self::KeptMoves => "KeptRepertoireMoves",
        }
    }

    fn kind(self) -> CoachChangeKind {
        match self {
            Self::Plan => CoachChangeKind::Plan,
            Self::Tasks => CoachChangeKind::Task,
            Self::Events => CoachChangeKind::Event,
            Self::SessionNotes => CoachChangeKind::SessionNote,
            Self::Reviews => CoachChangeKind::Review,
            Self::Materials => CoachChangeKind::Material,
            Self::PuzzleNotes => CoachChangeKind::PuzzleNote,
            Self::KeptMoves => CoachChangeKind::KeptMove,
        }
    }

    /// The table of a training change kind; `None` for the other kinds.
    pub(super) fn of_kind(kind: CoachChangeKind) -> Option<Self> {
        match kind {
            CoachChangeKind::Plan => Some(Self::Plan),
            CoachChangeKind::Task => Some(Self::Tasks),
            CoachChangeKind::Event => Some(Self::Events),
            CoachChangeKind::SessionNote => Some(Self::SessionNotes),
            CoachChangeKind::Review => Some(Self::Reviews),
            CoachChangeKind::Material => Some(Self::Materials),
            CoachChangeKind::PuzzleNote => Some(Self::PuzzleNotes),
            CoachChangeKind::KeptMove => Some(Self::KeptMoves),
            _ => None,
        }
    }

    /// The row's key: the plan is the single row `Id = 1`.
    fn where_id(self) -> &'static str {
        match self {
            Self::Plan => "Id = 1",
            _ => "Id = ?1",
        }
    }
}

/// A player write to `id` in `table`: the item is the player's from now on and the Coach's
/// change of it is no longer undone. Every player write path calls this (area 3).
pub(crate) fn mark_player_write(
    conn: &Connection,
    table: OwnedTable,
    id: &str,
) -> rusqlite::Result<()> {
    let sql = format!(
        "UPDATE {} SET CoachChangeId = NULL, Writer = 'user' WHERE {}",
        table.table(),
        table.where_id()
    );
    match table {
        OwnedTable::Plan => conn.execute(&sql, [])?,
        _ => conn.execute(&sql, [id])?,
    };
    Ok(())
}

// ---------------------------------------------------------------------------
// Snapshots
// ---------------------------------------------------------------------------

/// Snapshot keys starting with this mark notes of the change itself, not columns.
pub(super) const NOTE_KEY_PREFIX: char = '_';

fn sql_to_json(value: SqlValue) -> Value {
    match value {
        SqlValue::Null | SqlValue::Blob(_) => Value::Null,
        SqlValue::Integer(i) => Value::from(i),
        SqlValue::Real(f) => Value::from(f),
        SqlValue::Text(t) => Value::from(t),
    }
}

fn json_to_sql(value: &Value) -> Option<SqlValue> {
    Some(match value {
        Value::Null => SqlValue::Null,
        Value::Bool(b) => SqlValue::Integer(i64::from(*b)),
        Value::Number(n) => match n.as_i64() {
            Some(i) => SqlValue::Integer(i),
            None => SqlValue::Real(n.as_f64()?),
        },
        Value::String(s) => SqlValue::Text(s.clone()),
        Value::Array(_) | Value::Object(_) => return None,
    })
}

/// Every column of the rows `sql` selects, as JSON objects.
pub(super) fn snapshot_rows<P: rusqlite::Params>(
    conn: &Connection,
    sql: &str,
    params: P,
) -> rusqlite::Result<Vec<Map<String, Value>>> {
    let mut stmt = conn.prepare(sql)?;
    let names: Vec<String> = stmt
        .column_names()
        .iter()
        .map(|n| (*n).to_owned())
        .collect();
    let rows = stmt.query_map(params, |row| {
        let mut map = Map::with_capacity(names.len());
        for (index, name) in names.iter().enumerate() {
            map.insert(name.clone(), sql_to_json(row.get::<_, SqlValue>(index)?));
        }
        Ok(map)
    })?;
    rows.collect()
}

/// The item's row as JSON, `None` when it is missing.
fn snapshot_item(
    conn: &Connection,
    table: OwnedTable,
    id: &str,
) -> rusqlite::Result<Option<Map<String, Value>>> {
    let sql = format!("SELECT * FROM {} WHERE {}", table.table(), table.where_id());
    let mut rows = match table {
        OwnedTable::Plan => snapshot_rows(conn, &sql, [])?,
        _ => snapshot_rows(conn, &sql, [id])?,
    };
    Ok(rows.pop())
}

/// The rows that link to an area or a material, which lose the link when it is deleted.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Links {
    OfArea,
    OfMaterial,
}

impl Links {
    fn column(self) -> &'static str {
        match self {
            Self::OfArea => "AreaId",
            Self::OfMaterial => "MaterialId",
        }
    }

    fn tables(self) -> &'static [&'static str] {
        match self {
            Self::OfArea => &AREA_LINK_TABLES,
            Self::OfMaterial => &MATERIAL_LINK_TABLES,
        }
    }

    /// Whether the snapshot of an area or a material holds links: only a deleted one has them.
    fn are_in(self, row: &Map<String, Value>) -> bool {
        self.tables()
            .iter()
            .any(|table| row.contains_key(&link_key(table)))
    }
}

/// The snapshot key the ids of a table's rows that named the deleted item are kept under.
fn link_key(table: &str) -> String {
    format!("{NOTE_KEY_PREFIX}{table}")
}

/// Adds the ids of the rows that link to `id` to its snapshot `row`, before it is deleted.
pub(super) fn snapshot_links(
    conn: &Connection,
    row: &mut Map<String, Value>,
    links: Links,
    id: &str,
) -> rusqlite::Result<()> {
    let column = links.column();
    for table in links.tables() {
        let linked: Vec<String> = conn
            .prepare(&format!("SELECT Id FROM {table} WHERE {column} = ?1"))?
            .query_map([id], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        row.insert(link_key(table), Value::from(linked));
    }
    Ok(())
}

/// Gives the rows that linked to an item that came back their link again, where they still exist
/// and name no other item since.
fn relink(
    conn: &Connection,
    row: &Map<String, Value>,
    links: Links,
    change_id: &str,
) -> Result<(), StoreOpError<NotebookError>> {
    let unreadable = || corrupt(change_id, "no readable links in the snapshot");
    let id = row
        .get("Id")
        .and_then(Value::as_str)
        .ok_or_else(unreadable)?;
    let column = links.column();
    for table in links.tables() {
        let linked = row
            .get(&link_key(table))
            .and_then(Value::as_array)
            .ok_or_else(unreadable)?;
        for linked in linked {
            let linked = linked.as_str().ok_or_else(unreadable)?;
            conn.execute(
                &format!("UPDATE {table} SET {column} = ?1 WHERE Id = ?2 AND {column} IS NULL"),
                [id, linked],
            )?;
        }
    }
    Ok(())
}

/// The plan as JSON: its row, its areas and its questions. An area that is not in `kept_areas`
/// carries its links, which the write about to happen clears.
fn snapshot_plan(conn: &Connection, kept_areas: &HashSet<&str>) -> rusqlite::Result<Option<Value>> {
    let Some(plan) = snapshot_item(conn, OwnedTable::Plan, PLAN_ENTRY_ID)? else {
        return Ok(None);
    };
    let mut areas = snapshot_rows(conn, "SELECT * FROM TrainingAreas", [])?;
    for area in &mut areas {
        let removed = area
            .get("Id")
            .and_then(Value::as_str)
            .filter(|id| !kept_areas.contains(id))
            .map(str::to_owned);
        if let Some(id) = removed {
            snapshot_links(conn, area, Links::OfArea, &id)?;
        }
    }
    let questions = snapshot_rows(conn, "SELECT * FROM TrainingReviewQuestions", [])?;
    Ok(Some(serde_json::json!({
        "plan": plan,
        "areas": areas,
        "questions": questions,
    })))
}

/// The columns of `table`.
fn table_columns(conn: &Connection, table: &str) -> rusqlite::Result<HashSet<String>> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let rows = stmt.query_map([], |row| row.get::<_, String>(1))?;
    rows.collect()
}

pub(super) fn corrupt(change_id: &str, reason: &str) -> StoreOpError<NotebookError> {
    log::warn!("notebook: coach change {change_id}: {reason} (category=coach_change_corrupt)");
    StoreOpError::Domain(NotebookError::Storage)
}

/// Puts a snapshot row back: inserted when gone, updated in place when present. Never a delete
/// and reinsert, which the enforced foreign keys would answer by clearing every link to the row
/// (a task's material, say). Every key must be one of the table's columns (keys of change notes
/// are skipped); anything else is a corrupt record. `key` is the table's key column.
pub(super) fn restore_row(
    conn: &Connection,
    table: &str,
    key: &str,
    row: &Map<String, Value>,
    change_id: &str,
) -> Result<(), StoreOpError<NotebookError>> {
    let columns = table_columns(conn, table)?;
    let mut names = Vec::with_capacity(row.len());
    let mut values = Vec::with_capacity(row.len());
    for (name, value) in row {
        if name.starts_with(NOTE_KEY_PREFIX) {
            continue;
        }
        if !columns.contains(name) {
            return Err(corrupt(change_id, "snapshot names an unknown column"));
        }
        let Some(value) = json_to_sql(value) else {
            return Err(corrupt(change_id, "snapshot holds a nested value"));
        };
        names.push(format!("\"{name}\""));
        values.push(value);
    }
    if names.is_empty() {
        return Err(corrupt(change_id, "empty snapshot"));
    }
    if !row.contains_key(key) {
        return Err(corrupt(change_id, "snapshot has no key"));
    }
    let placeholders = (1..=names.len())
        .map(|i| format!("?{i}"))
        .collect::<Vec<_>>()
        .join(", ");
    let updates = names
        .iter()
        .filter(|name| name.trim_matches('"') != key)
        .map(|name| format!("{name} = excluded.{name}"))
        .collect::<Vec<_>>();
    let on_conflict = if updates.is_empty() {
        "DO NOTHING".to_owned()
    } else {
        format!("DO UPDATE SET {}", updates.join(", "))
    };
    conn.execute(
        &format!(
            "INSERT INTO {table} ({}) VALUES ({placeholders}) ON CONFLICT({key}) {on_conflict}",
            names.join(", ")
        ),
        rusqlite::params_from_iter(values.iter()),
    )?;
    Ok(())
}

/// Drops a snapshot's links to an area or a material deleted since the change. The tables
/// reference both, and the bundled SQLite enforces foreign keys, so a stale link would refuse the
/// whole undo.
fn drop_missing_refs(conn: &Connection, row: &mut Map<String, Value>) -> rusqlite::Result<()> {
    // A session's task must still exist on the session's day (#21).
    if let Some(Value::String(task_id)) = row.get("TaskId") {
        let on_day = match row.get("Date").and_then(Value::as_str) {
            Some(date) => auto_log::task_is_on(conn, task_id, date)?,
            None => false,
        };
        if !on_day {
            row.insert("TaskId".to_owned(), Value::Null);
        }
    }
    for (column, target) in [
        ("AreaId", "TrainingAreas"),
        ("MaterialId", "TrainingMaterials"),
    ] {
        let Some(Value::String(id)) = row.get(column) else {
            continue;
        };
        let exists: bool = conn.query_row(
            &format!("SELECT EXISTS(SELECT 1 FROM {target} WHERE Id = ?1)"),
            [id],
            |r| r.get(0),
        )?;
        if !exists {
            row.insert(column.to_owned(), Value::Null);
        }
    }
    Ok(())
}

/// Puts a plan snapshot back: the plan row, exactly its areas (with their ids) and questions.
/// Areas the snapshot keeps are updated in place, so links to them stay; only areas added since
/// are deleted, and the enforced foreign keys clear the links to those. Areas the change removed
/// get their links back; a record from before links were kept restores the area without them.
fn restore_plan(
    conn: &Connection,
    snapshot: &Value,
    change_id: &str,
) -> Result<(), StoreOpError<NotebookError>> {
    let (Some(plan), Some(areas), Some(questions)) = (
        snapshot.get("plan").and_then(Value::as_object),
        snapshot.get("areas").and_then(Value::as_array),
        snapshot.get("questions").and_then(Value::as_array),
    ) else {
        return Err(corrupt(change_id, "plan snapshot is incomplete"));
    };
    let mut kept_ids = HashSet::new();
    let mut area_rows = Vec::with_capacity(areas.len());
    for area in areas {
        let Some(area) = area.as_object() else {
            return Err(corrupt(change_id, "plan snapshot area is not a row"));
        };
        let Some(id) = area.get("Id").and_then(Value::as_str) else {
            return Err(corrupt(change_id, "plan snapshot area has no id"));
        };
        kept_ids.insert(id.to_owned());
        area_rows.push(area);
    }
    let current_ids: Vec<String> = {
        let mut stmt = conn.prepare("SELECT Id FROM TrainingAreas")?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    for id in &current_ids {
        if kept_ids.contains(id) {
            // Kept areas take their names back below; a temporary name first, as in the
            // player's save, so two areas that swapped names never trip the unique name.
            conn.execute(
                "UPDATE TrainingAreas SET NameLower = ?1 WHERE Id = ?2",
                rusqlite::params![format!("\0tmp_{id}"), id],
            )?;
        } else {
            conn.execute("DELETE FROM TrainingAreas WHERE Id = ?1", [id])?;
        }
    }
    conn.execute("DELETE FROM TrainingReviewQuestions", [])?;
    for area in area_rows {
        restore_row(conn, "TrainingAreas", "Id", area, change_id)?;
        if Links::OfArea.are_in(area) {
            relink(conn, area, Links::OfArea, change_id)?;
        }
    }
    for question in questions {
        let Some(question) = question.as_object() else {
            return Err(corrupt(change_id, "plan snapshot question is not a row"));
        };
        restore_row(conn, "TrainingReviewQuestions", "Id", question, change_id)?;
    }
    restore_row(conn, "TrainingPlan", "Id", plan, change_id)?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Outcomes
// ---------------------------------------------------------------------------

/// The rule a value breaks, in words the Coach's tool result carries. The player's dialogs check
/// each field themselves.
pub(crate) type BrokenRule = &'static str;

/// Why the store refused a Coach training write, in a form the tool turns into words.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum CoachTrainingRefusal {
    /// The item is the player's: changing or deleting it needs `player_agreed`.
    PlayersItem,
    /// The turn has made the most training changes one answer may.
    TurnLimit,
    /// No such item.
    NotFound,
    /// The notebook, the day or the table is full.
    Full,
    /// The values are outside the bounds of the item, or name a missing area or material.
    Invalid,
    /// The date or the review breaks this rule.
    Breaks(BrokenRule),
    /// The item already is as the write asks: nothing is written or recorded.
    Unchanged,
    /// The plan asks these questions for the period, and the answer names none of them; empty when
    /// the plan asks none and the answer names one by a number.
    UnknownQuestion(Vec<String>),
    /// The plan already exists: `create` replaces it only with `player_agreed`, or use `patch`.
    PlanExists,
    /// There is no plan to patch.
    NoPlan,
    /// The patch renames an area and removes it too.
    AreaRenamedAndRemoved,
    /// The session's task is missing or on another day: a session counts toward a task of its own
    /// day only (#21).
    TaskNotOnDay,
}

/// A Coach training write the store did: the item read back and the change's id.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct CoachTrainingDone<T> {
    pub(crate) item: T,
    pub(crate) change_id: String,
}

/// An item the Coach deleted: its title (a session's text), and for a date the whole date, so the
/// answer can say that a weekly one is gone with all its weeks.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct CoachDeletedItem {
    pub(crate) title: String,
    pub(crate) event: Option<CalendarEvent>,
}

pub(crate) type CoachTrainingOutcome<T> = Result<CoachTrainingDone<T>, CoachTrainingRefusal>;

/// Turns the store's domain errors of one write into a refusal; other errors stay errors.
fn refusal_of<T>(
    result: Result<T, StoreOpError<NotebookError>>,
) -> Result<Result<T, CoachTrainingRefusal>, StoreOpError<NotebookError>> {
    match result {
        Ok(value) => Ok(Ok(value)),
        Err(StoreOpError::Domain(NotebookError::NotFound)) => {
            Ok(Err(CoachTrainingRefusal::NotFound))
        }
        Err(StoreOpError::Domain(NotebookError::Full)) => Ok(Err(CoachTrainingRefusal::Full)),
        Err(StoreOpError::Domain(NotebookError::InvalidInput)) => {
            Ok(Err(CoachTrainingRefusal::Invalid))
        }
        Err(other) => Err(other),
    }
}

fn ensure_training_capacity(conn: &Connection, turn_id: &str) -> rusqlite::Result<bool> {
    let count: i64 = conn.query_row(
        &format!(
            "SELECT COUNT(*) FROM CoachChanges WHERE TurnId = ?1 \
             AND (EntryKind IN {TRAINING_KINDS_SQL} \
                  OR (EntryKind = 'material' AND Action = 'changed' \
                      AND json_extract(PreviousRow, '$.{SORTED_KEY}') IS NULL))"
        ),
        params![turn_id],
        |row| row.get(0),
    )?;
    Ok(count < MAX_COACH_TRAINING_CHANGES_PER_TURN as i64)
}

/// How many more materials the turn may sort.
fn sorts_left(conn: &Connection, turn_id: &str) -> rusqlite::Result<usize> {
    let count: i64 = conn.query_row(
        &format!(
            "SELECT COUNT(*) FROM CoachChanges WHERE TurnId = ?1 \
             AND EntryKind = 'material' AND Action = 'changed' \
             AND json_extract(PreviousRow, '$.{SORTED_KEY}') IS NOT NULL"
        ),
        params![turn_id],
        |row| row.get(0),
    )?;
    Ok(MAX_COACH_SORTED_MATERIALS_PER_TURN.saturating_sub(usize::try_from(count).unwrap_or(0)))
}

/// The writer of an item; `None` when it is missing.
fn writer_of(
    conn: &Connection,
    table: OwnedTable,
    id: &str,
) -> rusqlite::Result<Option<NotebookEntryWriter>> {
    let sql = format!(
        "SELECT Writer FROM {} WHERE {}",
        table.table(),
        table.where_id()
    );
    let raw: Option<String> = match table {
        OwnedTable::Plan => conn.query_row(&sql, [], |row| row.get(0)).optional()?,
        _ => conn.query_row(&sql, [id], |row| row.get(0)).optional()?,
    };
    Ok(raw.map(|w| {
        if w == "coach" {
            NotebookEntryWriter::Coach
        } else {
            NotebookEntryWriter::User
        }
    }))
}

/// The Coach's mark on an item: its change id, and for an item it added, the Coach as writer.
fn set_coach_mark(
    conn: &Connection,
    table: OwnedTable,
    id: &str,
    change_id: &str,
    added: bool,
) -> rusqlite::Result<()> {
    let writer = if added { ", Writer = 'coach'" } else { "" };
    let sql = format!(
        "UPDATE {} SET CoachChangeId = ?1{writer} WHERE {}",
        table.table(),
        match table {
            OwnedTable::Plan => "Id = 1",
            _ => "Id = ?2",
        }
    );
    match table {
        OwnedTable::Plan => conn.execute(&sql, params![change_id])?,
        _ => conn.execute(&sql, params![change_id, id])?,
    };
    Ok(())
}

struct ChangeLog<'a> {
    turn_id: &'a str,
    now: i64,
}

impl ChangeLog<'_> {
    fn record(
        &self,
        conn: &Connection,
        action: CoachChangeAction,
        table: OwnedTable,
        id: &str,
        title: &str,
        previous_row: Option<&str>,
    ) -> Result<String, StoreOpError<NotebookError>> {
        let change_id = Uuid::new_v4().to_string();
        record_coach_change(
            conn,
            NewCoachChange {
                change_id: &change_id,
                changed_at: self.now,
                turn_id: self.turn_id,
                action,
                entry_id: id,
                entry_kind: table.kind(),
                entry_title: title,
                previous_title: None,
                previous_body: None,
                previous_group: None,
                previous_writer: None,
                previous_coach_change_id: None,
                previous_game_note: None,
                previous_row,
                previous_when_to_use: None,
                previous_lesson: None,
            },
            #[cfg(test)]
            false,
        )?;
        Ok(change_id)
    }

    /// Records and marks what the caller has just done to an item: `snapshot` is the item before
    /// it, `None` for a new one. A change goes through [`Self::record_changed`].
    fn record_write(
        &self,
        conn: &Connection,
        action: CoachChangeAction,
        table: OwnedTable,
        id: &str,
        title: &str,
        snapshot: Option<&Map<String, Value>>,
    ) -> Result<Result<String, CoachTrainingRefusal>, StoreOpError<NotebookError>> {
        if let (CoachChangeAction::Changed, Some(snapshot)) = (action, snapshot) {
            return self.record_changed(conn, table, id, title, snapshot);
        }
        let previous = snapshot.map(to_json);
        let change_id = self.record(conn, action, table, id, title, previous.as_deref())?;
        let added = action == CoachChangeAction::Written;
        // Nothing is left to mark after a removal.
        set_coach_mark(conn, table, id, &change_id, added)?;
        Ok(Ok(change_id))
    }

    /// Records and marks the change the caller has just written to an existing item. A write that
    /// left the item as `snapshot` has it is refused as `Unchanged`: a record of nothing would take
    /// the mark over and so block the undo of the change before it.
    fn record_changed(
        &self,
        conn: &Connection,
        table: OwnedTable,
        id: &str,
        title: &str,
        snapshot: &Map<String, Value>,
    ) -> Result<Result<String, CoachTrainingRefusal>, StoreOpError<NotebookError>> {
        // A replaced text file is not in the row; its snapshot carries the kept file's key.
        let row_only = !snapshot.contains_key(MATERIAL_UNDO_KEY);
        if row_only && row_is_as(conn, table, id, snapshot)? {
            return Ok(Err(CoachTrainingRefusal::Unchanged));
        }
        let change_id = self.record(
            conn,
            CoachChangeAction::Changed,
            table,
            id,
            title,
            Some(&to_json(snapshot)),
        )?;
        set_coach_mark(conn, table, id, &change_id, false)?;
        Ok(Ok(change_id))
    }
}

/// The columns every write sets, also one that changes nothing of the item.
const BOOKKEEPING_COLUMNS: [&str; 3] = ["UpdatedAt", "CoachChangeId", "Writer"];

/// Whether the stored item still has every value of its `snapshot`.
fn row_is_as(
    conn: &Connection,
    table: OwnedTable,
    id: &str,
    snapshot: &Map<String, Value>,
) -> rusqlite::Result<bool> {
    Ok(snapshot_item(conn, table, id)?.is_some_and(|row| {
        row.iter().all(|(column, value)| {
            BOOKKEEPING_COLUMNS.contains(&column.as_str()) || snapshot.get(column) == Some(value)
        })
    }))
}

/// Whether a Coach change or delete of an existing item may go ahead: `Err` names why not.
fn check_change(
    conn: &Connection,
    table: OwnedTable,
    id: &str,
    needs_agreement: bool,
    player_agreed: bool,
) -> Result<Result<Map<String, Value>, CoachTrainingRefusal>, StoreOpError<NotebookError>> {
    let Some(writer) = writer_of(conn, table, id)? else {
        return Ok(Err(CoachTrainingRefusal::NotFound));
    };
    if writer == NotebookEntryWriter::User && needs_agreement && !player_agreed {
        return Ok(Err(CoachTrainingRefusal::PlayersItem));
    }
    let Some(mut snapshot) = snapshot_item(conn, table, id)? else {
        return Ok(Err(CoachTrainingRefusal::NotFound));
    };
    if table == OwnedTable::Tasks {
        snapshot.insert(
            ATTACHED_NOTES_KEY.to_owned(),
            Value::Array(
                attached_note_ids(conn, id)?
                    .into_iter()
                    .map(Value::String)
                    .collect(),
            ),
        );
    }
    if table == OwnedTable::SessionNotes {
        snapshot.insert(
            LOGGED_SESSIONS_KEY.to_owned(),
            Value::from(auto_log::sessions_of(conn, id)?),
        );
    }
    Ok(Ok(snapshot))
}

/// The key under which a log entry's snapshot keeps the practice sessions Studio wrote it from, so
/// the undo of its deletion lets it grow with them again. Not a column, like
/// [`ATTACHED_NOTES_KEY`].
const LOGGED_SESSIONS_KEY: &str = "_LoggedSessions";

/// The key under which a task's snapshot keeps the ids of the log entries attached to it, so an
/// undo puts them back (#21). It is not a column: the undo takes it out before restoring the row.
const ATTACHED_NOTES_KEY: &str = "_AttachedNotes";

fn attached_note_ids(conn: &Connection, task_id: &str) -> rusqlite::Result<Vec<String>> {
    let mut stmt =
        conn.prepare("SELECT Id FROM TrainingSessionNotes WHERE TaskId = ?1 ORDER BY Id ASC")?;
    let ids = stmt.query_map([task_id], |row| row.get(0))?;
    ids.collect()
}

fn to_json(snapshot: &Map<String, Value>) -> String {
    Value::Object(snapshot.clone()).to_string()
}

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

/// A field the Coach sets or leaves: `None` keeps it, `Some(None)` clears it.
pub(crate) type Patch<T> = Option<Option<T>>;

/// What the Coach does with a note on a puzzle.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum CoachPuzzleNoteWrite {
    /// `category` names one of the player's kinds of mistake; what is `None` stays.
    Set {
        category: Patch<String>,
        text: Option<String>,
    },
    Remove,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct CoachTaskPatch {
    pub(crate) date: Option<String>,
    pub(crate) title: Option<String>,
    pub(crate) minutes: Patch<u32>,
    pub(crate) area_id: Patch<String>,
    pub(crate) material_id: Patch<String>,
    pub(crate) activity: Patch<TrainingActivity>,
    /// A change of the activity away from online games drops the stored number by itself.
    pub(crate) games: Patch<u32>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum CoachTextMode {
    Add,
    Replace,
}

impl CoachTextMode {
    /// What `stored` becomes when the Coach writes `text`: an addition is a new last line, and an
    /// empty one leaves the stored text as it is.
    pub(crate) fn written(self, stored: &str, text: String) -> String {
        match self {
            Self::Replace => text,
            Self::Add if text.trim().is_empty() => stored.to_owned(),
            Self::Add => add_text(stored, &text),
        }
    }

    /// Whether the write takes stored text away.
    fn loses(self, stored: &str) -> bool {
        self == Self::Replace && !stored.trim().is_empty()
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct CoachSessionPatch {
    pub(crate) date: Option<String>,
    pub(crate) minutes: Option<u32>,
    pub(crate) area_id: Patch<String>,
    pub(crate) material_id: Patch<String>,
    pub(crate) text: Option<(String, CoachTextMode)>,
    pub(crate) task_id: Patch<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct CoachMaterialPatch {
    pub(crate) title: Option<String>,
    pub(crate) kind: Patch<String>,
    pub(crate) area_id: Patch<String>,
    pub(crate) location: Patch<String>,
    pub(crate) note: Option<(String, CoachTextMode)>,
    pub(crate) source: Patch<String>,
    pub(crate) series: Patch<String>,
    pub(crate) status: Patch<TrainingMaterialStatus>,
    /// The text file was replaced by the tool before this change (D-files): the key the
    /// replaced file is kept under in the material file store for undo.
    pub(crate) text_replaced: Option<String>,
}

/// One group of [`NotebookStore::coach_sort_materials`]: the fields these materials get.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct CoachMaterialSort {
    pub(crate) ids: Vec<String>,
    pub(crate) source: Patch<String>,
    pub(crate) series: Patch<String>,
    pub(crate) status: Patch<TrainingMaterialStatus>,
}

/// A material that sorting changed, with the change that records it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct CoachSortedMaterial {
    pub(crate) id: String,
    pub(crate) title: String,
    pub(crate) change_id: String,
}

/// What sorting did: the materials it changed, how many already were as asked, and the ids no
/// material has.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct CoachMaterialsSorted {
    pub(crate) changed: Vec<CoachSortedMaterial>,
    pub(crate) unchanged: usize,
    pub(crate) unknown: Vec<String>,
}

/// What the Coach writes into the plan.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum CoachPlanWrite {
    /// A whole plan: created when none exists; replacing one needs `player_agreed` when it is the
    /// player's.
    Create(SaveTrainingPlanInput),
    /// Parts of the existing plan.
    Patch(CoachPlanPatch),
}

/// A plan the Coach wrote, and the names of the areas the write removed (their links on tasks,
/// sessions and materials are cleared with them).
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct CoachPlanWritten {
    pub(crate) plan: TrainingPlan,
    pub(crate) removed_areas: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct CoachPlanPatch {
    pub(crate) goal: Option<String>,
    pub(crate) note: Option<String>,
    /// A paragraph after the stored note; not together with `note`.
    pub(crate) note_add: Option<String>,
    pub(crate) first_weekday: Option<u8>,
    pub(crate) areas_add: Vec<SaveTrainingAreaInput>,
    /// By name in the stored plan (case-insensitive): a new name and/or a new weekly target.
    pub(crate) areas_change: Vec<CoachAreaChange>,
    /// By name in the stored plan (case-insensitive).
    pub(crate) areas_remove: Vec<String>,
    pub(crate) weekly_questions: Option<Vec<String>>,
    pub(crate) monthly_questions: Option<Vec<String>>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct CoachAreaChange {
    pub(crate) name: String,
    pub(crate) new_name: Option<String>,
    pub(crate) weekly_target_minutes: Patch<u32>,
    /// The whole new list; each activity leaves the area that had it.
    pub(crate) activities: Option<Vec<TrainingActivity>>,
}

/// One answer the Coach saves into a review: the plan's question by its text or its 1-based
/// number, and the answer. For a period the plan has no questions for, `question` is the heading the
/// answer goes under, and empty for the one free answer.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct CoachReviewAnswer {
    pub(crate) question: String,
    pub(crate) answer: String,
    /// `None` fills an empty answer and is refused when another text is stored.
    pub(crate) mode: Option<CoachTextMode>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct CoachReviewWrite {
    pub(crate) period_kind: TrainingReviewPeriodKind,
    /// A day inside the period.
    pub(crate) date: String,
    pub(crate) answers: Vec<CoachReviewAnswer>,
    pub(crate) ratings: Vec<(String, u32)>,
}

/// A review the Coach wrote: its id, period and the stored answers and ratings.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct CoachReviewWritten {
    pub(crate) id: String,
    pub(crate) start_date: String,
    pub(crate) end_date: String,
    pub(crate) answers: Vec<TrainingReviewAnswer>,
    pub(crate) ratings: Vec<TrainingReviewRatingLine>,
}

/// The days of the period that contains `date`: the week starting on the plan's first weekday
/// (ISO, 1 = Monday), or the calendar month.
pub(crate) fn review_period(
    kind: TrainingReviewPeriodKind,
    date: NaiveDate,
    first_weekday: u8,
) -> (NaiveDate, NaiveDate) {
    match kind {
        TrainingReviewPeriodKind::Week => {
            let weekday = date.weekday().number_from_monday();
            let first = u32::from(first_weekday.clamp(1, 7));
            let back = (weekday + 7 - first) % 7;
            let start = date
                .checked_sub_days(Days::new(u64::from(back)))
                .unwrap_or(date);
            let end = start.checked_add_days(Days::new(6)).unwrap_or(start);
            (start, end)
        }
        TrainingReviewPeriodKind::Month => {
            let start = date.with_day(1).unwrap_or(date);
            let next = if start.month() == 12 {
                NaiveDate::from_ymd_opt(start.year() + 1, 1, 1)
            } else {
                NaiveDate::from_ymd_opt(start.year(), start.month() + 1, 1)
            };
            let end = next
                .and_then(|n| n.checked_sub_days(Days::new(1)))
                .unwrap_or(start);
            (start, end)
        }
    }
}

/// A source or series to set, trimmed and within its bound; an empty one clears.
fn validate_group_name(patch: Patch<String>) -> Result<Patch<String>, NotebookError> {
    patch
        .map(|name| validate_optional_short(&name, MAX_MATERIAL_GROUP_CHARS))
        .transpose()
}

fn add_text(current: &str, added: &str) -> String {
    let current = current.trim_end();
    if current.is_empty() {
        added.to_owned()
    } else {
        format!("{current}\n{added}")
    }
}

// ---------------------------------------------------------------------------
// The store
// ---------------------------------------------------------------------------

impl NotebookStore {
    /// Runs one Coach training write in its own transaction: the turn's cap is checked first, a
    /// refusal writes nothing.
    async fn coach_training_write<T, F>(
        self: &Arc<Self>,
        name: &'static str,
        turn_id: String,
        work: F,
    ) -> Result<CoachTrainingOutcome<T>, NotebookError>
    where
        T: Send + 'static,
        F: FnOnce(
                &Connection,
                &ChangeLog<'_>,
                &CancellationToken,
            ) -> Result<CoachTrainingOutcome<T>, StoreOpError<NotebookError>>
            + Send
            + 'static,
    {
        self.coach_write_tx(name, turn_id, move |tx, log, cancel| {
            if !ensure_training_capacity(tx, log.turn_id)? {
                return Ok(Err(CoachTrainingRefusal::TurnLimit));
            }
            work(tx, log, cancel)
        })
        .await
    }

    /// Runs `work` in its own transaction, committed only when it was not refused.
    async fn coach_write_tx<T, F>(
        self: &Arc<Self>,
        name: &'static str,
        turn_id: String,
        work: F,
    ) -> Result<Result<T, CoachTrainingRefusal>, NotebookError>
    where
        T: Send + 'static,
        F: FnOnce(
                &Connection,
                &ChangeLog<'_>,
                &CancellationToken,
            )
                -> Result<Result<T, CoachTrainingRefusal>, StoreOpError<NotebookError>>
            + Send
            + 'static,
    {
        validate_id(&turn_id)?;
        let now = self.now_ms();
        let today = self.local_now().date();
        self.run_db(name, move |open, _max_entries, cancel| {
            maybe_run_daily_backup(open, today, cancel);
            let tx = open.connection.unchecked_transaction()?;
            let log = ChangeLog {
                turn_id: &turn_id,
                now,
            };
            let outcome = work(&tx, &log, cancel)?;
            if outcome.is_ok() {
                tx.commit()?;
            }
            Ok(outcome)
        })
        .await
    }

    // --- Tasks -------------------------------------------------------------------------------

    // One argument per field the Coach writes, as the tool reads them (#21 added the last).
    #[allow(clippy::too_many_arguments)]
    pub(crate) async fn coach_add_task(
        self: &Arc<Self>,
        turn_id: String,
        date: String,
        title: String,
        minutes: Option<u32>,
        area_id: Option<String>,
        material_id: Option<String>,
        activity: Option<TrainingActivity>,
        games: Option<u32>,
    ) -> Result<CoachTrainingOutcome<TrainingTask>, NotebookError> {
        let today = self.local_now().date();
        self.coach_training_write("coach_add_task", turn_id, move |tx, log, _cancel| {
            let fields = match validate_task_fields(
                &date,
                &title,
                minutes,
                &area_id,
                &material_id,
                activity,
                games,
            ) {
                Ok(fields) => fields,
                Err(_) => return Ok(Err(CoachTrainingRefusal::Invalid)),
            };
            if fields.date < today {
                return Ok(Err(CoachTrainingRefusal::Breaks(RULE_PAST_TASK)));
            }
            let date = format_date(fields.date);
            let inserted = refusal_of((|| {
                ensure_task_capacity(tx, &std::collections::BTreeMap::from([(date.clone(), 1)]))?;
                ensure_task_refs(tx, &fields)?;
                Ok(insert_task(
                    tx,
                    &NewTask {
                        date: date.clone(),
                        title: &fields.title,
                        minutes: fields.minutes,
                        area_id: fields.area_id.as_deref(),
                        material_id: fields.material_id.as_deref(),
                        series_id: None,
                        activity: fields.activity,
                        games: fields.games,
                    },
                    log.now,
                )?)
            })())?;
            let id = match inserted {
                Ok(id) => id,
                Err(refusal) => return Ok(Err(refusal)),
            };
            let change_id = log.record(
                tx,
                CoachChangeAction::Written,
                OwnedTable::Tasks,
                &id,
                &fields.title,
                None,
            )?;
            set_coach_mark(tx, OwnedTable::Tasks, &id, &change_id, true)?;
            let item = fetch_task(tx, &id)?.ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
            Ok(Ok(CoachTrainingDone { item, change_id }))
        })
        .await
    }

    pub(crate) async fn coach_change_task(
        self: &Arc<Self>,
        turn_id: String,
        id: String,
        patch: CoachTaskPatch,
        player_agreed: bool,
    ) -> Result<CoachTrainingOutcome<TrainingTask>, NotebookError> {
        validate_id(&id)?;
        let today = self.local_now().date();
        self.coach_training_write("coach_change_task", turn_id, move |tx, log, _cancel| {
            let snapshot = match check_change(tx, OwnedTable::Tasks, &id, true, player_agreed)? {
                Ok(snapshot) => snapshot,
                Err(refusal) => return Ok(Err(refusal)),
            };
            let Some(current) = fetch_task(tx, &id)? else {
                return Ok(Err(CoachTrainingRefusal::NotFound));
            };
            let moved = patch
                .date
                .as_ref()
                .is_some_and(|date| *date != current.date);
            let date = patch.date.unwrap_or(current.date);
            let title = patch.title.unwrap_or(current.title);
            let minutes = patch.minutes.unwrap_or(current.minutes);
            let area_id = patch.area_id.unwrap_or(current.area_id);
            let material_id = patch.material_id.unwrap_or(current.material_id);
            let activity = patch.activity.unwrap_or(current.activity);
            let games = patch.games.unwrap_or_else(|| {
                current
                    .games
                    .filter(|_| activity == Some(TrainingActivity::OnlineGames))
            });
            let fields = match validate_task_fields(
                &date,
                &title,
                minutes,
                &area_id,
                &material_id,
                activity,
                games,
            ) {
                Ok(fields) => fields,
                Err(_) => return Ok(Err(CoachTrainingRefusal::Invalid)),
            };
            if moved && fields.date < today {
                return Ok(Err(CoachTrainingRefusal::Breaks(RULE_PAST_TASK)));
            }
            if let Err(refusal) = refusal_of(update_task_tx(tx, &id, &fields, log.now))? {
                return Ok(Err(refusal));
            }
            let recorded =
                log.record_changed(tx, OwnedTable::Tasks, &id, &fields.title, &snapshot)?;
            let change_id = match recorded {
                Ok(change_id) => change_id,
                Err(refusal) => return Ok(Err(refusal)),
            };
            let item = fetch_task(tx, &id)?.ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
            Ok(Ok(CoachTrainingDone { item, change_id }))
        })
        .await
    }

    /// Ticks a task off or on: no agreement needed.
    pub(crate) async fn coach_tick_task(
        self: &Arc<Self>,
        turn_id: String,
        id: String,
        done: bool,
        minutes: Option<u32>,
    ) -> Result<CoachTrainingOutcome<TrainingTask>, NotebookError> {
        validate_id(&id)?;
        self.coach_training_write("coach_tick_task", turn_id, move |tx, log, _cancel| {
            let snapshot = match check_change(tx, OwnedTable::Tasks, &id, false, false)? {
                Ok(snapshot) => snapshot,
                Err(refusal) => return Ok(Err(refusal)),
            };
            let item = match refusal_of(set_task_done_tx(tx, &id, done, minutes, log.now))? {
                Ok(item) => item,
                Err(CoachTrainingRefusal::Invalid) => {
                    return Ok(Err(CoachTrainingRefusal::Breaks(RULE_TICK_MINUTES)))
                }
                Err(refusal) => return Ok(Err(refusal)),
            };
            let recorded =
                log.record_changed(tx, OwnedTable::Tasks, &id, &item.title, &snapshot)?;
            let change_id = match recorded {
                Ok(change_id) => change_id,
                Err(refusal) => return Ok(Err(refusal)),
            };
            let item = fetch_task(tx, &id)?.ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
            Ok(Ok(CoachTrainingDone { item, change_id }))
        })
        .await
    }

    /// Adds to a task's comment, or replaces it (the player's comment only with agreement).
    pub(crate) async fn coach_comment_task(
        self: &Arc<Self>,
        turn_id: String,
        id: String,
        text: String,
        mode: CoachTextMode,
        player_agreed: bool,
    ) -> Result<CoachTrainingOutcome<TrainingTask>, NotebookError> {
        validate_id(&id)?;
        self.coach_training_write("coach_comment_task", turn_id, move |tx, log, _cancel| {
            let Some(current) = fetch_task(tx, &id)? else {
                return Ok(Err(CoachTrainingRefusal::NotFound));
            };
            let loses = mode.loses(&current.comment);
            let snapshot = match check_change(tx, OwnedTable::Tasks, &id, loses, player_agreed)? {
                Ok(snapshot) => snapshot,
                Err(refusal) => return Ok(Err(refusal)),
            };
            let comment = mode.written(&current.comment, text);
            if comment.len() > MAX_TASK_COMMENT_BYTES {
                return Ok(Err(CoachTrainingRefusal::Breaks(RULE_COMMENT)));
            }
            let item = match refusal_of(set_task_comment_tx(tx, &id, &comment, log.now))? {
                Ok(item) => item,
                Err(refusal) => return Ok(Err(refusal)),
            };
            let recorded =
                log.record_changed(tx, OwnedTable::Tasks, &id, &item.title, &snapshot)?;
            let change_id = match recorded {
                Ok(change_id) => change_id,
                Err(refusal) => return Ok(Err(refusal)),
            };
            let item = fetch_task(tx, &id)?.ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
            Ok(Ok(CoachTrainingDone { item, change_id }))
        })
        .await
    }

    /// Deletes one item (a task, a date or a session): the player's only with agreement.
    pub(crate) async fn coach_delete_item(
        self: &Arc<Self>,
        turn_id: String,
        kind: CoachChangeKind,
        id: String,
        player_agreed: bool,
    ) -> Result<CoachTrainingOutcome<CoachDeletedItem>, NotebookError> {
        validate_id(&id)?;
        let table = match kind {
            CoachChangeKind::Task => OwnedTable::Tasks,
            CoachChangeKind::Event => OwnedTable::Events,
            CoachChangeKind::SessionNote => OwnedTable::SessionNotes,
            _ => return Err(NotebookError::InvalidInput),
        };
        self.coach_training_write("coach_delete_item", turn_id, move |tx, log, _cancel| {
            let snapshot = match check_change(tx, table, &id, true, player_agreed)? {
                Ok(snapshot) => snapshot,
                Err(refusal) => return Ok(Err(refusal)),
            };
            let title = snapshot
                .get(if table == OwnedTable::SessionNotes {
                    "Text"
                } else {
                    "Title"
                })
                .and_then(Value::as_str)
                .map(|t| super::truncate_chars(t, MAX_CHANGE_TITLE_CHARS))
                .unwrap_or_default();
            let event = match table {
                OwnedTable::Events => fetch_event(tx, &id)?,
                _ => None,
            };
            if table == OwnedTable::SessionNotes {
                super::training::delete_session_note_tx(tx, &id, log.now)?;
            } else {
                // A deleted task's entries lose their link through the foreign key.
                tx.execute(
                    &format!("DELETE FROM {} WHERE Id = ?1", table.table()),
                    [&id],
                )?;
            }
            let change_id = log.record(
                tx,
                CoachChangeAction::Deleted,
                table,
                &id,
                &title,
                Some(&to_json(&snapshot)),
            )?;
            Ok(Ok(CoachTrainingDone {
                item: CoachDeletedItem { title, event },
                change_id,
            }))
        })
        .await
    }

    // --- Notes on puzzles ----------------------------------------------------------------------

    /// Writes, changes or removes the note that `session` and `number` name
    /// ([`puzzle_notes::named_note`]). `attempt` is the judged attempt while it is stored; without
    /// it only a note that exists can be changed. The note read back is `None` after a removal.
    pub(crate) async fn coach_write_puzzle_note(
        self: &Arc<Self>,
        turn_id: String,
        (session, number): (String, u32),
        attempt: Option<AttemptRow>,
        write: CoachPuzzleNoteWrite,
        player_agreed: bool,
    ) -> Result<CoachTrainingOutcome<Option<PuzzleNote>>, NotebookError> {
        const TABLE: OwnedTable = OwnedTable::PuzzleNotes;
        self.coach_training_write(
            "coach_write_puzzle_note",
            turn_id,
            move |tx, log, cancel| {
                let at = attempt.as_ref().map(|attempt| attempt.at);
                let stored = puzzle_notes::named_note(tx, &session, number, at)?;
                let snapshot = match &stored {
                    Some(stored) => match check_change(tx, TABLE, &stored.id, true, player_agreed)?
                    {
                        Ok(snapshot) => Some(snapshot),
                        Err(refusal) => return Ok(Err(refusal)),
                    },
                    None => None,
                };
                let judged = match (&stored, &attempt) {
                    (Some(stored), _) => &stored.attempt,
                    (None, Some(attempt)) => attempt,
                    (None, None) => return Ok(Err(CoachTrainingRefusal::NotFound)),
                };
                let title = puzzle_label(&judged.exercise);
                let (id, action) = match (write, &stored) {
                    (CoachPuzzleNoteWrite::Remove, None) => {
                        return Ok(Err(CoachTrainingRefusal::NotFound))
                    }
                    (CoachPuzzleNoteWrite::Remove, Some(stored)) => {
                        puzzle_notes::delete_note(tx, &stored.id)?;
                        (stored.id.clone(), CoachChangeAction::Deleted)
                    }
                    (CoachPuzzleNoteWrite::Set { category, text }, stored) => {
                        let before = stored.as_ref().and_then(|note| note.attempt.note.as_ref());
                        let category = match category {
                            Some(Some(named)) => {
                                let kinds = fetch_all_mistake_categories(tx, cancel)?;
                                let lower = named.trim().to_lowercase();
                                let kind =
                                    kinds.into_iter().find(|k| k.name.to_lowercase() == lower);
                                // Only a puzzle that was not solved names a kind of mistake.
                                match kind {
                                    Some(kind) if judged.result == PracticeAttemptResult::Wrong => {
                                        Some(kind.name)
                                    }
                                    _ => return Ok(Err(CoachTrainingRefusal::Invalid)),
                                }
                            }
                            Some(None) => None,
                            None => before.and_then(|note| note.category.clone()),
                        };
                        let note = PracticeAttemptNote {
                            category,
                            text: match text {
                                Some(text) => text.trim().to_owned(),
                                None => before.map(|note| note.text.clone()).unwrap_or_default(),
                            },
                        };
                        if !valid_note(&note) {
                            return Ok(Err(CoachTrainingRefusal::Invalid));
                        }
                        match stored {
                            Some(stored) => {
                                puzzle_notes::update_note(tx, &stored.id, &note, log.now)?;
                                (stored.id.clone(), CoachChangeAction::Changed)
                            }
                            None => {
                                let added =
                                    puzzle_notes::add_note(tx, &session, judged, &note, log.now);
                                match refusal_of(added)? {
                                    Ok(id) => (id, CoachChangeAction::Written),
                                    Err(refusal) => return Ok(Err(refusal)),
                                }
                            }
                        }
                    }
                };
                let change_id =
                    match log.record_write(tx, action, TABLE, &id, &title, snapshot.as_ref())? {
                        Ok(change_id) => change_id,
                        Err(refusal) => return Ok(Err(refusal)),
                    };
                let item = puzzle_notes::note_by_id(tx, &id)?;
                Ok(Ok(CoachTrainingDone { item, change_id }))
            },
        )
        .await
    }

    // --- Repertoire moves kept on purpose ------------------------------------------------------

    /// Keeps a repertoire move on purpose or, without `kept`, no longer. `title` names the move in
    /// the change log. A move kept as it already is records nothing.
    pub(crate) async fn coach_keep_repertoire_move(
        self: &Arc<Self>,
        turn_id: String,
        title: String,
        (position, after): (String, String),
        kept: Option<(String, u32, u32)>,
    ) -> Result<CoachTrainingOutcome<()>, NotebookError> {
        const TABLE: OwnedTable = OwnedTable::KeptMoves;
        self.coach_training_write(
            "coach_keep_repertoire_move",
            turn_id,
            move |tx, log, _cancel| {
                let id = kept_moves::kept_move_id(&position, &after);
                let snapshot = snapshot_item(tx, TABLE, &id)?;
                let action = match (&kept, &snapshot) {
                    (None, None) => return Ok(Err(CoachTrainingRefusal::NotFound)),
                    (None, Some(_)) => {
                        kept_moves::delete_kept_move(tx, &id)?;
                        CoachChangeAction::Deleted
                    }
                    (Some((san, loss_cp, again_if_worse_by_cp)), snapshot) => {
                        let row = KeptRepertoireMove {
                            position,
                            after,
                            san: san.clone(),
                            loss_cp: *loss_cp,
                            again_if_worse_by_cp: *again_if_worse_by_cp,
                        };
                        let is_new = snapshot.is_none();
                        let stored = kept_moves::store_kept_move(tx, &id, &row, is_new, log.now);
                        if let Err(refusal) = refusal_of(stored)? {
                            return Ok(Err(refusal));
                        }
                        if is_new {
                            CoachChangeAction::Written
                        } else {
                            CoachChangeAction::Changed
                        }
                    }
                };
                let change_id =
                    match log.record_write(tx, action, TABLE, &id, &title, snapshot.as_ref())? {
                        Ok(change_id) => change_id,
                        Err(refusal) => return Ok(Err(refusal)),
                    };
                Ok(Ok(CoachTrainingDone {
                    item: (),
                    change_id,
                }))
            },
        )
        .await
    }

    // --- Dates -------------------------------------------------------------------------------

    pub(crate) async fn coach_add_event(
        self: &Arc<Self>,
        turn_id: String,
        input: CalendarEventInput,
    ) -> Result<CoachTrainingOutcome<CalendarEvent>, NotebookError> {
        self.coach_training_write("coach_add_event", turn_id, move |tx, log, _cancel| {
            let event = match validate_event(&input) {
                Ok(event) => event,
                Err(rule) => return Ok(Err(CoachTrainingRefusal::Breaks(rule))),
            };
            let id = Uuid::new_v4().to_string();
            if let Err(refusal) = refusal_of(insert_event_tx(tx, &id, &event, log.now))? {
                return Ok(Err(refusal));
            }
            let change_id = log.record(
                tx,
                CoachChangeAction::Written,
                OwnedTable::Events,
                &id,
                &event.title,
                None,
            )?;
            set_coach_mark(tx, OwnedTable::Events, &id, &change_id, true)?;
            let item =
                fetch_event(tx, &id)?.ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
            Ok(Ok(CoachTrainingDone { item, change_id }))
        })
        .await
    }

    /// Changes a date; `merge` builds the whole new date from the stored one, or names the rule the
    /// change breaks.
    pub(crate) async fn coach_change_event<M>(
        self: &Arc<Self>,
        turn_id: String,
        id: String,
        merge: M,
        player_agreed: bool,
    ) -> Result<CoachTrainingOutcome<CalendarEvent>, NotebookError>
    where
        M: FnOnce(&CalendarEvent) -> Result<CalendarEventInput, BrokenRule> + Send + 'static,
    {
        validate_id(&id)?;
        self.coach_training_write("coach_change_event", turn_id, move |tx, log, _cancel| {
            let snapshot = match check_change(tx, OwnedTable::Events, &id, true, player_agreed)? {
                Ok(snapshot) => snapshot,
                Err(refusal) => return Ok(Err(refusal)),
            };
            let Some(current) = fetch_event(tx, &id)? else {
                return Ok(Err(CoachTrainingRefusal::NotFound));
            };
            let event = match merge(&current).and_then(|input| validate_event(&input)) {
                Ok(event) => event,
                Err(rule) => return Ok(Err(CoachTrainingRefusal::Breaks(rule))),
            };
            if let Err(refusal) = refusal_of(update_event_tx(tx, &id, &event, log.now))? {
                return Ok(Err(refusal));
            }
            let recorded =
                log.record_changed(tx, OwnedTable::Events, &id, &event.title, &snapshot)?;
            let change_id = match recorded {
                Ok(change_id) => change_id,
                Err(refusal) => return Ok(Err(refusal)),
            };
            let item =
                fetch_event(tx, &id)?.ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
            Ok(Ok(CoachTrainingDone { item, change_id }))
        })
        .await
    }

    // --- Sessions ----------------------------------------------------------------------------

    // One argument per field the Coach writes, as the tool reads them (#21 added the last).
    #[allow(clippy::too_many_arguments)]
    pub(crate) async fn coach_log_session(
        self: &Arc<Self>,
        turn_id: String,
        date: String,
        minutes: u32,
        area_id: Option<String>,
        material_id: Option<String>,
        text: String,
        task_id: Option<String>,
    ) -> Result<CoachTrainingOutcome<TrainingSessionNote>, NotebookError> {
        let max_session_notes = self.max_session_notes;
        self.coach_training_write("coach_log_session", turn_id, move |tx, log, _cancel| {
            let Ok(fields) = validate_session_note_fields(
                &date,
                minutes,
                &area_id,
                &material_id,
                &text,
                &task_id,
            ) else {
                return Ok(Err(CoachTrainingRefusal::Invalid));
            };
            if let Some(task_id) = fields.task_id.as_deref() {
                if !auto_log::task_is_on(tx, task_id, &fields.date)? {
                    return Ok(Err(CoachTrainingRefusal::TaskNotOnDay));
                }
            }
            let id = Uuid::new_v4().to_string();
            if let Err(refusal) = refusal_of(insert_session_note_tx(
                tx,
                &id,
                &fields,
                log.now,
                max_session_notes,
            ))? {
                return Ok(Err(refusal));
            }
            let title = format!("{} · {} min", fields.date, fields.minutes);
            let change_id = log.record(
                tx,
                CoachChangeAction::Written,
                OwnedTable::SessionNotes,
                &id,
                &title,
                None,
            )?;
            set_coach_mark(tx, OwnedTable::SessionNotes, &id, &change_id, true)?;
            let item = fetch_session_note_by_id(tx, &id)?
                .ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
            Ok(Ok(CoachTrainingDone { item, change_id }))
        })
        .await
    }

    /// Changes a session. An addition to its text needs no agreement; every other change of a
    /// session the player wrote does.
    pub(crate) async fn coach_change_session(
        self: &Arc<Self>,
        turn_id: String,
        id: String,
        patch: CoachSessionPatch,
        player_agreed: bool,
    ) -> Result<CoachTrainingOutcome<TrainingSessionNote>, NotebookError> {
        validate_id(&id)?;
        self.coach_training_write("coach_change_session", turn_id, move |tx, log, _cancel| {
            let Some(current) = fetch_session_note_by_id(tx, &id)? else {
                return Ok(Err(CoachTrainingRefusal::NotFound));
            };
            let needs_agreement = patch.date.is_some()
                || patch.minutes.is_some()
                || patch.area_id.is_some()
                || patch.material_id.is_some()
                || patch.task_id.is_some()
                || patch
                    .text
                    .as_ref()
                    .is_some_and(|(_, mode)| mode.loses(&current.text));
            let snapshot = match check_change(
                tx,
                OwnedTable::SessionNotes,
                &id,
                needs_agreement,
                player_agreed,
            )? {
                Ok(snapshot) => snapshot,
                Err(refusal) => return Ok(Err(refusal)),
            };
            let date_changed = patch
                .date
                .as_ref()
                .is_some_and(|date| *date != current.date);
            // A session moved to another day leaves its task behind unless the change names a task
            // of the new day (#21).
            let task_id = match patch.task_id {
                Some(task_id) => task_id,
                None if date_changed => None,
                None => current.task_id,
            };
            let text = match patch.text {
                Some((text, mode)) => mode.written(&current.text, text),
                None => current.text,
            };
            if text.len() > MAX_SESSION_TEXT_BYTES {
                return Ok(Err(CoachTrainingRefusal::Breaks(RULE_SESSION_TEXT)));
            }
            let Ok(fields) = validate_session_note_fields(
                &patch.date.unwrap_or(current.date),
                patch.minutes.unwrap_or(current.minutes),
                &patch.area_id.unwrap_or(current.area_id),
                &patch.material_id.unwrap_or(current.material_id),
                &text,
                &task_id,
            ) else {
                return Ok(Err(CoachTrainingRefusal::Invalid));
            };
            if let Some(task_id) = fields.task_id.as_deref() {
                if !auto_log::task_is_on(tx, task_id, &fields.date)? {
                    return Ok(Err(CoachTrainingRefusal::TaskNotOnDay));
                }
            }
            if let Err(refusal) = refusal_of(update_session_note_tx(tx, &id, &fields, log.now))? {
                return Ok(Err(refusal));
            }
            let title = format!("{} · {} min", fields.date, fields.minutes);
            let recorded =
                log.record_changed(tx, OwnedTable::SessionNotes, &id, &title, &snapshot)?;
            let change_id = match recorded {
                Ok(change_id) => change_id,
                Err(refusal) => return Ok(Err(refusal)),
            };
            let item = fetch_session_note_by_id(tx, &id)?
                .ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
            Ok(Ok(CoachTrainingDone { item, change_id }))
        })
        .await
    }

    // --- Materials ---------------------------------------------------------------------------

    /// Changes a material's details. The location, the status and an addition to the note need no
    /// agreement; the title, kind, area, source, series, a replaced note and a replaced text do on
    /// the player's material.
    pub(crate) async fn coach_edit_material(
        self: &Arc<Self>,
        turn_id: String,
        id: String,
        patch: CoachMaterialPatch,
        player_agreed: bool,
    ) -> Result<CoachTrainingOutcome<TrainingMaterial>, NotebookError> {
        validate_id(&id)?;
        self.coach_training_write("coach_edit_material", turn_id, move |tx, log, _cancel| {
            let Some(current) = fetch_material_by_id(tx, &id)? else {
                return Ok(Err(CoachTrainingRefusal::NotFound));
            };
            let needs_agreement = patch.title.is_some()
                || patch.kind.is_some()
                || patch.area_id.is_some()
                || patch.source.is_some()
                || patch.series.is_some()
                || patch
                    .note
                    .as_ref()
                    .is_some_and(|(_, mode)| mode.loses(&current.note))
                || patch.text_replaced.is_some();
            let mut snapshot = match check_change(
                tx,
                OwnedTable::Materials,
                &id,
                needs_agreement,
                player_agreed,
            )? {
                Ok(snapshot) => snapshot,
                Err(refusal) => return Ok(Err(refusal)),
            };
            let note = match patch.note {
                Some((text, mode)) => mode.written(&current.note, text),
                None => current.note.clone(),
            };
            if note.len() > MAX_MATERIAL_NOTE_BYTES {
                return Ok(Err(CoachTrainingRefusal::Breaks(RULE_MATERIAL_NOTE)));
            }
            let Ok(fields) = validate_material_fields(MaterialFields {
                title: patch.title.unwrap_or(current.title),
                kind: patch.kind.unwrap_or(current.kind),
                area_id: patch.area_id.unwrap_or(current.area_id),
                location: patch.location.unwrap_or(current.location),
                note,
                source: patch.source.unwrap_or(current.source),
                series: patch.series.unwrap_or(current.series),
                status: patch.status.unwrap_or(current.status),
            }) else {
                return Ok(Err(CoachTrainingRefusal::Invalid));
            };
            if let Err(refusal) = refusal_of(update_material_tx(tx, &id, &fields, log.now))? {
                return Ok(Err(refusal));
            }
            if let Some(key) = patch.text_replaced {
                snapshot.insert(MATERIAL_UNDO_KEY.to_owned(), Value::String(key));
            }
            let recorded =
                log.record_changed(tx, OwnedTable::Materials, &id, &fields.0.title, &snapshot)?;
            let change_id = match recorded {
                Ok(change_id) => change_id,
                Err(refusal) => return Ok(Err(refusal)),
            };
            let item = fetch_material_by_id(tx, &id)?
                .ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
            Ok(Ok(CoachTrainingDone { item, change_id }))
        })
        .await
    }

    /// Gives many materials their source, series and status at once: one `changed` record per
    /// material that changes, so the turn's undo takes the whole sorting back while a material
    /// the player edits afterwards stays as they left it. A refusal writes nothing: a material of
    /// the player's without `player_agreed`, more changes than the turn has left, or no known id.
    /// The caller names no id twice.
    pub(crate) async fn coach_sort_materials(
        self: &Arc<Self>,
        turn_id: String,
        groups: Vec<CoachMaterialSort>,
        player_agreed: bool,
    ) -> Result<Result<CoachMaterialsSorted, CoachTrainingRefusal>, NotebookError> {
        self.coach_write_tx("coach_sort_materials", turn_id, move |tx, log, cancel| {
            let mut left = sorts_left(tx, log.turn_id)?;
            let mut sorted = CoachMaterialsSorted::default();
            for group in groups {
                let (Ok(source), Ok(series)) = (
                    validate_group_name(group.source),
                    validate_group_name(group.series),
                ) else {
                    return Ok(Err(CoachTrainingRefusal::Invalid));
                };
                for id in group.ids {
                    if cancel.is_cancelled() {
                        return Err(StoreOpError::Cancelled);
                    }
                    let Some(current) = fetch_material_by_id(tx, &id)? else {
                        sorted.unknown.push(id);
                        continue;
                    };
                    let new_source = source.clone().unwrap_or_else(|| current.source.clone());
                    let new_series = series.clone().unwrap_or_else(|| current.series.clone());
                    let new_status = group.status.unwrap_or(current.status);
                    if (&new_source, &new_series, new_status)
                        == (&current.source, &current.series, current.status)
                    {
                        sorted.unchanged += 1;
                        continue;
                    }
                    let mut snapshot =
                        match check_change(tx, OwnedTable::Materials, &id, true, player_agreed)? {
                            Ok(snapshot) => snapshot,
                            Err(refusal) => return Ok(Err(refusal)),
                        };
                    if left == 0 {
                        return Ok(Err(CoachTrainingRefusal::TurnLimit));
                    }
                    left -= 1;
                    snapshot.insert(SORTED_KEY.to_owned(), Value::Bool(true));
                    tx.execute(
                        "UPDATE TrainingMaterials \
                         SET Source = ?1, Series = ?2, Status = ?3, UpdatedAt = ?4 WHERE Id = ?5",
                        params![
                            new_source,
                            new_series,
                            new_status.map(TrainingMaterialStatus::as_db),
                            log.now,
                            &id
                        ],
                    )?;
                    let change_id = log.record(
                        tx,
                        CoachChangeAction::Changed,
                        OwnedTable::Materials,
                        &id,
                        &current.title,
                        Some(&to_json(&snapshot)),
                    )?;
                    set_coach_mark(tx, OwnedTable::Materials, &id, &change_id, false)?;
                    sorted.changed.push(CoachSortedMaterial {
                        id,
                        title: current.title,
                        change_id,
                    });
                }
            }
            if sorted.changed.is_empty() && sorted.unchanged == 0 {
                return Ok(Err(CoachTrainingRefusal::NotFound));
            }
            Ok(Ok(sorted))
        })
        .await
    }

    // --- Plan --------------------------------------------------------------------------------

    pub(crate) async fn coach_write_plan(
        self: &Arc<Self>,
        turn_id: String,
        write: CoachPlanWrite,
        player_agreed: bool,
    ) -> Result<CoachTrainingOutcome<CoachPlanWritten>, NotebookError> {
        self.coach_training_write("coach_write_plan", turn_id, move |tx, log, cancel| {
            let current = fetch_training_plan(tx, cancel)?;
            let before = current.clone();
            let writer = writer_of(tx, OwnedTable::Plan, PLAN_ENTRY_ID)?;
            let input = match (write, current) {
                (CoachPlanWrite::Create(input), None) => input,
                (CoachPlanWrite::Create(input), Some(plan)) => {
                    if writer == Some(NotebookEntryWriter::User) && !player_agreed {
                        return Ok(Err(CoachTrainingRefusal::PlanExists));
                    }
                    with_kept_area_ids(input, &plan)
                }
                (CoachPlanWrite::Patch(_), None) => return Ok(Err(CoachTrainingRefusal::NoPlan)),
                (CoachPlanWrite::Patch(patch), Some(plan)) => {
                    if writer == Some(NotebookEntryWriter::User) && !player_agreed {
                        return Ok(Err(CoachTrainingRefusal::PlayersItem));
                    }
                    match patched_plan(plan, patch) {
                        Ok(input) => input,
                        Err(refusal) => return Ok(Err(refusal)),
                    }
                }
            };
            if names_an_activity_twice(input.areas.iter().map(|area| area.activities.as_slice())) {
                return Ok(Err(CoachTrainingRefusal::Breaks(RULE_ACTIVITY_TWICE)));
            }
            let Ok(validated) = validate_training_plan_input(input) else {
                return Ok(Err(CoachTrainingRefusal::Invalid));
            };
            let kept_areas = validated
                .areas
                .iter()
                .filter_map(|area| area.id.as_deref())
                .collect();
            let previous = snapshot_plan(tx, &kept_areas)?;
            if let Err(refusal) =
                refusal_of(write_training_plan_tx(tx, &validated, log.now, cancel))?
            {
                return Ok(Err(refusal));
            }
            let plan = fetch_training_plan(tx, cancel)?
                .ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
            if before
                .as_ref()
                .is_some_and(|before| same_plan(before, &plan))
            {
                return Ok(Err(CoachTrainingRefusal::Unchanged));
            }
            let (action, previous_row) = match &previous {
                Some(snapshot) => (CoachChangeAction::Changed, Some(snapshot.to_string())),
                None => (CoachChangeAction::Written, None),
            };
            let title = if validated.goal.trim().is_empty() {
                "Training plan".to_owned()
            } else {
                super::truncate_chars(validated.goal.trim(), MAX_CHANGE_TITLE_CHARS)
            };
            let change_id = log.record(
                tx,
                action,
                OwnedTable::Plan,
                PLAN_ENTRY_ID,
                &title,
                previous_row.as_deref(),
            )?;
            set_coach_mark(
                tx,
                OwnedTable::Plan,
                PLAN_ENTRY_ID,
                &change_id,
                previous.is_none(),
            )?;
            let removed_areas = before
                .into_iter()
                .flat_map(|before| before.areas)
                .filter(|old| !plan.areas.iter().any(|area| area.id == old.id))
                .map(|old| old.name)
                .collect();
            Ok(Ok(CoachTrainingDone {
                item: CoachPlanWritten {
                    plan,
                    removed_areas,
                },
                change_id,
            }))
        })
        .await
    }

    // --- Reviews -----------------------------------------------------------------------------

    /// Creates the period's review or changes the answers and ratings named. A skipped period
    /// becomes a review. Changing or removing an answer or rating the player wrote needs
    /// agreement; filling an empty one does not.
    pub(crate) async fn coach_write_review(
        self: &Arc<Self>,
        turn_id: String,
        write: CoachReviewWrite,
        player_agreed: bool,
    ) -> Result<CoachTrainingOutcome<CoachReviewWritten>, NotebookError> {
        let max_reviews = self.max_reviews;
        self.coach_training_write("coach_write_review", turn_id, move |tx, log, cancel| {
            let Some(day) = parse_calendar_date(&write.date) else {
                return Ok(Err(CoachTrainingRefusal::Invalid));
            };
            let plan = fetch_training_plan(tx, cancel)?;
            let first_weekday = plan.as_ref().map_or(1, |p| p.first_weekday);
            let (start, end) = review_period(write.period_kind, day, first_weekday);
            let (start, end) = (format_date(start), format_date(end));
            let questions: Vec<String> = plan
                .as_ref()
                .map(|p| match write.period_kind {
                    TrainingReviewPeriodKind::Week => &p.weekly_questions,
                    TrainingReviewPeriodKind::Month => &p.monthly_questions,
                })
                .map(|qs| qs.iter().map(|q| q.text.clone()).collect())
                .unwrap_or_default();
            let existing: Option<(String, i64, String, String)> = tx
                .query_row(
                    "SELECT Id, Skipped, AnswersJson, RatingsJson FROM TrainingReviews \
                     WHERE PeriodKind = ?1 AND StartDate = ?2",
                    params![write.period_kind.as_db(), &start],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
                )
                .optional()?;
            let (mut answers, mut ratings) = match &existing {
                Some((_, 0, answers, ratings)) => (
                    serde_json::from_str::<Vec<TrainingReviewAnswer>>(answers)
                        .map_err(|_| StoreOpError::Domain(NotebookError::Storage))?,
                    serde_json::from_str::<Vec<TrainingReviewRatingLine>>(ratings)
                        .map_err(|_| StoreOpError::Domain(NotebookError::Storage))?,
                ),
                _ => (
                    questions
                        .iter()
                        .map(|q| TrainingReviewAnswer {
                            question: q.clone(),
                            answer: String::new(),
                            writer: NotebookEntryWriter::User,
                        })
                        .collect(),
                    Vec::new(),
                ),
            };
            let mut touches_player = false;
            let mut written = HashSet::new();
            for write_answer in &write.answers {
                let index = resolve_question(&answers, &questions, &write_answer.question);
                let index = match index {
                    Some(QuestionAt::Answer(i)) => i,
                    Some(QuestionAt::New(text)) => {
                        answers.push(TrainingReviewAnswer {
                            question: text,
                            answer: String::new(),
                            writer: NotebookEntryWriter::User,
                        });
                        answers.len() - 1
                    }
                    None => return Ok(Err(CoachTrainingRefusal::UnknownQuestion(questions))),
                };
                let again = !written.insert(index);
                if again && write_answer.mode != Some(CoachTextMode::Add) {
                    return Ok(Err(CoachTrainingRefusal::Breaks(RULE_ANSWERED_TWICE)));
                }
                let slot = &mut answers[index];
                if write_answer.mode.is_none() {
                    // The stored text sent again changes nothing, not even whose answer it is.
                    if slot.answer.trim() == write_answer.answer.trim() {
                        continue;
                    }
                    if CoachTextMode::Replace.loses(&slot.answer) {
                        return Ok(Err(CoachTrainingRefusal::Breaks(RULE_ANSWER_STORED)));
                    }
                }
                let mode = write_answer.mode.unwrap_or(CoachTextMode::Replace);
                let had_player_text =
                    slot.writer == NotebookEntryWriter::User && !slot.answer.trim().is_empty();
                slot.answer = mode.written(&slot.answer, write_answer.answer.clone());
                match mode {
                    // An addition to the player's own answer leaves it the player's: replacing it
                    // later still needs their agreement.
                    CoachTextMode::Add if had_player_text => {}
                    CoachTextMode::Add => slot.writer = NotebookEntryWriter::Coach,
                    CoachTextMode::Replace => {
                        touches_player |= had_player_text;
                        slot.writer = NotebookEntryWriter::Coach;
                    }
                }
            }
            let mut rated = HashSet::new();
            for (label, value) in &write.ratings {
                if !rated.insert(label.trim().to_ascii_lowercase()) {
                    return Ok(Err(CoachTrainingRefusal::Breaks(RULE_RATED_TWICE)));
                }
                match ratings
                    .iter_mut()
                    .find(|r| r.label.trim().eq_ignore_ascii_case(label.trim()))
                {
                    Some(line) => {
                        touches_player |= line.writer == NotebookEntryWriter::User;
                        line.value = *value;
                        line.writer = NotebookEntryWriter::Coach;
                    }
                    None => ratings.push(TrainingReviewRatingLine {
                        label: label.trim().to_owned(),
                        value: *value,
                        writer: NotebookEntryWriter::Coach,
                    }),
                }
            }
            if touches_player && !player_agreed {
                return Ok(Err(CoachTrainingRefusal::PlayersItem));
            }
            let answers = match validate_review_answers(&answers) {
                Ok(answers) => answers,
                Err(rule) => return Ok(Err(CoachTrainingRefusal::Breaks(rule))),
            };
            let Ok(ratings) = validate_review_ratings(&ratings) else {
                return Ok(Err(CoachTrainingRefusal::Invalid));
            };
            let answers_json = serde_json::to_string(&answers)
                .map_err(|_| StoreOpError::Domain(NotebookError::InvalidInput))?;
            let ratings_json = serde_json::to_string(&ratings)
                .map_err(|_| StoreOpError::Domain(NotebookError::InvalidInput))?;
            let title = format!(
                "{} {start}",
                match write.period_kind {
                    TrainingReviewPeriodKind::Week => "Week",
                    TrainingReviewPeriodKind::Month => "Month",
                }
            );
            let (id, change_id) = match existing {
                None => {
                    let count: i64 =
                        tx.query_row("SELECT COUNT(*) FROM TrainingReviews", [], |row| row.get(0))?;
                    if usize::try_from(count).unwrap_or(usize::MAX) >= max_reviews {
                        return Ok(Err(CoachTrainingRefusal::Full));
                    }
                    let id = Uuid::new_v4().to_string();
                    tx.execute(
                        "INSERT INTO TrainingReviews \
                         (Id, PeriodKind, StartDate, EndDate, Skipped, AnswersJson, RatingsJson, \
                          FactsJson, CreatedAt, UpdatedAt) \
                         VALUES (?1, ?2, ?3, ?4, 0, ?5, ?6, NULL, ?7, ?7)",
                        params![
                            &id,
                            write.period_kind.as_db(),
                            &start,
                            &end,
                            &answers_json,
                            &ratings_json,
                            log.now
                        ],
                    )?;
                    let change_id = log.record(
                        tx,
                        CoachChangeAction::Written,
                        OwnedTable::Reviews,
                        &id,
                        &title,
                        None,
                    )?;
                    set_coach_mark(tx, OwnedTable::Reviews, &id, &change_id, true)?;
                    (id, change_id)
                }
                Some((id, _, _, _)) => {
                    let Some(snapshot) = snapshot_item(tx, OwnedTable::Reviews, &id)? else {
                        return Ok(Err(CoachTrainingRefusal::NotFound));
                    };
                    tx.execute(
                        "UPDATE TrainingReviews SET Skipped = 0, AnswersJson = ?1, \
                         RatingsJson = ?2, UpdatedAt = ?3 WHERE Id = ?4",
                        params![&answers_json, &ratings_json, log.now, &id],
                    )?;
                    let recorded =
                        log.record_changed(tx, OwnedTable::Reviews, &id, &title, &snapshot)?;
                    let change_id = match recorded {
                        Ok(change_id) => change_id,
                        Err(refusal) => return Ok(Err(refusal)),
                    };
                    (id, change_id)
                }
            };
            Ok(Ok(CoachTrainingDone {
                item: CoachReviewWritten {
                    id,
                    start_date: start,
                    end_date: end,
                    answers,
                    ratings,
                },
                change_id,
            }))
        })
        .await
    }
}

/// Where an answer named by text or number is.
enum QuestionAt {
    /// The review's own answer at this index.
    Answer(usize),
    /// A question the review does not hold yet: one of the plan's, or for a period without
    /// questions a heading of the answer's own (empty for the free answer).
    New(String),
}

/// Unless it is added, a second answer of one call would silently take the place of the first.
const RULE_ANSWERED_TWICE: BrokenRule =
    "Two answers of this call go to the same question: write them as one answer, or give each a \
     heading of its own when the plan asks no questions.";

const RULE_ANSWER_STORED: BrokenRule =
    "The review already holds another answer to this question: say with mode whether yours is \
     added to it ('add') or takes its place ('replace', after you read it whole with reviews).";
const RULE_RATED_TWICE: BrokenRule =
    "Two ratings of this call have the same label: give each label once.";

/// The answer a Coach write names: a 1-based number counts the plan's questions; a text matches a
/// question case-insensitively. For a period without questions no text or "1" names the free answer
/// the player's dialog has there, and any other text is a heading of its own.
fn resolve_question(
    answers: &[TrainingReviewAnswer],
    questions: &[String],
    named: &str,
) -> Option<QuestionAt> {
    let named = named.trim();
    let text = match named.parse::<usize>() {
        Ok(1) if questions.is_empty() => String::new(),
        Ok(number) => questions.get(number.checked_sub(1)?)?.clone(),
        _ => named.to_owned(),
    };
    let lower = text.to_lowercase();
    if let Some(index) = answers
        .iter()
        .position(|a| a.question.trim().to_lowercase() == lower)
    {
        return Some(QuestionAt::Answer(index));
    }
    if questions.is_empty() {
        return Some(QuestionAt::New(text));
    }
    questions
        .iter()
        .find(|q| q.trim().to_lowercase() == lower)
        .map(|q| QuestionAt::New(q.clone()))
}

/// Whether two plans say the same. A plan write gives every review question a new id, so the
/// questions are compared by their texts.
fn same_plan(before: &TrainingPlan, after: &TrainingPlan) -> bool {
    let same_questions = |a: &[TrainingReviewQuestion], b: &[TrainingReviewQuestion]| {
        a.iter().map(|q| &q.text).eq(b.iter().map(|q| &q.text))
    };
    before.goal == after.goal
        && before.note == after.note
        && before.first_weekday == after.first_weekday
        && before.areas == after.areas
        && same_questions(&before.weekly_questions, &after.weekly_questions)
        && same_questions(&before.monthly_questions, &after.monthly_questions)
}

/// A whole plan written over `plan` keeps the id of every area it names again (by name, case
/// ignored), so the tasks, sessions and materials of that area stay linked to it; only the areas
/// it leaves out are removed. A plan that names no activity at all keeps those of these areas too.
fn with_kept_area_ids(
    mut input: SaveTrainingPlanInput,
    plan: &TrainingPlan,
) -> SaveTrainingPlanInput {
    link_stored_areas(
        input
            .areas
            .iter_mut()
            .map(|area| (&mut area.id, area.name.as_str())),
        &plan.areas,
    );
    if input.areas.iter().all(|area| area.activities.is_empty()) {
        for area in &mut input.areas {
            if let Some(stored) = plan
                .areas
                .iter()
                .find(|one| Some(&one.id) == area.id.as_ref())
            {
                area.activities = stored.activities.clone();
            }
        }
    }
    input
}

const RULE_COMMENT: BrokenRule =
    "A task's comment is at most 2 KiB, what is stored included. Nothing was written.";
const RULE_SESSION_TEXT: BrokenRule =
    "A session's text is at most 2 KiB, what is stored included. Nothing was written.";
const RULE_MATERIAL_NOTE: BrokenRule =
    "A material's note is at most 2 KiB, what is stored included. Nothing was written.";
const RULE_ACTIVITY_TWICE: BrokenRule =
    "An activity belongs to one area only. Nothing was written: name each activity once.";
const RULE_PAST_TASK: BrokenRule =
    "A task is something to do from today on. Training the player already did is logged with \
     log_session; the plan of a past day stays as it was.";
const RULE_TICK_MINUTES: BrokenRule =
    "minutes are 1 to 1440, go only with done true, and not on a task Studio logged training for: \
     that training's minutes count. Nothing was written.";
const RULE_NOTE_TWICE: BrokenRule =
    "note replaces the plan's note and note_add adds to it: give only one of them.";
const RULE_NOTE_ADDED_TOO_LONG: BrokenRule =
    "The plan's note is at most 4 KiB, and with note_add it would be longer. Read it with \
     read_training_plan and agree with the player on a shorter note, then write that with note.";

/// The stored note with `added` as its last paragraph.
fn note_with(stored: String, added: &str) -> Result<String, CoachTrainingRefusal> {
    let added = added.trim();
    if added.is_empty() {
        return Ok(stored);
    }
    let note = match stored.trim_end() {
        "" => added.to_owned(),
        stored => format!("{stored}\n\n{added}"),
    };
    if note.len() > MAX_PLAN_NOTE_BYTES {
        return Err(CoachTrainingRefusal::Breaks(RULE_NOTE_ADDED_TOO_LONG));
    }
    Ok(note)
}

/// Takes `activities` from the areas that have them: an activity belongs to one area.
fn take_activities(areas: &mut [SaveTrainingAreaInput], activities: &[TrainingActivity]) {
    for area in areas {
        area.activities
            .retain(|activity| !activities.contains(activity));
    }
}

/// The whole plan a patch makes of `plan`. A name means the area that has it in the stored plan,
/// whatever the patch renames; only a name the stored plan does not have means the area an earlier
/// change of the patch gave it to.
fn patched_plan(
    plan: TrainingPlan,
    patch: CoachPlanPatch,
) -> Result<SaveTrainingPlanInput, CoachTrainingRefusal> {
    let mut areas: Vec<SaveTrainingAreaInput> = plan
        .areas
        .iter()
        .map(|area| SaveTrainingAreaInput {
            id: Some(area.id.clone()),
            name: area.name.clone(),
            weekly_target_minutes: area.weekly_target_minutes,
            activities: area.activities.clone(),
        })
        .collect();
    // `areas` keeps the order of `plan.areas` until the end, so one index means the same area in
    // both.
    let find = |areas: &[SaveTrainingAreaInput], name: &str| {
        let lower = name.trim().to_lowercase();
        let is_named = |area_name: &str| area_name.trim().to_lowercase() == lower;
        plan.areas
            .iter()
            .position(|a| is_named(&a.name))
            .or_else(|| areas.iter().position(|a| is_named(&a.name)))
            .ok_or(CoachTrainingRefusal::Invalid)
    };
    let mut renamed = HashSet::new();
    for change in patch.areas_change {
        let index = find(&areas, &change.name)?;
        if let Some(new_name) = change.new_name {
            areas[index].name = new_name;
            renamed.insert(index);
        }
        if let Some(target) = change.weekly_target_minutes {
            areas[index].weekly_target_minutes = target;
        }
        if let Some(activities) = change.activities {
            take_activities(&mut areas, &activities);
            areas[index].activities = activities;
        }
    }
    let mut removed = HashSet::new();
    for name in patch.areas_remove {
        let index = find(&areas, &name)?;
        if renamed.contains(&index) {
            return Err(CoachTrainingRefusal::AreaRenamedAndRemoved);
        }
        removed.insert(index);
    }
    let mut areas: Vec<_> = areas
        .into_iter()
        .enumerate()
        .filter(|(index, _)| !removed.contains(index))
        .map(|(_, area)| area)
        .collect();
    for added in &patch.areas_add {
        take_activities(&mut areas, &added.activities);
    }
    areas.extend(
        patch
            .areas_add
            .into_iter()
            .map(|area| SaveTrainingAreaInput { id: None, ..area }),
    );
    let texts = |questions: &[super::TrainingReviewQuestion]| {
        questions.iter().map(|q| q.text.clone()).collect::<Vec<_>>()
    };
    let note = match (patch.note, patch.note_add) {
        (Some(_), Some(_)) => return Err(CoachTrainingRefusal::Breaks(RULE_NOTE_TWICE)),
        (Some(note), None) => note,
        (None, Some(added)) => note_with(plan.note, &added)?,
        (None, None) => plan.note,
    };
    Ok(SaveTrainingPlanInput {
        goal: patch.goal.unwrap_or(plan.goal),
        note,
        first_weekday: patch.first_weekday.unwrap_or(plan.first_weekday),
        areas,
        weekly_questions: patch
            .weekly_questions
            .unwrap_or_else(|| texts(&plan.weekly_questions)),
        monthly_questions: patch
            .monthly_questions
            .unwrap_or_else(|| texts(&plan.monthly_questions)),
    })
}

// ---------------------------------------------------------------------------
// Undo
// ---------------------------------------------------------------------------

/// Snapshot key of a material change that replaced the material's text (D-files): the key its
/// replaced file is kept under in the material file store.
pub(crate) const MATERIAL_UNDO_KEY: &str = "_undoKey";

/// The kept-file key of a material change that replaced the text; `None` for any other change.
pub(crate) fn material_undo_key(previous_row: Option<&str>) -> Option<String> {
    let row: Value = serde_json::from_str(previous_row?).ok()?;
    row.get(MATERIAL_UNDO_KEY)?.as_str().map(str::to_owned)
}

/// The mark of an item: `None` when the item is missing, `Some(None)` when unmarked.
fn item_mark(
    conn: &Connection,
    table: OwnedTable,
    id: &str,
) -> rusqlite::Result<Option<Option<String>>> {
    let sql = format!(
        "SELECT CoachChangeId FROM {} WHERE {}",
        table.table(),
        table.where_id()
    );
    match table {
        OwnedTable::Plan => conn.query_row(&sql, [], |row| row.get(0)).optional(),
        _ => conn.query_row(&sql, [id], |row| row.get(0)).optional(),
    }
}

/// Undoes a Coach training change inside the caller's transaction (the material `written`
/// change stays with `undo_coach_material`).
pub(super) fn undo_training_change(
    conn: &Connection,
    record: &StoredCoachChangeRow,
    change_id: &str,
) -> Result<(), UndoStop> {
    let table = check_undoable(conn, record, change_id)?;
    Ok(restore_training_change(conn, record, change_id, table)?)
}

/// Whether a Coach training change can still be undone, without changing anything: the item
/// still carries the change's mark (or, for a delete, is still absent) and no later change of it
/// is live.
pub(super) fn check_undoable(
    conn: &Connection,
    record: &StoredCoachChangeRow,
    change_id: &str,
) -> Result<OwnedTable, UndoStop> {
    let Some(table) = OwnedTable::of_kind(record.kind) else {
        return Err(corrupt(change_id, "not a training item").into());
    };
    let mark = item_mark(conn, table, &record.entry_id)?;
    let as_the_coach_left_it = match record.action {
        CoachChangeAction::Written | CoachChangeAction::Changed => {
            matches!(&mark, Some(Some(mark)) if mark == change_id)
        }
        CoachChangeAction::Deleted => mark.is_none(),
        CoachChangeAction::Archived
        | CoachChangeAction::Focused
        | CoachChangeAction::Unfocused
        | CoachChangeAction::Restored => {
            return Err(corrupt(change_id, "not a change of a training item").into())
        }
    };
    ensure_as_left(conn, record, as_the_coach_left_it, mark.as_ref())?;
    Ok(table)
}

fn restore_training_change(
    conn: &Connection,
    record: &StoredCoachChangeRow,
    change_id: &str,
    table: OwnedTable,
) -> Result<(), StoreOpError<NotebookError>> {
    match (record.action, table) {
        (CoachChangeAction::Written, OwnedTable::Plan) => {
            conn.execute("DELETE FROM TrainingPlan WHERE Id = 1", [])?;
            conn.execute("DELETE FROM TrainingAreas", [])?;
            conn.execute("DELETE FROM TrainingReviewQuestions", [])?;
        }
        (CoachChangeAction::Written, OwnedTable::Materials) => {
            return Err(corrupt(change_id, "material creation outside its undo"));
        }
        (CoachChangeAction::Written, OwnedTable::SessionNotes) => {
            super::training::delete_session_note_tx(conn, &record.entry_id, undo_now())?;
        }
        (CoachChangeAction::Written, _) => {
            if table == OwnedTable::Tasks {
                // What the task gave its untouched automatic entries goes with it.
                auto_log::detach_notes_of_other_activities(
                    conn,
                    &record.entry_id,
                    None,
                    &BTreeSet::new(),
                )?;
            }
            // The other entries of a task lose their link through the foreign key.
            conn.execute(
                &format!("DELETE FROM {} WHERE Id = ?1", table.table()),
                [&record.entry_id],
            )?;
        }
        (CoachChangeAction::Changed | CoachChangeAction::Deleted, OwnedTable::Plan) => {
            let snapshot: Value = record
                .previous_row
                .as_deref()
                .and_then(|raw| serde_json::from_str(raw).ok())
                .ok_or_else(|| corrupt(change_id, "no readable plan snapshot"))?;
            restore_plan(conn, &snapshot, change_id)?;
        }
        (CoachChangeAction::Changed | CoachChangeAction::Deleted, _) => {
            let mut snapshot: Map<String, Value> = record
                .previous_row
                .as_deref()
                .and_then(|raw| serde_json::from_str(raw).ok())
                .ok_or_else(|| corrupt(change_id, "no readable snapshot"))?;
            if snapshot.get("Id").and_then(Value::as_str) != Some(record.entry_id.as_str()) {
                return Err(corrupt(change_id, "snapshot is of another item"));
            }
            drop_missing_refs(conn, &mut snapshot)?;
            let attached = snapshot.remove(ATTACHED_NOTES_KEY);
            let logged = snapshot.remove(LOGGED_SESSIONS_KEY);
            // The task an entry counted toward before the undo, whose progress may change.
            let task_before: Option<String> = if table == OwnedTable::SessionNotes {
                conn.query_row(
                    "SELECT TaskId FROM TrainingSessionNotes WHERE Id = ?1",
                    [&record.entry_id],
                    |row| row.get(0),
                )
                .optional()?
                .flatten()
            } else {
                None
            };
            if table == OwnedTable::SessionNotes {
                keep_grown_minutes(conn, &record.entry_id, &mut snapshot)?;
            }
            restore_row(conn, table.table(), "Id", &snapshot, change_id)?;
            if table == OwnedTable::Materials && record.action == CoachChangeAction::Deleted {
                relink(conn, &snapshot, Links::OfMaterial, change_id)?;
            }
            let now = undo_now();
            match table {
                OwnedTable::Tasks => {
                    relink_task_notes(conn, &record.entry_id, attached.as_ref(), now)?;
                }
                OwnedTable::SessionNotes => {
                    for session in strings_of(logged.as_ref()) {
                        auto_log::reconnect_session(conn, session, &record.entry_id)?;
                    }
                    let task_after = snapshot.get("TaskId").and_then(Value::as_str);
                    auto_log::refresh_task_progress(
                        conn,
                        task_before.as_deref().into_iter().chain(task_after),
                        now,
                    )?;
                }
                _ => {}
            }
        }
        (
            CoachChangeAction::Archived
            | CoachChangeAction::Focused
            | CoachChangeAction::Unfocused
            | CoachChangeAction::Restored,
            _,
        ) => unreachable!("refused above"),
    }
    Ok(())
}

/// The strings of a JSON list in a snapshot; none when the snapshot has no such list.
fn strings_of(list: Option<&Value>) -> impl Iterator<Item = &str> {
    list.and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
}

/// The time an undo stamps on a task whose tick it recomputes, and on the entries it attaches.
fn undo_now() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// Puts the minutes and exercises an automatic entry has now into the `snapshot` about to be
/// restored, when they are the ones Studio wrote: the change being undone did not set them, and the
/// session may have gone on since.
fn keep_grown_minutes(
    conn: &Connection,
    note_id: &str,
    snapshot: &mut Map<String, Value>,
) -> rusqlite::Result<()> {
    if auto_log::follows_its_session(conn, note_id)? {
        if let Some(current) = snapshot_item(conn, OwnedTable::SessionNotes, note_id)? {
            for column in ["Minutes", "Exercises"] {
                if let Some(value) = current.get(column) {
                    snapshot.insert(column.to_owned(), value.clone());
                }
            }
        }
    }
    Ok(())
}

/// After a task's row was put back: its entries on another day leave it, the entries the snapshot
/// names come back when they still exist on its day and count toward no other task (#21), entries
/// attached since for a trainer it no longer names leave it, and its tick is recomputed.
fn relink_task_notes(
    conn: &Connection,
    task_id: &str,
    attached: Option<&Value>,
    now: i64,
) -> rusqlite::Result<()> {
    let Some(task) = fetch_task(conn, task_id)? else {
        return Ok(());
    };
    let date = task.date;
    // A snapshot from before the ids were kept names none and says nothing about its entries.
    let named: BTreeSet<&str> = strings_of(attached).collect();
    if attached.is_some() {
        // Before the day, as in `update_task_tx`: a wrong trainer's entries go without its area.
        auto_log::detach_notes_of_other_activities(conn, task_id, task.activity, &named)?;
    }
    detach_notes_off_date(conn, task_id, &date)?;
    for note_id in named {
        let relinked = conn.execute(
            "UPDATE TrainingSessionNotes SET TaskId = ?1 \
             WHERE Id = ?2 AND TaskId IS NULL AND Date = ?3",
            params![task_id, note_id, date],
        )?;
        if relinked > 0 && auto_log::is_untouched(conn, note_id)? {
            auto_log::replace_task_refs(conn, note_id)?;
        }
    }
    auto_log::refresh_task_progress(conn, [task_id], now)?;
    if let Some(activity) = task.activity {
        auto_log::attach_untouched_entries(conn, activity, &date, now)?;
    }
    Ok(())
}

/// SQL: whether a training change can still be undone (beside "no later live change"), and the
/// day it falls on. `c` is the `CoachChanges` row.
pub(super) const TRAINING_CAN_UNDO_SQL: &str = "\
    (c.EntryKind IN ('plan', 'task', 'event', 'sessionNote', 'review', 'puzzleNote', \
        'keptMove') \
     OR (c.EntryKind = 'material' AND c.Action IN ('changed', 'deleted'))) \
    AND CASE c.Action \
        WHEN 'deleted' THEN NOT EXISTS ( \
            SELECT 1 FROM TrainingTasks WHERE c.EntryKind = 'task' AND Id = c.EntryId \
            UNION ALL SELECT 1 FROM CalendarEvents WHERE c.EntryKind = 'event' AND Id = c.EntryId \
            UNION ALL SELECT 1 FROM TrainingSessionNotes \
                WHERE c.EntryKind = 'sessionNote' AND Id = c.EntryId \
            UNION ALL SELECT 1 FROM TrainingMaterials \
                WHERE c.EntryKind = 'material' AND Id = c.EntryId \
            UNION ALL SELECT 1 FROM PuzzleNotes \
                WHERE c.EntryKind = 'puzzleNote' AND Id = c.EntryId \
            UNION ALL SELECT 1 FROM KeptRepertoireMoves \
                WHERE c.EntryKind = 'keptMove' AND Id = c.EntryId) \
        ELSE COALESCE(( \
            SELECT CoachChangeId FROM TrainingTasks WHERE c.EntryKind = 'task' AND Id = c.EntryId \
            UNION ALL SELECT CoachChangeId FROM CalendarEvents \
                WHERE c.EntryKind = 'event' AND Id = c.EntryId \
            UNION ALL SELECT CoachChangeId FROM TrainingSessionNotes \
                WHERE c.EntryKind = 'sessionNote' AND Id = c.EntryId \
            UNION ALL SELECT CoachChangeId FROM TrainingReviews \
                WHERE c.EntryKind = 'review' AND Id = c.EntryId \
            UNION ALL SELECT CoachChangeId FROM TrainingMaterials \
                WHERE c.EntryKind = 'material' AND Id = c.EntryId \
            UNION ALL SELECT CoachChangeId FROM PuzzleNotes \
                WHERE c.EntryKind = 'puzzleNote' AND Id = c.EntryId \
            UNION ALL SELECT CoachChangeId FROM KeptRepertoireMoves \
                WHERE c.EntryKind = 'keptMove' AND Id = c.EntryId \
            UNION ALL SELECT CoachChangeId FROM TrainingPlan \
                WHERE c.EntryKind = 'plan' AND Id = 1), '') = c.Id \
    END";

pub(super) const TRAINING_ENTRY_DATE_SQL: &str = "\
    CASE c.EntryKind \
        WHEN 'task' THEN COALESCE( \
            (SELECT Date FROM TrainingTasks WHERE Id = c.EntryId), \
            json_extract(c.PreviousRow, '$.Date')) \
        WHEN 'sessionNote' THEN COALESCE( \
            (SELECT Date FROM TrainingSessionNotes WHERE Id = c.EntryId), \
            json_extract(c.PreviousRow, '$.Date')) \
        WHEN 'event' THEN COALESCE( \
            (SELECT StartDate FROM CalendarEvents WHERE Id = c.EntryId), \
            json_extract(c.PreviousRow, '$.StartDate')) \
        WHEN 'review' THEN COALESCE( \
            (SELECT StartDate FROM TrainingReviews WHERE Id = c.EntryId), \
            json_extract(c.PreviousRow, '$.StartDate')) \
        ELSE NULL \
    END";

#[cfg(test)]
mod tests {
    use super::super::{
        calendar::{
            CalendarEvent, CalendarEventKind, CalendarRangeQuery, CreateTrainingTasksInput,
            UpdateTrainingTaskInput,
        },
        tests::{test_store, test_store_on},
        CoachChangeRecord, CoachUndoReason, CoachWriteEntryInput, CreateTrainingReviewInput,
        CreateTrainingSessionNoteInput, NotebookEntryKind, SkipTrainingReviewInput, TrainingArea,
        UpdateTrainingReviewInput,
    };
    use super::*;
    use crate::coach::notebook::EditBase;

    const TURN: &str = "turn-training";

    fn d(raw: &str) -> NaiveDate {
        NaiveDate::parse_from_str(raw, "%Y-%m-%d").unwrap()
    }

    fn day(date: &str) -> CalendarRangeQuery {
        CalendarRangeQuery {
            start_date: date.into(),
            end_date: date.into(),
        }
    }

    async fn change_of(store: &Arc<NotebookStore>, id: &str) -> CoachChangeRecord {
        store
            .list_coach_changes(None)
            .await
            .unwrap()
            .into_iter()
            .find(|c| c.id == id)
            .unwrap()
    }

    async fn add_task(store: &Arc<NotebookStore>, title: &str) -> CoachTrainingDone<TrainingTask> {
        store
            .coach_add_task(
                TURN.into(),
                "2026-12-17".into(),
                title.into(),
                Some(30),
                None,
                None,
                None,
                None,
            )
            .await
            .unwrap()
            .unwrap()
    }

    async fn player_task(store: &Arc<NotebookStore>, title: &str) -> TrainingTask {
        store
            .create_tasks(CreateTrainingTasksInput {
                games: None,
                date: "2026-12-17".into(),
                title: title.into(),
                minutes: Some(45),
                area_id: None,
                material_id: None,
                repeat: None,
                activity: None,
            })
            .await
            .unwrap()
            .remove(0)
    }

    #[tokio::test]
    async fn the_coach_puts_no_task_on_a_past_day() {
        let (store, _dir) = test_store().await;
        let yesterday = "2026-11-27";
        let added = store
            .coach_add_task(
                TURN.into(),
                yesterday.into(),
                "Caro-Kann".into(),
                Some(10),
                None,
                None,
                None,
                None,
            )
            .await
            .unwrap();
        assert!(matches!(
            added,
            Err(CoachTrainingRefusal::Breaks(RULE_PAST_TASK))
        ));
        let task = add_task(&store, "Caro-Kann").await.item;
        let patch = |date: &str| CoachTaskPatch {
            date: Some(date.into()),
            ..Default::default()
        };
        let moved = store
            .coach_change_task(TURN.into(), task.id.clone(), patch(yesterday), true)
            .await
            .unwrap();
        assert!(matches!(
            moved,
            Err(CoachTrainingRefusal::Breaks(RULE_PAST_TASK))
        ));
        let today = store
            .coach_change_task(TURN.into(), task.id, patch("2026-11-28"), true)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(today.item.date, "2026-11-28");
    }

    fn plan_input(goal: &str, areas: &[&str]) -> SaveTrainingPlanInput {
        SaveTrainingPlanInput {
            goal: goal.into(),
            note: String::new(),
            first_weekday: 1,
            areas: areas
                .iter()
                .map(|name| SaveTrainingAreaInput {
                    id: None,
                    name: (*name).into(),
                    weekly_target_minutes: Some(60),
                    activities: Vec::new(),
                })
                .collect(),
            weekly_questions: vec!["What went well?".into(), "What next?".into()],
            monthly_questions: vec![],
        }
    }

    fn week_answer(question: &str, answer: &str, mode: CoachTextMode) -> CoachReviewWrite {
        CoachReviewWrite {
            period_kind: TrainingReviewPeriodKind::Week,
            date: "2026-12-10".into(),
            answers: vec![CoachReviewAnswer {
                question: question.into(),
                answer: answer.into(),
                mode: Some(mode),
            }],
            ratings: vec![],
        }
    }

    #[test]
    fn review_periods_follow_the_first_weekday_and_the_calendar_month() {
        let week = TrainingReviewPeriodKind::Week;
        // 2026-12-10 is a Thursday.
        assert_eq!(
            review_period(week, d("2026-12-10"), 1),
            (d("2026-12-07"), d("2026-12-13"))
        );
        assert_eq!(
            review_period(week, d("2026-12-10"), 4),
            (d("2026-12-10"), d("2026-12-16"))
        );
        assert_eq!(
            review_period(week, d("2026-12-10"), 7),
            (d("2026-12-06"), d("2026-12-12"))
        );
        let month = TrainingReviewPeriodKind::Month;
        assert_eq!(
            review_period(month, d("2026-12-10"), 1),
            (d("2026-12-01"), d("2026-12-31"))
        );
        assert_eq!(
            review_period(month, d("2028-02-10"), 1),
            (d("2028-02-01"), d("2028-02-29"))
        );
    }

    #[tokio::test]
    async fn an_added_task_is_the_coachs_and_its_undo_deletes_it() {
        let (store, _dir) = test_store().await;
        let done = add_task(&store, "Calculation").await;
        assert!(done.item.coach_written);
        let change = change_of(&store, &done.change_id).await;
        assert_eq!(change.entry_kind, CoachChangeKind::Task);
        assert_eq!(change.entry_date.as_deref(), Some("2026-12-17"));
        assert!(change.can_undo);
        store
            .undo_coach_change(done.change_id.clone())
            .await
            .unwrap();
        assert!(store
            .list_calendar(day("2026-12-17"))
            .await
            .unwrap()
            .tasks
            .is_empty());
    }

    #[tokio::test]
    async fn a_player_edit_makes_the_task_the_players_for_good() {
        let (store, _dir) = test_store().await;
        let done = add_task(&store, "Calculation").await;
        store
            .update_task(
                UpdateTrainingTaskInput {
                    games: None,
                    id: done.item.id.clone(),
                    date: "2026-12-18".into(),
                    title: "Calculation (mine)".into(),
                    minutes: Some(30),
                    area_id: None,
                    material_id: None,
                    activity: None,
                },
                EditBase::Replace,
            )
            .await
            .unwrap();
        assert!(!change_of(&store, &done.change_id).await.can_undo);
        assert!(store
            .undo_coach_change(done.change_id.clone())
            .await
            .is_err());
        // Minutes it cannot take are refused in words.
        for (done_now, minutes) in [(true, 0), (true, 1441), (false, 20)] {
            let refused = store
                .coach_tick_task(TURN.into(), done.item.id.clone(), done_now, Some(minutes))
                .await
                .unwrap();
            assert!(
                matches!(
                    refused,
                    Err(CoachTrainingRefusal::Breaks(RULE_TICK_MINUTES))
                ),
                "{done_now} {minutes}"
            );
        }
        // A tick needs no agreement and does not hand the task back to the Coach.
        let ticked = store
            .coach_tick_task(TURN.into(), done.item.id.clone(), true, None)
            .await
            .unwrap()
            .unwrap();
        assert!(!ticked.item.coach_written);
        let refused = store
            .coach_change_task(
                TURN.into(),
                done.item.id.clone(),
                CoachTaskPatch::default(),
                false,
            )
            .await
            .unwrap();
        assert_eq!(refused, Err(CoachTrainingRefusal::PlayersItem));
    }

    #[tokio::test]
    async fn a_changed_player_task_is_restored_by_undo_and_stays_the_players() {
        let (store, _dir) = test_store().await;
        let created = player_task(&store, "Endgames").await;
        let changed = store
            .coach_change_task(
                TURN.into(),
                created.id.clone(),
                CoachTaskPatch {
                    date: Some("2026-12-19".into()),
                    minutes: Some(Some(30)),
                    ..CoachTaskPatch::default()
                },
                true,
            )
            .await
            .unwrap()
            .unwrap();
        assert_eq!(changed.item.date, "2026-12-19");
        assert!(
            !changed.item.coach_written,
            "a change keeps the player as writer"
        );
        store.undo_coach_change(changed.change_id).await.unwrap();
        let restored = store
            .list_calendar(day("2026-12-17"))
            .await
            .unwrap()
            .tasks
            .remove(0);
        assert_eq!(restored.minutes, Some(45));
        assert_eq!(restored.title, "Endgames");
        assert!(!restored.coach_written);
    }

    #[tokio::test]
    async fn a_deleted_date_comes_back_with_its_id() {
        let (store, _dir) = test_store().await;
        let event = store
            .create_event(CalendarEventInput {
                kind: CalendarEventKind::Club,
                title: "Club evening".into(),
                start_date: "2026-12-16".into(),
                end_date: "2026-12-16".into(),
                start_time: Some("19:30".into()),
                end_time: None,
                location: String::new(),
                note: String::new(),
                repeat_weekly: true,
                repeat_until: None,
                skipped_days: Vec::new(),
            })
            .await
            .unwrap();
        let refused = store
            .coach_delete_item(TURN.into(), CoachChangeKind::Event, event.id.clone(), false)
            .await
            .unwrap();
        assert_eq!(refused, Err(CoachTrainingRefusal::PlayersItem));
        let deleted = store
            .coach_delete_item(TURN.into(), CoachChangeKind::Event, event.id.clone(), true)
            .await
            .unwrap()
            .unwrap();
        let change = change_of(&store, &deleted.change_id).await;
        assert_eq!(change.action, CoachChangeAction::Deleted);
        assert_eq!(change.entry_date.as_deref(), Some("2026-12-16"));
        assert!(change.can_undo);
        let outcome = store.undo_coach_turn_for_test(TURN).await.unwrap();
        assert_eq!(outcome.undone(), 1);
        let back = store.list_calendar(day("2026-12-16")).await.unwrap();
        assert_eq!(back.events[0].id, event.id);
        assert!(back.events[0].repeat_weekly);
    }

    /// Why a training change is not undone: a later change of the Coach by its id, or the player.
    #[tokio::test]
    async fn a_task_change_names_the_later_one_or_the_player() {
        let (store, _dir) = test_store().await;
        let task = player_task(&store, "Tactics").await;
        let mut changes = Vec::new();
        for text in ["Slow down.", "Count to ten."] {
            let done = store
                .coach_comment_task(
                    TURN.into(),
                    task.id.clone(),
                    text.into(),
                    CoachTextMode::Add,
                    false,
                )
                .await
                .unwrap()
                .unwrap();
            changes.push(done.change_id);
        }
        assert_eq!(
            store.try_undo_coach_change(changes[0].clone()).await,
            Ok(Err(CoachUndoReason::LaterCoachChange(changes[1].clone())))
        );
        store
            .set_task_comment(task.id, "Mine".into(), EditBase::Replace)
            .await
            .unwrap();
        assert_eq!(
            store.try_undo_coach_change(changes[1].clone()).await,
            Ok(Err(CoachUndoReason::ChangedByPlayer))
        );
    }

    /// f-20261211-10: a comment saved from a field opened before the Coach added to it is refused,
    /// the Coach's addition stays, and a save based on the stored task goes through.
    #[tokio::test]
    async fn a_comment_save_based_on_an_older_task_keeps_the_coach_addition() {
        let (store, _dir) = test_store().await;
        let task = player_task(&store, "Tactics").await;
        let opened = EditBase::Loaded {
            updated_at: task.updated_at,
        };
        let added = store
            .coach_comment_task(
                TURN.into(),
                task.id.clone(),
                "Slow down on move 20.".into(),
                CoachTextMode::Add,
                false,
            )
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            store
                .set_task_comment(task.id.clone(), "Too fast.".into(), opened)
                .await,
            Err(NotebookError::Conflict)
        );
        // Nothing was written: the Coach's comment and its stamp stay, and the Coach's change can
        // still be undone (no player write was marked).
        let range = store.list_calendar(day(&task.date)).await.unwrap();
        assert_eq!(range.tasks[0].comment, "Slow down on move 20.");
        assert_eq!(range.tasks[0].updated_at, added.item.updated_at);
        assert!(change_of(&store, &added.change_id).await.can_undo);
        let stored = EditBase::Loaded {
            updated_at: added.item.updated_at,
        };
        assert_eq!(
            store
                .set_task_comment(task.id, "Slow down on move 20. Mine".into(), stored)
                .await
                .unwrap()
                .comment,
            "Slow down on move 20. Mine"
        );
    }

    #[tokio::test]
    async fn a_comment_is_added_freely_and_replaced_only_with_agreement() {
        let (store, _dir) = test_store().await;
        let task = player_task(&store, "Tactics").await;
        store
            .set_task_comment(task.id.clone(), "Too fast.".into(), EditBase::Replace)
            .await
            .unwrap();
        let added = store
            .coach_comment_task(
                TURN.into(),
                task.id.clone(),
                "Slow down on move 20.".into(),
                CoachTextMode::Add,
                false,
            )
            .await
            .unwrap()
            .unwrap();
        assert_eq!(added.item.comment, "Too fast.\nSlow down on move 20.");
        let refused = store
            .coach_comment_task(
                TURN.into(),
                task.id,
                "New.".into(),
                CoachTextMode::Replace,
                false,
            )
            .await
            .unwrap();
        assert_eq!(refused, Err(CoachTrainingRefusal::PlayersItem));
    }

    /// The ids of a task, a session and a material, in the order of `AREA_LINK_TABLES`.
    type Linked = [String; 3];

    async fn link_items(store: &Arc<NotebookStore>, area: &str) -> Linked {
        let task = player_task(store, "Puzzles").await.id;
        let session = store
            .create_session_note(CreateTrainingSessionNoteInput {
                date: "2026-12-17".into(),
                minutes: 30,
                area_id: None,
                material_id: None,
                text: String::new(),
                task_id: None,
            })
            .await
            .unwrap()
            .id;
        let material = store
            .create_material(super::super::CreateTrainingMaterialInput {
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
            .unwrap()
            .id;
        let linked = [task, session, material];
        set_area(store, &linked, Some(area)).await;
        linked
    }

    async fn set_area(store: &Arc<NotebookStore>, linked: &Linked, area: Option<&str>) {
        let (linked, area) = (linked.clone(), area.map(str::to_owned));
        store
            .run_db("test", move |open, _, _| {
                for (table, id) in AREA_LINK_TABLES.iter().zip(&linked) {
                    open.connection.execute(
                        &format!("UPDATE {table} SET AreaId = ?1 WHERE Id = ?2"),
                        params![&area, id],
                    )?;
                }
                Ok(())
            })
            .await
            .unwrap();
    }

    async fn areas_of(store: &Arc<NotebookStore>, linked: &Linked) -> [Option<String>; 3] {
        let linked = linked.clone();
        store
            .run_db("test", move |open, _, _| {
                let mut areas = [None, None, None];
                for (index, table) in AREA_LINK_TABLES.iter().enumerate() {
                    areas[index] = open.connection.query_row(
                        &format!("SELECT AreaId FROM {table} WHERE Id = ?1"),
                        [&linked[index]],
                        |row| row.get(0),
                    )?;
                }
                Ok(areas)
            })
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn a_plan_record_without_links_restores_the_area_and_a_damaged_one_is_refused() {
        for (damage, restored) in [
            // Written before the links were kept.
            (
                "json_remove(PreviousRow, '$.areas[0]._TrainingTasks', \
                 '$.areas[0]._TrainingSessionNotes', '$.areas[0]._TrainingMaterials')",
                true,
            ),
            (
                "json_remove(PreviousRow, '$.areas[0]._TrainingTasks')",
                false,
            ),
            (
                "json_set(PreviousRow, '$.areas[0]._TrainingTasks', json('[1]'))",
                false,
            ),
        ] {
            let (store, _dir) = test_store().await;
            let plan = store
                .save_training_plan(plan_input("Goal", &["Tactics"]), EditBase::Replace)
                .await
                .unwrap();
            let linked = link_items(&store, &plan.areas[0].id).await;
            let removed = store
                .coach_write_plan(
                    TURN.into(),
                    CoachPlanWrite::Patch(CoachPlanPatch {
                        areas_remove: vec!["Tactics".into()],
                        ..CoachPlanPatch::default()
                    }),
                    true,
                )
                .await
                .unwrap()
                .unwrap();
            store
                .run_db("test", move |open, _, _| {
                    open.connection.execute(
                        &format!("UPDATE CoachChanges SET PreviousRow = {damage}"),
                        [],
                    )?;
                    Ok(())
                })
                .await
                .unwrap();
            let undone = store.undo_coach_change(removed.change_id).await;
            assert_eq!(undone.is_ok(), restored, "{damage}");
            let areas = store.get_training_plan().await.unwrap().plan.unwrap().areas;
            assert_eq!(areas.len(), usize::from(restored), "{damage}");
            assert_eq!(areas_of(&store, &linked).await, [None, None, None]);
        }
    }

    /// The areas a patch leaves of Tactics (`id-0`), Calculation (`id-1`) and Endgames (`id-2`),
    /// as `id name`.
    fn patched_areas(
        changes: &[(&str, &str)],
        remove: &[&str],
    ) -> Result<Vec<String>, CoachTrainingRefusal> {
        let areas = ["Tactics", "Calculation", "Endgames"]
            .iter()
            .enumerate()
            .map(|(index, name)| TrainingArea {
                id: format!("id-{index}"),
                name: (*name).into(),
                weekly_target_minutes: None,
                activities: Vec::new(),
                sort_order: index as u32,
            })
            .collect();
        let plan = TrainingPlan {
            goal: String::new(),
            note: String::new(),
            first_weekday: 1,
            areas,
            weekly_questions: vec![],
            monthly_questions: vec![],
            created_at: 0.0,
            updated_at: 0.0,
        };
        let patch = CoachPlanPatch {
            areas_change: changes
                .iter()
                .map(|(name, new_name)| CoachAreaChange {
                    name: (*name).into(),
                    new_name: Some((*new_name).into()),
                    weekly_target_minutes: None,
                    activities: None,
                })
                .collect(),
            areas_remove: remove.iter().map(|name| (*name).into()).collect(),
            ..CoachPlanPatch::default()
        };
        Ok(patched_plan(plan, patch)?
            .areas
            .into_iter()
            .map(|area| format!("{} {}", area.id.unwrap(), area.name))
            .collect())
    }

    #[test]
    fn a_patch_names_the_areas_of_the_stored_plan() {
        assert_eq!(
            patched_areas(&[("Tactics", "Calculation")], &["calculation"]).unwrap(),
            ["id-0 Calculation", "id-2 Endgames"],
            "the old Calculation goes, not the renamed Tactics"
        );
        assert_eq!(
            patched_areas(
                &[("Tactics", "Calculation"), ("Calculation", "Tactics")],
                &[]
            )
            .unwrap(),
            ["id-0 Calculation", "id-1 Tactics", "id-2 Endgames"],
            "two areas swap their names"
        );
        assert_eq!(
            patched_areas(&[("Tactics", "Puzzles"), ("Puzzles", "Motifs")], &[]).unwrap(),
            ["id-0 Motifs", "id-1 Calculation", "id-2 Endgames"],
            "a name only the patch gave means the area it gave it to"
        );
        for remove in ["Tactics", "Puzzles"] {
            assert_eq!(
                patched_areas(&[("Tactics", "Puzzles")], &[remove]),
                Err(CoachTrainingRefusal::AreaRenamedAndRemoved)
            );
        }
        assert_eq!(
            patched_areas(&[], &["Tactics", "tactics"]).unwrap(),
            ["id-1 Calculation", "id-2 Endgames"],
            "an area named twice is removed once"
        );
        assert_eq!(
            patched_areas(&[], &["Openings"]),
            Err(CoachTrainingRefusal::Invalid)
        );
    }

    #[tokio::test]
    async fn the_plan_is_created_patched_and_undone_step_by_step() {
        let (store, _dir) = test_store().await;
        let created = store
            .coach_write_plan(
                TURN.into(),
                CoachPlanWrite::Create(plan_input("Reach 1800", &["Tactics", "Endgames"])),
                false,
            )
            .await
            .unwrap()
            .unwrap();
        let tactics = created.item.plan.areas[0].id.clone();
        let endgames = created.item.plan.areas[1].id.clone();
        let linked = link_items(&store, &tactics).await;
        let moved = link_items(&store, &tactics).await;
        let unlinked = link_items(&store, &endgames).await;
        let patched = store
            .coach_write_plan(
                "turn-3".into(),
                CoachPlanWrite::Patch(CoachPlanPatch {
                    areas_remove: vec!["tactics".into()],
                    areas_change: vec![CoachAreaChange {
                        name: "Endgames".into(),
                        new_name: None,
                        weekly_target_minutes: Some(Some(90)),
                        activities: None,
                    }],
                    ..CoachPlanPatch::default()
                }),
                false,
            )
            .await
            .unwrap()
            .unwrap();
        assert_eq!(patched.item.plan.areas.len(), 1);
        assert_eq!(patched.item.plan.areas[0].weekly_target_minutes, Some(90));
        assert_eq!(areas_of(&store, &linked).await, [None, None, None]);
        set_area(&store, &moved, Some(&endgames)).await;
        set_area(&store, &unlinked, None).await;
        store.undo_coach_change(patched.change_id).await.unwrap();
        let plan = store.get_training_plan().await.unwrap().plan.unwrap();
        assert_eq!(plan.areas.len(), 2);
        assert_eq!(plan.areas[0].id, tactics, "areas come back with their ids");
        let of = |area: &str| [(); 3].map(|()| Some(area.to_owned()));
        assert_eq!(
            areas_of(&store, &linked).await,
            of(&tactics),
            "the task, the session and the material are linked again"
        );
        assert_eq!(
            areas_of(&store, &moved).await,
            of(&endgames),
            "an area given since stays"
        );
        assert_eq!(
            areas_of(&store, &unlinked).await,
            [None, None, None],
            "a link to a kept area taken away since stays away"
        );
        store.undo_coach_change(created.change_id).await.unwrap();
        assert!(store.get_training_plan().await.unwrap().plan.is_none());
        // A plan the player saved is patched only with agreement.
        store
            .save_training_plan(plan_input("Mine", &["Openings"]), EditBase::Replace)
            .await
            .unwrap();
        let refused = store
            .coach_write_plan(
                "turn-4".into(),
                CoachPlanWrite::Patch(CoachPlanPatch {
                    goal: Some("Other".into()),
                    ..CoachPlanPatch::default()
                }),
                false,
            )
            .await
            .unwrap();
        assert_eq!(refused, Err(CoachTrainingRefusal::PlayersItem));
    }

    #[tokio::test]
    async fn a_review_is_saved_from_the_conversation_and_keeps_the_players_answers() {
        let (store, _dir) = test_store().await;
        store
            .save_training_plan(plan_input("Goal", &["Tactics"]), EditBase::Replace)
            .await
            .unwrap();
        let written = store
            .coach_write_review(
                TURN.into(),
                week_answer("2", "Clock management.", CoachTextMode::Replace),
                false,
            )
            .await
            .unwrap()
            .unwrap();
        assert_eq!(written.item.start_date, "2026-12-07");
        assert_eq!(written.item.answers.len(), 2);
        assert_eq!(written.item.answers[0].answer, "");
        assert_eq!(written.item.answers[1].writer, NotebookEntryWriter::Coach);
        let review = store
            .list_training_reviews_by_kind(TrainingReviewPeriodKind::Week, 4)
            .await
            .unwrap()
            .remove(0);
        assert_eq!(review.facts_json, None, "the renderer fills the facts");
        // The player answers question 1; the Coach may not replace that without agreement.
        let mut answers = review.answers.clone();
        answers[0].answer = "The Sicilian prep.".into();
        answers[0].writer = NotebookEntryWriter::User;
        store
            .update_training_review(
                UpdateTrainingReviewInput {
                    id: review.id.clone(),
                    answers,
                    ratings: vec![],
                },
                EditBase::Replace,
            )
            .await
            .unwrap();
        let refused = store
            .coach_write_review(
                TURN.into(),
                week_answer("What went well?", "Other.", CoachTextMode::Replace),
                false,
            )
            .await
            .unwrap();
        assert_eq!(refused, Err(CoachTrainingRefusal::PlayersItem));
        assert!(!change_of(&store, &written.change_id).await.can_undo);
    }

    fn players_week(answer: &str) -> CreateTrainingReviewInput {
        CreateTrainingReviewInput {
            period_kind: TrainingReviewPeriodKind::Week,
            start_date: "2026-12-07".into(),
            end_date: "2026-12-13".into(),
            answers: vec![TrainingReviewAnswer {
                question: "What next?".into(),
                answer: answer.into(),
                writer: NotebookEntryWriter::User,
            }],
            ratings: vec![],
            facts_json: Some("{}".into()),
        }
    }

    /// The Coach stores a week while the player types their own answers for it: their save is
    /// refused once and replaces on purpose the second time; a skip never replaces it.
    #[tokio::test]
    async fn the_players_new_review_replaces_the_coachs_only_on_purpose() {
        let (store, _dir) = test_store().await;
        let week = || store.list_training_reviews_by_kind(TrainingReviewPeriodKind::Week, 4);
        let written = store
            .coach_write_review(
                TURN.into(),
                week_answer("What next?", "Endgames.", CoachTextMode::Add),
                false,
            )
            .await
            .unwrap()
            .unwrap();

        let refused = store
            .create_training_review(players_week("Mine."), EditBase::Nothing)
            .await;
        assert_eq!(refused, Err(NotebookError::Conflict));
        let skipped = store
            .skip_training_review(SkipTrainingReviewInput {
                period_kind: TrainingReviewPeriodKind::Week,
                start_date: "2026-12-07".into(),
                end_date: "2026-12-13".into(),
            })
            .await;
        assert_eq!(skipped, Err(NotebookError::Conflict));
        assert_eq!(week().await.unwrap()[0].answers[0].answer, "Endgames.");

        let replaced = store
            .create_training_review(players_week("Mine."), EditBase::Replace)
            .await
            .unwrap();
        assert_eq!(replaced.id, written.item.id);
        assert_eq!(replaced.answers, players_week("Mine.").answers);
        assert_eq!(replaced.facts_json.as_deref(), Some("{}"));
        assert_eq!(week().await.unwrap(), [replaced]);
        assert!(!change_of(&store, &written.change_id).await.can_undo);

        // Another week is stored at once.
        let mut other = players_week("Mine too.");
        other.start_date = "2026-11-30".into();
        other.end_date = "2026-12-06".into();
        store
            .create_training_review(other, EditBase::Nothing)
            .await
            .unwrap();
        assert_eq!(week().await.unwrap().len(), 2);
    }

    #[tokio::test]
    async fn the_players_review_takes_the_place_of_a_skipped_period() {
        let (store, _dir) = test_store().await;
        store
            .skip_training_review(SkipTrainingReviewInput {
                period_kind: TrainingReviewPeriodKind::Week,
                start_date: "2026-12-07".into(),
                end_date: "2026-12-13".into(),
            })
            .await
            .unwrap();
        let review = store
            .create_training_review(players_week("Mine."), EditBase::Nothing)
            .await
            .unwrap();
        assert_eq!(
            store
                .list_training_reviews_by_kind(TrainingReviewPeriodKind::Week, 4)
                .await
                .unwrap(),
            [review]
        );
    }

    #[tokio::test]
    async fn a_skipped_period_becomes_a_review_and_undo_skips_it_again() {
        let (store, _dir) = test_store().await;
        store
            .save_training_plan(plan_input("Goal", &[]), EditBase::Replace)
            .await
            .unwrap();
        store
            .skip_training_review(SkipTrainingReviewInput {
                period_kind: TrainingReviewPeriodKind::Week,
                start_date: "2026-12-07".into(),
                end_date: "2026-12-13".into(),
            })
            .await
            .unwrap();
        let written = store
            .coach_write_review(
                TURN.into(),
                week_answer("What next?", "Endgames.", CoachTextMode::Add),
                false,
            )
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            change_of(&store, &written.change_id).await.action,
            CoachChangeAction::Changed
        );
        store.undo_coach_change(written.change_id).await.unwrap();
        let skipped: i64 = store
            .run_db("test", |open, _, _| {
                Ok(open.connection.query_row(
                    "SELECT Skipped FROM TrainingReviews WHERE StartDate = '2026-12-07'",
                    [],
                    |row| row.get(0),
                )?)
            })
            .await
            .unwrap();
        assert_eq!(skipped, 1);
    }

    #[tokio::test]
    async fn training_writes_have_their_own_turn_cap() {
        let (store, _dir) = test_store().await;
        for index in 0..MAX_COACH_TRAINING_CHANGES_PER_TURN {
            store
                .coach_add_task(
                    TURN.into(),
                    format!("2026-12-{:02}", 1 + index / 20),
                    format!("Task {index}"),
                    None,
                    None,
                    None,
                    None,
                    None,
                )
                .await
                .unwrap()
                .unwrap();
        }
        let refused = store
            .coach_add_task(
                TURN.into(),
                "2026-12-20".into(),
                "One more".into(),
                None,
                None,
                None,
                None,
                None,
            )
            .await
            .unwrap();
        assert_eq!(refused, Err(CoachTrainingRefusal::TurnLimit));
        // The notebook's own cap is untouched.
        store
            .coach_write_entry(CoachWriteEntryInput {
                turn_id: TURN.into(),
                kind: NotebookEntryKind::CoachNote,
                title: "Still writable".into(),
                body: "Body".into(),
                group: None,
                when_to_use: None,

                ..Default::default()
            })
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn a_snapshot_naming_an_unknown_column_is_corrupt() {
        let (store, _dir) = test_store().await;
        let result = store
            .run_db("test", |open, _, _| {
                let mut row = Map::new();
                row.insert("Id".into(), Value::from("x"));
                row.insert("Evil\"; DROP TABLE Entries; --".into(), Value::from(1));
                restore_row(&open.connection, "TrainingTasks", "Id", &row, "c-1")
            })
            .await;
        assert_eq!(result, Err(NotebookError::Storage));
    }

    #[tokio::test]
    async fn a_session_is_logged_changed_deleted_and_undone() {
        let (store, _dir) = test_store().await;
        let logged = store
            .coach_log_session(
                TURN.into(),
                "2026-12-16".into(),
                40,
                None,
                None,
                "Endgames".into(),
                None,
            )
            .await
            .unwrap()
            .unwrap();
        assert!(logged.item.coach_written);
        let changed = store
            .coach_change_session(
                TURN.into(),
                logged.item.id.clone(),
                CoachSessionPatch {
                    minutes: Some(50),
                    ..CoachSessionPatch::default()
                },
                false,
            )
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            changed.item.minutes, 50,
            "the Coach's own session needs no agreement"
        );
        // The player edits it: from then on it is the player's.
        store
            .update_session_note(
                super::super::UpdateTrainingSessionNoteInput {
                    id: logged.item.id.clone(),
                    date: "2026-12-16".into(),
                    minutes: 45,
                    area_id: None,
                    material_id: None,
                    text: "Endgames, mine".into(),
                    task_id: None,
                },
                EditBase::Replace,
            )
            .await
            .unwrap();
        assert!(!change_of(&store, &changed.change_id).await.can_undo);
        let refused = store
            .coach_delete_item(
                TURN.into(),
                CoachChangeKind::SessionNote,
                logged.item.id.clone(),
                false,
            )
            .await
            .unwrap();
        assert_eq!(refused, Err(CoachTrainingRefusal::PlayersItem));
        let deleted = store
            .coach_delete_item(
                TURN.into(),
                CoachChangeKind::SessionNote,
                logged.item.id.clone(),
                true,
            )
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            change_of(&store, &deleted.change_id)
                .await
                .entry_date
                .as_deref(),
            Some("2026-12-16")
        );
        store.undo_coach_change(deleted.change_id).await.unwrap();
        let back = store
            .list_session_notes(super::super::TrainingSessionNoteListQuery {
                start_date: None,
                end_date: None,
                limit: 10,
                offset: 0,
            })
            .await
            .unwrap();
        assert_eq!(back.notes[0].text, "Endgames, mine");
        assert!(!back.notes[0].coach_written);
    }

    #[tokio::test]
    async fn a_players_date_is_changed_only_with_agreement_and_undone() {
        let (store, _dir) = test_store().await;
        let event = store
            .create_event(CalendarEventInput {
                kind: CalendarEventKind::Tournament,
                title: "City open".into(),
                start_date: "2026-12-12".into(),
                end_date: "2026-12-13".into(),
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
        let merge = |current: &CalendarEvent| {
            Ok(CalendarEventInput {
                title: "City open (moved)".into(),
                start_date: "2026-12-19".into(),
                end_date: "2026-12-20".into(),
                ..current.to_input()
            })
        };
        let refused = store
            .coach_change_event(TURN.into(), event.id.clone(), merge, false)
            .await
            .unwrap();
        assert_eq!(refused, Err(CoachTrainingRefusal::PlayersItem));
        let changed = store
            .coach_change_event(TURN.into(), event.id.clone(), merge, true)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(changed.item.start_date, "2026-12-19");
        store.undo_coach_change(changed.change_id).await.unwrap();
        let back = store.list_calendar(day("2026-12-12")).await.unwrap();
        assert_eq!(back.events[0].title, "City open");
    }

    #[tokio::test]
    async fn a_stored_review_without_writers_reads_as_the_players() {
        let (store, _dir) = test_store().await;
        store
            .run_db("test", |open, _, _| {
                open.connection.execute(
                    "INSERT INTO TrainingReviews (Id, PeriodKind, StartDate, EndDate, Skipped, \
                     AnswersJson, RatingsJson, FactsJson, CreatedAt, UpdatedAt) VALUES ('r-old', \
                     'month', '2026-11-01', '2026-11-30', 0, \
                     '[{\"question\":\"Q\",\"answer\":\"A\"}]', \
                     '[{\"label\":\"FIDE\",\"value\":1800}]', NULL, 1, 1)",
                    [],
                )?;
                Ok(())
            })
            .await
            .unwrap();
        let review = store
            .list_training_reviews_by_kind(TrainingReviewPeriodKind::Month, 4)
            .await
            .unwrap()
            .remove(0);
        assert_eq!(review.answers[0].writer, NotebookEntryWriter::User);
        assert_eq!(review.ratings[0].writer, NotebookEntryWriter::User);
    }

    #[tokio::test]
    async fn an_addition_to_the_players_answer_leaves_it_the_players() {
        let (store, _dir) = test_store().await;
        store
            .save_training_plan(plan_input("Goal", &[]), EditBase::Replace)
            .await
            .unwrap();
        let first = store
            .coach_write_review(
                TURN.into(),
                week_answer("1", "x", CoachTextMode::Replace),
                false,
            )
            .await
            .unwrap()
            .unwrap();
        let review = store
            .list_training_reviews_by_kind(TrainingReviewPeriodKind::Week, 4)
            .await
            .unwrap()
            .remove(0);
        let mut answers = review.answers.clone();
        answers[0].answer = "My reflection".into();
        answers[0].writer = NotebookEntryWriter::User;
        store
            .update_training_review(
                UpdateTrainingReviewInput {
                    id: first.item.id.clone(),
                    answers,
                    ratings: vec![],
                },
                EditBase::Replace,
            )
            .await
            .unwrap();
        let added = store
            .coach_write_review(
                TURN.into(),
                week_answer("1", "Good point", CoachTextMode::Add),
                false,
            )
            .await
            .unwrap()
            .unwrap();
        assert_eq!(added.item.answers[0].answer, "My reflection\nGood point");
        assert_eq!(added.item.answers[0].writer, NotebookEntryWriter::User);
        let refused = store
            .coach_write_review(
                TURN.into(),
                week_answer("1", "Wiped", CoachTextMode::Replace),
                false,
            )
            .await
            .unwrap();
        assert_eq!(refused, Err(CoachTrainingRefusal::PlayersItem));
    }

    #[tokio::test]
    async fn a_material_the_coach_created_is_the_coachs_to_edit() {
        let (store, _dir) = test_store().await;
        let created = store
            .coach_create_material(super::super::CoachCreateMaterialInput {
                turn_id: TURN.into(),
                title: "Endgame course".into(),
                kind: None,
                area_id: None,
                note: String::new(),
                source: None,
                series: None,
                status: None,
            })
            .await
            .unwrap();
        let edited = store
            .coach_edit_material(
                "turn-2".into(),
                created.material.id.clone(),
                CoachMaterialPatch {
                    title: Some("Endgame course, part 2".into()),
                    ..CoachMaterialPatch::default()
                },
                false,
            )
            .await
            .unwrap();
        assert!(edited.is_ok(), "{edited:?}");
    }

    #[tokio::test]
    async fn the_players_save_takes_the_coachs_plan_and_an_undo_clears_its_areas_from_tasks() {
        let (store, _dir) = test_store().await;
        let created = store
            .coach_write_plan(
                TURN.into(),
                CoachPlanWrite::Create(plan_input("Goal", &["Tactics"])),
                false,
            )
            .await
            .unwrap()
            .unwrap();
        let area = created.item.plan.areas[0].id.clone();
        let task = player_task(&store, "Puzzles").await;
        store
            .update_task(
                UpdateTrainingTaskInput {
                    games: None,
                    id: task.id.clone(),
                    date: task.date.clone(),
                    title: task.title.clone(),
                    minutes: task.minutes,
                    area_id: Some(area),
                    material_id: None,
                    activity: None,
                },
                EditBase::Replace,
            )
            .await
            .unwrap();
        store
            .undo_coach_change(created.change_id.clone())
            .await
            .unwrap();
        let tasks = store.list_calendar(day("2026-12-17")).await.unwrap().tasks;
        assert_eq!(tasks[0].area_id, None, "the removed area leaves the task");
        let again = store
            .coach_write_plan(
                "turn-2".into(),
                CoachPlanWrite::Create(plan_input("Goal", &[])),
                false,
            )
            .await
            .unwrap()
            .unwrap();
        store
            .save_training_plan(plan_input("Mine now", &[]), EditBase::Replace)
            .await
            .unwrap();
        assert!(!change_of(&store, &again.change_id).await.can_undo);
        assert!(store.undo_coach_change(again.change_id).await.is_err());
    }

    #[tokio::test]
    async fn a_date_the_coach_added_becomes_the_players_once_edited() {
        let (store, _dir) = test_store().await;
        let input = CalendarEventInput {
            kind: CalendarEventKind::Other,
            title: "Lesson".into(),
            start_date: "2026-12-18".into(),
            end_date: "2026-12-18".into(),
            start_time: None,
            end_time: None,
            location: String::new(),
            note: String::new(),
            repeat_weekly: false,
            repeat_until: None,
            skipped_days: Vec::new(),
        };
        let added = store
            .coach_add_event(TURN.into(), input.clone())
            .await
            .unwrap()
            .unwrap();
        assert!(added.item.coach_written);
        let edited = store
            .update_event(
                added.item.id.clone(),
                CalendarEventInput {
                    title: "Lesson with Anna".into(),
                    ..input
                },
                EditBase::Replace,
            )
            .await
            .unwrap();
        assert!(!edited.coach_written);
        assert!(!change_of(&store, &added.change_id).await.can_undo);
        let refused = store
            .coach_delete_item(TURN.into(), CoachChangeKind::Event, added.item.id, false)
            .await
            .unwrap();
        assert_eq!(refused, Err(CoachTrainingRefusal::PlayersItem));
    }

    #[tokio::test]
    async fn a_week_the_player_leaves_out_makes_the_coachs_date_the_players() {
        let (store, _dir) = test_store().await;
        let input = CalendarEventInput {
            kind: CalendarEventKind::Club,
            title: "Club".into(),
            start_date: "2026-12-03".into(),
            end_date: "2026-12-03".into(),
            start_time: None,
            end_time: None,
            location: String::new(),
            note: String::new(),
            repeat_weekly: true,
            repeat_until: None,
            skipped_days: Vec::new(),
        };
        let added = store
            .coach_add_event(TURN.into(), input)
            .await
            .unwrap()
            .unwrap();
        store
            .skip_event_day(added.item.id, "2026-12-24".into())
            .await
            .unwrap();
        let shown = store.list_calendar(day("2026-12-17")).await.unwrap();
        assert!(!shown.events[0].coach_written);
        assert!(!change_of(&store, &added.change_id).await.can_undo);
    }

    #[tokio::test]
    async fn the_facts_of_a_coach_review_are_filled_once_and_keep_its_undo() {
        // The last day of the review's week.
        let (store, _dir, today) = test_store_on(2026, 12, 13);
        store
            .save_training_plan(plan_input("Goal", &[]), EditBase::Replace)
            .await
            .unwrap();
        let written = store
            .coach_write_review(
                TURN.into(),
                week_answer("1", "Fine.", CoachTextMode::Replace),
                false,
            )
            .await
            .unwrap()
            .unwrap();
        let facts = r#"{"version":1}"#.to_owned();
        let fill = |id: &str| store.fill_training_review_facts(id.to_owned(), facts.clone());
        assert_eq!(
            fill(&written.item.id).await,
            Ok(false),
            "the week still runs: its figures are not final"
        );
        *today.lock().unwrap() += chrono::TimeDelta::try_days(1).unwrap();
        assert_eq!(fill(&written.item.id).await, Ok(true));
        assert_eq!(fill(&written.item.id).await, Ok(false));
        assert!(
            change_of(&store, &written.change_id).await.can_undo,
            "a fill is no player edit"
        );
    }

    #[tokio::test]
    async fn a_review_of_a_running_period_does_not_hide_the_one_before_it() {
        // The last day of the reviewed week, and not the last of its month.
        let (store, _dir, today) = test_store_on(2026, 12, 13);
        let mut month = week_answer("", "Fine.", CoachTextMode::Replace);
        month.period_kind = TrainingReviewPeriodKind::Month;
        for review in [week_answer("", "Fine.", CoachTextMode::Replace), month] {
            store
                .coach_write_review(TURN.into(), review, false)
                .await
                .unwrap()
                .unwrap();
        }
        let newest = || async {
            let facts = store
                .training_review_offer_facts(super::super::TrainingReviewOfferFactsQuery {
                    week_start_date: "2026-11-30".into(),
                    week_end_date: "2026-12-06".into(),
                    month_start_date: "2026-11-01".into(),
                    month_end_date: "2026-11-30".into(),
                })
                .await
                .unwrap();
            (facts.newest_weekly_end_date, facts.newest_monthly_end_date)
        };
        assert_eq!(newest().await, (None, None));
        // Once a period is over its review counts, so it is not offered again.
        *today.lock().unwrap() = d("2026-12-14").and_hms_opt(9, 0, 0).unwrap();
        assert_eq!(newest().await, (Some("2026-12-13".into()), None));
        *today.lock().unwrap() = d("2027-01-01").and_hms_opt(9, 0, 0).unwrap();
        assert_eq!(
            newest().await,
            (Some("2026-12-13".into()), Some("2026-12-31".into()))
        );
    }

    #[tokio::test]
    async fn answers_without_plan_questions_go_under_their_own_headings() {
        let (store, _dir) = test_store().await;
        let write = |question: &str, answer: &str| {
            store.coach_write_review(
                TURN.into(),
                week_answer(question, answer, CoachTextMode::Replace),
                false,
            )
        };
        write("Openings", "The Sicilian.").await.unwrap().unwrap();
        write("Clock", "Better.").await.unwrap().unwrap();
        let written = write("", "A calm week.").await.unwrap().unwrap();
        let stored: Vec<(&str, &str)> = written
            .item
            .answers
            .iter()
            .map(|a| (a.question.as_str(), a.answer.as_str()))
            .collect();
        assert_eq!(
            stored,
            [
                ("Openings", "The Sicilian."),
                ("Clock", "Better."),
                ("", "A calm week.")
            ]
        );
        for number in ["0", "2", "9"] {
            assert_eq!(
                write(number, "x").await.unwrap(),
                Err(CoachTrainingRefusal::UnknownQuestion(vec![]))
            );
        }
        // "1" is the free answer too, never the first heading.
        let free = write("1", "A calmer week.").await.unwrap().unwrap();
        assert_eq!(free.item.answers.len(), 3);
        assert_eq!(free.item.answers[0].answer, "The Sicilian.");
        assert_eq!(free.item.answers[2].answer, "A calmer week.");
    }

    #[tokio::test]
    async fn a_review_call_never_loses_one_of_its_answers_and_names_the_bound_it_breaks() {
        let (store, _dir) = test_store().await;
        let answer = |question: &str, mode| CoachReviewAnswer {
            question: question.into(),
            answer: "x".into(),
            mode: Some(mode),
        };
        let write = |answers: Vec<CoachReviewAnswer>| {
            let mut review = week_answer("", "", CoachTextMode::Replace);
            review.answers = answers;
            store.coach_write_review(TURN.into(), review, false)
        };
        let replace = CoachTextMode::Replace;
        for (first, second) in [("", ""), ("", "1"), ("Clock", "clock")] {
            assert_eq!(
                write(vec![answer(first, replace), answer(second, replace)])
                    .await
                    .unwrap(),
                Err(CoachTrainingRefusal::Breaks(RULE_ANSWERED_TWICE))
            );
        }
        let added_first = vec![answer("", CoachTextMode::Add), answer("", replace)];
        assert_eq!(
            write(added_first).await.unwrap(),
            Err(CoachTrainingRefusal::Breaks(RULE_ANSWERED_TWICE))
        );
        let mut rated = week_answer("", "x", replace);
        rated.period_kind = TrainingReviewPeriodKind::Month;
        rated.ratings = vec![("FIDE".into(), 1800), ("fide".into(), 1900)];
        assert_eq!(
            store
                .coach_write_review(TURN.into(), rated, false)
                .await
                .unwrap(),
            Err(CoachTrainingRefusal::Breaks(RULE_RATED_TWICE))
        );
        let mut rated = week_answer("", "x", replace);
        rated.period_kind = TrainingReviewPeriodKind::Month;
        rated.ratings = vec![("FIDE".into(), 1800), ("Lichess".into(), 2000)];
        let month = store.coach_write_review(TURN.into(), rated, false).await;
        let values: Vec<u32> = month
            .unwrap()
            .unwrap()
            .item
            .ratings
            .iter()
            .map(|line| line.value)
            .collect();
        assert_eq!(values, [1800, 2000]);
        // Control: an addition keeps both texts.
        let both = write(vec![answer("", replace), answer("", CoachTextMode::Add)])
            .await
            .unwrap()
            .unwrap();
        assert_eq!(both.item.answers[0].answer, "x\nx");
        for (answers, bound) in [
            (vec![answer(&"q".repeat(201), replace)], "200 characters"),
            (
                (0..8)
                    .map(|n| answer(&format!("Heading {n}"), replace))
                    .collect(),
                "at most 8 answers",
            ),
        ] {
            match write(answers).await.unwrap() {
                Err(CoachTrainingRefusal::Breaks(rule)) => assert!(rule.contains(bound), "{rule}"),
                other => panic!("{other:?}"),
            }
        }
    }

    #[tokio::test]
    async fn undoing_a_delete_after_its_material_was_deleted_restores_the_item_without_it() {
        let (store, _dir) = test_store().await;
        let material = store
            .create_material(super::super::CreateTrainingMaterialInput {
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
        let task = store
            .coach_add_task(
                TURN.into(),
                "2026-12-17".into(),
                "Cycle 1".into(),
                Some(30),
                None,
                Some(material.id.clone()),
                None,
                None,
            )
            .await
            .unwrap()
            .unwrap();
        assert_eq!(task.item.material_id.as_deref(), Some(material.id.as_str()));
        let deleted = store
            .coach_delete_item(
                TURN.into(),
                CoachChangeKind::Task,
                task.item.id.clone(),
                false,
            )
            .await
            .unwrap()
            .unwrap();
        store.delete_material(material.id.clone()).await.unwrap();
        store.undo_coach_change(deleted.change_id).await.unwrap();
        let restored = store
            .list_calendar(day("2026-12-17"))
            .await
            .unwrap()
            .tasks
            .into_iter()
            .find(|t| t.id == task.item.id)
            .unwrap();
        assert_eq!(restored.material_id, None);
        // The restored task can be changed again without a missing-material refusal.
        store
            .coach_change_task(
                TURN.into(),
                task.item.id.clone(),
                CoachTaskPatch {
                    title: Some("Cycle 2".into()),
                    ..Default::default()
                },
                false,
            )
            .await
            .unwrap()
            .unwrap();
    }

    #[tokio::test]
    async fn undoing_a_material_edit_keeps_the_links_to_it_and_a_task_change_keeps_its_links() {
        let (store, _dir) = test_store().await;
        let plan = store
            .save_training_plan(plan_input("Goal", &["Tactics"]), EditBase::Replace)
            .await
            .unwrap();
        let area = plan.areas[0].id.clone();
        let material = store
            .create_material(super::super::CreateTrainingMaterialInput {
                title: "Woodpecker".into(),
                kind: None,
                area_id: Some(area.clone()),
                location: None,
                note: String::new(),
                source: None,
                series: None,
                status: None,
            })
            .await
            .unwrap();
        let task = store
            .coach_add_task(
                TURN.into(),
                "2026-12-17".into(),
                "Cycle 1".into(),
                Some(30),
                Some(area.clone()),
                Some(material.id.clone()),
                None,
                None,
            )
            .await
            .unwrap()
            .unwrap();
        let edited = store
            .coach_edit_material(
                TURN.into(),
                material.id.clone(),
                CoachMaterialPatch {
                    title: Some("Woodpecker Method".into()),
                    ..Default::default()
                },
                true,
            )
            .await
            .unwrap()
            .unwrap();
        store.undo_coach_change(edited.change_id).await.unwrap();
        let changed = store
            .coach_change_task(
                TURN.into(),
                task.item.id.clone(),
                CoachTaskPatch {
                    title: Some("Cycle 2".into()),
                    ..Default::default()
                },
                false,
            )
            .await
            .unwrap()
            .unwrap();
        store.undo_coach_change(changed.change_id).await.unwrap();
        let restored = store
            .list_calendar(day("2026-12-17"))
            .await
            .unwrap()
            .tasks
            .remove(0);
        assert_eq!(restored.title, "Cycle 1");
        assert_eq!(restored.material_id.as_deref(), Some(material.id.as_str()));
        assert_eq!(restored.area_id.as_deref(), Some(area.as_str()));
    }

    #[tokio::test]
    async fn undoing_a_plan_patch_keeps_links_to_its_areas_even_after_a_name_swap() {
        let (store, _dir) = test_store().await;
        let plan = store
            .save_training_plan(
                plan_input("Goal", &["Tactics", "Endgames"]),
                EditBase::Replace,
            )
            .await
            .unwrap();
        let tactics = plan.areas[0].id.clone();
        let endgames = plan.areas[1].id.clone();
        let task = player_task(&store, "Puzzles").await;
        store
            .update_task(
                UpdateTrainingTaskInput {
                    games: None,
                    id: task.id.clone(),
                    date: task.date.clone(),
                    title: task.title.clone(),
                    minutes: task.minutes,
                    area_id: Some(tactics.clone()),
                    material_id: None,
                    activity: None,
                },
                EditBase::Replace,
            )
            .await
            .unwrap();
        let rename = |name: &str, new_name: &str| CoachAreaChange {
            name: name.into(),
            new_name: Some(new_name.into()),
            weekly_target_minutes: None,
            activities: None,
        };
        let patched = store
            .coach_write_plan(
                TURN.into(),
                CoachPlanWrite::Patch(CoachPlanPatch {
                    goal: Some("New goal".into()),
                    areas_add: vec![SaveTrainingAreaInput {
                        id: None,
                        name: "Openings".into(),
                        weekly_target_minutes: Some(30),
                        activities: Vec::new(),
                    }],
                    areas_change: vec![
                        rename("Tactics", "Swap"),
                        rename("Endgames", "Tactics"),
                        rename("Swap", "Endgames"),
                    ],
                    ..Default::default()
                }),
                true,
            )
            .await
            .unwrap()
            .unwrap();
        assert_eq!(patched.item.plan.areas.len(), 3);
        store.undo_coach_change(patched.change_id).await.unwrap();
        let plan = store.get_training_plan().await.unwrap().plan.unwrap();
        assert_eq!(plan.goal, "Goal");
        let areas: Vec<(String, String)> = plan
            .areas
            .iter()
            .map(|a| (a.id.clone(), a.name.clone()))
            .collect();
        assert_eq!(
            areas,
            vec![
                (tactics.clone(), "Tactics".to_owned()),
                (endgames, "Endgames".to_owned())
            ]
        );
        let tasks = store.list_calendar(day("2026-12-17")).await.unwrap().tasks;
        assert_eq!(tasks[0].area_id.as_deref(), Some(tactics.as_str()));
    }

    #[tokio::test]
    async fn a_skipped_review_takes_no_facts() {
        let (store, dir) = test_store().await;
        store
            .skip_training_review(SkipTrainingReviewInput {
                period_kind: TrainingReviewPeriodKind::Week,
                start_date: "2026-11-30".into(),
                end_date: "2026-12-06".into(),
            })
            .await
            .unwrap();
        let conn =
            rusqlite::Connection::open(dir.path().join("coach").join("notebook.db3")).unwrap();
        let id: String = conn
            .query_row(
                "SELECT Id FROM TrainingReviews WHERE Skipped = 1",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(
            store
                .fill_training_review_facts(id.clone(), r#"{"version":1}"#.to_owned())
                .await,
            Ok(false)
        );
        let facts: Option<String> = conn
            .query_row(
                "SELECT FactsJson FROM TrainingReviews WHERE Id = ?1",
                [&id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(facts, None);
    }
}
