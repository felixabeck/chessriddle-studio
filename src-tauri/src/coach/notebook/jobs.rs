//! Coach jobs (schema 26): one large task over many chapters or games that Studio works through
//! step by step, without a further question of the player.
//!
//! The store owns what a job is and where it stands; `coach/jobs.rs` runs a step and enforces what
//! it may change, and the window decides when the next step starts. Every transition here is one
//! transaction. A step's start is stored before it runs, so a step that never ended (a crash, a
//! closed window) counts at the next start and cannot repeat without limit.
//!
//! The changes a job makes carry its id in `CoachChanges.JobId`. They stay undoable while the job is
//! one of the newest [`MAX_KEPT_JOBS`], apart from the bounds of all other changes.

use std::{collections::HashSet, sync::Arc};

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use specta::Type;
use uuid::Uuid;

use super::{truncate_chars, validate_id, NotebookError, NotebookStore, StoreOpError};
use crate::infra::path_authority::{DatabaseHandle, FileWorkspaceHandle};

/// The most chapters and games one job works through.
pub(crate) const MAX_JOB_ITEMS: usize = 500;
/// The newest jobs that are kept, with everything their undo needs.
pub(crate) const MAX_KEPT_JOBS: i64 = 3;
/// The most bytes of earlier contents one job keeps for its undo; a write past it is refused.
pub(crate) const MAX_JOB_CONTENT_BYTES: i64 = 64 * 1024 * 1024;
pub(crate) const MAX_JOB_TITLE_CHARS: usize = 120;
pub(crate) const MAX_JOB_INSTRUCTION_BYTES: usize = 8 * 1024;
/// The notes every step reads and may add to.
pub(crate) const MAX_JOB_NOTES_BYTES: usize = 4 * 1024;
pub(crate) const MAX_JOB_LABEL_CHARS: usize = 200;
/// What the Coach says about one item.
pub(crate) const MAX_ITEM_NOTE_CHARS: usize = 400;
/// The changes one batch of a job's undo takes.
pub(crate) const JOB_UNDO_BATCH: usize = 50;
/// The steps one item takes at most, and the failed ones in a row.
pub(crate) const MAX_ITEM_STEPS: u32 = 20;
pub(crate) const MAX_ITEM_ATTEMPTS: u32 = 3;

/// The schema version that has jobs.
pub(super) const JOBS_VERSION: i32 = 26;

pub(super) const V26_ADDITIONS_SQL: &str = "\
    CREATE TABLE CoachJobs ( \
        Seq INTEGER PRIMARY KEY AUTOINCREMENT, \
        Id TEXT NOT NULL UNIQUE, \
        Title TEXT NOT NULL, \
        Instruction TEXT NOT NULL, \
        Allowed TEXT NOT NULL, \
        SharedNotes TEXT NOT NULL DEFAULT '', \
        Connection TEXT NOT NULL, \
        Model TEXT NOT NULL, \
        Effort TEXT, \
        Language TEXT NOT NULL, \
        Workspace TEXT, \
        Status TEXT NOT NULL CHECK (Status IN ('running', 'paused', 'finished', 'stopped')), \
        PauseReason TEXT, \
        Dismissed INTEGER NOT NULL DEFAULT 0 CHECK (Dismissed IN (0, 1)), \
        CreatedAt INTEGER NOT NULL, \
        UpdatedAt INTEGER NOT NULL \
    ); \
    CREATE TABLE CoachJobItems ( \
        JobId TEXT NOT NULL, \
        Position INTEGER NOT NULL, \
        Game TEXT NOT NULL, \
        Label TEXT NOT NULL, \
        LineKey TEXT NOT NULL, \
        State TEXT NOT NULL DEFAULT 'pending' \
            CHECK (State IN ('pending', 'done', 'exception')), \
        Steps INTEGER NOT NULL DEFAULT 0, \
        Attempts INTEGER NOT NULL DEFAULT 0, \
        RunningTurn TEXT, \
        Note TEXT NOT NULL DEFAULT '', \
        Reason TEXT, \
        PRIMARY KEY (JobId, Position) \
    ); \
    ALTER TABLE CoachChanges ADD COLUMN JobId TEXT; \
    ALTER TABLE CoachChanges ADD COLUMN JobItem INTEGER; \
    CREATE INDEX CoachChangesByJob ON CoachChanges(JobId, Seq DESC) WHERE JobId IS NOT NULL;";

/// What a job may change; everything else is refused natively.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct JobChanges {
    pub comments: bool,
    pub symbols: bool,
    /// New variations and lines, and taking a variation out.
    pub lines: bool,
    /// Pausing and resuming the training of a repertoire line.
    pub training: bool,
    /// A game's or chapter's details, such as names and titles.
    pub details: bool,
}

/// Where an item is stored. The handles come from the turn that made the job and are kept alive by
/// the startup reconciliation; no window names them again.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum JobGame {
    /// A chapter of a repertoire file, counted from 1.
    #[serde(rename_all = "camelCase")]
    Chapter {
        file: FileWorkspaceHandle,
        chapter: i32,
    },
    #[serde(rename_all = "camelCase")]
    Stored {
        database: DatabaseHandle,
        /// The key its changes are recorded under; never used to find the game.
        source_key: String,
        game_id: i32,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum JobStatus {
    Running,
    Paused,
    /// Every item is done or an exception.
    Finished,
    /// Ended by the player before every item was reached.
    Stopped,
}

/// Why a job does not go on until the player resumes it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum JobPause {
    Player,
    /// The Coach is switched off.
    CoachOff,
    /// The connection did not accept the current notice.
    Notice,
    /// Another Library folder is open.
    OtherLibrary,
    /// The Coach may not write into games and repertoires.
    WritesOff,
    /// The plan's usage limit is reached or its credits are used up.
    UsageLimit,
    SignIn,
    /// The connection or its model cannot be used.
    Connection,
    /// The provider did not answer for an hour.
    Provider,
    /// Several items in a row failed.
    Failures,
    /// The job keeps as many earlier contents as its undo may.
    UndoFull,
    /// The notebook was restored from a backup.
    Restored,
    Other,
}

macro_rules! stored_words {
    ($name:ident { $($variant:ident => $word:literal),+ $(,)? }) => {
        impl $name {
            pub(super) fn as_str(self) -> &'static str {
                match self { $(Self::$variant => $word),+ }
            }
            fn from_db(value: &str) -> Option<Self> {
                match value { $($word => Some(Self::$variant),)+ _ => None }
            }
        }
    };
}
stored_words!(JobStatus {
    Running => "running", Paused => "paused", Finished => "finished", Stopped => "stopped",
});
stored_words!(JobPause {
    Player => "player", CoachOff => "coachOff", Notice => "notice",
    OtherLibrary => "otherLibrary", WritesOff => "writesOff", UsageLimit => "usageLimit",
    SignIn => "signIn", Connection => "connection", Provider => "provider",
    Failures => "failures", UndoFull => "undoFull", Restored => "restored", Other => "other",
});

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum JobItemState {
    Pending,
    Done,
    /// The Coach could not do it; the note says why.
    Exception,
}
stored_words!(JobItemState {
    Pending => "pending", Done => "done", Exception => "exception",
});

/// Why an item is an exception.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum JobExceptionReason {
    /// The Coach says it cannot be done; the note says why.
    Coach,
    /// The game or chapter is no longer there.
    Gone,
    /// Another game or chapter stands there now, or its main line changed.
    Changed,
    /// Studio could not write the game back exactly, or it is too large.
    NotEditable,
    /// Every step or attempt it may take is used up.
    GaveUp,
}
stored_words!(JobExceptionReason {
    Coach => "coach", Gone => "gone", Changed => "changed", NotEditable => "notEditable",
    GaveUp => "gaveUp",
});

