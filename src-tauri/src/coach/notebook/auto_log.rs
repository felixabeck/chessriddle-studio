//! The automatic training log (GitHub #21): a practice session is written into the training log by
//! itself, with its active time and its number of exercises, and is attached to the task of its
//! day that names its trainer. A session still open counts too, up to its last answer (a trainer's
//! tab keeps its session while the player is elsewhere), and its entry grows with it.
//!
//! The practice records live in their own store (`coach/practice-sessions.db3`, d-20261213-04) and
//! keep only the newest sessions, so an entry keeps its own minutes and exercises. The ledger
//! `AutoLoggedSessions` is the only link between the two stores: one row per session that got an
//! entry. Its `NoteId` turns NULL when the entry is deleted (the foreign key), and such a session is
//! never logged again, so a deleted entry stays deleted.
//!
//! One pass, [`log_pending_sessions`], reads the sessions trained in since automatic logging was
//! switched on and writes what is missing in one notebook transaction. It runs, awaited, when a
//! session ends, at the start of a Coach turn (which covers the Coach's `training_log` in that
//! turn) and when the Training page opens ([`log_for_training_page`]). It never nests one store's
//! blocking work inside the other's. [`account`] does the same for the ChessRiddle puzzles solved on
//! the website or in the app.
//!
//! The ledger also says what became of an entry since Studio wrote it. While the entry has the
//! minutes Studio wrote last (`Minutes`), it grows with its session, whatever else was changed.
//! While nothing of it was changed (`NoteUpdatedAt` is the entry's `UpdatedAt`), it is attached to a
//! task of its day by [`attach_untouched_entries`], also one that got its trainer or its day after
//! the entry was written; an entry the player detached stays detached.
//!
//! A task's progress is kept by [`refresh_task_progress`] in `TrainingTasks.AutoDone`: a task whose
//! attached entries reach its planned minutes (or that has any, without minutes) is ticked
//! ([`TICKED_BY_ITSELF`]), and a task ticked by itself whose entries fall below is unticked again.
//! A tick by hand clears the mark; an untick by hand sets [`UNTICKED_BY_HAND`], and such a task is
//! not ticked by itself again until the player ticks it.

use std::{
    collections::BTreeSet,
    sync::{Arc, Mutex},
};

use rusqlite::{params, Connection, OptionalExtension};
use uuid::Uuid;

use super::{
    fetch_session_note_by_id, insert_session_note_tx, maybe_run_daily_backup, NotebookError,
    NotebookStore, StoreOpError, ValidatedSessionNoteFields, MAX_SESSION_MINUTES,
    MIN_SESSION_MINUTES,
};
use crate::coach::practice_sessions::{
    active_minutes, LoggableSession, PracticeSessionStore, PracticeStoreError, PracticeSurface,
    MAX_ACTIVE_GAP_MS,
};

pub(crate) mod account;

/// The `NotebookMeta` key holding when automatic logging was switched on, in ms since the epoch.
/// No row: switched off.
pub(super) const AUTO_LOG_SINCE_KEY: &str = "auto_log_since";

/// Below this much active time a session is not logged (#21: "Very short sessions are not
/// logged").
pub(crate) const MIN_AUTO_LOG_ACTIVE_MS: i64 = 2 * 60_000;

/// `TrainingTasks.AutoDone`: Studio may tick the task when its entries reach its minutes; any tick
/// it has is the player's.
pub(super) const AUTO_TICK_ALLOWED: i64 = 0;
/// `TrainingTasks.AutoDone`: Studio ticked the task when its entries reached its minutes.
pub(super) const TICKED_BY_ITSELF: i64 = 1;
/// `TrainingTasks.AutoDone`: the player unticked the task; Studio does not tick it again.
pub(super) const UNTICKED_BY_HAND: i64 = 2;

