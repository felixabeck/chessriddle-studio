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
//! Sessions too short to be logged alone count together per day and activity ([`combine_short`]).
//! [`games`] writes the online games the player played and the time spent on their own games by the
//! same rules.
//!
//! An entry without a task goes to the plan's area for its activity ([`AREA_OF_ENTRY`]); a task's
//! area comes before that.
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
    collections::{BTreeMap, BTreeSet, HashMap},
    sync::{Arc, Mutex},
};

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use specta::Type;
use uuid::Uuid;

use super::{
    fetch_session_note_by_id, insert_session_note_tx, maybe_run_daily_backup, NotebookError,
    NotebookStore, StoreOpError, TrainingActivity, ValidatedSessionNoteFields, AREA_OF_ENTRY,
    MAX_SESSION_MINUTES, MIN_SESSION_MINUTES,
};
use crate::coach::practice_sessions::{
    active_minutes, LoggableSession, PracticeSessionStore, PracticeStoreError, MAX_ACTIVE_GAP_MS,
};

pub(crate) mod account;
pub(crate) mod games;

/// The `NotebookMeta` key holding when automatic logging was switched on, in ms since the epoch.
/// No row: switched off.
pub(super) const AUTO_LOG_SINCE_KEY: &str = "auto_log_since";

/// Below this much active time a session is not logged alone (#21: "Very short sessions are not
/// logged"); a day's short sessions of one activity count together.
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

/// One session as an entry of the log records it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct LoggedSession {
    /// The ledger's id: the practice session's, or one made of a prefix and what it stands for.
    pub(super) id: String,
    pub(super) activity: TrainingActivity,
    pub(super) started_at: i64,
    pub(super) ended_at: i64,
    /// Still going on, so a short one may yet get an entry of its own.
    pub(super) open: bool,
    pub(super) active_ms: i64,
    /// `None` for an activity without exercises.
    pub(super) exercises: Option<u32>,
    pub(super) subject: Option<String>,
}

impl From<LoggableSession> for LoggedSession {
    fn from(session: LoggableSession) -> Self {
        Self {
            id: session.id,
            activity: session.surface.into(),
            started_at: session.started_at,
            ended_at: session.ended_at,
            open: session.open,
            active_ms: session.active_ms,
            exercises: Some(session.exercises),
            subject: None,
        }
    }
}

impl LoggedSession {
    pub(super) fn is_long_enough(&self) -> bool {
        self.active_ms >= MIN_AUTO_LOG_ACTIVE_MS
    }
}