/// A job as the window and the chat see it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CoachJob {
    pub id: String,
    pub title: String,
    pub status: JobStatus,
    #[specta(optional)]
    pub pause: Option<JobPause>,
    pub connection: String,
    #[specta(optional)]
    pub workspace: Option<String>,
    pub total: u32,
    pub done: u32,
    /// The positions still to be worked on, in order.
    pub pending: Vec<u32>,
    pub exceptions: Vec<JobException>,
    /// Changes of the job that are not undone.
    pub changes: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct JobException {
    pub label: String,
    pub reason: JobExceptionReason,
    /// What the Coach said about the item last; empty when it said nothing.
    pub note: String,
}

#[derive(Clone, Debug)]
pub(crate) struct NewJobItem {
    pub game: JobGame,
    pub label: String,
    /// The analysis key of its main line.
    pub line_key: String,
}

/// What a job is asked to do, and how.
#[derive(Clone, Debug)]
pub(crate) struct JobTerms {
    pub title: String,
    pub instruction: String,
    pub allowed: JobChanges,
    pub notes: String,
    pub connection: String,
    pub model: String,
    pub effort: Option<String>,
    pub language: String,
    pub workspace: Option<String>,
}

#[derive(Clone, Debug)]
pub(crate) struct NewCoachJob {
    pub terms: JobTerms,
    pub items: Vec<NewJobItem>,
}

/// Everything one step works from.
#[derive(Clone, Debug)]
pub(crate) struct JobStep {
    /// The terms as they stand now: earlier steps may have added to the notes.
    pub terms: JobTerms,
    pub item: NewJobItem,
    /// The stamp the job's newest change left the item with: present exactly when an earlier step
    /// changed it, however that step ended.
    pub written_stamp: Option<String>,
    /// What the item's last step said.
    pub note: String,
}

/// How a step ended, as the counting of the plan (D) takes it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum JobStepEnd {
    Done(String),
    /// The Coach says that the item cannot be done.
    Refused(String),
    /// Studio found, before anything was asked of the model, that the item cannot be done.
    Impossible(JobExceptionReason),
    More(String),
    /// An answer without a finish.
    Unfinished,
    /// A failure that belongs to the item.
    Failed(String),
    /// A wait, a pause or a failure that does not belong to the item.
    NotCounted,
}

/// What the player or the runner does with a job.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum JobAction {
    Pause {
        reason: JobPause,
    },
    Resume,
    Stop,
    /// Puts every exception back in line.
    RetryExceptions,
    /// Takes an ended job off the page.
    Dismiss,
}

type Db<T> = Result<T, StoreOpError<NotebookError>>;

fn refused<T>(error: NotebookError) -> Db<T> {
    Err(StoreOpError::Domain(error))
}

fn word<T>(row: &Row<'_>, index: usize, read: fn(&str) -> Option<T>) -> rusqlite::Result<T> {
    let value: String = row.get(index)?;
    read(&value).ok_or_else(|| {
        rusqlite::Error::FromSqlConversionFailure(
            index,
            rusqlite::types::Type::Text,
            format!("unexpected job value: {value}").into(),
        )
    })
}

fn json<T: serde::de::DeserializeOwned>(row: &Row<'_>, index: usize) -> rusqlite::Result<T> {
    let value: String = row.get(index)?;
    serde_json::from_str(&value).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(index, rusqlite::types::Type::Text, error.into())
    })
}

fn to_json<T: Serialize>(value: &T) -> Db<String> {
    serde_json::to_string(value).or(refused(NotebookError::Storage))
}

fn status_of(conn: &Connection, job: &str) -> Db<JobStatus> {
    let status = conn
        .query_row("SELECT Status FROM CoachJobs WHERE Id = ?1", [job], |row| {
            word(row, 0, JobStatus::from_db)
        })
        .optional()?;
    status.map_or_else(|| refused(NotebookError::NotFound), Ok)
}

fn set_status(
    conn: &Connection,
    job: &str,
    status: JobStatus,
    pause: Option<JobPause>,
    now: i64,
) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE CoachJobs SET Status = ?2, PauseReason = ?3, UpdatedAt = ?4 WHERE Id = ?1",
        params![job, status.as_str(), pause.map(JobPause::as_str), now],
    )?;
    Ok(())
}

/// A job without a pending item is finished, also when it was paused while its last step ran.
fn finish_if_done(conn: &Connection, job: &str, now: i64) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE CoachJobs SET Status = 'finished', PauseReason = NULL, UpdatedAt = ?2 \
         WHERE Id = ?1 AND Status IN ('running', 'paused') AND NOT EXISTS ( \
             SELECT 1 FROM CoachJobItems WHERE JobId = ?1 AND State = 'pending')",
        params![job, now],
    )?;
    Ok(())
}

fn read_job(conn: &Connection, id: &str) -> rusqlite::Result<CoachJob> {
    let mut job = conn.query_row(
        "SELECT Title, Status, PauseReason, Connection, Workspace, \
                (SELECT COUNT(*) FROM CoachChanges c WHERE c.JobId = j.Id AND c.Undone = 0) \
         FROM CoachJobs j WHERE Id = ?1",
        [id],
        |row| {
            Ok(CoachJob {
                id: id.to_owned(),
                title: row.get(0)?,
                status: word(row, 1, JobStatus::from_db)?,
                pause: row
                    .get::<_, Option<String>>(2)?
                    .map(|reason| JobPause::from_db(&reason).unwrap_or(JobPause::Other)),
                connection: row.get(3)?,
                workspace: row.get(4)?,
                total: 0,
                done: 0,
                pending: Vec::new(),
                exceptions: Vec::new(),
                changes: row.get(5)?,
            })
        },
    )?;
    let mut items = conn.prepare(
        "SELECT Position, State, Label, Note, Reason FROM CoachJobItems WHERE JobId = ?1 ORDER BY Position",
    )?;
    let mut rows = items.query([id])?;
    while let Some(row) = rows.next()? {
        job.total += 1;
        match word(row, 1, JobItemState::from_db)? {
            JobItemState::Pending => job.pending.push(row.get(0)?),
            JobItemState::Done => job.done += 1,
            JobItemState::Exception => job.exceptions.push(JobException {
                label: row.get(2)?,
                reason: word(row, 4, JobExceptionReason::from_db)?,
                note: row.get(3)?,
            }),
        }
    }
    Ok(job)
}

/// The job and item a turn's change belongs to, while the step runs.
pub(super) fn job_of_turn(
    conn: &Connection,
    turn_id: &str,
) -> rusqlite::Result<Option<(String, u32)>> {
    conn.query_row(
        "SELECT JobId, Position FROM CoachJobItems WHERE RunningTurn = ?1",
        [turn_id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
    .optional()
}

/// Whether the job keeps as many earlier contents as it may, with `added` bytes more.
pub(super) fn job_content_is_full(
    conn: &Connection,
    job: &str,
    added: usize,
) -> rusqlite::Result<bool> {
    let kept: i64 = conn.query_row(
        "SELECT COALESCE(SUM(LENGTH(CAST(PreviousGame AS BLOB))), 0) FROM CoachChanges WHERE JobId = ?1",
        [job],
        |row| row.get(0),
    )?;
    Ok(kept.saturating_add(i64::try_from(added).unwrap_or(i64::MAX)) > MAX_JOB_CONTENT_BYTES)
}

/// Before a job's changes are undone: going on with it would write into what was just restored.
pub(super) fn job_has_ended(conn: &Connection, job: &str) -> Db<()> {
    match status_of(conn, job)? {
        JobStatus::Finished | JobStatus::Stopped => Ok(()),
        JobStatus::Running | JobStatus::Paused => refused(NotebookError::Conflict),
    }
}

/// A job's changes not undone, newest first, from before `before`.
pub(super) fn live_changes_of_job(
    conn: &Connection,
    job: &str,
    before: Option<i64>,
    limit: usize,
) -> rusqlite::Result<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT Id FROM CoachChanges \
         WHERE JobId = ?1 AND Undone = 0 AND (?2 IS NULL OR Seq < ?2) \
         ORDER BY Seq DESC LIMIT ?3",
    )?;
    let rows = stmt.query_map(params![job, before, limit as i64], |row| row.get(0))?;
    rows.collect()
}