/// Schema 20: the trainer a task names, its automatic tick, the source, exercises and task of a
/// log entry, the ledger of logged practice sessions, and the view of logged minutes that counts a
/// task's planned minutes only while no entry is attached to it. Automatic logging starts switched
/// on from the moment of the migration, so no session that ended before is logged.
pub(super) const V20_ADDITIONS_SQL: &str = "\
    ALTER TABLE TrainingTasks ADD COLUMN Activity TEXT; \
    ALTER TABLE TrainingTasks ADD COLUMN AutoDone INTEGER NOT NULL DEFAULT 0 \
        CHECK (AutoDone IN (0, 1, 2)); \
    ALTER TABLE TrainingSessionNotes ADD COLUMN Source TEXT; \
    ALTER TABLE TrainingSessionNotes ADD COLUMN Exercises INTEGER \
        CHECK (Exercises IS NULL OR Exercises >= 0); \
    ALTER TABLE TrainingSessionNotes ADD COLUMN TaskId TEXT \
        REFERENCES TrainingTasks(Id) ON DELETE SET NULL; \
    CREATE INDEX TrainingSessionNotesByTask ON TrainingSessionNotes(TaskId); \
    CREATE TABLE AutoLoggedSessions ( \
        PracticeSessionId TEXT PRIMARY KEY NOT NULL, \
        NoteId TEXT REFERENCES TrainingSessionNotes(Id) ON DELETE SET NULL, \
        NoteUpdatedAt INTEGER, \
        LoggedAt INTEGER NOT NULL \
    ); \
    CREATE INDEX AutoLoggedSessionsByNote ON AutoLoggedSessions(NoteId); \
    DROP VIEW TrainingLoggedMinutes; \
    CREATE VIEW TrainingLoggedMinutes AS \
        SELECT Date, Minutes, AreaId, MaterialId FROM TrainingSessionNotes \
        UNION ALL \
        SELECT t.Date, t.Minutes, t.AreaId, t.MaterialId FROM TrainingTasks t \
            WHERE t.Done = 1 AND t.Minutes IS NOT NULL \
            AND NOT EXISTS (SELECT 1 FROM TrainingSessionNotes n WHERE n.TaskId = t.Id); \
    INSERT INTO NotebookMeta (Key, Value) \
        VALUES ('auto_log_since', CAST(CAST(strftime('%s', 'now') AS INTEGER) * 1000 AS TEXT));";

/// Schema 22: the minutes Studio wrote last into an entry. An entry changed before this schema has
/// none and stays as it is.
pub(super) const V22_ADDITIONS_SQL: &str = "\
    ALTER TABLE AutoLoggedSessions ADD COLUMN Minutes INTEGER; \
    UPDATE AutoLoggedSessions SET Minutes = ( \
        SELECT n.Minutes FROM TrainingSessionNotes n \
        WHERE n.Id = AutoLoggedSessions.NoteId \
        AND n.UpdatedAt = AutoLoggedSessions.NoteUpdatedAt);";

/// A surface read from a nullable column; an unknown value reads as none, with one warning.
pub(super) fn surface_column(
    raw: Option<String>,
    table: &str,
    id: &str,
) -> Option<PracticeSurface> {
    let raw = raw?;
    let surface = PracticeSurface::from_key(&raw);
    if surface.is_none() {
        log::warn!("notebook: {table} {id} names an unknown trainer {raw:?}; read as none");
    }
    surface
}

/// What an automatic entry records, in English for the Coach and the export ("logged by Studio:
/// ChessRiddle Training, 24 exercises"); `None` for an entry logged by hand.
pub(crate) fn entry_source_text(note: &super::TrainingSessionNote) -> Option<String> {
    let trainer = if note.solved_elsewhere {
        "ChessRiddle puzzles on the website or in the app"
    } else {
        note.source?.label()
    };
    Some(match note.exercises {
        Some(count) => format!(
            "logged by Studio: {trainer}, {count} exercise{}",
            if count == 1 { "" } else { "s" }
        ),
        None => format!("logged by Studio: {trainer}"),
    })
}

/// The moment `NotebookMeta` holds under `key`, in ms since the epoch; a value that is no time
/// reads as none, with a warning.
fn meta_ms(conn: &Connection, key: &str) -> rusqlite::Result<Option<i64>> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT Value FROM NotebookMeta WHERE Key = ?1",
            [key],
            |row| row.get(0),
        )
        .optional()?;
    Ok(raw.and_then(|value| match value.parse() {
        Ok(ms) => Some(ms),
        Err(_) => {
            log::warn!("notebook: {key} holds no time ({value:?}); read as missing");
            None
        }
    }))
}

