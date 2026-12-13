//! Practice session records (Coach full access, package C, f-20261212-03).
//!
//! Repertoire Practice and ChessRiddle Training write one record per session into a store of its
//! own, `coach/practice-sessions.db3`, never into the notebook's file, so the notebook's daily and
//! migration backups stay small (the precedent of `material-files.db3`). A session holds its
//! surface, what was practised, its start, its last attempt and its end; an attempt holds the
//! exercise's identity on its surface, the position, the expected answer, the moves played,
//! retries, hint and solution use, the response time and, for a ChessRiddle puzzle, the verdict.
//!
//! The renderer is the only writer, through [`coach_practice_session_append`] and
//! [`coach_practice_session_end`]; the personal Coach reads the records with the
//! `practice_sessions` tool ([`PracticeSessionTools`]) and a feedback turn carries one session
//! ([`feedback_packet`]).
//!
//! Bounds: the newest [`MAX_SESSIONS`] sessions are kept (older ones are deleted when a new one is
//! created), at most [`MAX_ATTEMPTS_PER_SESSION`] attempts per session (later ones are not stored
//! and the session is marked cut), and every field is bounded; an oversized field is refused,
//! never cut.
//!
//! Open policy, as the material files' store: a file of a newer schema is left untouched and
//! answered unavailable; a damaged file or one of an older version is removed with its side
//! files and created again empty. When the store opens, every session without an end is closed
//! at its last attempt: no session of an earlier run of Studio can still be going on.

use std::sync::Arc;

use chrono::{Local, TimeZone};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::json;
use specta::Type;
use tokio_util::sync::CancellationToken;

use super::{
    backend::{ToolCall, ToolSpec},
    error::CoachError,
    personal::PersonalActivity,
    personal_tools::{bound_tool_result_with_tail, coded_error_result, MAX_TOOL_RESULT_BYTES},
    sqlite_store::{
        create_fresh_database, entry_exists, open_coach_dir, open_existing_and_validate,
        remove_database_files, CoachSqliteStore, OpenExistingError, OpenOutcome, StoreOpError,
        StoreRunError,
    },
};
use crate::{db::bound_sqlite::BoundConnection, error::Error, infra::path_authority::AppDataDir};

pub(crate) const PRACTICE_SESSIONS: &str = "practice_sessions";

/// The newest sessions kept; creating one more deletes the oldest.
pub(crate) const MAX_SESSIONS: i64 = 200;
/// The most attempts stored per session; later ones are not stored and the session is cut.
pub(crate) const MAX_ATTEMPTS_PER_SESSION: u32 = 500;
/// The most attempts one append carries.
pub(crate) const MAX_ATTEMPTS_PER_APPEND: usize = 50;
const MAX_SESSION_ID_CHARS: usize = 64;
const MAX_SUBJECT_BYTES: usize = 300;
const MAX_EXERCISE_BYTES: usize = 512;
const MAX_FEN_BYTES: usize = 100;
const MAX_SAN_BYTES: usize = 10;
/// The most moves played that one attempt keeps, first one first.
pub(crate) const MAX_MOVES_PLAYED: usize = 10;
/// The most plies of a ChessRiddle verdict's shown line.
pub(crate) const MAX_SHOWN_PLIES: usize = 40;
/// Sessions the tool lists without a session id.
const LISTED_SESSIONS: u32 = 20;
/// Attempts one full read fetches before the tool bound cuts the text.
const ATTEMPTS_PER_READ: u32 = MAX_ATTEMPTS_PER_SESSION;

const STORE_FILE_NAME: &str = "practice-sessions.db3";
const STORE_SIDE_FILES: &[&str] = &[
    "practice-sessions.db3",
    "practice-sessions.db3-wal",
    "practice-sessions.db3-shm",
    "practice-sessions.db3-journal",
];
const SCHEMA_VERSION: i32 = 1;
const REQUIRED_TABLES: &[&str] = &["PracticeSessions", "PracticeAttempts"];

/// Where the player practised.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum PracticeSurface {
    /// Repertoire Practice on an analysis board.
    Practice,
    /// ChessRiddle Training.
    Chessriddle,
}

impl PracticeSurface {
    fn key(self) -> &'static str {
        match self {
            Self::Practice => "practice",
            Self::Chessriddle => "chessriddle",
        }
    }

    fn from_key(key: &str) -> Option<Self> {
        match key {
            "practice" => Some(Self::Practice),
            "chessriddle" => Some(Self::Chessriddle),
            _ => None,
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Practice => "repertoire practice",
            Self::Chessriddle => "ChessRiddle Training",
        }
    }
}

/// How one attempt went.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum PracticeAttemptResult {
    /// Answered right at the first move.
    Right,
    /// The first move was wrong, or the solution was shown.
    Wrong,
    /// A new card was shown before it was asked.
    Introduced,
}

impl PracticeAttemptResult {
    fn key(self) -> &'static str {
        match self {
            Self::Right => "right",
            Self::Wrong => "wrong",
            Self::Introduced => "introduced",
        }
    }

    fn from_key(key: &str) -> Option<Self> {
        match key {
            "right" => Some(Self::Right),
            "wrong" => Some(Self::Wrong),
            "introduced" => Some(Self::Introduced),
            _ => None,
        }
    }
}

