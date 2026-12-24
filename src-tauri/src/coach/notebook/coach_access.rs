//! The Coach's full access to the notebook (schema 19, `d-20261220-20`): the focus, bringing
//! archived entries back, the kinds of mistake, and deletes of entries, game notes and materials,
//! each with its undo.
//!
//! An undo is exact or refused, never partial. What a record keeps in `PreviousRow`:
//! - focus, archive and restore: the entry's `InFocus` and `Archived` before ([`entry_state`]);
//! - a deleted entry: its row and its lesson schedule; a deleted game note: its time class beside
//!   the `PreviousGameNote` snapshot; a deleted material: its row and the tasks and sessions that
//!   named it. A deleted material's file stays in the material file store while the record can
//!   bring the material back ([`NotebookStore::material_ids_for_sweep`]);
//! - a kind of mistake: every kind before and after the change, and the takeaways of a deleted
//!   one. It is undone only while the kinds it touched still read as the Coach left them, so a
//!   later edit by the player ends its undo.

use std::collections::HashSet;

use serde_json::{Map, Value};

use super::coach_training::{corrupt, restore_row, snapshot_rows, NOTE_KEY_PREFIX};
use super::*;

/// Most items one delete or kinds-of-mistake call takes; a focus call takes [`MAX_FOCUS_PRINCIPLES`]
/// each way.
pub(crate) const MAX_ACCESS_ITEMS: usize = 20;

/// Why the store refused one of the Coach's changes; nothing was stored for it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum CoachAccessRefusal {
    /// No such item.
    NotFound(String),
    /// The focus takes principles only.
    NotAPrinciple(String),
    /// An archived principle cannot be in focus.
    Archived(String),
    /// The entry is not archived.
    NotArchived,
    /// More than [`MAX_FOCUS_PRINCIPLES`] would be in focus.
    FocusFull,
    /// The turn has made as many changes of this kind as one answer may.
    TurnLimit,
    /// Another kind of mistake has the name.
    NameTaken,
    /// The name is empty or too long.
    BadName,
    /// [`MAX_MISTAKE_CATEGORIES`] kinds exist.
    KindsFull,
    /// The player never opened the kinds of mistake, so the default kinds are not set up.
    KindsNotSetUp,
}

pub(crate) type CoachAccessOutcome<T> = Result<T, CoachAccessRefusal>;

/// A change the store did.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct CoachAccessDone {
    pub(crate) id: String,
    pub(crate) title: String,
    pub(crate) change_id: String,
}

/// What the Coach deletes.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum CoachDeleteKind {
    Entry,
    GameNote,
    Material,
}

/// One change of the kinds of mistake; a kind is named by its name.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(tag = "op", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum MistakeKindChange {
    Add {
        name: String,
    },
    Rename {
        name: String,
        new_name: String,
    },
    /// To the 1-based `position` in the list.
    Move {
        name: String,
        position: usize,
    },
    Delete {
        name: String,
    },
}

/// The entry's flags before a change of them, as the record keeps them.
pub(super) fn entry_state(entry: &NotebookEntry) -> String {
    serde_json::json!({ "InFocus": entry.in_focus, "Archived": entry.archived }).to_string()
}

/// What a record keeps of the item before the change.
struct Before<'a> {
    /// The mark the change replaces.
    coach_change_id: Option<&'a str>,
    game_note: Option<&'a str>,
    row: &'a str,
}

/// A change without previous text: what this module records.
fn record(
    tx: &Connection,
    (turn_id, now): (&str, i64),
    (action, kind): (CoachChangeAction, CoachChangeKind),
    (id, title): (&str, &str),
    before: Before<'_>,
) -> Result<String, StoreOpError<NotebookError>> {
    let change_id = Uuid::new_v4().to_string();
    record_coach_change(
        tx,
        NewCoachChange {
            change_id: &change_id,
            changed_at: now,
            turn_id,
            action,
            entry_id: id,
            entry_kind: kind,
            entry_title: title,
            previous_title: None,
            previous_body: None,
            previous_group: None,
            previous_writer: None,
            previous_coach_change_id: before.coach_change_id,
            previous_game_note: before.game_note,
            previous_row: Some(before.row),
            previous_when_to_use: None,
            previous_lesson: None,
        },
        #[cfg(test)]
        false,
    )?;
    Ok(change_id)
}