fn set_meta_ms(conn: &Connection, key: &str, ms: i64) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT OR REPLACE INTO NotebookMeta (Key, Value) VALUES (?1, ?2)",
        params![key, ms.to_string()],
    )?;
    Ok(())
}

/// When automatic logging was switched on, `None` when it is off.
pub(super) fn auto_log_since(conn: &Connection) -> rusqlite::Result<Option<i64>> {
    meta_ms(conn, AUTO_LOG_SINCE_KEY)
}

/// Switches automatic logging on from `now`, or off. Switching on while on keeps the first moment,
/// so no session is logged twice and none is skipped.
pub(super) fn set_auto_log_tx(conn: &Connection, on: bool, now: i64) -> rusqlite::Result<()> {
    if on {
        // A stored moment stays; one that is not a time is replaced.
        if auto_log_since(conn)?.is_none() {
            set_meta_ms(conn, AUTO_LOG_SINCE_KEY, now)?;
        }
    } else {
        conn.execute(
            "DELETE FROM NotebookMeta WHERE Key = ?1",
            [AUTO_LOG_SINCE_KEY],
        )?;
    }
    Ok(())
}

/// Recomputes the tick of each named task from its attached entries (see the module comment).
/// Ids of tasks that do not exist are passed over.
pub(super) fn refresh_task_progress<'a>(
    conn: &Connection,
    task_ids: impl IntoIterator<Item = &'a str>,
    now: i64,
) -> rusqlite::Result<()> {
    let ids: BTreeSet<&str> = task_ids.into_iter().collect();
    for id in ids {
        let row: Option<(Option<i64>, i64, i64, i64, i64)> = conn
            .query_row(
                "SELECT t.Minutes, t.Done, t.AutoDone, \
                     (SELECT COUNT(*) FROM TrainingSessionNotes n WHERE n.TaskId = t.Id), \
                     (SELECT COALESCE(SUM(n.Minutes), 0) FROM TrainingSessionNotes n \
                         WHERE n.TaskId = t.Id) \
                 FROM TrainingTasks t WHERE t.Id = ?1",
                [id],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                    ))
                },
            )
            .optional()?;
        let Some((planned, done, auto_done, attached, logged)) = row else {
            continue;
        };
        let reached = attached > 0 && planned.is_none_or(|planned| logged >= planned);
        if reached && done == 0 && auto_done != UNTICKED_BY_HAND {
            conn.execute(
                "UPDATE TrainingTasks SET Done = 1, AutoDone = ?3, UpdatedAt = ?2 WHERE Id = ?1",
                params![id, now, TICKED_BY_ITSELF],
            )?;
        } else if !reached && done != 0 && auto_done == TICKED_BY_ITSELF {
            conn.execute(
                "UPDATE TrainingTasks SET Done = 0, AutoDone = ?3, UpdatedAt = ?2 WHERE Id = ?1",
                params![id, now, AUTO_TICK_ALLOWED],
            )?;
        }
    }
    Ok(())
}

/// Whether `task_id` names a task on `date` (the same-day rule of an entry's task).
pub(super) fn task_is_on(conn: &Connection, task_id: &str, date: &str) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM TrainingTasks WHERE Id = ?1 AND Date = ?2)",
        params![task_id, date],
        |row| row.get(0),
    )
}

/// SQL: the entry `n` is an automatic one nobody changed since Studio last wrote it.
const UNTOUCHED_ENTRY: &str = "EXISTS (SELECT 1 FROM AutoLoggedSessions l \
     WHERE l.NoteId = n.Id AND l.NoteUpdatedAt = n.UpdatedAt)";

/// The task an entry of `surface` on `date` is attached to: the first task of the day naming that
/// trainer that is not complete yet, else the first one naming it; `None` without one.
fn task_for(
    conn: &Connection,
    surface: PracticeSurface,
    date: &str,
) -> rusqlite::Result<Option<String>> {
    conn.query_row(
        "SELECT t.Id FROM TrainingTasks t \
         WHERE t.Date = ?1 AND t.Activity = ?2 \
         ORDER BY CASE WHEN t.Done = 0 THEN 0 ELSE 1 END, t.SortOrder ASC, t.Id ASC \
         LIMIT 1",
        params![date, surface.key()],
        |row| row.get(0),
    )
    .optional()
}