/// The session an append belongs to; the first append creates it.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PracticeSessionStart {
    /// Minted by the renderer: 1 to 64 characters of `A-Z a-z 0-9 _ -`.
    pub id: String,
    pub surface: PracticeSurface,
    /// What was practised, as the player reads it.
    pub subject: String,
}

/// What a ChessRiddle verdict returned, its moves in SAN.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PracticeVerdict {
    pub correct: bool,
    #[serde(default)]
    pub rating_change: Option<i32>,
    /// The solution the server showed, at most 40 plies.
    #[serde(default)]
    pub shown_line: Vec<String>,
    #[serde(default)]
    pub incorrect_move: Option<String>,
    #[serde(default)]
    pub correct_move: Option<String>,
}

/// One exercise as the player met it.
#[derive(Clone, Debug, PartialEq, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PracticeAttemptInput {
    /// The exercise's identity on its surface (a card of a deck, a puzzle of a source).
    pub exercise: String,
    /// The position the exercise asked from, as a FEN.
    pub fen: String,
    pub result: PracticeAttemptResult,
    /// The answer the exercise expected, in SAN, when the surface knows it.
    #[serde(default)]
    pub expected: Option<String>,
    /// The moves the player played, in SAN, first one first.
    pub moves: Vec<String>,
    /// Wrong moves after the first one.
    pub retries: u32,
    pub hint: bool,
    pub solution_shown: bool,
    /// From the exercise being shown to the first move, in milliseconds.
    pub response_ms: u32,
    /// When the attempt ended, in milliseconds since the epoch.
    pub at: f64,
    #[serde(default)]
    pub verdict: Option<PracticeVerdict>,
}

/// What an append stored.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PracticeAppendResult {
    /// Attempts of this append that were stored.
    pub stored: u32,
    /// The session reached its attempt bound; attempts past it were not stored.
    pub cut: bool,
}

/// Why a store operation failed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum PracticeStoreError {
    /// No app-data lock, a newer schema, or the store closed for the run.
    Unavailable,
    /// A statement failed.
    Storage,
    Cancelled,
    /// The session ended already, or belongs to another surface.
    Refused,
}

impl PracticeStoreError {
    fn category(self) -> &'static str {
        match self {
            Self::Unavailable => "unavailable",
            Self::Storage => "storage",
            Self::Cancelled => "cancelled",
            Self::Refused => "refused",
        }
    }
}

impl From<PracticeStoreError> for CoachError {
    fn from(error: PracticeStoreError) -> Self {
        match error {
            PracticeStoreError::Unavailable => CoachError::Unavailable,
            PracticeStoreError::Storage => CoachError::Storage,
            PracticeStoreError::Cancelled => CoachError::Cancelled,
            PracticeStoreError::Refused => CoachError::InvalidInput,
        }
    }
}

/// One session as the store keeps it, with its counts.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct SessionSummary {
    pub id: String,
    pub surface: PracticeSurface,
    pub subject: String,
    pub started_at: i64,
    pub last_at: i64,
    pub ended_at: Option<i64>,
    pub attempts: u32,
    pub cut: bool,
    pub right: u32,
    pub wrong: u32,
    pub introduced: u32,
    pub hints: u32,
    pub solutions: u32,
    /// The average response time of the asked attempts, in milliseconds.
    pub average_ms: Option<u32>,
}

/// One stored attempt.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct AttemptRow {
    pub number: u32,
    pub exercise: String,
    pub fen: String,
    pub result: PracticeAttemptResult,
    pub expected: Option<String>,
    pub moves: Vec<String>,
    pub retries: u32,
    pub hint: bool,
    pub solution_shown: bool,
    pub response_ms: u32,
    pub at: i64,
    pub verdict: Option<PracticeVerdict>,
}

// ---------------------------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------------------------

/// Whether `id` is a session id the renderer may mint.
pub(crate) fn is_valid_session_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= MAX_SESSION_ID_CHARS
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

fn plain_text(text: &str, max_bytes: usize) -> bool {
    !text.trim().is_empty() && text.len() <= max_bytes && !text.chars().any(char::is_control)
}

fn valid_san(san: &str) -> bool {
    !san.is_empty() && san.len() <= MAX_SAN_BYTES && san.bytes().all(|byte| byte.is_ascii_graphic())
}

fn valid_fen(fen: &str) -> bool {
    fen.len() <= MAX_FEN_BYTES && shakmaty::fen::Fen::from_ascii(fen.as_bytes()).is_ok()
}

/// A millisecond time stamp the renderer sent: finite, after 2000 and before 2200.
fn valid_time(at: f64) -> Option<i64> {
    const EARLIEST: f64 = 946_684_800_000.0;
    const LATEST: f64 = 7_258_118_400_000.0;
    (at.is_finite() && (EARLIEST..LATEST).contains(&at)).then_some(at as i64)
}

fn validate_start(start: &PracticeSessionStart) -> Result<(), CoachError> {
    if !is_valid_session_id(&start.id) || !plain_text(&start.subject, MAX_SUBJECT_BYTES) {
        return Err(CoachError::InvalidInput);
    }
    Ok(())
}