/// Whether the turn may still make a notebook change.
fn has_capacity(tx: &Connection, turn_id: &str) -> Result<bool, StoreOpError<NotebookError>> {
    match ensure_coach_turn_change_capacity(tx, turn_id) {
        Ok(()) => Ok(true),
        Err(StoreOpError::Domain(NotebookError::Full)) => Ok(false),
        Err(other) => Err(other),
    }
}

/// Sets an entry's flags for the Coach: the entry keeps its writer, and an entry the player wrote
/// takes the change as its mark.
fn set_entry_state(
    tx: &Connection,
    id: &str,
    (in_focus, archived): (bool, bool),
    change_id: &str,
    now: i64,
) -> rusqlite::Result<()> {
    tx.execute(
        "UPDATE Entries SET InFocus = ?1, Archived = ?2, UpdatedAt = ?3, \
             CoachChangeId = CASE WHEN Writer = 'user' THEN ?4 ELSE CoachChangeId END \
         WHERE Id = ?5",
        params![i32::from(in_focus), i32::from(archived), now, change_id, id],
    )?;
    Ok(())
}

impl NotebookStore {
    /// Takes principles out of focus and puts others in, in one transaction and in this order, so
    /// a swap works with every place taken. A principle already where it should be records nothing.
    /// Any refusal refuses the whole call.
    pub(crate) async fn coach_set_focus(
        self: &Arc<Self>,
        turn_id: String,
        ids_out: Vec<String>,
        ids_in: Vec<String>,
    ) -> Result<CoachAccessOutcome<Vec<(CoachAccessDone, bool)>>, NotebookError> {
        validate_id(&turn_id)?;
        ids_out
            .iter()
            .chain(&ids_in)
            .try_for_each(|id| validate_id(id))?;
        let now = self.now_ms();
        let today = self.local_now().date();
        self.run_db("coach_set_focus", move |open, _max_entries, cancel| {
            maybe_run_daily_backup(open, today, cancel);
            let tx = open.connection.unchecked_transaction()?;
            let mut done = Vec::new();
            let wanted = ids_out
                .iter()
                .map(|id| (id, false))
                .chain(ids_in.iter().map(|id| (id, true)));
            for (id, focus) in wanted {
                let Some(entry) = fetch_entry_by_id(&tx, id)? else {
                    return Ok(Err(CoachAccessRefusal::NotFound(id.clone())));
                };
                if entry.kind != NotebookEntryKind::Principle {
                    return Ok(Err(CoachAccessRefusal::NotAPrinciple(entry.title)));
                }
                if focus && entry.archived {
                    return Ok(Err(CoachAccessRefusal::Archived(entry.title)));
                }
                if entry.in_focus == focus {
                    continue;
                }
                if focus && focus_is_full(&tx)? {
                    return Ok(Err(CoachAccessRefusal::FocusFull));
                }
                if !has_capacity(&tx, &turn_id)? {
                    return Ok(Err(CoachAccessRefusal::TurnLimit));
                }
                let mark = entry_coach_mark(&tx, id)?.flatten();
                let action = if focus {
                    CoachChangeAction::Focused
                } else {
                    CoachChangeAction::Unfocused
                };
                let change_id = record(
                    &tx,
                    (&turn_id, now),
                    (action, CoachChangeKind::Principle),
                    (id, &entry.title),
                    Before {
                        coach_change_id: mark.as_deref(),
                        game_note: None,
                        row: &entry_state(&entry),
                    },
                )?;
                set_entry_state(&tx, id, (focus, entry.archived), &change_id, now)?;
                done.push((
                    CoachAccessDone {
                        id: id.clone(),
                        title: entry.title,
                        change_id,
                    },
                    focus,
                ));
            }
            tx.commit()?;
            Ok(Ok(done))
        })
        .await
    }