/// Gives an entry the area and the material of the task it counts toward, where it has none: for a
/// link the player or the Coach sets. Studio's own links use [`replace_task_refs`], and an undo
/// leaves a changed entry as it is.
pub(super) fn take_task_refs(conn: &Connection, note_id: &str) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE TrainingSessionNotes AS n SET \
             AreaId = COALESCE(AreaId, \
                 (SELECT t.AreaId FROM TrainingTasks t WHERE t.Id = n.TaskId)), \
             MaterialId = COALESCE(MaterialId, \
                 (SELECT t.MaterialId FROM TrainingTasks t WHERE t.Id = n.TaskId)) \
         WHERE n.Id = ?1",
        [note_id],
    )?;
    Ok(())
}

/// Gives an untouched entry ([`is_untouched`]) exactly the area and the material of the task it
/// counts toward. It has them only from a task, so what is left of an earlier one is replaced.
pub(super) fn replace_task_refs(conn: &Connection, note_id: &str) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE TrainingSessionNotes SET AreaId = NULL, MaterialId = NULL WHERE Id = ?1",
        [note_id],
    )?;
    take_task_refs(conn, note_id)
}

/// Attaches the untouched automatic entries of `surface` on `date` that count toward no task to
/// the task [`task_for`] names, with its area and material, and recomputes its tick; answers how
/// many it attached. The pass calls it, and so does every write that gives a task a trainer or a
/// day, so the training counts once in whichever order the entry and the task came.
pub(super) fn attach_untouched_entries(
    conn: &Connection,
    surface: PracticeSurface,
    date: &str,
    now: i64,
) -> rusqlite::Result<u32> {
    let free: Vec<String> = conn
        .prepare_cached(&format!(
            "SELECT n.Id FROM TrainingSessionNotes n \
             WHERE n.Date = ?1 AND n.Source = ?2 AND n.TaskId IS NULL AND {UNTOUCHED_ENTRY} \
             ORDER BY n.CreatedAt ASC, n.rowid ASC"
        ))?
        .query_map(params![date, surface.key()], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let mut attached = 0;
    for note_id in free {
        // Asked again for each entry: the one before may have completed its task.
        let Some(task_id) = task_for(conn, surface, date)? else {
            break;
        };
        conn.execute(
            "UPDATE TrainingSessionNotes SET TaskId = ?2, UpdatedAt = ?3 WHERE Id = ?1",
            params![note_id, task_id, now],
        )?;
        replace_task_refs(conn, &note_id)?;
        conn.execute(
            "UPDATE AutoLoggedSessions SET NoteUpdatedAt = ?2 WHERE NoteId = ?1",
            params![note_id, now],
        )?;
        refresh_task_progress(conn, [task_id.as_str()], now)?;
        attached += 1;
    }
    Ok(attached)
}

/// The practice sessions entry `note_id` was written from.
pub(super) fn sessions_of(conn: &Connection, note_id: &str) -> rusqlite::Result<Vec<String>> {
    let mut stmt = conn
        .prepare("SELECT PracticeSessionId FROM AutoLoggedSessions WHERE NoteId = ?1 ORDER BY 1")?;
    let ids = stmt.query_map([note_id], |row| row.get(0))?;
    ids.collect()
}

/// Connects an entry whose deletion was undone to its practice `session` again: deleting it had
/// cleared the link through the foreign key.
pub(super) fn reconnect_session(
    conn: &Connection,
    session: &str,
    note_id: &str,
) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE AutoLoggedSessions SET NoteId = ?2 \
         WHERE PracticeSessionId = ?1 AND NoteId IS NULL",
        [session, note_id],
    )?;
    Ok(())
}