fn validate_attempt(attempt: &PracticeAttemptInput) -> Result<i64, CoachError> {
    let verdict_ok = attempt.verdict.as_ref().is_none_or(|verdict| {
        verdict.shown_line.len() <= MAX_SHOWN_PLIES
            && verdict.shown_line.iter().all(|san| valid_san(san))
            && verdict.incorrect_move.as_deref().is_none_or(valid_san)
            && verdict.correct_move.as_deref().is_none_or(valid_san)
    });
    let at = valid_time(attempt.at);
    if !plain_text(&attempt.exercise, MAX_EXERCISE_BYTES)
        || !valid_fen(&attempt.fen)
        || !attempt.expected.as_deref().is_none_or(valid_san)
        || attempt.moves.len() > MAX_MOVES_PLAYED
        || !attempt.moves.iter().all(|san| valid_san(san))
        || !verdict_ok
    {
        return Err(CoachError::InvalidInput);
    }
    at.ok_or(CoachError::InvalidInput)
}

// ---------------------------------------------------------------------------------------------
// The store
// ---------------------------------------------------------------------------------------------

type OpenSessions = BoundConnection<Connection>;

/// Process-wide owner of `coach/practice-sessions.db3`.
pub(crate) struct PracticeSessionStore {
    store: Arc<CoachSqliteStore<OpenSessions>>,
}

impl Default for PracticeSessionStore {
    fn default() -> Self {
        Self::new()
    }
}

impl PracticeSessionStore {
    pub(crate) fn new() -> Self {
        Self {
            store: Arc::new(CoachSqliteStore::new("practice sessions")),
        }
    }

    /// Acquires the app-data root for `app` during startup.
    pub(crate) fn configure_for_app(
        &self,
        app: &tauri::AppHandle,
        app_data_locked: bool,
    ) -> Result<(), Error> {
        self.store.configure_for_app(app, app_data_locked)
    }

    #[cfg(test)]
    pub(crate) fn for_test(app_data: AppDataDir) -> Arc<Self> {
        let store = Arc::new(Self::new());
        store.store.configure_for_test(app_data, true);
        store
    }

    /// Cancels running statements and drops the connection on exit.
    pub(crate) async fn shutdown(&self) {
        self.store.shutdown().await;
    }