    /// Brings an archived entry back; a principle comes back out of focus.
    pub(crate) async fn coach_restore_entry(
        self: &Arc<Self>,
        turn_id: String,
        id: String,
    ) -> Result<CoachAccessOutcome<CoachAccessDone>, NotebookError> {
        validate_id(&turn_id)?;
        validate_id(&id)?;
        let now = self.now_ms();
        let today = self.local_now().date();
        self.run_db("coach_restore_entry", move |open, _max_entries, cancel| {
            maybe_run_daily_backup(open, today, cancel);
            let tx = open.connection.unchecked_transaction()?;
            let Some(entry) = fetch_entry_by_id(&tx, &id)? else {
                return Ok(Err(CoachAccessRefusal::NotFound(id)));
            };
            if !entry.archived {
                return Ok(Err(CoachAccessRefusal::NotArchived));
            }
            if !has_capacity(&tx, &turn_id)? {
                return Ok(Err(CoachAccessRefusal::TurnLimit));
            }
            let mark = entry_coach_mark(&tx, &id)?.flatten();
            let change_id = record(
                &tx,
                (&turn_id, now),
                (
                    CoachChangeAction::Restored,
                    CoachChangeKind::of_entry(entry.kind),
                ),
                (&id, &entry.title),
                Before {
                    coach_change_id: mark.as_deref(),
                    game_note: None,
                    row: &entry_state(&entry),
                },
            )?;
            set_entry_state(&tx, &id, (false, false), &change_id, now)?;
            tx.commit()?;
            Ok(Ok(CoachAccessDone {
                id,
                title: entry.title,
                change_id,
            }))
        })
        .await
    }

    /// Deletes an entry, a game note or a material with a record that brings it back whole. A
    /// material's file stays in the file store.
    pub(crate) async fn coach_delete(
        self: &Arc<Self>,
        turn_id: String,
        kind: CoachDeleteKind,
        id: String,
    ) -> Result<CoachAccessOutcome<CoachAccessDone>, NotebookError> {
        validate_id(&turn_id)?;
        validate_id(&id)?;
        let now = self.now_ms();
        let today = self.local_now().date();
        self.run_db("coach_delete", move |open, _max_entries, cancel| {
            maybe_run_daily_backup(open, today, cancel);
            let tx = open.connection.unchecked_transaction()?;
            let deleted = match kind {
                CoachDeleteKind::Entry => delete_entry(&tx, &turn_id, &id, now)?,
                CoachDeleteKind::GameNote => delete_note(&tx, &turn_id, &id, now, cancel)?,
                CoachDeleteKind::Material => delete_material(&tx, &turn_id, &id, now)?,
            };
            if deleted.is_ok() {
                tx.commit()?;
            }
            Ok(deleted)
        })
        .await
    }

    /// Adds, renames, moves or deletes one kind of mistake.
    pub(crate) async fn coach_change_mistake_kind(
        self: &Arc<Self>,
        turn_id: String,
        change: MistakeKindChange,
    ) -> Result<CoachAccessOutcome<CoachAccessDone>, NotebookError> {
        validate_id(&turn_id)?;
        let now = self.now_ms();
        let today = self.local_now().date();
        self.run_db(
            "coach_change_mistake_kind",
            move |open, _max_entries, cancel| {
                maybe_run_daily_backup(open, today, cancel);
                let tx = open.connection.unchecked_transaction()?;
                let done = change_mistake_kind(&tx, &turn_id, &change, now, cancel)?;
                if done.is_ok() {
                    tx.commit()?;
                }
                Ok(done)
            },
        )
        .await
    }

    /// The ids of the materials that exist and of the deleted ones an undo can bring back, read in
    /// one transaction, so an undo between the two reads cannot hide a material from both.
    pub(crate) async fn material_ids_for_sweep(
        self: &Arc<Self>,
    ) -> Result<(HashSet<String>, HashSet<String>), NotebookError> {
        self.run_db(
            "material_ids_for_sweep",
            move |open, _max_entries, _cancel| {
                let tx = open.connection.unchecked_transaction()?;
                let ids = |sql: &str| -> rusqlite::Result<HashSet<String>> {
                    tx.prepare(sql)?.query_map([], |row| row.get(0))?.collect()
                };
                Ok((
                    ids("SELECT Id FROM TrainingMaterials")?,
                    ids("SELECT EntryId FROM CoachChanges \
                     WHERE EntryKind = 'material' AND Action = 'deleted' AND Undone = 0")?,
                ))
            },
        )
        .await
    }
}

fn focus_is_full(tx: &Connection) -> Result<bool, StoreOpError<NotebookError>> {
    match ensure_focus_capacity(tx) {
        Ok(()) => Ok(false),
        Err(StoreOpError::Domain(NotebookError::FocusLimit)) => Ok(true),
        Err(other) => Err(other),
    }
}

// ---------------------------------------------------------------------------
// Deletes
// ---------------------------------------------------------------------------

type AccessResult = Result<CoachAccessOutcome<CoachAccessDone>, StoreOpError<NotebookError>>;