/// Whether the entry still has the minutes Studio wrote last, so it grows with its session.
pub(super) fn follows_its_session(conn: &Connection, note_id: &str) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM TrainingSessionNotes n \
             JOIN AutoLoggedSessions l ON l.NoteId = n.Id AND l.Minutes = n.Minutes \
             WHERE n.Id = ?1)",
        [note_id],
        |row| row.get(0),
    )
}

/// Whether `note_id` is an automatic entry nobody changed since Studio last wrote it.
pub(super) fn is_untouched(conn: &Connection, note_id: &str) -> rusqlite::Result<bool> {
    conn.query_row(
        &format!(
            "SELECT EXISTS(SELECT 1 FROM TrainingSessionNotes n WHERE n.Id = ?1 AND {UNTOUCHED_ENTRY})"
        ),
        [note_id],
        |row| row.get(0),
    )
}

/// Detaches the untouched automatic entries of task `id` whose trainer it no longer names, except
/// `kept`: they were attached only because it named their trainer, and their area and material are
/// the task's. A task about to be removed names none (`None`).
pub(super) fn detach_notes_of_other_trainers(
    conn: &Connection,
    id: &str,
    activity: Option<PracticeSurface>,
    kept: &BTreeSet<&str>,
) -> rusqlite::Result<()> {
    let attached: Vec<String> = conn
        .prepare(&format!(
            "SELECT n.Id FROM TrainingSessionNotes n \
             WHERE n.TaskId = ?1 AND n.Source IS NOT ?2 AND {UNTOUCHED_ENTRY}"
        ))?
        .query_map(params![id, activity.map(PracticeSurface::key)], |row| {
            row.get(0)
        })?
        .collect::<rusqlite::Result<_>>()?;
    for note_id in attached {
        if !kept.contains(note_id.as_str()) {
            conn.execute(
                "UPDATE TrainingSessionNotes \
                 SET TaskId = NULL, AreaId = NULL, MaterialId = NULL WHERE Id = ?1",
                [note_id],
            )?;
        }
    }
    Ok(())
}

/// What one pass wrote.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct PassWritten {
    pub(crate) created: u32,
    pub(crate) updated: u32,
}