    async fn run<R, F>(&self, operation: &'static str, work: F) -> Result<R, PracticeStoreError>
    where
        R: Send + 'static,
        F: FnOnce(
                &mut OpenSessions,
                &CancellationToken,
            ) -> Result<R, StoreOpError<PracticeStoreError>>
            + Send
            + 'static,
    {
        map_run(self.store.run(operation, open_or_recreate, work).await)
    }

    async fn run_for_turn<R, F>(
        &self,
        operation: &'static str,
        turn: &CancellationToken,
        work: F,
    ) -> Result<R, PracticeStoreError>
    where
        R: Send + 'static,
        F: FnOnce(
                &mut OpenSessions,
                &CancellationToken,
            ) -> Result<R, StoreOpError<PracticeStoreError>>
            + Send
            + 'static,
    {
        map_run(
            self.store
                .run_with_caller(operation, turn, open_or_recreate, work)
                .await,
        )
    }

    /// Stores `attempts` in session `start.id`, creating the session on its first append and
    /// deleting the oldest sessions beyond [`MAX_SESSIONS`]. An ended session, or one of another
    /// surface, is refused. Attempts past [`MAX_ATTEMPTS_PER_SESSION`] are not stored and the
    /// session is marked cut.
    pub(crate) async fn append(
        &self,
        start: PracticeSessionStart,
        attempts: Vec<(i64, PracticeAttemptInput)>,
    ) -> Result<PracticeAppendResult, PracticeStoreError> {
        self.run("append", move |open, _cancel| {
            append_in(open, &start, &attempts)
        })
        .await
    }

    /// Ends session `id` at `now`; `false` for an unknown id. Ending twice keeps the first end.
    pub(crate) async fn end(&self, id: String, now: i64) -> Result<bool, PracticeStoreError> {
        self.run("end", move |open, _cancel| {
            let exists = open
                .query_row(
                    "SELECT 1 FROM PracticeSessions WHERE Id = ?1",
                    [&id],
                    |_| Ok(()),
                )
                .optional()?
                .is_some();
            if exists {
                open.execute(
                    "UPDATE PracticeSessions SET EndedAt = MAX(?2, LastAt) \
                     WHERE Id = ?1 AND EndedAt IS NULL",
                    params![id, now],
                )?;
            }
            Ok(exists)
        })
        .await
    }

    /// The newest `limit` sessions with their counts, newest first.
    pub(crate) async fn list(
        &self,
        limit: u32,
        turn: &CancellationToken,
    ) -> Result<Vec<SessionSummary>, PracticeStoreError> {
        self.run_for_turn("list", turn, move |open, cancel| {
            let mut select =
                open.prepare(&format!("{SUMMARY_SELECT} ORDER BY s.Seq DESC LIMIT ?1"))?;
            let rows = select.query_map([limit], row_to_summary)?;
            let mut sessions = Vec::new();
            for row in rows {
                if cancel.is_cancelled() {
                    return Err(StoreOpError::Cancelled);
                }
                if let Some(summary) = row? {
                    sessions.push(summary);
                }
            }
            Ok(sessions)
        })
        .await
    }

    /// Session `id` and its attempts from `offset` (from 0), at most `limit`; `None` for an
    /// unknown id.
    pub(crate) async fn read(
        &self,
        id: String,
        offset: u32,
        limit: u32,
        turn: &CancellationToken,
    ) -> Result<Option<(SessionSummary, Vec<AttemptRow>)>, PracticeStoreError> {
        self.run_for_turn("read", turn, move |open, cancel| {
            read_in(open, &id, offset, limit, cancel)
        })
        .await
    }
}

fn map_run<R>(
    outcome: Result<R, StoreRunError<PracticeStoreError>>,
) -> Result<R, PracticeStoreError> {
    match outcome {
        Ok(value) => Ok(value),
        Err(StoreRunError::Unavailable | StoreRunError::Damaged | StoreRunError::TooNew) => {
            Err(PracticeStoreError::Unavailable)
        }
        Err(StoreRunError::Storage) => Err(PracticeStoreError::Storage),
        Err(StoreRunError::Cancelled) => Err(PracticeStoreError::Cancelled),
        Err(StoreRunError::Domain(error)) => Err(error),
    }
}

const SUMMARY_SELECT: &str =
    "SELECT s.Id, s.Surface, s.Subject, s.StartedAt, s.LastAt, s.EndedAt, \
     s.Attempts, s.Cut, \
     (SELECT COUNT(*) FROM PracticeAttempts a WHERE a.SessionId = s.Id AND a.Result = 'right'), \
     (SELECT COUNT(*) FROM PracticeAttempts a WHERE a.SessionId = s.Id AND a.Result = 'wrong'), \
     (SELECT COUNT(*) FROM PracticeAttempts a WHERE a.SessionId = s.Id \
         AND a.Result = 'introduced'), \
     (SELECT COUNT(*) FROM PracticeAttempts a WHERE a.SessionId = s.Id AND a.Hint = 1), \
     (SELECT COUNT(*) FROM PracticeAttempts a WHERE a.SessionId = s.Id AND a.SolutionShown = 1), \
     (SELECT AVG(a.ResponseMs) FROM PracticeAttempts a WHERE a.SessionId = s.Id \
         AND a.Result != 'introduced') \
     FROM PracticeSessions s";

/// A summary row; `None` for a row whose surface this version does not know.
fn row_to_summary(row: &rusqlite::Row<'_>) -> rusqlite::Result<Option<SessionSummary>> {
    let surface: String = row.get(1)?;
    let Some(surface) = PracticeSurface::from_key(&surface) else {
        return Ok(None);
    };
    let average: Option<f64> = row.get(13)?;
    Ok(Some(SessionSummary {
        id: row.get(0)?,
        surface,
        subject: row.get(2)?,
        started_at: row.get(3)?,
        last_at: row.get(4)?,
        ended_at: row.get(5)?,
        attempts: row.get(6)?,
        cut: row.get(7)?,
        right: row.get(8)?,
        wrong: row.get(9)?,
        introduced: row.get(10)?,
        hints: row.get(11)?,
        solutions: row.get(12)?,
        average_ms: average.map(|ms| ms.round() as u32),
    }))
}

fn append_in(
    connection: &Connection,
    start: &PracticeSessionStart,
    attempts: &[(i64, PracticeAttemptInput)],
) -> Result<PracticeAppendResult, StoreOpError<PracticeStoreError>> {
    let tx = connection.unchecked_transaction()?;
    let existing = tx
        .query_row(
            "SELECT Surface, EndedAt, Attempts FROM PracticeSessions WHERE Id = ?1",
            [&start.id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<i64>>(1)?,
                    row.get::<_, u32>(2)?,
                ))
            },
        )
        .optional()?;
    let mut count = match existing {
        Some((surface, ended, count)) => {
            if surface != start.surface.key() || ended.is_some() {
                return Err(StoreOpError::Domain(PracticeStoreError::Refused));
            }
            count
        }
        None => {
            let first = attempts.first().map_or(0, |(at, _)| *at);
            let seq: i64 = tx.query_row(
                "SELECT COALESCE(MAX(Seq), 0) + 1 FROM PracticeSessions",
                [],
                |row| row.get(0),
            )?;
            tx.execute(
                "INSERT INTO PracticeSessions (Id, Surface, Subject, StartedAt, LastAt, EndedAt, \
                 Attempts, Cut, Seq) VALUES (?1, ?2, ?3, ?4, ?4, NULL, 0, 0, ?5)",
                params![start.id, start.surface.key(), start.subject, first, seq],
            )?;
            // The newest sessions stay; the attempts of the others go with them.
            tx.execute(
                "DELETE FROM PracticeAttempts WHERE SessionId IN (SELECT Id FROM PracticeSessions \
                 WHERE Seq <= ?1 - ?2)",
                params![seq, MAX_SESSIONS],
            )?;
            tx.execute(
                "DELETE FROM PracticeSessions WHERE Seq <= ?1 - ?2",
                params![seq, MAX_SESSIONS],
            )?;
            0
        }
    };
    let mut stored = 0;
    let mut cut = false;
    let mut last = None;
    for (at, attempt) in attempts {
        if count >= MAX_ATTEMPTS_PER_SESSION {
            cut = true;
            break;
        }
        count += 1;
        let verdict = attempt
            .verdict
            .as_ref()
            .map(|verdict| json!(verdict).to_string());
        tx.execute(
            "INSERT INTO PracticeAttempts (SessionId, Ord, Exercise, Fen, Result, Expected, Moves, \
             Retries, Hint, SolutionShown, ResponseMs, At, Verdict) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
            params![
                start.id,
                count,
                attempt.exercise,
                attempt.fen,
                attempt.result.key(),
                attempt.expected,
                json!(attempt.moves).to_string(),
                attempt.retries,
                attempt.hint,
                attempt.solution_shown,
                attempt.response_ms,
                at,
                verdict,
            ],
        )?;
        stored += 1;
        last = Some(*at);
    }
    tx.execute(
        "UPDATE PracticeSessions SET Attempts = ?2, LastAt = MAX(LastAt, COALESCE(?3, LastAt)), \
         Cut = Cut OR ?4 WHERE Id = ?1",
        params![start.id, count, last, cut],
    )?;
    tx.commit()?;
    Ok(PracticeAppendResult { stored, cut })
}