fn delete_entry(tx: &Connection, turn_id: &str, id: &str, now: i64) -> AccessResult {
    let Some(entry) = fetch_entry_by_id(tx, id)? else {
        return Ok(Err(CoachAccessRefusal::NotFound(id.to_owned())));
    };
    if !has_capacity(tx, turn_id)? {
        return Ok(Err(CoachAccessRefusal::TurnLimit));
    }
    let row = snapshot_rows(tx, "SELECT * FROM Entries WHERE Id = ?1", [id])?.pop();
    let review = snapshot_rows(tx, "SELECT * FROM LessonReviews WHERE EntryId = ?1", [id])?.pop();
    let change_id = record(
        tx,
        (turn_id, now),
        (
            CoachChangeAction::Deleted,
            CoachChangeKind::of_entry(entry.kind),
        ),
        (id, &entry.title),
        Before {
            coach_change_id: None,
            game_note: None,
            row: &serde_json::json!({ "entry": row, "review": review }).to_string(),
        },
    )?;
    delete_entry_row(tx, id)?;
    Ok(Ok(CoachAccessDone {
        id: id.to_owned(),
        title: entry.title,
        change_id,
    }))
}

fn delete_note(
    tx: &Connection,
    turn_id: &str,
    id: &str,
    now: i64,
    cancel: &CancellationToken,
) -> AccessResult {
    let Some(note) = fetch_game_note_by_key(tx, id, cancel)? else {
        return Ok(Err(CoachAccessRefusal::NotFound(id.to_owned())));
    };
    if !coach_turn_has_game_note_capacity(tx, turn_id)? {
        return Ok(Err(CoachAccessRefusal::TurnLimit));
    }
    let time_class: Option<String> = tx.query_row(
        "SELECT TimeClass FROM GameNotes WHERE AnalysisKey = ?1",
        [id],
        |row| row.get(0),
    )?;
    let title = game_note_change_title(&note.white, &note.black, &note.date);
    let snapshot = serde_json::to_string(&GameNoteSnapshot {
        coach_change_id: game_note_coach_mark(tx, id)?.flatten(),
        note,
    })
    .map_err(|_| StoreOpError::Domain(NotebookError::Storage))?;
    let change_id = record(
        tx,
        (turn_id, now),
        (CoachChangeAction::Deleted, CoachChangeKind::GameNote),
        (id, &title),
        Before {
            coach_change_id: None,
            game_note: Some(&snapshot),
            row: &serde_json::json!({ "TimeClass": time_class }).to_string(),
        },
    )?;
    delete_game_note_rows(tx, id)?;
    Ok(Ok(CoachAccessDone {
        id: id.to_owned(),
        title,
        change_id,
    }))
}

/// The snapshot key the ids of a table's rows that named a deleted material are kept under.
fn link_key(table: &str) -> String {
    format!("{NOTE_KEY_PREFIX}{table}")
}