/// Writes the entries of `sessions` that are missing or behind, in one transaction: a store failure
/// leaves nothing half written. A session whose day cannot be told is passed over with a warning.
pub(super) fn write_sessions(
    conn: &Connection,
    sessions: &[LoggableSession],
    local_day: &dyn Fn(f64) -> Option<chrono::NaiveDate>,
    now: i64,
    max_session_notes: usize,
) -> Result<PassWritten, StoreOpError<NotebookError>> {
    let mut written = PassWritten::default();
    for session in sessions {
        if session.active_ms < MIN_AUTO_LOG_ACTIVE_MS {
            continue;
        }
        let minutes = active_minutes(session.active_ms).clamp(
            i64::from(MIN_SESSION_MINUTES),
            i64::from(MAX_SESSION_MINUTES),
        );
        let ledger: Option<(Option<String>, Option<i64>)> = conn
            .query_row(
                "SELECT NoteId, NoteUpdatedAt FROM AutoLoggedSessions WHERE PracticeSessionId = ?1",
                [&session.id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        match ledger {
            // Its entry was deleted: it stays deleted.
            Some((None, _)) => {}
            // A session that went on: its entry grows with it while it has the minutes Studio wrote.
            // Only ever grows: a pass that read the session earlier must not take answers back.
            Some((Some(note_id), note_updated_at)) => {
                let Some(entry) = fetch_session_note_by_id(conn, &note_id)? else {
                    continue;
                };
                let untouched = note_updated_at == Some(entry.updated_at as i64);
                let grew =
                    minutes > i64::from(entry.minutes) || Some(session.exercises) > entry.exercises;
                let mut changed = false;
                if grew && follows_its_session(conn, &note_id)? {
                    conn.execute(
                        "UPDATE TrainingSessionNotes SET Minutes = ?2, Exercises = ?3, \
                             UpdatedAt = ?4 \
                         WHERE Id = ?1",
                        params![note_id, minutes, session.exercises, now],
                    )?;
                    // A changed entry stays marked as changed.
                    conn.execute(
                        "UPDATE AutoLoggedSessions SET Minutes = ?2, NoteUpdatedAt = ?3 \
                         WHERE PracticeSessionId = ?1",
                        params![
                            session.id,
                            minutes,
                            if untouched {
                                Some(now)
                            } else {
                                note_updated_at
                            }
                        ],
                    )?;
                    refresh_task_progress(conn, entry.task_id.as_deref(), now)?;
                    changed = true;
                }
                if untouched && entry.task_id.is_none() {
                    changed |=
                        attach_untouched_entries(conn, session.surface, &entry.date, now)? > 0;
                }
                written.updated += u32::from(changed);
            }
            None => {
                let Some(day) = local_day(session.started_at as f64) else {
                    log::warn!(
                        "notebook: automatic log passed over session {} ({}): its day cannot be told",
                        session.id,
                        session.surface.key()
                    );
                    continue;
                };
                let date = day.format("%Y-%m-%d").to_string();
                let note_id = Uuid::new_v4().to_string();
                insert_session_note_tx(
                    conn,
                    &note_id,
                    &ValidatedSessionNoteFields {
                        date: date.clone(),
                        minutes: u32::try_from(minutes).unwrap_or(MIN_SESSION_MINUTES),
                        area_id: None,
                        material_id: None,
                        text: String::new(),
                        task_id: None,
                        source: Some(session.surface),
                        exercises: Some(session.exercises),
                    },
                    now,
                    max_session_notes,
                )?;
                conn.execute(
                    "INSERT INTO AutoLoggedSessions \
                        (PracticeSessionId, NoteId, NoteUpdatedAt, LoggedAt, Minutes) \
                     VALUES (?1, ?2, ?3, ?3, ?4)",
                    params![session.id, note_id, now, minutes],
                )?;
                attach_untouched_entries(conn, session.surface, &date, now)?;
                written.created += 1;
            }
        }
    }
    Ok(written)
}

impl NotebookStore {
    /// Whether automatic logging is on.
    pub(crate) async fn auto_log_on(self: &Arc<Self>) -> Result<bool, NotebookError> {
        self.run_db("auto_log_on", |open, _max_entries, _cancel| {
            Ok(auto_log_since(&open.connection)?.is_some())
        })
        .await
    }

    /// Switches automatic logging on or off; answers the state now stored.
    pub(crate) async fn set_auto_log(self: &Arc<Self>, on: bool) -> Result<bool, NotebookError> {
        let now = self.now_ms();
        self.run_db("set_auto_log", move |open, _max_entries, _cancel| {
            set_auto_log_tx(&open.connection, on, now)?;
            Ok(auto_log_since(&open.connection)?.is_some())
        })
        .await
    }

    async fn auto_log_cutoff(self: &Arc<Self>) -> Result<Option<i64>, NotebookError> {
        self.run_db("auto_log_cutoff", |open, _max_entries, _cancel| {
            Ok(auto_log_since(&open.connection)?)
        })
        .await
    }

    async fn write_auto_log(
        self: &Arc<Self>,
        sessions: Vec<LoggableSession>,
    ) -> Result<PassWritten, NotebookError> {
        let now = self.now_ms();
        let today = self.local_now().date();
        let local_day = self.local_day();
        let max_session_notes = self.max_session_notes;
        self.run_db("write_auto_log", move |open, _max_entries, cancel| {
            // Logging is switched off between the read and this write: nothing is written.
            let Some(since) = auto_log_since(&open.connection)? else {
                return Ok(PassWritten::default());
            };
            maybe_run_daily_backup(open, today, cancel);
            let sessions: Vec<LoggableSession> = sessions
                .into_iter()
                // An open session ends at its last answer so far.
                .filter(|session| session.ended_at >= since)
                .collect();
            let tx = open.connection.unchecked_transaction()?;
            let written = write_sessions(&tx, &sessions, &*local_day, now, max_session_notes)?;
            tx.commit()?;
            Ok(written)
        })
        .await
    }
}

/// Why a pass stopped.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum PassFailure {
    Cancelled,
    /// The notebook failed; the caller decides what the player sees.
    Notebook(NotebookError),
    /// The practice records could not be read; logged, nothing written.
    Practice(PracticeStoreError),
}

/// The last failure a pass logged, so a store that stays broken is logged once, not on every pass.
static LAST_LOGGED_FAILURE: Mutex<Option<PassFailure>> = Mutex::new(None);

fn note_failure(failure: PassFailure, trigger: &str) {
    let mut last = LAST_LOGGED_FAILURE
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if *last != Some(failure) {
        log::warn!(
            "notebook: automatic training log stopped after {trigger}: {failure:?}; the next pass \
             tries again"
        );
        *last = Some(failure);
    }
}

fn note_success() {
    *LAST_LOGGED_FAILURE
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner) = None;
}