fn read_in(
    connection: &Connection,
    id: &str,
    offset: u32,
    limit: u32,
    cancel: &CancellationToken,
) -> Result<Option<(SessionSummary, Vec<AttemptRow>)>, StoreOpError<PracticeStoreError>> {
    let summary = connection
        .query_row(
            &format!("{SUMMARY_SELECT} WHERE s.Id = ?1"),
            [id],
            row_to_summary,
        )
        .optional()?
        .flatten();
    let Some(summary) = summary else {
        return Ok(None);
    };
    let mut select = connection.prepare(
        "SELECT Ord, Exercise, Fen, Result, Expected, Moves, Retries, Hint, SolutionShown, \
         ResponseMs, At, Verdict FROM PracticeAttempts WHERE SessionId = ?1 ORDER BY Ord \
         LIMIT ?2 OFFSET ?3",
    )?;
    let mut rows = select.query(params![id, limit, offset])?;
    let mut attempts = Vec::new();
    while let Some(row) = rows.next()? {
        if cancel.is_cancelled() {
            return Err(StoreOpError::Cancelled);
        }
        let result: String = row.get(3)?;
        // A row this version cannot read is left out rather than shown wrong.
        let Some(result) = PracticeAttemptResult::from_key(&result) else {
            continue;
        };
        let moves: String = row.get(5)?;
        let verdict: Option<String> = row.get(11)?;
        attempts.push(AttemptRow {
            number: row.get(0)?,
            exercise: row.get(1)?,
            fen: row.get(2)?,
            result,
            expected: row.get(4)?,
            moves: serde_json::from_str(&moves).unwrap_or_default(),
            retries: row.get(6)?,
            hint: row.get(7)?,
            solution_shown: row.get(8)?,
            response_ms: row.get(9)?,
            at: row.get(10)?,
            verdict: verdict.and_then(|text| serde_json::from_str(&text).ok()),
        });
    }
    Ok(Some((summary, attempts)))
}

fn open_or_recreate(
    app_data: &AppDataDir,
    _cancel: &CancellationToken,
) -> OpenOutcome<OpenSessions> {
    let dir = match open_coach_dir(app_data) {
        Ok(dir) => dir,
        Err(reason) => return OpenOutcome::Unavailable(reason),
    };
    let existing = match entry_exists(&dir, STORE_FILE_NAME) {
        Ok(exists) => exists,
        Err(reason) => {
            log::warn!("practice sessions: {reason}, attempting reset");
            true
        }
    };
    if existing {
        match open_existing_and_validate(&dir, STORE_FILE_NAME, SCHEMA_VERSION, REQUIRED_TABLES) {
            Ok(connection) => {
                // No session of an earlier run can still be going on: each ends at its last
                // attempt.
                return match connection.execute(
                    "UPDATE PracticeSessions SET EndedAt = LastAt WHERE EndedAt IS NULL",
                    [],
                ) {
                    Ok(_) => OpenOutcome::Opened(connection),
                    Err(error) => {
                        OpenOutcome::Unavailable(format!("closing open sessions failed: {error}"))
                    }
                };
            }
            // A newer Studio's records survive a downgrade: the file is left untouched.
            Err(error @ OpenExistingError::TooNew { .. }) => {
                return OpenOutcome::TooNew(error.to_string())
            }
            Err(error) => {
                log::warn!("practice sessions: resetting a damaged or older store: {error}");
                if let Err(reason) = remove_database_files(&dir, STORE_SIDE_FILES) {
                    return OpenOutcome::Unavailable(reason);
                }
            }
        }
    }
    let schema = format!(
        "PRAGMA journal_mode=DELETE; \
         PRAGMA synchronous=NORMAL; \
         PRAGMA temp_store=FILE; \
         BEGIN IMMEDIATE; \
         CREATE TABLE PracticeSessions ( \
             Id TEXT PRIMARY KEY NOT NULL, \
             Surface TEXT NOT NULL, \
             Subject TEXT NOT NULL, \
             StartedAt INTEGER NOT NULL, \
             LastAt INTEGER NOT NULL, \
             EndedAt INTEGER, \
             Attempts INTEGER NOT NULL, \
             Cut INTEGER NOT NULL, \
             Seq INTEGER NOT NULL \
         ); \
         CREATE INDEX PracticeSessionsBySeq ON PracticeSessions(Seq); \
         CREATE TABLE PracticeAttempts ( \
             SessionId TEXT NOT NULL, \
             Ord INTEGER NOT NULL, \
             Exercise TEXT NOT NULL, \
             Fen TEXT NOT NULL, \
             Result TEXT NOT NULL, \
             Expected TEXT, \
             Moves TEXT NOT NULL, \
             Retries INTEGER NOT NULL, \
             Hint INTEGER NOT NULL, \
             SolutionShown INTEGER NOT NULL, \
             ResponseMs INTEGER NOT NULL, \
             At INTEGER NOT NULL, \
             Verdict TEXT, \
             PRIMARY KEY (SessionId, Ord) \
         ); \
         PRAGMA user_version = {SCHEMA_VERSION}; \
         COMMIT;"
    );
    match create_fresh_database(&dir, STORE_FILE_NAME, &schema) {
        Ok(connection) => OpenOutcome::Opened(connection),
        Err(reason) => OpenOutcome::Unavailable(reason),
    }
}