/// What an automatic entry records, in English for the Coach and the export ("logged by Studio:
/// ChessRiddle Training, 24 exercises"); `None` for an entry logged by hand.
pub(crate) fn entry_source_text(note: &super::TrainingSessionNote) -> Option<String> {
    let trainer = if note.solved_elsewhere {
        "ChessRiddle puzzles on the website or in the app"
    } else {
        note.source?.label()
    };
    Some(match (&note.subject, note.exercises) {
        (Some(subject), _) => format!("logged by Studio: {trainer}, {subject}"),
        (None, Some(count)) => format!(
            "logged by Studio: {trainer}, {count} exercise{}",
            if count == 1 { "" } else { "s" }
        ),
        (None, None) => format!("logged by Studio: {trainer}"),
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

/// The task an entry of `activity` on `date` is attached to: the first task of the day naming that
/// trainer that is not complete yet, else the first one naming it; `None` without one.
fn task_for(
    conn: &Connection,
    activity: TrainingActivity,
    date: &str,
) -> rusqlite::Result<Option<String>> {
    conn.query_row(
        "SELECT t.Id FROM TrainingTasks t \
         WHERE t.Date = ?1 AND t.Activity = ?2 \
         ORDER BY CASE WHEN t.Done = 0 THEN 0 ELSE 1 END, t.SortOrder ASC, t.Id ASC \
         LIMIT 1",
        params![date, activity.key()],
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
/// counts toward, and the area of its activity where the task has none. It has them only from
/// Studio, so what is left of an earlier task is replaced.
pub(super) fn replace_task_refs(conn: &Connection, note_id: &str) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE TrainingSessionNotes SET AreaId = NULL, MaterialId = NULL WHERE Id = ?1",
        [note_id],
    )?;
    take_task_refs(conn, note_id)?;
    conn.execute(
        &format!(
            "UPDATE TrainingSessionNotes AS n SET AreaId = COALESCE(AreaId, {AREA_OF_ENTRY}) \
             WHERE n.Id = ?1"
        ),
        [note_id],
    )?;
    Ok(())
}

/// Gives every untouched entry without a task and an area the area of its activity: the plan has
/// just been written.
pub(super) fn give_entries_their_area(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute(
        &format!(
            "UPDATE TrainingSessionNotes AS n SET AreaId = {AREA_OF_ENTRY} \
             WHERE n.TaskId IS NULL AND n.AreaId IS NULL AND n.Source IS NOT NULL \
             AND {UNTOUCHED_ENTRY}"
        ),
        [],
    )?;
    Ok(())
}

/// Attaches the untouched automatic entries of `activity` on `date` that count toward no task to
/// the task [`task_for`] names, with its area and material, and recomputes its tick; answers how
/// many it attached. The pass calls it, and so does every write that gives a task a trainer or a
/// day, so the training counts once in whichever order the entry and the task came.
pub(super) fn attach_untouched_entries(
    conn: &Connection,
    activity: TrainingActivity,
    date: &str,
    now: i64,
) -> rusqlite::Result<u32> {
    let free: Vec<String> = conn
        .prepare_cached(&format!(
            "SELECT n.Id FROM TrainingSessionNotes n \
             WHERE n.Date = ?1 AND n.Source = ?2 AND n.TaskId IS NULL AND {UNTOUCHED_ENTRY} \
             ORDER BY n.CreatedAt ASC, n.rowid ASC"
        ))?
        .query_map(params![date, activity.key()], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let mut attached = 0;
    for note_id in free {
        // Asked again for each entry: the one before may have completed its task.
        let Some(task_id) = task_for(conn, activity, date)? else {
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

/// Detaches the untouched automatic entries of task `id` whose activity it no longer names,
/// except `kept`: they were attached only because it named their activity, and their area and material are
/// the task's; they go to the area of their activity. A task about to be removed names none (`None`).
pub(super) fn detach_notes_of_other_activities(
    conn: &Connection,
    id: &str,
    activity: Option<TrainingActivity>,
    kept: &BTreeSet<&str>,
) -> rusqlite::Result<()> {
    let attached: Vec<String> = conn
        .prepare(&format!(
            "SELECT n.Id FROM TrainingSessionNotes n \
             WHERE n.TaskId = ?1 AND n.Source IS NOT ?2 AND {UNTOUCHED_ENTRY}"
        ))?
        .query_map(params![id, activity.map(TrainingActivity::key)], |row| {
            row.get(0)
        })?
        .collect::<rusqlite::Result<_>>()?;
    for note_id in attached {
        if !kept.contains(note_id.as_str()) {
            conn.execute(
                &format!(
                    "UPDATE TrainingSessionNotes AS n \
                     SET TaskId = NULL, AreaId = {AREA_OF_ENTRY}, MaterialId = NULL WHERE n.Id = ?1"
                ),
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

/// What a pass that the renderer asked for did.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrainingLogged {
    /// How many training log entries were written or updated; the page reads again when it is more
    /// than 0.
    pub(crate) written: u32,
    /// `false` when a source of the pass could not be read, so the log may lack training until a
    /// later pass.
    pub(crate) complete: bool,
}

impl TrainingLogged {
    fn new(written: PassWritten, complete: bool) -> Self {
        Self {
            written: written.created + written.updated,
            complete,
        }
    }
}

/// The ledger id of a day's short sessions of one activity is this, the activity and the date.
const SHORT_SESSIONS_PREFIX: &str = "short-";

/// Puts the sessions too short for an entry of their own together, per local day and activity, once
/// the day's training of that activity reaches [`MIN_AUTO_LOG_ACTIVE_MS`]. A session put together
/// with others stays there, also when it goes on later (`CombinedSessions`), so its time never
/// counts twice. One that is still going on waits: it may yet get an entry of its own.
fn combine_short(
    conn: &Connection,
    sessions: Vec<LoggedSession>,
    local_day: &dyn Fn(f64) -> Option<chrono::NaiveDate>,
    now: i64,
) -> rusqlite::Result<Vec<LoggedSession>> {
    let combined_before: HashMap<String, String> = conn
        .prepare("SELECT PracticeSessionId, CombinedId FROM CombinedSessions")?
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let mut has_entry = conn
        .prepare("SELECT EXISTS(SELECT 1 FROM AutoLoggedSessions WHERE PracticeSessionId = ?1)")?;

    #[derive(Default)]
    struct Day {
        /// The time of the sessions with an entry of their own.
        alone_ms: i64,
        together: Vec<LoggedSession>,
        short: Vec<LoggedSession>,
    }
    let mut days: BTreeMap<String, Day> = BTreeMap::new();
    let mut out = Vec::with_capacity(sessions.len());
    for session in sessions {
        if let Some(id) = combined_before.get(&session.id) {
            days.entry(id.clone()).or_default().together.push(session);
            continue;
        }
        let Some(day) = local_day(session.started_at as f64) else {
            if session.is_long_enough() {
                out.push(session);
            }
            continue;
        };
        let id = format!(
            "{SHORT_SESSIONS_PREFIX}{}-{}",
            session.activity.key(),
            day.format("%Y-%m-%d")
        );
        let entry = days.entry(id).or_default();
        if session.is_long_enough() || has_entry.query_row([&session.id], |row| row.get(0))? {
            entry.alone_ms += session.active_ms;
            out.push(session);
        } else if !session.open || now - session.ended_at > MAX_ACTIVE_GAP_MS {
            entry.short.push(session);
        }
    }
    for (id, day) in days {
        let time_of = |sessions: &[LoggedSession]| -> i64 {
            sessions.iter().map(|session| session.active_ms).sum()
        };
        let together_ms = time_of(&day.together) + time_of(&day.short);
        let is_new = day.together.is_empty();
        if is_new
            && (day.short.is_empty()
                || day.alone_ms + together_ms < MIN_AUTO_LOG_ACTIVE_MS
                || active_minutes(together_ms) < i64::from(MIN_SESSION_MINUTES))
        {
            continue;
        }
        for session in &day.short {
            conn.execute(
                "INSERT INTO CombinedSessions (PracticeSessionId, CombinedId) VALUES (?1, ?2)",
                params![session.id, id],
            )?;
        }
        let sessions: Vec<LoggedSession> = day.together.into_iter().chain(day.short).collect();
        out.extend(together(id, &sessions));
    }
    Ok(out)
}

/// `sessions` as one, under `id`; `None` without any.
fn together(id: String, sessions: &[LoggedSession]) -> Option<LoggedSession> {
    let first = sessions.first()?;
    let same_subject = sessions.iter().all(|other| other.subject == first.subject);
    Some(LoggedSession {
        id,
        activity: first.activity,
        started_at: sessions.iter().map(|session| session.started_at).min()?,
        ended_at: sessions.iter().map(|session| session.ended_at).max()?,
        open: sessions.iter().any(|session| session.open),
        active_ms: sessions.iter().map(|session| session.active_ms).sum(),
        exercises: sessions
            .iter()
            .filter_map(|session| session.exercises)
            .reduce(u32::saturating_add),
        subject: first.subject.clone().filter(|_| same_subject),
    })
}

/// Writes the entries of `sessions` that are missing or behind, in one transaction: a store failure
/// leaves nothing half written. The caller has left out what is too short. A session whose day
/// cannot be told is passed over with a warning.
pub(super) fn write_sessions(
    conn: &Connection,
    sessions: &[LoggedSession],
    local_day: &dyn Fn(f64) -> Option<chrono::NaiveDate>,
    now: i64,
    max_session_notes: usize,
) -> Result<PassWritten, StoreOpError<NotebookError>> {
    let mut written = PassWritten::default();
    for session in sessions {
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
                    minutes > i64::from(entry.minutes) || session.exercises > entry.exercises;
                // A second game joined: the entry no longer names one, also when the minutes stay.
                let holds_several = entry.subject.is_some() && session.subject.is_none();
                let mut changed = false;
                if (grew || holds_several) && follows_its_session(conn, &note_id)? {
                    conn.execute(
                        "UPDATE TrainingSessionNotes SET Minutes = ?2, Exercises = ?3, \
                             Subject = ?4, UpdatedAt = ?5 \
                         WHERE Id = ?1",
                        params![note_id, minutes, session.exercises, session.subject, now],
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
                        attach_untouched_entries(conn, session.activity, &entry.date, now)? > 0;
                }
                written.updated += u32::from(changed);
            }
            None => {
                let Some(day) = local_day(session.started_at as f64) else {
                    log::warn!(
                        "notebook: automatic log passed over session {} ({}): its day cannot be told",
                        session.id,
                        session.activity.key()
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
                        source: Some(session.activity),
                        exercises: session.exercises,
                        subject: session.subject.clone(),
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
                replace_task_refs(conn, &note_id)?;
                attach_untouched_entries(conn, session.activity, &date, now)?;
                written.created += 1;
            }
        }
    }
    Ok(written)
}

impl NotebookStore {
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
            let mut sessions: Vec<LoggedSession> = sessions
                .into_iter()
                // An open session ends at its last answer so far.
                .filter(|session| session.ended_at >= since)
                .map(LoggedSession::from)
                .collect();
            let tx = open.connection.unchecked_transaction()?;
            sessions.extend(games::analysis_sessions(&tx, since)?);
            let sessions = combine_short(&tx, sessions, &*local_day, now)?;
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

/// The pass the Training page runs when it opens (#21), beside its first reads, and a review before
/// it reads its figures: sessions no pass logged yet (one still open in a trainer's tab, one the
/// practice store's open sweep closed, or one whose end hook failed) reach the log. A practice
/// store that cannot be read fails open (incomplete, logged by the pass); a notebook failure, `Cancelled` included, is the page's to
/// handle.
pub(crate) async fn log_for_training_page(
    practice: &PracticeSessionStore,
    notebook: &Arc<NotebookStore>,
) -> Result<TrainingLogged, NotebookError> {
    let trigger = "the Training page opening or a review reading its figures";
    match log_pending_sessions(practice, notebook, trigger).await {
        Ok(written) => Ok(TrainingLogged::new(written, true)),
        Err(PassFailure::Cancelled) => Err(NotebookError::Cancelled),
        Err(PassFailure::Notebook(error)) => Err(error),
        Err(PassFailure::Practice(_)) => Ok(TrainingLogged::new(PassWritten::default(), false)),
    }
}

/// Logs the practice sessions no pass has logged yet, open ones up to their last answer, for the
/// Training page that opens (#21) and for the training figures of a review. Incomplete when the
/// practice store could not be read; a notebook error is returned.
#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_log_pending_sessions(
    state: tauri::State<'_, crate::StudioState>,
) -> Result<TrainingLogged, NotebookError> {
    log_for_training_page(&state.practice_sessions, &state.notebook).await
}

#[cfg(test)]
mod tests;