fn delete_material(tx: &Connection, turn_id: &str, id: &str, now: i64) -> AccessResult {
    let Some(mut row) =
        snapshot_rows(tx, "SELECT * FROM TrainingMaterials WHERE Id = ?1", [id])?.pop()
    else {
        return Ok(Err(CoachAccessRefusal::NotFound(id.to_owned())));
    };
    if !has_capacity(tx, turn_id)? {
        return Ok(Err(CoachAccessRefusal::TurnLimit));
    }
    for table in MATERIAL_LINK_TABLES {
        let linked: Vec<String> = tx
            .prepare(&format!("SELECT Id FROM {table} WHERE MaterialId = ?1"))?
            .query_map([id], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        row.insert(link_key(table), Value::from(linked));
    }
    let title = row
        .get("Title")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    let change_id = record(
        tx,
        (turn_id, now),
        (CoachChangeAction::Deleted, CoachChangeKind::Material),
        (id, &title),
        Before {
            coach_change_id: None,
            game_note: None,
            row: &Value::Object(row).to_string(),
        },
    )?;
    delete_material_row(tx, id)?;
    Ok(Ok(CoachAccessDone {
        id: id.to_owned(),
        title,
        change_id,
    }))
}

/// Gives the tasks and sessions of a material that came back their link again, where they still
/// exist and name no other material since.
pub(super) fn relink_material(
    conn: &Connection,
    snapshot: &Map<String, Value>,
    change_id: &str,
) -> Result<(), StoreOpError<NotebookError>> {
    let unreadable = || corrupt(change_id, "no readable links of the material");
    let id = snapshot
        .get("Id")
        .and_then(Value::as_str)
        .ok_or_else(unreadable)?;
    for table in MATERIAL_LINK_TABLES {
        let linked = snapshot
            .get(&link_key(table))
            .and_then(Value::as_array)
            .ok_or_else(unreadable)?;
        for linked in linked {
            let linked = linked.as_str().ok_or_else(unreadable)?;
            conn.execute(
                &format!("UPDATE {table} SET MaterialId = ?1 WHERE Id = ?2 AND MaterialId IS NULL"),
                [id, linked],
            )?;
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Undo of entries and game notes
// ---------------------------------------------------------------------------

fn previous_row(
    record: &StoredCoachChangeRow,
    change_id: &str,
) -> Result<Value, StoreOpError<NotebookError>> {
    record
        .previous_row
        .as_deref()
        .and_then(|raw| serde_json::from_str(raw).ok())
        .ok_or_else(|| corrupt(change_id, "no readable snapshot"))
}

/// Puts an entry's focus and archive flags back. A principle that would be the sixth in focus
/// stays as it is: the change is refused as a whole. An archive recorded before schema 19 kept no
/// flags; its entry was not in focus.
pub(super) fn undo_entry_state(
    conn: &Connection,
    record: &StoredCoachChangeRow,
    change_id: &str,
    now: i64,
) -> Result<(), UndoStop> {
    let before_schema_19 =
        record.action == CoachChangeAction::Archived && record.previous_row.is_none();
    let (in_focus, archived) = if before_schema_19 {
        (false, false)
    } else {
        let before = previous_row(record, change_id)?;
        let flag = |key: &str| before.get(key).and_then(Value::as_bool);
        match (flag("InFocus"), flag("Archived")) {
            (Some(in_focus), Some(archived)) => (in_focus, archived),
            _ => return Err(corrupt(change_id, "no focus and archive flags").into()),
        }
    };
    if in_focus && focus_is_full(conn)? {
        return Err(UndoStop::Refused(CoachUndoReason::FocusFull));
    }
    conn.execute(
        "UPDATE Entries SET InFocus = ?1, Archived = ?2, UpdatedAt = ?3, CoachChangeId = ?4 \
         WHERE Id = ?5",
        params![
            i32::from(in_focus),
            i32::from(archived),
            now,
            record.previous_coach_change_id.as_deref(),
            &record.entry_id
        ],
    )?;
    Ok(())
}

/// Brings a deleted entry back with its lesson schedule.
pub(super) fn undo_entry_delete(
    conn: &Connection,
    record: &StoredCoachChangeRow,
    change_id: &str,
) -> Result<(), UndoStop> {
    if fetch_entry_by_id(conn, &record.entry_id)?.is_some() {
        return Err(overtaken(conn, record, ItemState::Other));
    }
    ensure_no_later_change(conn, record)?;
    let before = previous_row(record, change_id)?;
    let Some(entry) = before.get("entry").and_then(Value::as_object) else {
        return Err(corrupt(change_id, "no deleted entry").into());
    };
    if entry.get("Id").and_then(Value::as_str) != Some(record.entry_id.as_str()) {
        return Err(corrupt(change_id, "snapshot is of another item").into());
    }
    if entry.get("InFocus").and_then(Value::as_i64) == Some(1) && focus_is_full(conn)? {
        return Err(UndoStop::Refused(CoachUndoReason::FocusFull));
    }
    restore_row(conn, "Entries", "Id", entry, change_id)?;
    if let Some(review) = before.get("review").and_then(Value::as_object) {
        restore_row(conn, "LessonReviews", "EntryId", review, change_id)?;
    }
    Ok(())
}

/// The time class of a game note that came back; its snapshot has none.
pub(super) fn restore_note_time_class(
    conn: &Connection,
    record: &StoredCoachChangeRow,
    change_id: &str,
) -> Result<(), StoreOpError<NotebookError>> {
    let before = previous_row(record, change_id)?;
    let time_class = match before.get("TimeClass") {
        Some(Value::Null) => None,
        Some(Value::String(time_class)) => Some(time_class),
        _ => return Err(corrupt(change_id, "no time class of the game note")),
    };
    conn.execute(
        "UPDATE GameNotes SET TimeClass = ?1 WHERE AnalysisKey = ?2",
        params![time_class, &record.entry_id],
    )?;
    Ok(())
}

/// The valid picture ids of the lessons a live delete record can bring back, for the photo sweep.
/// Fails on a record that cannot be read, so the sweep deletes nothing.
pub(super) fn deleted_lesson_pictures(conn: &Connection) -> rusqlite::Result<Vec<String>> {
    let mut pictures = Vec::new();
    let mut statement = conn.prepare(
        "SELECT json_type(PreviousRow, '$.entry.PictureId'), \
                json_extract(PreviousRow, '$.entry.PictureId') FROM CoachChanges \
         WHERE EntryKind = 'lesson' AND Action = 'deleted' AND Undone = 0",
    )?;
    let mut rows = statement.query([])?;
    while let Some(row) = rows.next()? {
        // A lesson without a picture keeps the key with a JSON null; anything else but a text is
        // no readable lesson.
        let kind: Option<String> = row.get(0)?;
        match kind.as_deref() {
            Some("null") => {}
            Some("text") => {
                let picture: String = row.get(1)?;
                pictures.extend(is_valid_photo_id(&picture).then_some(picture));
            }
            _ => return Err(rusqlite::Error::InvalidQuery),
        }
    }
    Ok(pictures)
}

// ---------------------------------------------------------------------------
// Kinds of mistake
// ---------------------------------------------------------------------------

/// The kinds of mistake as `(id, name)`, in their order.
type KindList = Vec<(String, String)>;

/// What a kinds-of-mistake record keeps.
#[derive(Serialize, Deserialize)]
struct KindsSnapshot {
    change: KindsChange,
    /// Every kind.
    before: KindList,
    after: KindList,
    /// The takeaways a deleted kind had.
    takeaways: Vec<String>,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum KindsChange {
    Added,
    Renamed,
    Moved,
    Deleted,
}

fn kinds(
    conn: &Connection,
    cancel: &CancellationToken,
) -> Result<KindList, StoreOpError<NotebookError>> {
    Ok(fetch_all_mistake_categories(conn, cancel)?
        .into_iter()
        .map(|kind| (kind.id, kind.name))
        .collect())
}

fn write_order(conn: &Connection, kinds: &[(String, String)]) -> rusqlite::Result<()> {
    write_mistake_category_order(conn, kinds.iter().map(|(id, _)| id.as_str()))
}

/// Whether a kind other than `id` has this name, without regard to case.
fn name_taken(kinds: &[(String, String)], name: &str, id: Option<&str>) -> bool {
    let lower = name.to_lowercase();
    kinds
        .iter()
        .any(|(other, taken)| Some(other.as_str()) != id && taken.to_lowercase() == lower)
}

fn change_mistake_kind(
    tx: &Connection,
    turn_id: &str,
    change: &MistakeKindChange,
    now: i64,
    cancel: &CancellationToken,
) -> AccessResult {
    let seeded: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM NotebookMeta WHERE Key = ?1)",
        params![META_DEFAULT_CATEGORIES_SEEDED],
        |row| row.get(0),
    )?;
    if !seeded {
        return Ok(Err(CoachAccessRefusal::KindsNotSetUp));
    }
    if !has_capacity(tx, turn_id)? {
        return Ok(Err(CoachAccessRefusal::TurnLimit));
    }
    let before = kinds(tx, cancel)?;
    let mut after = before.clone();
    let mut takeaways = Vec::new();
    let index_of = |name: &str| {
        let lower = name.trim().to_lowercase();
        before
            .iter()
            .position(|(_, kind)| kind.to_lowercase() == lower)
            .ok_or_else(|| CoachAccessRefusal::NotFound(name.to_owned()))
    };
    let (kind, (id, title)) = match change {
        MistakeKindChange::Add { name } => {
            let Ok(name) = validate_category_name(name) else {
                return Ok(Err(CoachAccessRefusal::BadName));
            };
            if name_taken(&before, &name, None) {
                return Ok(Err(CoachAccessRefusal::NameTaken));
            }
            if before.len() >= MAX_MISTAKE_CATEGORIES {
                return Ok(Err(CoachAccessRefusal::KindsFull));
            }
            let added = (Uuid::new_v4().to_string(), name);
            // The order is written below.
            insert_mistake_category(tx, &added.0, &added.1, 0)?;
            after.push(added.clone());
            (KindsChange::Added, added)
        }
        MistakeKindChange::Rename { name, new_name } => {
            let index = match index_of(name) {
                Ok(index) => index,
                Err(refusal) => return Ok(Err(refusal)),
            };
            let Ok(new_name) = validate_category_name(new_name) else {
                return Ok(Err(CoachAccessRefusal::BadName));
            };
            if name_taken(&before, &new_name, Some(&before[index].0)) {
                return Ok(Err(CoachAccessRefusal::NameTaken));
            }
            rename_mistake_category_row(tx, &before[index].0, &new_name)?;
            after[index].1 = new_name;
            (KindsChange::Renamed, after[index].clone())
        }
        MistakeKindChange::Move { name, position } => {
            let index = match index_of(name) {
                Ok(index) => index,
                Err(refusal) => return Ok(Err(refusal)),
            };
            let moved = after.remove(index);
            after.insert(position.saturating_sub(1).min(after.len()), moved.clone());
            (KindsChange::Moved, moved)
        }
        MistakeKindChange::Delete { name } => {
            let index = match index_of(name) {
                Ok(index) => index,
                Err(refusal) => return Ok(Err(refusal)),
            };
            let deleted = after.remove(index);
            takeaways = tx
                .prepare("SELECT Id FROM GameNoteTakeaways WHERE CategoryId = ?1")?
                .query_map([&deleted.0], |row| row.get(0))?
                .collect::<rusqlite::Result<_>>()?;
            delete_mistake_category_row(tx, &deleted.0)?;
            (KindsChange::Deleted, deleted)
        }
    };
    write_order(tx, &after)?;
    let action = match kind {
        KindsChange::Added => CoachChangeAction::Written,
        KindsChange::Renamed | KindsChange::Moved => CoachChangeAction::Changed,
        KindsChange::Deleted => CoachChangeAction::Deleted,
    };
    let snapshot = serde_json::to_string(&KindsSnapshot {
        change: kind,
        before,
        after,
        takeaways,
    })
    .map_err(|_| StoreOpError::Domain(NotebookError::Storage))?;
    let change_id = record(
        tx,
        (turn_id, now),
        (action, CoachChangeKind::MistakeKind),
        (&id, &title),
        Before {
            coach_change_id: None,
            game_note: None,
            row: &snapshot,
        },
    )?;
    Ok(Ok(CoachAccessDone {
        id,
        title,
        change_id,
    }))
}

fn kind_named(kinds: &[(String, String)], id: &str) -> Option<(String, String)> {
    kinds.iter().find(|(kind, _)| kind == id).cloned()
}

/// The kind a record is about and its place, as they were before the change.
fn kind_before(
    snapshot: &KindsSnapshot,
    id: &str,
    change_id: &str,
) -> Result<(usize, (String, String)), StoreOpError<NotebookError>> {
    snapshot
        .before
        .iter()
        .cloned()
        .enumerate()
        .find(|(_, (kind, _))| kind == id)
        .ok_or_else(|| corrupt(change_id, "the kind is missing"))
}

fn same_order(a: &[(String, String)], b: &[(String, String)]) -> bool {
    a.iter().map(|(id, _)| id).eq(b.iter().map(|(id, _)| id))
}

/// The newest later change of any kind of mistake that gave the list another order and is not
/// undone: a kind added, moved or deleted.
fn later_reorder(
    conn: &Connection,
    record: &StoredCoachChangeRow,
) -> rusqlite::Result<Option<String>> {
    let mut later = conn.prepare(
        "SELECT Id, PreviousRow FROM CoachChanges \
         WHERE EntryKind = 'mistakeKind' AND Undone = 0 AND Seq > ?1 ORDER BY Seq DESC",
    )?;
    let mut rows = later.query([record.seq])?;
    while let Some(row) = rows.next()? {
        let raw: Option<String> = row.get(1)?;
        let snapshot = raw.and_then(|raw| serde_json::from_str::<KindsSnapshot>(&raw).ok());
        if snapshot.is_some_and(|kinds| !same_order(&kinds.before, &kinds.after)) {
            return row.get(0).map(Some);
        }
    }
    Ok(None)
}

/// What a kinds-of-mistake record changed and the kinds as they are, when the change can still be
/// undone: while what it touched reads as the Coach left it. An added kind is unused and keeps its
/// name, a renamed one keeps the new name and the old one is free, a move's order is unchanged, a
/// deleted kind's name is free and the list has room. The kinds keep no mark, so a refusal never
/// names the player.
fn undoable_kinds(
    conn: &Connection,
    record: &StoredCoachChangeRow,
    change_id: &str,
) -> Result<(KindsSnapshot, KindList), UndoStop> {
    let Some(snapshot) = record
        .previous_row
        .as_deref()
        .and_then(|raw| serde_json::from_str::<KindsSnapshot>(raw).ok())
    else {
        return Err(corrupt(change_id, "no readable kinds of mistake").into());
    };
    let id = record.entry_id.as_str();
    let current = kinds(conn, &CancellationToken::new())?;
    let now_named = kind_named(&current, id);
    let as_left = now_named.is_some() && now_named == kind_named(&snapshot.after, id);
    let before = || kind_before(&snapshot, id, change_id).map(|(_, kind)| kind);
    let refuse_unless_as_left = |holds: bool| {
        if holds {
            return Ok(());
        }
        let state = match now_named {
            Some(_) => ItemState::Other,
            None => ItemState::Gone,
        };
        Err(overtaken(conn, record, state))
    };
    let refuse_when = |refused: bool, reason: CoachUndoReason| {
        if refused {
            Err(UndoStop::Refused(reason))
        } else {
            Ok(())
        }
    };
    match snapshot.change {
        KindsChange::Added => {
            let used: bool = conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM GameNoteTakeaways WHERE CategoryId = ?1)",
                [id],
                |row| row.get(0),
            )?;
            refuse_unless_as_left(as_left)?;
            refuse_when(used, CoachUndoReason::InUse)?;
        }
        KindsChange::Renamed => {
            refuse_unless_as_left(as_left)?;
            let taken = name_taken(&current, &before()?.1, Some(id));
            refuse_when(taken, CoachUndoReason::NameTaken)?;
        }
        KindsChange::Moved => {
            let order_as_left = same_order(&current, &snapshot.after);
            if !order_as_left {
                if let Some(later) = later_reorder(conn, record)? {
                    return Err(UndoStop::Refused(CoachUndoReason::LaterCoachChange(later)));
                }
            }
            refuse_unless_as_left(order_as_left)?;
        }
        KindsChange::Deleted => {
            refuse_unless_as_left(now_named.is_none())?;
            let taken = name_taken(&current, &before()?.1, None);
            refuse_when(taken, CoachUndoReason::NameTaken)?;
            let full = current.len() >= MAX_MISTAKE_CATEGORIES;
            refuse_when(full, CoachUndoReason::KindsFull)?;
        }
    }
    ensure_no_later_change(conn, record)?;
    Ok((snapshot, current))
}

/// Whether a change of the kinds of mistake can still be undone, for the change list. They keep no
/// mark of the Coach's, so the record itself is compared.
pub(super) fn can_undo_mistake_kind_change(
    conn: &Connection,
    change_id: &str,
) -> Result<bool, StoreOpError<NotebookError>> {
    let Some(record) = read_coach_change_row(conn, change_id)? else {
        return Ok(false);
    };
    match undoable_kinds(conn, &record, change_id) {
        // An unreadable record stays offered, so that its undo says what is wrong.
        Ok(_) | Err(UndoStop::Store(StoreOpError::Domain(NotebookError::Storage))) => Ok(true),
        Err(UndoStop::Refused(_)) => Ok(false),
        Err(UndoStop::Store(error)) => Err(error),
    }
}

/// Undoes a change of the kinds of mistake ([`undoable_kinds`]).
pub(super) fn undo_mistake_kind_change(
    conn: &Connection,
    record: &StoredCoachChangeRow,
    change_id: &str,
) -> Result<(), UndoStop> {
    let (snapshot, mut current) = undoable_kinds(conn, record, change_id)?;
    let id = record.entry_id.as_str();
    match snapshot.change {
        KindsChange::Added => {
            delete_mistake_category_row(conn, id)?;
            current.retain(|(kind, _)| kind != id);
            write_order(conn, &current)?;
        }
        KindsChange::Renamed => {
            let (_, (_, old_name)) = kind_before(&snapshot, id, change_id)?;
            rename_mistake_category_row(conn, id, &old_name)?;
        }
        KindsChange::Moved => write_order(conn, &snapshot.before)?,
        KindsChange::Deleted => {
            let (place, deleted) = kind_before(&snapshot, id, change_id)?;
            insert_mistake_category(conn, &deleted.0, &deleted.1, 0)?;
            current.insert(place.min(current.len()), deleted);
            write_order(conn, &current)?;
            for takeaway in &snapshot.takeaways {
                conn.execute(
                    "UPDATE GameNoteTakeaways SET CategoryId = ?1 \
                     WHERE Id = ?2 AND CategoryId IS NULL",
                    [id, takeaway.as_str()],
                )?;
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests;