// ---------------------------------------------------------------------------------------------
// The commands
// ---------------------------------------------------------------------------------------------

/// Stores attempts of a practice session, creating the session on its first append. Not
/// gated on the Coach switch: the records stay on this computer and are sent only when the
/// player asks the Coach.
#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_practice_session_append(
    session: PracticeSessionStart,
    attempts: Vec<PracticeAttemptInput>,
    state: tauri::State<'_, crate::AppState>,
) -> Result<PracticeAppendResult, CoachError> {
    append_session(&state.practice_sessions, session, attempts).await
}

/// See [`coach_practice_session_append`]: validation and the store.
pub(crate) async fn append_session(
    store: &PracticeSessionStore,
    session: PracticeSessionStart,
    attempts: Vec<PracticeAttemptInput>,
) -> Result<PracticeAppendResult, CoachError> {
    validate_start(&session)?;
    if attempts.is_empty() || attempts.len() > MAX_ATTEMPTS_PER_APPEND {
        return Err(CoachError::InvalidInput);
    }
    let attempts = attempts
        .into_iter()
        .map(|attempt| Ok((validate_attempt(&attempt)?, attempt)))
        .collect::<Result<Vec<_>, CoachError>>()?;
    let id = session.id.clone();
    store
        .append(session, attempts)
        .await
        .map_err(|error| logged(error, "append to", &id))
}

/// Ends a practice session; `false` when no session has that id. Ending twice keeps the first
/// end.
#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_practice_session_end(
    id: String,
    state: tauri::State<'_, crate::AppState>,
) -> Result<bool, CoachError> {
    end_session(&state.practice_sessions, id, now_ms()).await
}

/// See [`coach_practice_session_end`]: validation and the store.
pub(crate) async fn end_session(
    store: &PracticeSessionStore,
    id: String,
    now: i64,
) -> Result<bool, CoachError> {
    if !is_valid_session_id(&id) {
        return Err(CoachError::InvalidInput);
    }
    store
        .end(id.clone(), now)
        .await
        .map_err(|error| logged(error, "end of", &id))
}