/// A restored notebook may hold a job that was running then: it waits for the player.
pub(super) fn pause_restored_job(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE CoachJobs SET Status = 'paused', PauseReason = 'restored' WHERE Status = 'running'",
        [],
    )?;
    conn.execute("UPDATE CoachJobItems SET RunningTurn = NULL", [])?;
    Ok(())
}

fn valid_job(job: &NewCoachJob) -> bool {
    let plain = |text: &str, max: usize| {
        !text.trim().is_empty()
            && text.chars().count() <= max
            && !text.chars().any(char::is_control)
    };
    let terms = &job.terms;
    let changes = terms.allowed;
    plain(&terms.title, MAX_JOB_TITLE_CHARS)
        && !terms.instruction.trim().is_empty()
        && terms.instruction.len() <= MAX_JOB_INSTRUCTION_BYTES
        && terms.notes.len() <= MAX_JOB_NOTES_BYTES
        && (changes.comments
            || changes.symbols
            || changes.lines
            || changes.training
            || changes.details)
        && (1..=MAX_JOB_ITEMS).contains(&job.items.len())
        && job
            .items
            .iter()
            .all(|item| plain(&item.label, MAX_JOB_LABEL_CHARS) && !item.line_key.is_empty())
}

impl NotebookStore {
    /// Stores a new job, running, with everything or nothing. `Conflict` while another job is not
    /// ended. The jobs beyond the newest [`MAX_KEPT_JOBS`] go, with the records of their changes.
    pub(crate) async fn create_coach_job(
        self: &Arc<Self>,
        job: NewCoachJob,
    ) -> Result<CoachJob, NotebookError> {
        if !valid_job(&job) {
            return Err(NotebookError::InvalidInput);
        }
        let now = self.now_ms();
        self.run_db("create_coach_job", move |open, _max_entries, _cancel| {
            let tx = open.connection.unchecked_transaction()?;
            let unfinished: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM CoachJobs WHERE Status IN ('running', 'paused'))",
                [],
                |row| row.get(0),
            )?;
            if unfinished {
                return refused(NotebookError::Conflict);
            }
            let id = Uuid::new_v4().to_string();
            tx.execute(
                "INSERT INTO CoachJobs (Id, Title, Instruction, Allowed, SharedNotes, Connection, \
                     Model, Effort, Language, Workspace, Status, CreatedAt, UpdatedAt) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'running', ?11, ?11)",
                params![
                    id,
                    job.terms.title.trim(),
                    job.terms.instruction.trim(),
                    to_json(&job.terms.allowed)?,
                    job.terms.notes.trim(),
                    job.terms.connection,
                    job.terms.model,
                    job.terms.effort,
                    job.terms.language,
                    job.terms.workspace,
                    now,
                ],
            )?;
            for (position, item) in job.items.iter().enumerate() {
                tx.execute(
                    "INSERT INTO CoachJobItems (JobId, Position, Game, Label, LineKey) \
                     VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![
                        id,
                        position as i64,
                        to_json(&item.game)?,
                        item.label.trim(),
                        item.line_key,
                    ],
                )?;
            }
            for table in ["CoachChanges", "CoachJobItems"] {
                tx.execute(
                    &format!(
                        "DELETE FROM {table} WHERE JobId IS NOT NULL AND JobId NOT IN ( \
                             SELECT Id FROM CoachJobs ORDER BY Seq DESC LIMIT ?1)"
                    ),
                    [MAX_KEPT_JOBS],
                )?;
            }
            tx.execute(
                "DELETE FROM CoachJobs WHERE Seq NOT IN ( \
                     SELECT Seq FROM CoachJobs ORDER BY Seq DESC LIMIT ?1)",
                [MAX_KEPT_JOBS],
            )?;
            let created = read_job(&tx, &id)?;
            tx.commit()?;
            Ok(created)
        })
        .await
    }

    /// The newest job, unless the player dismissed it.
    pub(crate) async fn coach_job(self: &Arc<Self>) -> Result<Option<CoachJob>, NotebookError> {
        self.newest_job(false).await
    }

    /// The newest job, also one the player took off the page: the chat can still tell about it,
    /// retry it and undo it.
    pub(crate) async fn newest_coach_job(
        self: &Arc<Self>,
    ) -> Result<Option<CoachJob>, NotebookError> {
        self.newest_job(true).await
    }

    async fn newest_job(
        self: &Arc<Self>,
        dismissed_too: bool,
    ) -> Result<Option<CoachJob>, NotebookError> {
        self.run_db("coach_job", move |open, _max_entries, _cancel| {
            let newest = open
                .connection
                .query_row(
                    "SELECT Id, Dismissed FROM CoachJobs ORDER BY Seq DESC LIMIT 1",
                    [],
                    |row| Ok((row.get::<_, String>(0)?, row.get::<_, bool>(1)?)),
                )
                .optional()?;
            Ok(match newest {
                Some((id, dismissed)) if dismissed_too || !dismissed => {
                    Some(read_job(&open.connection, &id)?)
                }
                _ => None,
            })
        })
        .await
    }

    /// Applies an action to a job, or refuses one its status does not allow (`Conflict`).
    pub(crate) async fn change_coach_job(
        self: &Arc<Self>,
        job: String,
        action: JobAction,
    ) -> Result<CoachJob, NotebookError> {
        validate_id(&job)?;
        let now = self.now_ms();
        self.run_db("change_coach_job", move |open, _max_entries, _cancel| {
            use JobStatus::{Finished, Paused, Running, Stopped};
            let tx = open.connection.unchecked_transaction()?;
            let status = status_of(&tx, &job)?;
            match (action, status) {
                (JobAction::Pause { reason }, Running) => {
                    set_status(&tx, &job, Paused, Some(reason), now)?;
                }
                (JobAction::Pause { .. }, Paused)
                | (JobAction::Resume, Running)
                | (JobAction::Stop, Stopped) => {}
                (JobAction::Resume, Paused) => set_status(&tx, &job, Running, None, now)?,
                (JobAction::Stop, Running | Paused) => {
                    set_status(&tx, &job, Stopped, None, now)?;
                }
                (JobAction::RetryExceptions, _) => {
                    let again = tx.execute(
                        "UPDATE CoachJobItems \
                         SET State = 'pending', Steps = 0, Attempts = 0, Note = '', \
                             Reason = NULL \
                         WHERE JobId = ?1 AND State = 'exception'",
                        [&job],
                    )?;
                    if again == 0 {
                        return refused(NotebookError::Conflict);
                    }
                    let newer: bool = tx.query_row(
                        "SELECT EXISTS(SELECT 1 FROM CoachJobs WHERE Seq > ( \
                             SELECT Seq FROM CoachJobs WHERE Id = ?1))",
                        [&job],
                        |row| row.get(0),
                    )?;
                    if newer {
                        return refused(NotebookError::Conflict);
                    }
                    if matches!(status, Finished | Stopped) {
                        set_status(&tx, &job, Running, None, now)?;
                        // A job that works again is shown again, also after it was dismissed.
                        tx.execute("UPDATE CoachJobs SET Dismissed = 0 WHERE Id = ?1", [&job])?;
                    }
                }
                (JobAction::Dismiss, Finished | Stopped) => {
                    tx.execute("UPDATE CoachJobs SET Dismissed = 1 WHERE Id = ?1", [&job])?;
                }
                _ => return refused(NotebookError::Conflict),
            }
            let changed = read_job(&tx, &job)?;
            tx.commit()?;
            Ok(changed)
        })
        .await
    }

    /// Stores that step `turn` works on an item, and gives what it works from; `None` when the item
    /// has used up its steps, which makes it an exception. A step that never ended counts here.
    pub(crate) async fn begin_job_step(
        self: &Arc<Self>,
        job: String,
        position: u32,
        turn: String,
    ) -> Result<Option<JobStep>, NotebookError> {
        validate_id(&job)?;
        validate_id(&turn)?;
        let now = self.now_ms();
        self.run_db("begin_job_step", move |open, _max_entries, _cancel| {
            let tx = open.connection.unchecked_transaction()?;
            if status_of(&tx, &job)? != JobStatus::Running {
                return refused(NotebookError::Conflict);
            }
            let row = tx
                .query_row(
                    "SELECT Game, Label, LineKey, Note, Steps, RunningTurn FROM CoachJobItems \
                     WHERE JobId = ?1 AND Position = ?2 AND State = 'pending'",
                    params![job, position],
                    |row| {
                        Ok((
                            NewJobItem {
                                game: json(row, 0)?,
                                label: row.get(1)?,
                                line_key: row.get(2)?,
                            },
                            row.get::<_, String>(3)?,
                            row.get::<_, u32>(4)?,
                            row.get::<_, Option<String>>(5)?,
                        ))
                    },
                )
                .optional()?;
            let Some((item, note, mut steps, unended)) = row else {
                return refused(NotebookError::NotFound);
            };
            if unended.is_some() {
                steps += 1;
            }
            if steps >= MAX_ITEM_STEPS {
                let gave_up = Counted {
                    state: ItemEnd::Exception(JobExceptionReason::GaveUp),
                    note,
                    steps,
                    attempts: 0,
                };
                end_item(&tx, &job, position, &gave_up)?;
                finish_if_done(&tx, &job, now)?;
                tx.commit()?;
                return Ok(None);
            }
            tx.execute(
                "UPDATE CoachJobItems SET Steps = ?3, RunningTurn = ?4 \
                 WHERE JobId = ?1 AND Position = ?2",
                params![job, position, steps, turn],
            )?;
            let written_stamp = tx
                .query_row(
                    "SELECT json_extract(PreviousGame, '$.writtenStamp') FROM CoachChanges \
                     WHERE JobId = ?1 AND JobItem = ?2 AND Undone = 0 \
                     ORDER BY Seq DESC LIMIT 1",
                    params![job, position],
                    |row| row.get::<_, Option<String>>(0),
                )
                .optional()?
                .flatten();
            let terms = tx.query_row(
                "SELECT Title, Instruction, Allowed, SharedNotes, Connection, Model, Effort, \
                        Language, Workspace \
                 FROM CoachJobs WHERE Id = ?1",
                [&job],
                |row| {
                    Ok(JobTerms {
                        title: row.get(0)?,
                        instruction: row.get(1)?,
                        allowed: json(row, 2)?,
                        notes: row.get(3)?,
                        connection: row.get(4)?,
                        model: row.get(5)?,
                        effort: row.get(6)?,
                        language: row.get(7)?,
                        workspace: row.get(8)?,
                    })
                },
            )?;
            tx.commit()?;
            Ok(Some(JobStep {
                terms,
                item,
                written_stamp,
                note,
            }))
        })
        .await
    }

    /// Ends the step `turn`: counts it, moves its item on, adds `notes` to the shared notes and
    /// finishes a job whose last item this was. Tells the job and whether the step changed
    /// something. `Conflict` for a step that is not the item's.
    pub(crate) async fn end_job_step(
        self: &Arc<Self>,
        job: String,
        position: u32,
        turn: String,
        end: JobStepEnd,
        notes: Option<String>,
    ) -> Result<(CoachJob, bool), NotebookError> {
        let now = self.now_ms();
        self.run_db("end_job_step", move |open, _max_entries, _cancel| {
            let tx = open.connection.unchecked_transaction()?;
            let counts = tx
                .query_row(
                    "SELECT Steps, Attempts, Note FROM CoachJobItems \
                     WHERE JobId = ?1 AND Position = ?2 AND RunningTurn = ?3",
                    params![job, position, turn],
                    |row| {
                        Ok((
                            row.get::<_, u32>(0)?,
                            row.get::<_, u32>(1)?,
                            row.get::<_, String>(2)?,
                        ))
                    },
                )
                .optional()?;
            let Some((steps, attempts, note)) = counts else {
                return refused(NotebookError::Conflict);
            };
            let wrote: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM CoachChanges WHERE TurnId = ?1 AND JobId = ?2)",
                params![turn, job],
                |row| row.get(0),
            )?;
            let next = counted(end, wrote, steps, attempts, note);
            end_item(&tx, &job, position, &next)?;
            if let Some(added) = notes
                .as_deref()
                .map(str::trim)
                .filter(|text| !text.is_empty())
            {
                // Notes that do not fit are left out whole: half a term would mislead.
                tx.execute(
                    "UPDATE CoachJobs SET SharedNotes = \
                         CASE WHEN SharedNotes = '' THEN ?2 ELSE SharedNotes || char(10) || ?2 END \
                     WHERE Id = ?1 AND LENGTH(CAST(SharedNotes AS BLOB)) + ?3 \
                         + (SharedNotes <> '') <= ?4",
                    params![job, added, added.len() as i64, MAX_JOB_NOTES_BYTES as i64],
                )?;
            }
            finish_if_done(&tx, &job, now)?;
            let after = read_job(&tx, &job)?;
            tx.commit()?;
            Ok((after, wrote))
        })
        .await
    }

    /// Ends a paused job for its undo; one that has ended stays as it is, and a running one refuses
    /// (`Conflict`).
    pub(crate) async fn end_coach_job(
        self: &Arc<Self>,
        job: String,
    ) -> Result<CoachJob, NotebookError> {
        validate_id(&job)?;
        let now = self.now_ms();
        self.run_db("end_coach_job", move |open, _max_entries, _cancel| {
            let tx = open.connection.unchecked_transaction()?;
            match status_of(&tx, &job)? {
                JobStatus::Running => return refused(NotebookError::Conflict),
                JobStatus::Paused => set_status(&tx, &job, JobStatus::Stopped, None, now)?,
                JobStatus::Finished | JobStatus::Stopped => {}
            }
            let ended = read_job(&tx, &job)?;
            tx.commit()?;
            Ok(ended)
        })
        .await
    }

    /// The job's own line made an item's main line longer: from now on that is its main line.
    pub(crate) async fn set_job_item_line(
        self: &Arc<Self>,
        turn: String,
        line_key: String,
    ) -> Result<(), NotebookError> {
        self.run_db("set_job_item_line", move |open, _max_entries, _cancel| {
            open.connection.execute(
                "UPDATE CoachJobItems SET LineKey = ?2 WHERE RunningTurn = ?1",
                params![turn, line_key],
            )?;
            Ok(())
        })
        .await
    }

    /// The path capabilities the kept jobs and the undo records refer to, by id: the startup
    /// reconciliation keeps their entries.
    pub(crate) async fn coach_kept_path_ids(
        self: &Arc<Self>,
    ) -> Result<HashSet<String>, NotebookError> {
        self.run_db("coach_kept_path_ids", |open, _max_entries, _cancel| {
            let mut ids = HashSet::new();
            let named: [(&str, &[&str]); 2] = [
                ("SELECT Game FROM CoachJobItems", &["/file", "/database"]),
                (
                    "SELECT PreviousGame FROM CoachChanges \
                     WHERE Undone = 0 AND PreviousGame IS NOT NULL",
                    &["/file", "/workspace", "/folder"],
                ),
            ];
            for (sql, paths) in named {
                let mut stmt = open.connection.prepare(sql)?;
                let mut rows = stmt.query([])?;
                while let Some(row) = rows.next()? {
                    let kept: serde_json::Value = json(row, 0)?;
                    ids.extend(
                        paths
                            .iter()
                            .filter_map(|path| kept.pointer(path)?.pointer("/id/id")?.as_str())
                            .map(str::to_owned),
                    );
                }
            }
            Ok(ids)
        })
        .await
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ItemEnd {
    Pending,
    Done,
    Exception(JobExceptionReason),
}

struct Counted {
    state: ItemEnd,
    note: String,
    steps: u32,
    attempts: u32,
}

/// The counting of a step's end (plan, D): a step that changed something always counts, a failure
/// that is not the item's never counts by itself.
fn counted(end: JobStepEnd, wrote: bool, steps: u32, attempts: u32, note: String) -> Counted {
    let step = |state, note: String, attempts| Counted {
        state,
        note: truncate_chars(&note, MAX_ITEM_NOTE_CHARS),
        steps: steps + 1,
        attempts,
    };
    let next = match end {
        JobStepEnd::Done(note) => return step(ItemEnd::Done, note, attempts),
        JobStepEnd::Refused(note) => {
            return step(
                ItemEnd::Exception(JobExceptionReason::Coach),
                note,
                attempts,
            )
        }
        JobStepEnd::Impossible(reason) => {
            return Counted {
                state: ItemEnd::Exception(reason),
                note,
                steps,
                attempts,
            }
        }
        JobStepEnd::More(note) => step(ItemEnd::Pending, note, 0),
        JobStepEnd::Unfinished | JobStepEnd::Failed(_) if wrote => step(ItemEnd::Pending, note, 0),
        JobStepEnd::Unfinished => step(ItemEnd::Pending, note, attempts + 1),
        JobStepEnd::Failed(reason) => step(ItemEnd::Pending, reason, attempts + 1),
        JobStepEnd::NotCounted => Counted {
            state: ItemEnd::Pending,
            note,
            steps: steps + u32::from(wrote),
            attempts,
        },
    };
    if next.steps >= MAX_ITEM_STEPS || next.attempts >= MAX_ITEM_ATTEMPTS {
        return Counted {
            state: ItemEnd::Exception(JobExceptionReason::GaveUp),
            ..next
        };
    }
    next
}

fn end_item(conn: &Connection, job: &str, position: u32, end: &Counted) -> rusqlite::Result<()> {
    let (state, reason) = match end.state {
        ItemEnd::Pending => (JobItemState::Pending, None),
        ItemEnd::Done => (JobItemState::Done, None),
        ItemEnd::Exception(reason) => (JobItemState::Exception, Some(reason.as_str())),
    };
    conn.execute(
        "UPDATE CoachJobItems SET State = ?3, Note = ?4, Steps = ?5, Attempts = ?6, Reason = ?7, \
             RunningTurn = NULL \
         WHERE JobId = ?1 AND Position = ?2",
        params![
            job,
            position,
            state.as_str(),
            end.note,
            end.steps,
            end.attempts,
            reason
        ],
    )?;
    Ok(())
}

#[cfg(test)]
impl NotebookStore {
    /// Makes the changes of `turn` changes of `job`.
    pub(crate) async fn give_changes_to_job(self: &Arc<Self>, turn: &str, job: &str) {
        let (turn, job) = (turn.to_owned(), job.to_owned());
        self.run_db("give_changes_to_job", move |open, _max_entries, _cancel| {
            open.connection.execute(
                "UPDATE CoachChanges SET JobId = ?2 WHERE TurnId = ?1",
                params![turn, job],
            )?;
            Ok(())
        })
        .await
        .unwrap();
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::coach::notebook::{
        CoachChangeAction, CoachChangeKind, CoachGameRecord, CoachUndoSelection,
        RecordedGameChange, MAX_COACH_CHANGES_LOG, MAX_COACH_GAME_CONTENTS,
    };
    use crate::infra::path_authority::PathRef;

    fn file(id: &str) -> FileWorkspaceHandle {
        FileWorkspaceHandle::new(PathRef { id: id.into() })
    }

    pub(crate) fn job_of(items: usize) -> NewCoachJob {
        NewCoachJob {
            terms: JobTerms {
                title: "Translate the comments".into(),
                instruction: "Translate every comment into English.".into(),
                allowed: JobChanges {
                    comments: true,
                    ..JobChanges::default()
                },
                notes: String::new(),
                connection: "conn-1".into(),
                model: "gpt-test".into(),
                effort: None,
                language: "en-US".into(),
                workspace: Some("library".into()),
            },
            items: (0..items)
                .map(|index| NewJobItem {
                    game: JobGame::Chapter {
                        file: file("repertoire"),
                        chapter: index as i32 + 1,
                    },
                    label: format!("Chapter {}", index + 1),
                    line_key: format!("key-{index}"),
                })
                .collect(),
        }
    }

    fn open(dir: &tempfile::TempDir) -> Arc<NotebookStore> {
        super::super::tests::make_store(dir, true, 100)
    }

    fn store() -> (Arc<NotebookStore>, tempfile::TempDir) {
        let dir = tempfile::tempdir().unwrap();
        (open(&dir), dir)
    }

    /// Records a change as a write in `turn` does.
    async fn change(
        store: &Arc<NotebookStore>,
        turn: &str,
        previous: &str,
    ) -> Result<String, NotebookError> {
        record(store, turn, previous)
            .await
            .map(RecordedGameChange::id)
    }

    async fn record(
        store: &Arc<NotebookStore>,
        turn: &str,
        previous: &str,
    ) -> Result<RecordedGameChange, NotebookError> {
        store
            .record_coach_game_change(CoachGameRecord {
                turn_id: turn.into(),
                action: CoachChangeAction::Changed,
                kind: CoachChangeKind::GameComment,
                entry_id: format!("file:repertoire#{turn}"),
                title: "Chapter".into(),
                previous_game: Some(previous.into()),
            })
            .await
    }

    /// `count` changes of `turn` at once, of a job or of the chat: each write of its own waits for
    /// the disk.
    async fn fill_log(store: &Arc<NotebookStore>, job: Option<&str>, count: usize) {
        let job = job.map(str::to_owned);
        store
            .run_db("fill_log", move |open, _max_entries, _cancel| {
                let tx = open.connection.unchecked_transaction()?;
                for _ in 0..count {
                    tx.execute(
                        "INSERT INTO CoachChanges (Id, ChangedAt, TurnId, Action, EntryId, \
                             EntryKind, EntryTitle, PreviousGame, JobId) \
                         VALUES (?1, 1, 'filled', 'changed', 'e', 'gameComment', 'F', '{}', ?2)",
                        params![Uuid::new_v4().to_string(), job],
                    )?;
                }
                Ok(tx.commit()?)
            })
            .await
            .unwrap();
    }

    async fn step(
        store: &Arc<NotebookStore>,
        job: &str,
        position: u32,
        turn: &str,
        end: JobStepEnd,
    ) -> CoachJob {
        let begun = store
            .begin_job_step(job.into(), position, turn.into())
            .await
            .unwrap();
        assert!(begun.is_some(), "the step starts");
        store
            .end_job_step(job.into(), position, turn.into(), end, None)
            .await
            .unwrap()
            .0
    }

    fn act(
        store: &Arc<NotebookStore>,
        job: &str,
        action: JobAction,
    ) -> impl std::future::Future<Output = Result<CoachJob, NotebookError>> {
        let (store, job) = (store.clone(), job.to_owned());
        async move { store.change_coach_job(job, action).await }
    }

    const PAUSE: JobAction = JobAction::Pause {
        reason: JobPause::Player,
    };

    #[tokio::test]
    async fn a_job_is_created_whole_or_not_at_all_and_only_one_is_unfinished() {
        let (store, _dir) = store();
        assert_eq!(store.coach_job().await.unwrap(), None);
        let changed = |edit: fn(&mut NewCoachJob)| {
            let mut job = job_of(2);
            edit(&mut job);
            job
        };
        for invalid in [
            changed(|job| job.items.clear()),
            changed(|job| job.terms.allowed = JobChanges::default()),
            changed(|job| job.terms.title = " ".into()),
            changed(|job| job.terms.instruction = "x".repeat(MAX_JOB_INSTRUCTION_BYTES + 1)),
            changed(|job| job.terms.notes = "x".repeat(MAX_JOB_NOTES_BYTES + 1)),
            changed(|job| job.items[1].line_key.clear()),
            job_of(MAX_JOB_ITEMS + 1),
        ] {
            assert_eq!(
                store.create_coach_job(invalid).await,
                Err(NotebookError::InvalidInput)
            );
        }
        assert_eq!(store.coach_job().await.unwrap(), None, "nothing was stored");

        let job = store.create_coach_job(job_of(MAX_JOB_ITEMS)).await.unwrap();
        assert_eq!(job.status, JobStatus::Running);
        assert_eq!(job.total as usize, MAX_JOB_ITEMS);
        assert_eq!(job.pending.len(), MAX_JOB_ITEMS);
        assert_eq!(store.coach_job().await.unwrap(), Some(job.clone()));
        for _ in ["running", "paused"] {
            assert_eq!(
                store.create_coach_job(job_of(1)).await,
                Err(NotebookError::Conflict)
            );
            act(&store, &job.id, PAUSE).await.unwrap();
        }
    }

    #[tokio::test]
    async fn every_action_is_taken_or_refused_by_the_status() {
        use JobAction::{Dismiss, Resume, RetryExceptions, Stop};
        use JobStatus::{Finished, Paused, Running, Stopped};
        let conflict = Err(NotebookError::Conflict);
        for (start, action, expected) in [
            (Running, PAUSE, Ok(Paused)),
            (Running, Resume, Ok(Running)),
            (Running, Stop, Ok(Stopped)),
            (Running, Dismiss, conflict),
            (Paused, PAUSE, Ok(Paused)),
            (Paused, Resume, Ok(Running)),
            (Paused, Stop, Ok(Stopped)),
            (Paused, Dismiss, conflict),
            (Stopped, PAUSE, conflict),
            (Stopped, Resume, conflict),
            (Stopped, Stop, Ok(Stopped)),
            (Stopped, Dismiss, Ok(Stopped)),
            (Finished, PAUSE, conflict),
            (Finished, Resume, conflict),
            (Finished, Stop, conflict),
            (Finished, Dismiss, Ok(Finished)),
            // Nothing is an exception yet.
            (Finished, RetryExceptions, conflict),
        ] {
            let (store, _dir) = store();
            let id = store.create_coach_job(job_of(1)).await.unwrap().id;
            match start {
                Running => {}
                Paused => drop(act(&store, &id, PAUSE).await.unwrap()),
                Stopped => drop(act(&store, &id, Stop).await.unwrap()),
                Finished => {
                    let ended = step(&store, &id, 0, "t", JobStepEnd::Done("Done.".into())).await;
                    assert_eq!(ended.status, Finished);
                }
            }
            let result = act(&store, &id, action).await;
            assert_eq!(
                result.map(|job| job.status),
                expected,
                "{action:?} on {start:?}"
            );
            let shown = store.coach_job().await.unwrap();
            assert_eq!(shown.is_none(), action == Dismiss && expected.is_ok());
            assert!(store.newest_coach_job().await.unwrap().is_some());
        }
        let (store, _dir) = store();
        assert_eq!(
            act(&store, "unknown", Resume).await,
            Err(NotebookError::NotFound)
        );
    }

    #[tokio::test]
    async fn exceptions_go_back_in_line_unless_a_newer_job_is_there() {
        let (store, _dir) = store();
        let id = store.create_coach_job(job_of(2)).await.unwrap().id;
        step(&store, &id, 0, "t0", JobStepEnd::Done(String::new())).await;
        let ended = step(&store, &id, 1, "t1", JobStepEnd::Refused("Unclear.".into())).await;
        assert_eq!(ended.status, JobStatus::Finished);
        assert_eq!((ended.done, ended.pending.len()), (1, 0));
        assert_eq!(
            ended.exceptions,
            [JobException {
                label: "Chapter 2".into(),
                reason: JobExceptionReason::Coach,
                note: "Unclear.".into(),
            }]
        );
        // Also from the chat after the player took the ended job off the page.
        act(&store, &id, JobAction::Dismiss).await.unwrap();
        let again = act(&store, &id, JobAction::RetryExceptions).await.unwrap();
        assert_eq!(again.status, JobStatus::Running);
        assert_eq!(again.pending, [1]);
        assert_eq!(store.coach_job().await.unwrap(), Some(again));
        step(&store, &id, 1, "t2", JobStepEnd::Refused("Unclear.".into())).await;
        store.create_coach_job(job_of(1)).await.unwrap();
        assert_eq!(
            act(&store, &id, JobAction::RetryExceptions).await,
            Err(NotebookError::Conflict)
        );
    }

    /// The counting table of the plan (D), one row after the other.
    #[test]
    fn a_step_is_counted_by_how_it_ended_and_whether_it_wrote() {
        use ItemEnd::{Done, Exception, Pending};
        use JobExceptionReason::{Coach, GaveUp, Gone};
        let text = || "note".to_owned();
        for (end, wrote, state, steps, attempts) in [
            (JobStepEnd::Done(text()), false, Done, 1, 1),
            (JobStepEnd::Refused(text()), true, Exception(Coach), 1, 1),
            (JobStepEnd::Impossible(Gone), false, Exception(Gone), 0, 1),
            (JobStepEnd::More(text()), false, Pending, 1, 0),
            (JobStepEnd::Unfinished, true, Pending, 1, 0),
            (JobStepEnd::Unfinished, false, Pending, 1, 2),
            (JobStepEnd::Failed(text()), true, Pending, 1, 0),
            (JobStepEnd::Failed(text()), false, Pending, 1, 2),
            (JobStepEnd::NotCounted, true, Pending, 1, 1),
            (JobStepEnd::NotCounted, false, Pending, 0, 1),
        ] {
            let name = format!("{end:?} wrote={wrote}");
            let next = counted(end, wrote, 0, 1, "before".into());
            assert_eq!(
                (next.state, next.steps, next.attempts),
                (state, steps, attempts),
                "{name}"
            );
        }
        // The bounds make an exception of an item that would go on.
        let last = counted(
            JobStepEnd::Unfinished,
            false,
            5,
            MAX_ITEM_ATTEMPTS - 1,
            text(),
        );
        assert_eq!(last.state, Exception(GaveUp));
        let last = counted(
            JobStepEnd::More(text()),
            true,
            MAX_ITEM_STEPS - 1,
            0,
            text(),
        );
        assert_eq!(last.state, Exception(GaveUp));
        // Waiting any number of times wears nothing out.
        let waited = (0..200).fold((0, 0), |(steps, attempts), _| {
            let next = counted(JobStepEnd::NotCounted, false, steps, attempts, text());
            assert_eq!(next.state, Pending);
            (next.steps, next.attempts)
        });
        assert_eq!(waited, (0, 0));
    }

    /// Whether a step wrote is read from the change log, not told by the step.
    #[tokio::test]
    async fn what_a_step_recorded_decides_how_its_end_counts() {
        let (store, _dir) = store();
        let id = store.create_coach_job(job_of(1)).await.unwrap().id;
        let mut turn = 0;
        for (end, writes, steps, attempts) in [
            (JobStepEnd::NotCounted, false, 0, 0),
            (JobStepEnd::NotCounted, true, 1, 0),
            (JobStepEnd::Unfinished, false, 2, 1),
            (JobStepEnd::Failed("Cut off.".into()), false, 3, 2),
            (JobStepEnd::Failed("Cut off.".into()), true, 4, 0),
            (JobStepEnd::Unfinished, false, 5, 1),
            (JobStepEnd::Unfinished, true, 6, 0),
        ] {
            turn += 1;
            let (turn, name) = (format!("t{turn}"), format!("{end:?} writes={writes}"));
            store
                .begin_job_step(id.clone(), 0, turn.clone())
                .await
                .unwrap();
            if writes {
                change(&store, &turn, "{}").await.unwrap();
            }
            let (_, wrote) = store
                .end_job_step(id.clone(), 0, turn, end, None)
                .await
                .unwrap();
            assert_eq!(wrote, writes, "{name}");
            let counts = store
                .run_db("item_counts", |open, _max_entries, _cancel| {
                    Ok(open.connection.query_row(
                        "SELECT Steps, Attempts FROM CoachJobItems",
                        [],
                        |row| Ok((row.get::<_, u32>(0)?, row.get::<_, u32>(1)?)),
                    )?)
                })
                .await
                .unwrap();
            assert_eq!(counts, (steps, attempts), "{name}");
        }
    }

    #[tokio::test]
    async fn a_step_that_never_ended_counts_at_the_next_start_and_ends_as_an_exception() {
        let (store, _dir) = store();
        let id = store.create_coach_job(job_of(1)).await.unwrap().id;
        for index in 0..MAX_ITEM_STEPS {
            let begun = store
                .begin_job_step(id.clone(), 0, format!("t{index}"))
                .await
                .unwrap();
            assert!(begun.is_some(), "step {index}");
        }
        // A step whose place was taken by a later one ends nothing.
        assert_eq!(
            store
                .end_job_step(id.clone(), 0, "t0".into(), JobStepEnd::Unfinished, None)
                .await,
            Err(NotebookError::Conflict)
        );
        assert!(store
            .begin_job_step(id.clone(), 0, "last".into())
            .await
            .unwrap()
            .is_none());
        let job = store.coach_job().await.unwrap().unwrap();
        assert_eq!(job.status, JobStatus::Finished);
        assert_eq!(job.exceptions[0].reason, JobExceptionReason::GaveUp);
        assert_eq!(
            store.begin_job_step(id, 0, "after".into()).await.err(),
            Some(NotebookError::Conflict),
            "an ended job starts no step"
        );
    }

    #[tokio::test]
    async fn a_step_knows_the_job_its_item_and_what_was_written_before() {
        let (store, _dir) = store();
        let id = store.create_coach_job(job_of(2)).await.unwrap().id;
        let begin = |turn: &str| store.begin_job_step(id.clone(), 1, turn.into());
        let first = begin("t1").await.unwrap().unwrap();
        assert_eq!(
            first.terms.instruction,
            "Translate every comment into English."
        );
        assert!(first.terms.allowed.comments && !first.terms.allowed.lines);
        assert_eq!(first.item.line_key, "key-1");
        assert_eq!(first.item.game, job_of(2).items[1].game);
        assert_eq!(first.written_stamp, None);
        change(&store, "t1", r#"{"writtenStamp":"s1"}"#)
            .await
            .unwrap();
        store
            .set_job_item_line("t1".into(), "longer".into())
            .await
            .unwrap();
        store
            .end_job_step(
                id.clone(),
                1,
                "t1".into(),
                JobStepEnd::More("Up to move 9.".into()),
                Some("Springer = knight".into()),
            )
            .await
            .unwrap();
        let second = begin("t2").await.unwrap().unwrap();
        assert_eq!(second.written_stamp.as_deref(), Some("s1"));
        assert_eq!(second.item.line_key, "longer");
        assert_eq!(second.note, "Up to move 9.");
        assert_eq!(second.terms.notes, "Springer = knight");
        // Notes that no longer fit are left out whole.
        store
            .end_job_step(
                id.clone(),
                1,
                "t2".into(),
                JobStepEnd::More(String::new()),
                Some("ü".repeat(MAX_JOB_NOTES_BYTES / 2 - 5)),
            )
            .await
            .unwrap();
        let third = begin("t3").await.unwrap().unwrap();
        assert_eq!(third.terms.notes, "Springer = knight");
    }

    #[tokio::test]
    async fn a_whole_job_stays_undoable_beside_all_other_changes() {
        let (store, _dir) = store();
        let id = store
            .create_coach_job(job_of(MAX_JOB_ITEMS))
            .await
            .unwrap()
            .id;
        change(&store, "chat-before", "{}").await.unwrap();
        // More steps than the changes of the chat may keep.
        let steps = MAX_COACH_GAME_CONTENTS + 20;
        for position in 0..steps as u32 {
            let turn = format!("step-{position}");
            store
                .begin_job_step(id.clone(), position, turn.clone())
                .await
                .unwrap();
            change(&store, &turn, "{}").await.unwrap();
            store
                .end_job_step(
                    id.clone(),
                    position,
                    turn,
                    JobStepEnd::Done(String::new()),
                    None,
                )
                .await
                .unwrap();
        }
        let offered = |turn: String| {
            let store = store.clone();
            async move { store.list_coach_changes(Some(turn)).await.unwrap()[0].can_undo }
        };
        // The job took nothing from the chat's change before it, however long it is.
        fill_log(&store, Some(&id), MAX_COACH_CHANGES_LOG).await;
        change(&store, "chat-next", "{}").await.unwrap();
        assert!(offered("chat-before".into()).await);
        for index in 0..=MAX_COACH_GAME_CONTENTS {
            change(&store, &format!("chat-{index}"), "{}")
                .await
                .unwrap();
        }
        assert!(
            !offered("chat-before".into()).await,
            "the others keep their bound"
        );
        assert!(!offered("chat-0".into()).await);
        assert!(offered("chat-1".into()).await);
        for position in [0, steps - 1] {
            assert!(offered(format!("step-{position}")).await, "step {position}");
        }
        assert_eq!(
            store.coach_job().await.unwrap().unwrap().changes as usize,
            steps + MAX_COACH_CHANGES_LOG
        );
        // The log's own bound does not reach the job either.
        fill_log(&store, None, MAX_COACH_CHANGES_LOG).await;
        change(&store, "newest", "{}").await.unwrap();
        assert!(offered("step-0".into()).await);
        assert!(store
            .list_coach_changes(Some("chat-1".into()))
            .await
            .unwrap()
            .is_empty());
    }

    #[tokio::test]
    async fn the_last_answer_and_the_recent_list_leave_a_job_out() {
        let (store, _dir) = store();
        let id = store.create_coach_job(job_of(1)).await.unwrap().id;
        let answer = change(&store, "chat", "{}").await.unwrap();
        store.begin_job_step(id, 0, "step".into()).await.unwrap();
        change(&store, "step", "{}").await.unwrap();
        let plan = store
            .coach_undo_plan(CoachUndoSelection::LastAnswer {
                current_turn_id: "now".into(),
            })
            .await
            .unwrap();
        assert_eq!(plan.answer.unwrap().turn_id, "chat");
        assert_eq!(plan.changes[0].change_id, answer);
        assert!(plan.earlier_answers.is_empty());
        let recent = store.list_coach_changes(None).await.unwrap();
        assert_eq!(recent.len(), 1);
        assert_eq!(recent[0].id, answer);
    }

    #[tokio::test]
    async fn the_undo_of_a_job_is_refused_while_it_runs_and_ends_a_paused_one() {
        let (store, _dir) = store();
        let id = store.create_coach_job(job_of(1)).await.unwrap().id;
        let plan = |before| {
            store.coach_undo_plan(CoachUndoSelection::Job {
                job: id.clone(),
                before,
            })
        };
        assert_eq!(plan(None).await, Err(NotebookError::Conflict));
        store
            .begin_job_step(id.clone(), 0, "step".into())
            .await
            .unwrap();
        for _ in 0..JOB_UNDO_BATCH + 1 {
            change(&store, "step", "{}").await.unwrap();
        }
        assert_eq!(
            store.end_coach_job(id.clone()).await,
            Err(NotebookError::Conflict)
        );
        act(&store, &id, PAUSE).await.unwrap();
        assert_eq!(plan(None).await, Err(NotebookError::Conflict));
        store.end_coach_job(id.clone()).await.unwrap();
        let first = plan(None).await.unwrap();
        assert_eq!(first.changes.len(), JOB_UNDO_BATCH);
        let last = plan(first.next).await.unwrap();
        assert_eq!(last.changes.len(), 1);
        assert_eq!(last.next, None);
        assert!(last.changes[0].seq < first.changes[JOB_UNDO_BATCH - 1].seq);
        assert_eq!(
            store.coach_job().await.unwrap().unwrap().status,
            JobStatus::Stopped
        );
    }

    #[tokio::test]
    async fn a_job_keeps_no_more_content_than_it_may() {
        let (store, _dir) = store();
        let id = store.create_coach_job(job_of(1)).await.unwrap().id;
        store.begin_job_step(id, 0, "step".into()).await.unwrap();
        let most = MAX_JOB_CONTENT_BYTES as usize;
        change(&store, "step", &format!("\"{}\"", "x".repeat(most - 12)))
            .await
            .unwrap();
        assert_eq!(
            record(&store, "step", "\"0123456789\"").await,
            Ok(RecordedGameChange::JobIsFull)
        );
        change(&store, "chat", "\"0123456789\"").await.unwrap();
        change(&store, "step", "{}").await.unwrap();
    }

    #[tokio::test]
    async fn the_oldest_job_goes_with_its_records_and_the_kept_ones_name_their_files() {
        let (store, _dir) = store();
        let mut ids = Vec::new();
        for index in 0..=MAX_KEPT_JOBS {
            let mut job = job_of(1);
            job.items[0].game = if index == 1 {
                JobGame::Stored {
                    database: DatabaseHandle::new(PathRef { id: "games".into() }),
                    source_key: "database:games.db3".into(),
                    game_id: 7,
                }
            } else {
                JobGame::Chapter {
                    file: file(&format!("file-{index}")),
                    chapter: 1,
                }
            };
            let id = store.create_coach_job(job).await.unwrap().id;
            let turn = format!("step-{index}");
            store
                .begin_job_step(id.clone(), 0, turn.clone())
                .await
                .unwrap();
            change(&store, &turn, "{}").await.unwrap();
            store
                .end_job_step(id.clone(), 0, turn, JobStepEnd::Refused("No.".into()), None)
                .await
                .unwrap();
            ids.push(id);
        }
        // Undo records of the chat name files and folders as well; an undone one does not.
        let kept = |file: &str| {
            format!(
                r#"{{"source":"file","store":"file","file":{{"id":{{"id":"{file}"}},"kind":"fileWorkspace"}},"ordinal":0}}"#
            )
        };
        change(&store, "chat", &kept("chat-file")).await.unwrap();
        change(
            &store,
            "chat",
            r#"{"store":"folder","workspace":{"id":{"id":"root"}},"folder":{"id":{"id":"folder"}}}"#,
        )
        .await
        .unwrap();
        let undone = change(&store, "chat", &kept("undone-file")).await.unwrap();
        store.mark_coach_game_change_undone(undone).await.unwrap();

        assert!(store
            .list_coach_changes(Some("step-0".into()))
            .await
            .unwrap()
            .is_empty());
        assert_eq!(
            act(&store, &ids[0], JobAction::Resume).await,
            Err(NotebookError::NotFound)
        );
        let expected = ["games", "file-2", "file-3", "chat-file", "root", "folder"];
        assert_eq!(
            store.coach_kept_path_ids().await.unwrap(),
            HashSet::from(expected.map(str::to_owned))
        );
    }

    #[tokio::test]
    async fn a_running_job_of_a_restored_backup_waits_for_the_player() {
        let (store, dir) = store();
        let id = store.create_coach_job(job_of(1)).await.unwrap().id;
        store
            .begin_job_step(id.clone(), 0, "step".into())
            .await
            .unwrap();
        // Windows moves no file that is still open.
        store.shutdown().await;
        let coach = dir.path().join("coach");
        let backups = coach.join("backups");
        std::fs::create_dir_all(&backups).unwrap();
        std::fs::copy(
            coach.join("notebook.db3"),
            backups.join("notebook-20261230.db3"),
        )
        .unwrap();
        std::fs::write(coach.join("notebook.db3"), b"corrupt bytes").unwrap();
        let reopened = open(&dir);
        assert_eq!(reopened.coach_job().await, Err(NotebookError::Damaged));
        // Without the notebook nothing can be told about its files.
        assert!(reopened.coach_kept_path_ids().await.is_err());
        reopened.restore_backup().await.unwrap();
        let job = reopened.coach_job().await.unwrap().unwrap();
        assert_eq!(job.status, JobStatus::Paused);
        assert_eq!(job.pause, Some(JobPause::Restored));
        // The step that ran then is nobody's any more.
        assert_eq!(
            reopened
                .end_job_step(id, 0, "step".into(), JobStepEnd::Done(String::new()), None)
                .await,
            Err(NotebookError::Conflict)
        );
    }

    #[tokio::test]
    async fn a_notebook_of_version_25_takes_jobs_and_keeps_its_changes() {
        let dir = tempfile::tempdir().unwrap();
        let coach = dir.path().join("coach");
        std::fs::create_dir_all(&coach).unwrap();
        {
            let conn = Connection::open(coach.join("notebook.db3")).unwrap();
            conn.execute_batch(&super::super::notebook_schema_sql(25))
                .unwrap();
            conn.execute(
                "INSERT INTO CoachChanges (Id, ChangedAt, TurnId, Action, EntryId, EntryKind, \
                     EntryTitle, PreviousGame) \
                 VALUES ('old', 1, 'chat', 'changed', 'e', 'gameComment', 'Old', '{}')",
                [],
            )
            .unwrap();
        }
        let store = open(&dir);
        assert_eq!(store.coach_job().await.unwrap(), None);
        let changes = store.list_coach_changes(None).await.unwrap();
        assert_eq!(changes.len(), 1);
        assert!(changes[0].can_undo);
        store.create_coach_job(job_of(1)).await.unwrap();
    }
}