/// Writes the entries of every session trained in since automatic logging was switched on that are
/// missing or behind (see the module comment). Each store is used in its own call, one after the
/// other.
/// `trigger` names what ran the pass (a session's end, a Coach turn, the Training page opening) in
/// the one line a failure logs.
pub(crate) async fn log_pending_sessions(
    practice: &PracticeSessionStore,
    notebook: &Arc<NotebookStore>,
    trigger: &str,
) -> Result<PassWritten, PassFailure> {
    let result = async {
        let since = match notebook.auto_log_cutoff().await {
            Ok(Some(since)) => since,
            Ok(None) => return Ok(PassWritten::default()),
            Err(NotebookError::Cancelled) => return Err(PassFailure::Cancelled),
            Err(error) => return Err(PassFailure::Notebook(error)),
        };
        let sessions = match practice.loggable_since(since).await {
            Ok(sessions) => sessions,
            Err(PracticeStoreError::Cancelled) => return Err(PassFailure::Cancelled),
            Err(error) => return Err(PassFailure::Practice(error)),
        };
        if sessions.is_empty() {
            return Ok(PassWritten::default());
        }
        match notebook.write_auto_log(sessions).await {
            Ok(written) => Ok(written),
            Err(NotebookError::Cancelled) => Err(PassFailure::Cancelled),
            Err(error) => Err(PassFailure::Notebook(error)),
        }
    }
    .await;
    match result {
        Ok(_) => note_success(),
        Err(PassFailure::Cancelled) => {}
        Err(failure) => note_failure(failure, trigger),
    }
    result
}

/// The pass the Training page runs when it opens (#21), beside its first reads: sessions no pass
/// logged yet (one still open in a trainer's tab, one the practice store's open sweep closed, or
/// one whose end hook failed) reach the log, and the page reads again when this answers more than
/// 0. Answers how many entries were written or updated. A practice store that cannot be read fails
/// open (`0`, logged by the pass); a notebook failure, `Cancelled` included, is the page's to
/// handle.
pub(crate) async fn log_for_training_page(
    practice: &PracticeSessionStore,
    notebook: &Arc<NotebookStore>,
) -> Result<u32, NotebookError> {
    match log_pending_sessions(practice, notebook, "the Training page opening").await {
        Ok(written) => Ok(written.created + written.updated),
        Err(PassFailure::Cancelled) => Err(NotebookError::Cancelled),
        Err(PassFailure::Notebook(error)) => Err(error),
        Err(PassFailure::Practice(_)) => Ok(0),
    }
}

/// Whether Studio logs practice sessions by itself.
#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_get_auto_log(
    state: tauri::State<'_, crate::AppState>,
) -> Result<bool, NotebookError> {
    state.notebook.auto_log_on().await
}

/// Switches the automatic training log on (from now) or off; answers the state stored.
#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_set_auto_log(
    on: bool,
    state: tauri::State<'_, crate::AppState>,
) -> Result<bool, NotebookError> {
    state.notebook.set_auto_log(on).await
}

/// Logs the practice sessions no pass has logged yet, open ones up to their last answer, for the
/// Training page that opens (#21); answers how many training log entries were written or updated, so
/// the page reads again when it is more than 0. An unreadable practice store answers 0; a notebook
/// error is returned.
#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_log_pending_sessions(
    state: tauri::State<'_, crate::AppState>,
) -> Result<u32, NotebookError> {
    log_for_training_page(&state.practice_sessions, &state.notebook).await
}

#[cfg(test)]
mod tests;