/// A write's failure as the command answers it. An unavailable store is not logged per write:
/// the store logs once when it closes, and Practice writes once per card (up to 500 times).
fn logged(error: PracticeStoreError, operation: &str, id: &str) -> CoachError {
    if error != PracticeStoreError::Unavailable {
        log::warn!(
            "practice sessions: {operation} {id} failed: {}",
            error.category()
        );
    }
    CoachError::from(error)
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

// ---------------------------------------------------------------------------------------------
// What the Coach reads
// ---------------------------------------------------------------------------------------------

/// A time stamp as the Coach reads it, in this computer's time zone.
pub(crate) fn local_time(ms: i64) -> String {
    match Local.timestamp_millis_opt(ms).single() {
        Some(time) => time.format("%Y-%m-%d %H:%M").to_string(),
        None => "an unknown time".to_owned(),
    }
}

fn seconds(ms: u32) -> String {
    format!("{:.1} s", f64::from(ms) / 1000.0)
}

fn session_head(summary: &SessionSummary, time: &dyn Fn(i64) -> String) -> String {
    let end = match summary.ended_at {
        Some(ended) => format!("ended {}", time(ended)),
        None => format!("no end recorded, last attempt at {}", time(summary.last_at)),
    };
    let mut counts = format!(
        "{} attempts: {} right, {} wrong, {} new shown first",
        summary.attempts, summary.right, summary.wrong, summary.introduced
    );
    counts.push_str(&format!(
        "; {} with a hint, {} with the solution shown",
        summary.hints, summary.solutions
    ));
    if let Some(average) = summary.average_ms {
        counts.push_str(&format!("; average response {}", seconds(average)));
    }
    let mut head = format!(
        "Session {} ({}): {}\nStarted {}, {}.\n{}.",
        summary.id,
        summary.surface.label(),
        summary.subject,
        time(summary.started_at),
        end,
        counts
    );
    if summary.cut {
        head.push_str(&format!(
            "\nAttempts after {MAX_ATTEMPTS_PER_SESSION} were not stored."
        ));
    }
    head
}

fn attempt_line(surface: PracticeSurface, attempt: &AttemptRow) -> String {
    let mut line = format!("{}. [{}]", attempt.number, attempt.result.key());
    if surface == PracticeSurface::Chessriddle {
        line.push_str(&format!(" puzzle {},", attempt.exercise));
    }
    line.push_str(&format!(" FEN {}", attempt.fen));
    if let Some(expected) = &attempt.expected {
        line.push_str(&format!("; expected {expected}"));
    }
    if attempt.moves.is_empty() {
        line.push_str("; no move played");
    } else {
        line.push_str(&format!("; played {}", attempt.moves.join(" ")));
    }
    if attempt.retries > 0 {
        line.push_str(&format!(
            "; {} {}",
            attempt.retries,
            if attempt.retries == 1 {
                "retry"
            } else {
                "retries"
            }
        ));
    }
    if attempt.hint {
        line.push_str("; hint used");
    }
    if attempt.solution_shown {
        line.push_str("; solution shown");
    }
    if attempt.result != PracticeAttemptResult::Introduced {
        line.push_str(&format!("; response {}", seconds(attempt.response_ms)));
    }
    if let Some(verdict) = &attempt.verdict {
        line.push_str(&format!(
            "; verdict {}",
            if verdict.correct { "right" } else { "wrong" }
        ));
        if let Some(change) = verdict.rating_change {
            line.push_str(&format!(", rating {change:+}"));
        }
        if let Some(incorrect) = &verdict.incorrect_move {
            line.push_str(&format!(", wrong move {incorrect}"));
        }
        if let Some(correct) = &verdict.correct_move {
            line.push_str(&format!(", right move {correct}"));
        }
        if !verdict.shown_line.is_empty() {
            line.push_str(&format!(", shown line {}", verdict.shown_line.join(" ")));
        }
    }
    line
}

/// Room a page of a session leaves for the fence and the tail inside the tool bound.
const PAGE_RESERVE_BYTES: usize = 1024;

/// One page of a session from attempt `offset` (from 0): the head and as many attempts as fit in
/// `max_bytes`, with a tail naming the offset to continue from when more attempts follow. The
/// tool's result and the feedback packet both come from here.
pub(crate) fn format_session(
    summary: &SessionSummary,
    attempts: &[AttemptRow],
    offset: u32,
    time: &dyn Fn(i64) -> String,
    max_bytes: usize,
) -> (String, Option<String>) {
    let mut text = session_head(summary, time);
    text.push_str("\nAttempts:");
    let mut shown = offset;
    for attempt in attempts {
        let line = attempt_line(summary.surface, attempt);
        if text.len() + 1 + line.len() > max_bytes {
            break;
        }
        text.push('\n');
        text.push_str(&line);
        shown = shown.saturating_add(1);
    }
    let tail = (shown < summary.attempts).then(|| {
        format!(
            "(More attempts follow; read them with practice_sessions {{ session: \"{}\", \
             offset: {shown} }}.)",
            summary.id
        )
    });
    (text, tail)
}

/// The list of the newest sessions as the Coach reads it.
pub(crate) fn format_list(sessions: &[SessionSummary], time: &dyn Fn(i64) -> String) -> String {
    if sessions.is_empty() {
        return "No practice sessions are stored yet.".to_owned();
    }
    let mut text = format!(
        "The newest {} practice sessions, newest first:",
        sessions.len()
    );
    for summary in sessions {
        text.push_str("\n\n");
        text.push_str(&session_head(summary, time));
    }
    text
}

/// The fenced tool result of one session's page, cut to the tool bound with the tail kept.
fn session_result(
    tag: &str,
    summary: &SessionSummary,
    attempts: &[AttemptRow],
    offset: u32,
    time: &dyn Fn(i64) -> String,
) -> String {
    let max_bytes = MAX_TOOL_RESULT_BYTES - PAGE_RESERVE_BYTES;
    let (text, tail) = format_session(summary, attempts, offset, time, max_bytes);
    bound_tool_result_with_tail(tag, &text, tail.as_deref())
}

/// Why a feedback turn's session could not be read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum PacketFailure {
    Cancelled,
    Unreadable,
}

/// The fenced part a feedback turn carries: session `id`'s first page as the tool reads it. A
/// session that is not stored, has no attempts or cannot be read is [`PacketFailure::Unreadable`].
pub(crate) async fn feedback_packet(
    store: Option<&PracticeSessionStore>,
    id: &str,
    turn_id: &str,
    cancellation: &CancellationToken,
) -> Result<String, PacketFailure> {
    let Some(store) = store else {
        return Err(PacketFailure::Unreadable);
    };
    match store
        .read(id.to_owned(), 0, ATTEMPTS_PER_READ, cancellation)
        .await
    {
        Ok(Some((summary, attempts))) if !attempts.is_empty() => Ok(format!(
            "The practice session to give feedback on:\n{}",
            session_result("practice_session", &summary, &attempts, 0, &local_time)
        )),
        Ok(_) => {
            log::warn!(
                "personal_coach: turn {turn_id}: the practice session {id} for feedback is not stored \
                 or has no attempts"
            );
            Err(PacketFailure::Unreadable)
        }
        Err(PracticeStoreError::Cancelled) => Err(PacketFailure::Cancelled),
        Err(error) => {
            log::warn!(
                "personal_coach: turn {turn_id}: the practice session {id} for feedback could not \
                 be read: {}",
                error.category()
            );
            Err(PacketFailure::Unreadable)
        }
    }
}

// ---------------------------------------------------------------------------------------------
// The tool
// ---------------------------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SessionsArgs {
    #[serde(default)]
    session: Option<String>,
    #[serde(default)]
    offset: Option<u32>,
}

/// `practice_sessions`, in every personal turn.
pub(crate) fn tool_specs() -> Vec<ToolSpec> {
    vec![ToolSpec {
        name: PRACTICE_SESSIONS,
        description: "The player's practice sessions in Studio, from repertoire Practice and \
                      ChessRiddle Training. Without arguments: the newest sessions with their \
                      counts. With session: that session in full, attempt by attempt — the \
                      position, the expected answer, the moves played, retries, hint and \
                      solution used, the response time and, for a ChessRiddle puzzle, the \
                      verdict.",
        parameters: json!({
            "type": "object",
            "properties": {
                "session": { "type": "string", "description": "A session id from the list." },
                "offset": { "type": "integer", "description": "The first attempt to read, from 0, when a read said that more follow." }
            },
            "additionalProperties": false
        }),
    }]
}

/// The executor of `practice_sessions` for one personal turn.
pub(crate) struct PracticeSessionTools {
    store: Option<Arc<PracticeSessionStore>>,
    turn_id: String,
    cancellation: CancellationToken,
    time: fn(i64) -> String,
}

impl PracticeSessionTools {
    pub(crate) fn new(
        store: Option<Arc<PracticeSessionStore>>,
        turn_id: String,
        cancellation: CancellationToken,
    ) -> Self {
        Self {
            store,
            turn_id,
            cancellation,
            time: local_time,
        }
    }

    #[cfg(test)]
    pub(crate) fn with_time(mut self, time: fn(i64) -> String) -> Self {
        self.time = time;
        self
    }

    /// Runs `call` when it is `practice_sessions`; `None` for any other tool.
    pub(crate) async fn execute(
        &self,
        call: &ToolCall,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Option<Result<String, CoachError>> {
        (call.name == PRACTICE_SESSIONS).then_some(())?;
        on_activity(PersonalActivity::reading_practice());
        Some(self.run(&call.arguments).await)
    }

    async fn run(&self, arguments: &str) -> Result<String, CoachError> {
        let invalid = || {
            coded_error_result(
                "invalidArguments",
                "Invalid arguments: expected { session?: a session id from the list, offset?: \
                 integer from 0 }.",
            )
        };
        let Ok(args) = serde_json::from_str::<SessionsArgs>(arguments) else {
            return Ok(invalid());
        };
        let Some(store) = self.store.as_ref() else {
            return Ok(unavailable());
        };
        let time = self.time;
        let Some(id) = args.session.map(|id| id.trim().to_owned()) else {
            if args.offset.is_some() {
                return Ok(invalid());
            }
            return match store.list(LISTED_SESSIONS, &self.cancellation).await {
                Ok(sessions) => Ok(bound_tool_result_with_tail(
                    "practice_sessions_result",
                    &format_list(&sessions, &time),
                    None,
                )),
                Err(error) => self.failure(error, None),
            };
        };
        if !is_valid_session_id(&id) {
            return Ok(invalid());
        }
        let offset = args.offset.unwrap_or(0);
        let session = id.clone();
        match store
            .read(id, offset, ATTEMPTS_PER_READ, &self.cancellation)
            .await
        {
            Ok(Some((summary, _))) if offset > 0 && offset >= summary.attempts => {
                Ok(coded_error_result(
                    "invalidArguments",
                    &format!(
                        "Invalid arguments: offset must be below {} for this session.",
                        summary.attempts
                    ),
                ))
            }
            Ok(Some((summary, attempts))) => Ok(session_result(
                "practice_sessions_result",
                &summary,
                &attempts,
                offset,
                &time,
            )),
            Ok(None) => Ok(coded_error_result(
                "notFound",
                "No practice session has this id. List the sessions first.",
            )),
            Err(error) => self.failure(error, Some(&session)),
        }
    }

    fn failure(
        &self,
        error: PracticeStoreError,
        session: Option<&str>,
    ) -> Result<String, CoachError> {
        if error == PracticeStoreError::Cancelled {
            return Err(CoachError::Cancelled);
        }
        log::warn!(
            "personal_coach: practice sessions read failed (turn_id={}, session={}): {}",
            self.turn_id,
            session.unwrap_or("-"),
            error.category()
        );
        Ok(unavailable())
    }
}

fn unavailable() -> String {
    coded_error_result(
        "unavailable",
        "Studio could not read the practice sessions on this computer.",
    )
}

#[cfg(test)]
mod tests;
