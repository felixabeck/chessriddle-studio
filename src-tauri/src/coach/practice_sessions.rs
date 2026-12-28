//! Practice session records (Coach full access, package C, f-20261212-03).
//!
//! Repertoire Practice, ChessRiddle Training, the offline puzzles, the endgame trainer and the
//! coordinates trainer write one record per session into a store of its
//! own, `coach/practice-sessions.db3`, never into the notebook's file, so the notebook's daily and
//! migration backups stay small (the precedent of `material-files.db3`). A session holds its
//! surface, what was practised, its start, its last attempt and its end; an attempt holds the
//! exercise's identity on its surface, the position, the expected answer, the moves played,
//! retries, hint and solution use, the response time and, for a ChessRiddle puzzle, the verdict with
//! the whole record of what was submitted ([`PracticePuzzle`]). The player's notes about puzzles are
//! in the notebook, which keeps them when their session is gone (`puzzle_notes.rs`).
//!
//! The renderer is the only writer, through [`coach_practice_session_append`],
//! [`coach_practice_session_run`] and [`coach_practice_session_end`], and opens a recorded puzzle
//! with `coach_practice_puzzle` (`puzzle_notes.rs`); the personal Coach reads the records with the
//! `practice_sessions` and `training_overview` tools ([`PracticeSessionTools`]; the second one's
//! text is made in `training_overview.rs`, with the account's puzzles from `account_training.rs`)
//! and a feedback turn carries one session
//! ([`feedback_packet`]).
//!
//! Bounds: the newest [`MAX_SESSIONS`] sessions are kept (older ones are deleted when a new one is
//! created), at most [`MAX_ATTEMPTS_PER_SESSION`] attempts per session (later ones are not stored
//! and the session is marked cut), and every field is bounded; an oversized field is refused,
//! never cut.
//!
//! An attempt of the coordinates trainer is one round played to its end
//! ([`PracticeCoordinatesRound`]), with the result `finished`.
//!
//! A ChessRiddle training session is one session under an id that names it (`run_records.rs`): its
//! puzzles and its coordinates rounds in their order, with its plan and results in `Run` once it is
//! over. Only such a session goes on after its end, because a paused training session can be resumed.
//!
//! `Note` holds the notes from before the notebook had them; it is only read to copy them
//! ([`PracticeSessionStore::old_notes`]).
//!
//! `Puzzle`, `Note`, `Round`, `Line` and the sessions' `Run` are nullable columns added when the store opens, without a schema version:
//! another version would recreate the file and lose every recorded session.
//!
//! Open policy, as the material files' store: a file of a newer schema or one that cannot be read
//! is left untouched and answered unavailable; a damaged file or one of an older version is
//! removed with its side files and created again empty. When the store opens, every session
//! without an end is closed at its last attempt: no session of an earlier run of Studio can still
//! be going on.

use std::sync::{Arc, LazyLock, OnceLock};

use chrono::{Local, TimeZone};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::json;
use specta::Type;
use tokio_util::sync::CancellationToken;

use super::{
    account_training::{self, AccountTraining, ACCOUNT_PUZZLE},
    backend::{ToolCall, ToolSpec},
    coordinates_rounds::{round_text, rounds_text, valid_round, PracticeCoordinatesRound},
    error::CoachError,
    notebook::{NotebookEntryWriter, NotebookStore, OldPuzzleNote, MAX_CATEGORY_NAME_CHARS},
    personal::PersonalActivity,
    played_line::{cut_text, mistakes_text, valid_line, PracticePlayedLine},
    puzzle_notes::{with_period_notes, with_session_notes, NotesCancelled},
    puzzle_records::{
        evaluation_text, facts_text, puzzle_id, puzzle_totals, reason_text, tree_text,
        valid_puzzle, PersonalPuzzleLink, PracticePuzzle, PuzzleRow, PuzzleTotals,
    },
    run_records::{is_run_session, plan_text, run_text, valid_run, PracticeRun},
    sqlite_store::{
        add_missing_column, map_store_run, open_or_recreate_store, valid_renderer_time,
        CoachSqliteStore, OpenOutcome, StoreDomainError, StoreFileSpec, StoreOpError,
    },
    tool_result::{
        bound_tool_result_with_tail, coded_error_result, coded_invalid_arguments,
        coded_tool_arguments, MAX_TOOL_RESULT_BYTES,
    },
    training_overview::{self, TRAINING_OVERVIEW},
};
use crate::{
    chessriddle::AccountOwner, chessriddle_training::TrainingPuzzleType,
    db::bound_sqlite::BoundConnection, error::Error, infra::path_authority::AppDataDir,
};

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
pub(crate) const MAX_FEN_BYTES: usize = 100;
const MAX_SAN_BYTES: usize = 10;
/// The most moves played that one attempt keeps, first one first.
pub(crate) const MAX_MOVES_PLAYED: usize = 10;
/// The most plies of a ChessRiddle verdict's shown line.
pub(crate) const MAX_SHOWN_PLIES: usize = 40;
/// The most characters of a note about a puzzle.
pub(crate) const MAX_NOTE_CHARS: usize = 500;
/// The most of the time between two answers that counts as spent on the session; more is a break.
pub(crate) const MAX_ACTIVE_GAP_MS: i64 = 10 * MS_PER_MINUTE;
/// A session's first response longer than this is an exercise left open, for example over night:
/// its time says nothing about the training, so it counts none and the session starts at the answer.
pub(crate) const LEFT_OPEN_RESPONSE_MS: i64 = 60 * MS_PER_MINUTE;
const MS_PER_MINUTE: i64 = 60_000;
/// Sessions the tool lists at once without a session id.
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
    /// The coordinates trainer.
    Coordinates,
    /// The offline puzzle databases of the Puzzles tab (d-20261220-20).
    OfflinePuzzles,
    /// The endgame trainer (d-20261220-20).
    Endgames,
}

impl PracticeSurface {
    /// The surface's value in SQLite (this store and the notebook's automatic log entries).
    pub(crate) fn key(self) -> &'static str {
        match self {
            Self::Practice => "practice",
            Self::Chessriddle => "chessriddle",
            Self::Coordinates => "coordinates",
            Self::OfflinePuzzles => "offline_puzzles",
            Self::Endgames => "endgames",
        }
    }

    /// The surface a stored value names; `None` for a value this version does not know.
    pub(crate) fn from_key(key: &str) -> Option<Self> {
        match key {
            "practice" => Some(Self::Practice),
            "chessriddle" => Some(Self::Chessriddle),
            "coordinates" => Some(Self::Coordinates),
            "offline_puzzles" => Some(Self::OfflinePuzzles),
            "endgames" => Some(Self::Endgames),
            _ => None,
        }
    }

    /// The surface's English name, as the Coach and the notebook's export read it.
    pub(crate) fn label(self) -> &'static str {
        match self {
            Self::Practice => "repertoire practice",
            Self::Chessriddle => "ChessRiddle Training",
            Self::Coordinates => "coordinates trainer",
            Self::OfflinePuzzles => "offline puzzles",
            Self::Endgames => "endgame trainer",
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
    /// A ChessRiddle submission that was correct but too short: the puzzle stayed open.
    TooShort,
    /// A coordinates round played to its end; only its record says how it went.
    Finished,
}

impl PracticeAttemptResult {
    pub(crate) fn key(self) -> &'static str {
        match self {
            Self::Right => "right",
            Self::Wrong => "wrong",
            Self::Introduced => "introduced",
            Self::TooShort => "tooShort",
            Self::Finished => "finished",
        }
    }

    pub(crate) fn from_key(key: &str) -> Option<Self> {
        match key {
            "right" => Some(Self::Right),
            "wrong" => Some(Self::Wrong),
            "introduced" => Some(Self::Introduced),
            "tooShort" => Some(Self::TooShort),
            "finished" => Some(Self::Finished),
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
    /// Wrong moves after the first one; in the endgame trainer every wrong move.
    pub retries: u32,
    pub hint: bool,
    pub solution_shown: bool,
    /// From the exercise being shown to the first move, in milliseconds.
    pub response_ms: u32,
    /// When the attempt ended, in milliseconds since the epoch.
    pub at: f64,
    #[serde(default)]
    pub verdict: Option<PracticeVerdict>,
    /// Everything a ChessRiddle attempt submitted and got back; only on that surface.
    #[serde(default)]
    pub puzzle: Option<PracticePuzzle>,
    /// The round of the coordinates trainer: always there on that surface, and on no other one but
    /// in a training session.
    #[serde(default)]
    pub round: Option<PracticeCoordinatesRound>,
    /// What `moves` leaves out, from the endgame trainer and the offline puzzles.
    #[serde(default)]
    pub line: Option<PracticePlayedLine>,
}

/// What the player says about a puzzle they were judged on.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PracticeAttemptNote {
    /// The kind of mistake by the name it had in the notebook when the note was written.
    pub category: Option<String>,
    pub text: String,
}

/// A stored note about a puzzle, with who wrote it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct AttemptNote {
    pub category: Option<String>,
    pub text: String,
    pub writer: NotebookEntryWriter,
}

/// A recorded puzzle, as the board opens it.
#[derive(Clone, Debug, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PracticePuzzleRecord {
    pub puzzle_id: i32,
    /// The position the puzzle asked from.
    pub fen: String,
    pub puzzle: PracticePuzzle,
}

/// What an append stored.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PracticeAppendResult {
    /// Attempts of this append that were stored.
    pub stored: u32,
    /// The session reached its attempt bound; attempts past it were not stored.
    pub cut: bool,
    /// The number of the last attempt this append stored; null when it stored none.
    pub last_number: Option<u32>,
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
    /// No such attempt, or not one the operation is about.
    NotFound,
}

impl PracticeStoreError {
    fn category(self) -> &'static str {
        match self {
            Self::Unavailable => "unavailable",
            Self::Storage => "storage",
            Self::Cancelled => "cancelled",
            Self::Refused => "refused",
            Self::NotFound => "notFound",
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
            PracticeStoreError::NotFound => CoachError::NotFound,
        }
    }
}

/// One session as the store keeps it, with its counts.
#[derive(Clone, Debug, PartialEq)]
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
    /// Correct but too short submissions, counted in `attempts` too.
    pub too_short: u32,
    pub hints: u32,
    pub solutions: u32,
    /// The average response time of the asked attempts whose time was measured, in milliseconds.
    pub average_ms: Option<u32>,
    /// The time spent on the session: the first response (none when its exercise was left open,
    /// `LEFT_OPEN_RESPONSE_MS`) and the time from answer to answer, each counted up to
    /// `MAX_ACTIVE_GAP_MS`.
    pub active_ms: i64,
    /// The totals of the session's recorded puzzles.
    pub puzzles: Option<PuzzleTotals>,
    /// The totals of the session's coordinates rounds, as the Coach reads them.
    pub rounds: Option<String>,
    /// Coordinates rounds played to the end, counted in `attempts` too.
    pub finished: u32,
    /// The plan and the results of a training session that is over.
    pub run: Option<PracticeRun>,
}

/// A session as the notebook's automatic log reads it (GitHub #21): one that ended, or one still
/// open, whose end so far is its last answer.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct LoggableSession {
    pub id: String,
    pub surface: PracticeSurface,
    pub started_at: i64,
    pub ended_at: i64,
    /// Still open: `ended_at` is its last answer so far.
    pub open: bool,
    /// The time spent, as [`SessionSummary::active_ms`] counts it.
    pub active_ms: i64,
    /// The exercises asked: attempts without introduced cards and too-short submissions, which
    /// repeat a puzzle already counted.
    pub exercises: u32,
}

/// One stored attempt.
#[derive(Clone, Debug, PartialEq)]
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
    pub puzzle: Option<PracticePuzzle>,
    /// From the notebook; the store itself reads none (`puzzle_notes.rs`).
    pub note: Option<AttemptNote>,
    pub round: Option<PracticeCoordinatesRound>,
    pub line: Option<PracticePlayedLine>,
}

impl AttemptRow {
    /// Whether the player may write a note about it: a recorded puzzle that was judged, so not a
    /// submission that was too short.
    pub(crate) fn takes_note(&self) -> bool {
        self.puzzle.is_some()
            && matches!(
                self.result,
                PracticeAttemptResult::Right | PracticeAttemptResult::Wrong
            )
    }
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

pub(crate) fn valid_san(san: &str) -> bool {
    !san.is_empty() && san.len() <= MAX_SAN_BYTES && san.bytes().all(|byte| byte.is_ascii_graphic())
}

pub(crate) fn valid_fen(fen: &str) -> bool {
    fen.len() <= MAX_FEN_BYTES && shakmaty::fen::Fen::from_ascii(fen.as_bytes()).is_ok()
}

fn validate_start(start: &PracticeSessionStart) -> Result<(), CoachError> {
    if !is_valid_session_id(&start.id)
        || !plain_text(&start.subject, MAX_SUBJECT_BYTES)
        || (is_run_session(&start.id) && start.surface != PracticeSurface::Chessriddle)
    {
        return Err(CoachError::InvalidInput);
    }
    Ok(())
}

/// Whether `note` says something within its bounds. Line breaks are the player's own.
pub(crate) fn valid_note(note: &PracticeAttemptNote) -> bool {
    let words = |text: &str| !text.chars().any(|c| c.is_control() && c != '\n');
    note.category.as_ref().is_none_or(|category| {
        !category.trim().is_empty()
            && category.chars().count() <= MAX_CATEGORY_NAME_CHARS
            && !category.chars().any(char::is_control)
    }) && note.text.chars().count() <= MAX_NOTE_CHARS
        && words(&note.text)
        && (note.category.is_some() || !note.text.trim().is_empty())
}

fn validate_attempt(
    start: &PracticeSessionStart,
    attempt: &PracticeAttemptInput,
) -> Result<i64, CoachError> {
    let surface = start.surface;
    let in_run = is_run_session(&start.id);
    let puzzle_ok = match &attempt.puzzle {
        Some(puzzle) => {
            surface == PracticeSurface::Chessriddle
                && puzzle_id(&attempt.exercise).is_some()
                && valid_puzzle(puzzle, &attempt.fen, attempt.solution_shown)
        }
        // A submission that was too short is only its record.
        None => attempt.result != PracticeAttemptResult::TooShort,
    };
    let round_ok = match &attempt.round {
        Some(round) => {
            (surface == PracticeSurface::Coordinates || in_run)
                && attempt.result == PracticeAttemptResult::Finished
                && valid_round(round)
        }
        None => {
            surface != PracticeSurface::Coordinates
                && attempt.result != PracticeAttemptResult::Finished
        }
    };
    let verdict_ok = attempt.verdict.as_ref().is_none_or(|verdict| {
        verdict.shown_line.len() <= MAX_SHOWN_PLIES
            && verdict.shown_line.iter().all(|san| valid_san(san))
            && verdict.incorrect_move.as_deref().is_none_or(valid_san)
            && verdict.correct_move.as_deref().is_none_or(valid_san)
    });
    let line_ok = attempt
        .line
        .as_ref()
        .is_none_or(|line| valid_line(line, surface, attempt.moves.len(), attempt.retries));
    let at = valid_renderer_time(attempt.at);
    if !plain_text(&attempt.exercise, MAX_EXERCISE_BYTES)
        || !valid_fen(&attempt.fen)
        || !attempt.expected.as_deref().is_none_or(valid_san)
        || attempt.moves.len() > MAX_MOVES_PLAYED
        || !attempt.moves.iter().all(|san| valid_san(san))
        || !verdict_ok
        || !puzzle_ok
        || !round_ok
        || !line_ok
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
        map_store_run(self.store.run(operation, open_or_recreate, work).await)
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
        map_store_run(
            self.store
                .run_with_caller(operation, turn, open_or_recreate, work)
                .await,
        )
    }

    /// Stores `attempts` in session `start.id`, creating the session on its first append and
    /// deleting the oldest sessions beyond [`MAX_SESSIONS`]. A session of another surface is
    /// refused, and so is an ended one, unless it is a training session: that one goes on and is
    /// the newest again. Attempts past [`MAX_ATTEMPTS_PER_SESSION`] are not stored and the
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

    /// Every session of a known surface that ended, or is open and got its last answer, at or after
    /// `since` (ms), oldest first. A trainer's tab keeps its session open while the player is
    /// elsewhere, so an open session is training done too. Bounded by the store's
    /// [`MAX_SESSIONS`].
    pub(crate) async fn loggable_since(
        &self,
        since: i64,
    ) -> Result<Vec<LoggableSession>, PracticeStoreError> {
        self.run("loggable", move |open, cancel| {
            let mut select = open.prepare(&format!(
                "{} WHERE {KNOWN_SURFACE} AND COALESCE(s.EndedAt, s.LastAt) >= ?1 \
                 ORDER BY COALESCE(s.EndedAt, s.LastAt) ASC, s.Seq ASC",
                *SUMMARY_SELECT
            ))?;
            let rows = select.query_map([since], row_to_summary)?;
            let mut sessions = Vec::new();
            for row in rows {
                if cancel.is_cancelled() {
                    return Err(StoreOpError::Cancelled);
                }
                let Some(summary) = row? else { continue };
                sessions.push(LoggableSession {
                    exercises: summary
                        .attempts
                        .saturating_sub(summary.introduced)
                        .saturating_sub(summary.too_short),
                    id: summary.id,
                    surface: summary.surface,
                    started_at: summary.started_at,
                    ended_at: summary.ended_at.unwrap_or(summary.last_at),
                    open: summary.ended_at.is_none(),
                    active_ms: summary.active_ms,
                });
            }
            Ok(sessions)
        })
        .await
    }

    /// Keeps the plan and the results of training session `id`; `false` when none is stored.
    pub(crate) async fn set_run(
        &self,
        id: String,
        run: PracticeRun,
    ) -> Result<bool, PracticeStoreError> {
        self.run("run", move |open, _cancel| {
            let changed = open.execute(
                "UPDATE PracticeSessions SET Run = ?2 WHERE Id = ?1",
                params![id, json!(run).to_string()],
            )?;
            Ok(changed > 0)
        })
        .await
    }

    /// At most `limit` sessions with their counts, newest first, after the `offset` newest, and how
    /// many are stored.
    pub(crate) async fn list(
        &self,
        offset: u32,
        limit: u32,
        turn: &CancellationToken,
    ) -> Result<(Vec<SessionSummary>, u32), PracticeStoreError> {
        self.run_for_turn("list", turn, move |open, cancel| {
            let total = open.query_row(
                &format!("SELECT COUNT(*) FROM PracticeSessions s WHERE {KNOWN_SURFACE}"),
                [],
                |row| row.get(0),
            )?;
            let mut select = open.prepare(&format!(
                "{} WHERE {KNOWN_SURFACE} ORDER BY s.Seq DESC LIMIT ?1 OFFSET ?2",
                *SUMMARY_SELECT
            ))?;
            let rows = select.query_map([limit, offset], row_to_summary)?;
            let mut sessions = Vec::new();
            for row in rows {
                if cancel.is_cancelled() {
                    return Err(StoreOpError::Cancelled);
                }
                if let Some(mut summary) = row? {
                    summary.puzzles = totals_in(open, &summary, cancel)?;
                    summary.rounds = rounds_in(open, &summary, cancel)?;
                    sessions.push(summary);
                }
            }
            Ok((sessions, total))
        })
        .await
    }

    /// Attempt `number` of session `id`, `None` when it is not stored.
    pub(crate) async fn attempt(
        &self,
        id: String,
        number: u32,
    ) -> Result<Option<AttemptRow>, PracticeStoreError> {
        self.run("attempt", move |open, _cancel| {
            Ok(open
                .query_row(
                    &format!(
                        "SELECT {ATTEMPT_COLUMNS} FROM PracticeAttempts \
                         WHERE SessionId = ?1 AND Ord = ?2"
                    ),
                    params![id, number],
                    |row| attempt_row(row, &id),
                )
                .optional()?
                .flatten())
        })
        .await
    }

    /// The notes written before the notebook held them, with their attempts. One that cannot be
    /// read, or whose puzzle cannot, is logged and left out: it was not shown before either.
    pub(crate) async fn old_notes(&self) -> Result<Vec<OldPuzzleNote>, PracticeStoreError> {
        self.run("old notes", move |open, cancel| {
            let mut select = open.prepare(&format!(
                "SELECT {ATTEMPT_COLUMNS}, SessionId, Note FROM PracticeAttempts \
                 WHERE Note IS NOT NULL ORDER BY At"
            ))?;
            let mut rows = select.query([])?;
            let mut notes = Vec::new();
            while let Some(row) = rows.next()? {
                if cancel.is_cancelled() {
                    return Err(StoreOpError::Cancelled);
                }
                let session: String = row.get(15)?;
                let number: u32 = row.get(0)?;
                let note = stored_json(
                    format_args!("note of attempt {number} of session {session}"),
                    row.get(16)?,
                );
                match (attempt_row(row, &session)?, note) {
                    (Some(attempt), Some(note)) if attempt.takes_note() => {
                        notes.push(OldPuzzleNote {
                            session,
                            attempt,
                            note,
                        });
                    }
                    _ => log::warn!(
                        "practice sessions: the note on attempt {number} of session {session} is \
                         not copied, it has no readable puzzle or text"
                    ),
                }
            }
            Ok(notes)
        })
        .await
    }

    /// The recorded puzzle of attempt `number` of session `id`.
    pub(crate) async fn puzzle(
        &self,
        id: String,
        number: u32,
    ) -> Result<PracticePuzzleRecord, PracticeStoreError> {
        self.run("puzzle", move |open, _cancel| {
            let row = open
                .query_row(
                    "SELECT Exercise, Fen, Puzzle FROM PracticeAttempts \
                     WHERE SessionId = ?1 AND Ord = ?2 AND Puzzle IS NOT NULL",
                    params![id, number],
                    |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, String>(1)?,
                            row.get::<_, String>(2)?,
                        ))
                    },
                )
                .optional()?;
            let Some((exercise, fen, puzzle)) = row else {
                return Err(StoreOpError::Domain(PracticeStoreError::NotFound));
            };
            let Some(puzzle) = stored_json(
                format_args!("puzzle of attempt {number} of session {id}"),
                Some(puzzle),
            ) else {
                return Err(StoreOpError::Domain(PracticeStoreError::Storage));
            };
            let Some(puzzle_id) = puzzle_id(&exercise) else {
                log::warn!(
                    "practice sessions: attempt {number} of session {id} names no puzzle number"
                );
                return Err(StoreOpError::Domain(PracticeStoreError::Storage));
            };
            Ok(PracticePuzzleRecord {
                puzzle_id,
                fen,
                puzzle,
            })
        })
        .await
    }

    /// The links of those `wanted` attempts (session, number) that hold a recorded puzzle.
    pub(crate) async fn puzzle_links(
        &self,
        wanted: Vec<(String, u32)>,
        turn: &CancellationToken,
    ) -> Result<Vec<PersonalPuzzleLink>, PracticeStoreError> {
        self.run_for_turn("links", turn, move |open, cancel| {
            let mut select = open.prepare(
                "SELECT Exercise FROM PracticeAttempts \
                 WHERE SessionId = ?1 AND Ord = ?2 AND Puzzle IS NOT NULL",
            )?;
            let mut links = Vec::new();
            for (session, attempt) in wanted {
                if cancel.is_cancelled() {
                    return Err(StoreOpError::Cancelled);
                }
                let exercise: Option<String> = select
                    .query_row(params![session, attempt], |row| row.get(0))
                    .optional()?;
                if let Some(puzzle_id) = exercise.as_deref().and_then(puzzle_id) {
                    links.push(PersonalPuzzleLink {
                        session,
                        attempt,
                        puzzle_id,
                    });
                }
            }
            Ok(links)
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

    /// Every attempt that ended from `from` up to, but not at, `to`, oldest first, with what is
    /// known about the records around them.
    pub(crate) async fn period(
        &self,
        from: i64,
        to: i64,
        turn: &CancellationToken,
    ) -> Result<PeriodRecords, PracticeStoreError> {
        self.run_for_turn("period", turn, move |open, cancel| {
            period_in(open, from, to, cancel)
        })
        .await
    }
}

impl StoreDomainError for PracticeStoreError {
    fn unavailable() -> Self {
        Self::Unavailable
    }
    fn storage() -> Self {
        Self::Storage
    }
    fn cancelled() -> Self {
        Self::Cancelled
    }
}

/// The surfaces this version knows, for the rows of `PracticeSessions s` it lists and counts.
const KNOWN_SURFACE: &str =
    "s.Surface IN ('practice', 'chessriddle', 'coordinates', 'offline_puzzles', 'endgames')";

/// The time from the answer before to the answer of `PracticeAttempts a`, or the response time of a
/// session's first one, as far as it counts as spent on the session ([`LEFT_OPEN_RESPONSE_MS`]).
static ACTIVE_GAP: LazyLock<String> = LazyLock::new(|| {
    format!(
        "MAX(0, MIN(a.At - COALESCE(LAG(a.At) OVER (PARTITION BY a.SessionId ORDER BY a.Ord), \
         CASE WHEN a.ResponseMs > {LEFT_OPEN_RESPONSE_MS} THEN a.At ELSE a.At - a.ResponseMs END), \
         {MAX_ACTIVE_GAP_MS}))"
    )
});

static SUMMARY_SELECT: LazyLock<String> = LazyLock::new(|| {
    format!(
        "SELECT s.Id, s.Surface, s.Subject, s.StartedAt, s.LastAt, s.EndedAt, \
     s.Attempts, s.Cut, \
     (SELECT COUNT(*) FROM PracticeAttempts a WHERE a.SessionId = s.Id AND a.Result = 'right'), \
     (SELECT COUNT(*) FROM PracticeAttempts a WHERE a.SessionId = s.Id AND a.Result = 'wrong'), \
     (SELECT COUNT(*) FROM PracticeAttempts a WHERE a.SessionId = s.Id \
         AND a.Result = 'introduced'), \
     (SELECT COUNT(*) FROM PracticeAttempts a WHERE a.SessionId = s.Id AND a.Hint = 1), \
     (SELECT COUNT(*) FROM PracticeAttempts a WHERE a.SessionId = s.Id AND a.SolutionShown = 1), \
     (SELECT AVG(NULLIF(a.ResponseMs, 0)) FROM PracticeAttempts a WHERE a.SessionId = s.Id \
         AND a.Result NOT IN ('introduced', 'tooShort', 'finished')), \
     (SELECT COUNT(*) FROM PracticeAttempts a WHERE a.SessionId = s.Id \
         AND a.Result = 'tooShort'), \
     (SELECT SUM(gap) FROM (SELECT {} AS gap \
         FROM PracticeAttempts a WHERE a.SessionId = s.Id)), \
     (SELECT COUNT(*) FROM PracticeAttempts a WHERE a.SessionId = s.Id \
         AND a.Result = 'finished'), \
     s.Run \
     FROM PracticeSessions s",
        *ACTIVE_GAP
    )
});

/// A summary row; `None` for a row whose surface this version does not know.
fn row_to_summary(row: &rusqlite::Row<'_>) -> rusqlite::Result<Option<SessionSummary>> {
    let surface: String = row.get(1)?;
    let Some(surface) = PracticeSurface::from_key(&surface) else {
        return Ok(None);
    };
    let average: Option<f64> = row.get(13)?;
    let id: String = row.get(0)?;
    Ok(Some(SessionSummary {
        run: stored_json(format_args!("run of session {id}"), row.get(17)?),
        finished: row.get(16)?,
        id,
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
        too_short: row.get(14)?,
        active_ms: row.get::<_, Option<i64>>(15)?.unwrap_or(0),
        puzzles: None,
        rounds: None,
    }))
}

/// A stored JSON column, named by `what` in the log; a text this version cannot read is logged and
/// reads as absent. The notebook's notes on puzzles are read with it too.
pub(crate) fn stored_json<T: serde::de::DeserializeOwned>(
    what: std::fmt::Arguments<'_>,
    text: Option<String>,
) -> Option<T> {
    serde_json::from_str(&text?)
        .map_err(|error| log::warn!("coach stores: the {what} cannot be read: {error}"))
        .ok()
}

/// The totals over every recorded puzzle of `summary`'s session, whichever page is read.
fn totals_in(
    connection: &Connection,
    summary: &SessionSummary,
    cancel: &CancellationToken,
) -> Result<Option<PuzzleTotals>, StoreOpError<PracticeStoreError>> {
    if summary.surface != PracticeSurface::Chessriddle {
        return Ok(None);
    }
    let mut select = connection.prepare(
        "SELECT Ord, Exercise, Result, SolutionShown, Puzzle FROM PracticeAttempts \
         WHERE SessionId = ?1 AND Puzzle IS NOT NULL ORDER BY Ord",
    )?;
    let mut rows = select.query([&summary.id])?;
    let mut puzzles = Vec::new();
    while let Some(row) = rows.next()? {
        if cancel.is_cancelled() {
            return Err(StoreOpError::Cancelled);
        }
        let result: String = row.get(2)?;
        if let (Some(result), Some(puzzle)) = (
            PracticeAttemptResult::from_key(&result),
            stored_json(
                format_args!(
                    "puzzle of attempt {} of session {}",
                    row.get::<_, u32>(0)?,
                    summary.id
                ),
                row.get(4)?,
            ),
        ) {
            puzzles.push(PuzzleRow {
                exercise: row.get(1)?,
                result,
                solution_shown: row.get(3)?,
                puzzle,
            });
        }
    }
    Ok(puzzle_totals(&puzzles))
}

/// The totals over every round of `summary`'s session, whichever page is read.
fn rounds_in(
    connection: &Connection,
    summary: &SessionSummary,
    cancel: &CancellationToken,
) -> Result<Option<String>, StoreOpError<PracticeStoreError>> {
    if summary.finished == 0 {
        return Ok(None);
    }
    let mut select = connection.prepare(
        "SELECT Ord, Round FROM PracticeAttempts WHERE SessionId = ?1 AND Round IS NOT NULL \
         ORDER BY Ord",
    )?;
    let mut rows = select.query([&summary.id])?;
    let mut rounds: Vec<PracticeCoordinatesRound> = Vec::new();
    while let Some(row) = rows.next()? {
        if cancel.is_cancelled() {
            return Err(StoreOpError::Cancelled);
        }
        rounds.extend(stored_json::<PracticeCoordinatesRound>(
            format_args!(
                "round of attempt {} of session {}",
                row.get::<_, u32>(0)?,
                summary.id
            ),
            row.get(1)?,
        ));
    }
    Ok(rounds_text(&rounds))
}

/// The place in the order of the sessions after every other one.
fn next_seq(connection: &Connection) -> rusqlite::Result<i64> {
    connection.query_row(
        "SELECT COALESCE(MAX(Seq), 0) + 1 FROM PracticeSessions",
        [],
        |row| row.get(0),
    )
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
            if surface != start.surface.key() || (ended.is_some() && !is_run_session(&start.id)) {
                return Err(StoreOpError::Domain(PracticeStoreError::Refused));
            }
            if ended.is_some() {
                let seq = next_seq(&tx)?;
                tx.execute(
                    "UPDATE PracticeSessions SET EndedAt = NULL, Seq = ?2 WHERE Id = ?1",
                    params![start.id, seq],
                )?;
            }
            count
        }
        None => {
            // The session began when its first exercise was shown, not when it was answered, unless
            // that exercise was left open.
            let first = attempts.first().map_or(0, |(at, attempt)| {
                let response = i64::from(attempt.response_ms);
                if response > LEFT_OPEN_RESPONSE_MS {
                    *at
                } else {
                    at.saturating_sub(response).max(0)
                }
            });
            let seq = next_seq(&tx)?;
            tx.execute(
                "INSERT INTO PracticeSessions (Id, Surface, Subject, StartedAt, LastAt, EndedAt, \
                 Attempts, Cut, Seq) VALUES (?1, ?2, ?3, ?4, ?4, NULL, 0, 0, ?5)",
                params![start.id, start.surface.key(), start.subject, first, seq],
            )?;
            // The newest sessions stay; the attempts of the others go with them.
            // Counted, not computed from `Seq`: a resumed training session leaves a gap there.
            tx.execute(
                "DELETE FROM PracticeSessions WHERE Id NOT IN (SELECT Id FROM PracticeSessions \
                 ORDER BY Seq DESC LIMIT ?1)",
                [MAX_SESSIONS],
            )?;
            tx.execute(
                "DELETE FROM PracticeAttempts WHERE SessionId NOT IN \
                 (SELECT Id FROM PracticeSessions)",
                [],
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
             Retries, Hint, SolutionShown, ResponseMs, At, Verdict, Puzzle, Round, Line) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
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
                attempt.puzzle.as_ref().map(|puzzle| json!(puzzle).to_string()),
                attempt.round.as_ref().map(|round| json!(round).to_string()),
                attempt.line.as_ref().map(|line| json!(line).to_string()),
            ],
        )?;
        stored += 1;
        last = Some(*at);
    }
    // The newest subject counts: the renderer may know a file's folder only after the first append.
    tx.execute(
        "UPDATE PracticeSessions SET Attempts = ?2, LastAt = MAX(LastAt, COALESCE(?3, LastAt)), \
         Cut = Cut OR ?4, Subject = ?5 WHERE Id = ?1",
        params![start.id, count, last, cut, start.subject],
    )?;
    tx.commit()?;
    Ok(PracticeAppendResult {
        stored,
        cut,
        last_number: (stored > 0).then_some(count),
    })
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
            &format!("{} WHERE s.Id = ?1", *SUMMARY_SELECT),
            [id],
            row_to_summary,
        )
        .optional()?
        .flatten();
    let Some(mut summary) = summary else {
        return Ok(None);
    };
    summary.puzzles = totals_in(connection, &summary, cancel)?;
    summary.rounds = rounds_in(connection, &summary, cancel)?;
    let mut select = connection.prepare(&format!(
        "SELECT {ATTEMPT_COLUMNS} FROM PracticeAttempts WHERE SessionId = ?1 \
         ORDER BY Ord LIMIT ?2 OFFSET ?3"
    ))?;
    let mut rows = select.query(params![id, limit, offset])?;
    let mut attempts = Vec::new();
    while let Some(row) = rows.next()? {
        if cancel.is_cancelled() {
            return Err(StoreOpError::Cancelled);
        }
        attempts.extend(attempt_row(row, id)?);
    }
    Ok(Some((summary, attempts)))
}

/// The columns [`attempt_row`] reads, in its order.
const ATTEMPT_COLUMNS: &str = "Ord, Exercise, Fen, Result, Expected, Moves, Retries, Hint, \
                               SolutionShown, ResponseMs, At, Verdict, Puzzle, Round, Line";

/// An attempt of session `id`; `None` for a row this version cannot read, which is left out rather
/// than shown wrong.
fn attempt_row(row: &rusqlite::Row<'_>, id: &str) -> rusqlite::Result<Option<AttemptRow>> {
    let result: String = row.get(3)?;
    let Some(result) = PracticeAttemptResult::from_key(&result) else {
        return Ok(None);
    };
    let moves: String = row.get(5)?;
    let verdict: Option<String> = row.get(11)?;
    let number: u32 = row.get(0)?;
    Ok(Some(AttemptRow {
        number,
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
        puzzle: stored_json(
            format_args!("puzzle of attempt {number} of session {id}"),
            row.get(12)?,
        ),
        note: None,
        round: stored_json(
            format_args!("round of attempt {number} of session {id}"),
            row.get(13)?,
        ),
        line: stored_json(
            format_args!("line of attempt {number} of session {id}"),
            row.get(14)?,
        ),
    }))
}

/// An attempt of a period with the session it belongs to.
pub(crate) struct PeriodAttempt {
    pub session: String,
    pub surface: PracticeSurface,
    /// The time spent up to this answer, as a session's active time counts it.
    pub active_ms: i64,
    pub row: AttemptRow,
    /// Its session and number open this attempt and no other one.
    pub linked: bool,
}

/// What the store holds of a period.
pub(crate) struct PeriodRecords {
    /// Oldest first.
    pub attempts: Vec<PeriodAttempt>,
    /// When the oldest stored session started; nothing is known about the time before it.
    pub first_record: Option<i64>,
    /// Sessions of the period that reached their attempt bound.
    pub cut_sessions: u32,
    /// The noted puzzles of the period whose attempt is no longer stored, oldest first.
    pub kept_notes: Vec<PeriodAttempt>,
    /// The notes could not be read.
    pub notes_missing: bool,
}

fn period_in(
    connection: &Connection,
    from: i64,
    to: i64,
    cancel: &CancellationToken,
) -> Result<PeriodRecords, StoreOpError<PracticeStoreError>> {
    let first_record = connection.query_row(
        &format!("SELECT MIN(s.StartedAt) FROM PracticeSessions s WHERE {KNOWN_SURFACE}"),
        [],
        |row| row.get(0),
    )?;
    // The sessions that reach into the period; the gaps need the answer before its first one.
    let overlapping = format!("{KNOWN_SURFACE} AND s.LastAt >= ?1 AND s.StartedAt < ?2");
    let cut_sessions = connection.query_row(
        &format!("SELECT COUNT(*) FROM PracticeSessions s WHERE {overlapping} AND s.Cut = 1"),
        [from, to],
        |row| row.get(0),
    )?;
    let mut select = connection.prepare(&format!(
        "SELECT {ATTEMPT_COLUMNS}, SessionId, Surface, Gap FROM (SELECT a.*, s.Surface, s.Seq, \
         {} AS Gap FROM PracticeAttempts a JOIN PracticeSessions s ON s.Id = a.SessionId \
         WHERE {overlapping}) WHERE At >= ?1 AND At < ?2 ORDER BY At, Seq, Ord",
        *ACTIVE_GAP
    ))?;
    let mut rows = select.query([from, to])?;
    let mut attempts = Vec::new();
    while let Some(row) = rows.next()? {
        if cancel.is_cancelled() {
            return Err(StoreOpError::Cancelled);
        }
        let session: String = row.get(15)?;
        let surface: String = row.get(16)?;
        if let (Some(surface), Some(attempt)) = (
            PracticeSurface::from_key(&surface),
            attempt_row(row, &session)?,
        ) {
            attempts.push(PeriodAttempt {
                session,
                surface,
                active_ms: row.get(17)?,
                row: attempt,
                linked: true,
            });
        }
    }
    Ok(PeriodRecords {
        attempts,
        first_record,
        cut_sessions,
        kept_notes: Vec::new(),
        notes_missing: false,
    })
}

fn open_or_recreate(
    app_data: &AppDataDir,
    _cancel: &CancellationToken,
) -> OpenOutcome<OpenSessions> {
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
             Seq INTEGER NOT NULL, \
             Run TEXT \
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
             Puzzle TEXT, \
             Note TEXT, \
             Round TEXT, \
             Line TEXT, \
             PRIMARY KEY (SessionId, Ord) \
         ); \
         PRAGMA user_version = {SCHEMA_VERSION}; \
         COMMIT;"
    );
    open_or_recreate_store(
        app_data,
        &StoreFileSpec {
            log_label: "practice sessions",
            file_name: STORE_FILE_NAME,
            side_files: STORE_SIDE_FILES,
            schema_version: SCHEMA_VERSION,
            required_tables: REQUIRED_TABLES,
            schema_sql: &schema,
        },
        |connection| {
            // Files written before the puzzle records, the coordinates rounds, the endgames'
            // wrong moves or the training sessions' results lack these columns.
            add_missing_column(connection, "PracticeAttempts", "Puzzle", "TEXT")?;
            add_missing_column(connection, "PracticeAttempts", "Note", "TEXT")?;
            add_missing_column(connection, "PracticeAttempts", "Round", "TEXT")?;
            add_missing_column(connection, "PracticeAttempts", "Line", "TEXT")?;
            add_missing_column(connection, "PracticeSessions", "Run", "TEXT")?;
            // No session of an earlier run can still be going on: each ends at its last attempt.
            connection
                .execute(
                    "UPDATE PracticeSessions SET EndedAt = LastAt WHERE EndedAt IS NULL",
                    [],
                )
                .map(drop)
                .map_err(|error| format!("closing open sessions failed: {error}"))
        },
    )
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
    state: tauri::State<'_, crate::StudioState>,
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
        .map(|attempt| Ok((validate_attempt(&session, &attempt)?, attempt)))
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
    state: tauri::State<'_, crate::StudioState>,
) -> Result<bool, CoachError> {
    end_and_log(&state.practice_sessions, &state.notebook, id, now_ms()).await
}

/// Ends session `id` and then writes the training log's automatic entries (#21), awaited, so the
/// page that re-reads after this answer finds the entry. The log never changes the answer: a
/// failure of it is logged by the pass and written by its next run.
pub(crate) async fn end_and_log(
    store: &PracticeSessionStore,
    notebook: &Arc<crate::coach::notebook::NotebookStore>,
    id: String,
    now: i64,
) -> Result<bool, CoachError> {
    let trigger = format!("the end of practice session {id}");
    let ended = end_session(store, id, now).await?;
    let _ = crate::coach::notebook::auto_log::log_pending_sessions(store, notebook, &trigger).await;
    Ok(ended)
}

/// Keeps the plan and the results of a training session that is over, for the Coach. `false` when
/// nothing of that session is stored, because none of its exercises was solved here.
#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_practice_session_run(
    id: String,
    run: PracticeRun,
    state: tauri::State<'_, crate::StudioState>,
) -> Result<bool, CoachError> {
    describe_run(&state.practice_sessions, id, run).await
}

/// See [`coach_practice_session_run`]: validation and the store.
pub(crate) async fn describe_run(
    store: &PracticeSessionStore,
    id: String,
    run: PracticeRun,
) -> Result<bool, CoachError> {
    if !is_valid_session_id(&id) || !is_run_session(&id) || !valid_run(&run) {
        return Err(CoachError::InvalidInput);
    }
    store
        .set_run(id.clone(), run)
        .await
        .map_err(|error| logged(error, "results of", &id))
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
pub(crate) fn logged(error: PracticeStoreError, operation: &str, id: &str) -> CoachError {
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

pub(crate) fn active_minutes(active_ms: i64) -> i64 {
    (active_ms + MS_PER_MINUTE / 2) / MS_PER_MINUTE
}

fn push_cut(head: &mut String, summary: &SessionSummary) {
    if summary.cut {
        head.push_str(&format!(
            "\nAttempts after {MAX_ATTEMPTS_PER_SESSION} were not stored."
        ));
    }
}

/// The head of a session of the coordinates trainer, whose attempts are rounds.
fn coordinates_head(summary: &SessionSummary, time: &dyn Fn(i64) -> String, end: &str) -> String {
    let mut head = format!(
        "Session {} ({}): {}\nStarted {}, {end}.\n{} rounds played to the end; about {} min spent.",
        summary.id,
        summary.surface.label(),
        summary.subject,
        time(summary.started_at),
        summary.attempts,
        active_minutes(summary.active_ms)
    );
    if let Some(totals) = &summary.rounds {
        head.push('\n');
        head.push_str(totals);
    }
    push_cut(&mut head, summary);
    head
}

fn session_head(summary: &SessionSummary, time: &dyn Fn(i64) -> String) -> String {
    let end = match summary.ended_at {
        Some(ended) => format!("ended {}", time(ended)),
        None => format!("no end recorded, last attempt at {}", time(summary.last_at)),
    };
    if summary.surface == PracticeSurface::Coordinates {
        return coordinates_head(summary, time, &end);
    }
    let mut counts = format!(
        "{} attempts: {} right, {} wrong, {} new shown first",
        summary.attempts - summary.too_short - summary.finished,
        summary.right,
        summary.wrong,
        summary.introduced
    );
    counts.push_str(&format!(
        "; {} with a hint, {} with the solution shown",
        summary.hints, summary.solutions
    ));
    counts.push_str(&format!(
        "; about {} min spent",
        active_minutes(summary.active_ms)
    ));
    if let Some(average) = summary.average_ms {
        counts.push_str(&format!("; average response {}", seconds(average)));
    }
    if summary.too_short > 0 {
        counts.push_str(&format!(
            "; {} more submissions were correct but too short",
            summary.too_short
        ));
    }
    if summary.finished > 0 {
        counts.push_str(&format!(
            "; {} coordinates rounds besides",
            summary.finished
        ));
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
    if let Some(totals) = &summary.puzzles {
        head.push('\n');
        head.push_str(&totals.text());
    }
    if let Some(rounds) = &summary.rounds {
        head.push('\n');
        head.push_str(rounds);
    }
    if let Some(run) = &summary.run {
        head.push('\n');
        head.push_str(&run_text(run));
    }
    push_cut(&mut head, summary);
    head
}

pub(crate) fn attempt_line(surface: PracticeSurface, attempt: &AttemptRow) -> String {
    if attempt.result == PracticeAttemptResult::Finished {
        return match &attempt.round {
            Some(round) => format!(
                "{}. {}",
                attempt.number,
                round_text(round, attempt.response_ms)
            ),
            None => format!("{}. a round that cannot be read", attempt.number),
        };
    }
    let mut line = format!("{}. [{}]", attempt.number, attempt.result.key());
    match surface {
        PracticeSurface::Chessriddle => line.push_str(&format!(" puzzle {},", attempt.exercise)),
        // The offline puzzle's number and rating; the endgame's kind, side, technique and level.
        PracticeSurface::OfflinePuzzles | PracticeSurface::Endgames => {
            line.push_str(&format!(" {};", attempt.exercise));
        }
        PracticeSurface::Practice | PracticeSurface::Coordinates => {}
    }
    if let Some(puzzle) = &attempt.puzzle {
        puzzle_line(&mut line, attempt, puzzle);
        return line;
    }
    line.push_str(&format!(" FEN {}", attempt.fen));
    if let Some(expected) = &attempt.expected {
        line.push_str(&format!("; expected {expected}"));
    }
    if attempt.moves.is_empty() {
        line.push_str("; no move played");
    } else {
        line.push_str(&format!("; played {}", attempt.moves.join(" ")));
        if let Some(played) = &attempt.line {
            line.push_str(&cut_text(played, attempt.moves.len()));
        }
    }
    let mistakes = attempt
        .line
        .as_ref()
        .and_then(|played| mistakes_text(played, attempt.retries));
    if let Some(mistakes) = mistakes {
        line.push_str(&format!("; {mistakes}"));
    } else if attempt.retries > 0 {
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
    // 0 is a time nobody measured: an offline puzzle with Track Time off.
    if attempt.result != PracticeAttemptResult::Introduced && attempt.response_ms > 0 {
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

/// The rest of the line of an attempt with a puzzle record: everything that was submitted, the
/// reason it failed for and what the player says about it.
pub(crate) fn puzzle_line(line: &mut String, attempt: &AttemptRow, puzzle: &PracticePuzzle) {
    line.push_str(&format!(
        " {}, FEN {}",
        facts_text(puzzle, &attempt.fen),
        attempt.fen
    ));
    if let Some(evaluation) = &puzzle.verdict.evaluation {
        line.push_str("; ");
        line.push_str(&evaluation_text(evaluation));
    } else if puzzle.kind != TrainingPuzzleType::Evaluation {
        let tree = tree_text(&attempt.fen, &puzzle.tree);
        if tree.is_empty() {
            // Studio records an empty answer only with the solution shown; an old attempt of the
            // account may have lost its moves.
            line.push_str(if attempt.solution_shown {
                "; nothing submitted"
            } else {
                "; the submitted moves are not stored"
            });
        } else {
            line.push_str(&format!("; submitted {tree}"));
        }
    }
    if attempt.hint {
        line.push_str("; hint used");
    }
    // Absent only in an attempt of the account that holds no time.
    if attempt.response_ms > 0 {
        line.push_str(&format!(
            "; submitted after {}",
            seconds(attempt.response_ms)
        ));
    }
    let verdict = attempt.verdict.as_ref();
    match attempt.result {
        PracticeAttemptResult::TooShort => {
            line.push_str("; correct but too short, the puzzle stayed open");
        }
        PracticeAttemptResult::Wrong => {
            line.push_str("; ");
            line.push_str(&reason_text(
                &attempt.fen,
                puzzle,
                attempt.solution_shown,
                verdict.and_then(|verdict| verdict.incorrect_move.as_deref()),
            ));
        }
        PracticeAttemptResult::Right
        | PracticeAttemptResult::Introduced
        | PracticeAttemptResult::Finished => {}
    }
    if let Some(verdict) = verdict {
        if let Some(correct) = &verdict.correct_move {
            line.push_str(&format!(", right move {correct}"));
        }
        if !verdict.shown_line.is_empty() {
            line.push_str(&format!("; solution {}", verdict.shown_line.join(" ")));
        }
        if let Some(change) = verdict.rating_change {
            line.push_str(&format!("; rating {change:+}"));
        }
    }
    if let Some(note) = &attempt.note {
        line.push_str(&format!("; {}", note_text(note)));
    }
}

/// A puzzle's note on one line, with the kind of mistake it names in front.
pub(crate) fn note_text(note: &AttemptNote) -> String {
    let whose = match note.writer {
        NotebookEntryWriter::User => "the player's own note",
        NotebookEntryWriter::Coach => "your note for the player",
    };
    let category = note
        .category
        .as_ref()
        .map_or_else(String::new, |category| format!("[{category}] "));
    format!("{whose}: {category}{}", note.text.replace('\n', " "))
}

/// Room a page of a session leaves for the fence and the tail inside the tool bound.
pub(crate) const PAGE_RESERVE_BYTES: usize = 1024;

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
    if let Some(run) = &summary.run {
        text.push('\n');
        text.push_str(&plan_text(run));
    }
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

/// One page of the list of sessions, newest first, after the `offset` newest of `total`: as many
/// heads as fit in `max_bytes`, with a tail naming the offset of the first one not shown.
pub(crate) fn format_list(
    sessions: &[SessionSummary],
    offset: u32,
    total: u32,
    time: &dyn Fn(i64) -> String,
    max_bytes: usize,
) -> (String, Option<String>) {
    if total == 0 {
        return ("No practice sessions are stored yet.".to_owned(), None);
    }
    let mut heads = String::new();
    let mut shown = 0;
    for summary in sessions {
        let head = session_head(summary, time);
        if shown > 0 && heads.len() + 2 + head.len() > max_bytes {
            break;
        }
        heads.push_str("\n\n");
        heads.push_str(&head);
        shown += 1;
    }
    let next = offset + shown;
    let title = if offset == 0 {
        format!("The newest {shown} practice sessions, newest first:")
    } else {
        format!(
            "Practice sessions {} to {next} of {total}, newest first:",
            offset + 1
        )
    };
    let tail = (next < total).then(|| {
        format!(
            "({} older sessions follow; list them with practice_sessions {{ offset: {next} }}.)",
            total - next
        )
    });
    (title + &heads, tail)
}

/// What a session or an overview says when the notes could not be read.
pub(crate) const NOTES_MISSING: &str =
    "The notes on the puzzles could not be read just now and are \
     missing here: say so when they matter for the answer.";

/// The fenced tool result of one session's page, cut to the tool bound with the tail kept.
/// `notes_read` is `false` when the notes on its puzzles could not be read.
fn session_result(
    tag: &str,
    summary: &SessionSummary,
    attempts: &[AttemptRow],
    notes_read: bool,
    offset: u32,
    time: &dyn Fn(i64) -> String,
) -> String {
    let max_bytes = MAX_TOOL_RESULT_BYTES - PAGE_RESERVE_BYTES;
    let (mut text, tail) = format_session(summary, attempts, offset, time, max_bytes);
    if !notes_read {
        text.insert_str(0, &format!("{NOTES_MISSING}\n"));
    }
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
    notebook: &Arc<NotebookStore>,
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
        Ok(Some((summary, mut attempts))) if !attempts.is_empty() => {
            let notes_read =
                with_session_notes(store, notebook, id, &mut attempts, turn_id, cancellation)
                    .await
                    .map_err(|NotesCancelled| PacketFailure::Cancelled)?;
            Ok(format!(
                "The practice session to give feedback on:\n{}",
                session_result(
                    "practice_session",
                    &summary,
                    &attempts,
                    notes_read,
                    0,
                    &local_time
                )
            ))
        }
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

/// `practice_sessions`, `training_overview` and `account_puzzle`, in every personal turn.
pub(crate) fn tool_specs() -> Vec<ToolSpec> {
    vec![training_overview::tool_spec(), account_training::tool_spec(), ToolSpec {
        name: PRACTICE_SESSIONS,
        description: "The player's practice sessions in Studio, from repertoire Practice, \
                      ChessRiddle Training, the offline puzzles, the endgame trainer and the \
                      coordinates trainer. Without session: the sessions with their counts and, \
                      for puzzles, their totals by the reason they failed for, newest first, 20 \
                      at a time. With session: that session in full, attempt by attempt — the \
                      position, the expected answer, the moves played, retries, hint and \
                      solution used and the response time; for an endgame the moves that threw \
                      the result away, each with its position and a correct move; for a ChessRiddle puzzle its type and \
                      rating, the player's rating, every submission with all its side lines, or for \
                      an evaluation puzzle the estimate beside the engine's value, the moves a \
                      pre-moves puzzle announced, why \
                      it failed and the player's own note; for the coordinates trainer each round's \
                      mode, score, mistakes and missed squares. A ChessRiddle training session \
                      (Quickstart or a saved plan) is one session with its puzzles and coordinates \
                      rounds in their order, and when it is over with its plan, its results by part \
                      and the rating changes.",
        parameters: json!({
            "type": "object",
            "properties": {
                "session": { "type": "string", "description": "A session id from the list." },
                "offset": { "type": "integer", "description": "The first attempt, or without session the first session, to read, from 0, when a read said that more follow." }
            },
            "additionalProperties": false
        }),
    }]
}

/// The executor of `practice_sessions`, `training_overview` and `account_puzzle` for one personal
/// turn.
pub(crate) struct PracticeSessionTools {
    store: Option<Arc<PracticeSessionStore>>,
    /// Holds the notes on the puzzles.
    notebook: Arc<NotebookStore>,
    account: AccountTraining,
    turn_id: String,
    cancellation: CancellationToken,
    time: fn(i64) -> String,
}

impl PracticeSessionTools {
    pub(crate) fn new(
        store: Option<Arc<PracticeSessionStore>>,
        notebook: Arc<NotebookStore>,
        account: Option<Arc<OnceLock<AccountOwner>>>,
        turn_id: String,
        cancellation: CancellationToken,
    ) -> Self {
        Self {
            store,
            notebook,
            account: AccountTraining::new(account, turn_id.clone(), cancellation.clone()),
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

    /// Runs `call` when it is one of this executor's tools; `None` for any other one.
    pub(crate) async fn execute(
        &self,
        call: &ToolCall,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Option<Result<String, CoachError>> {
        let name = call.name.as_str();
        if ![PRACTICE_SESSIONS, TRAINING_OVERVIEW, ACCOUNT_PUZZLE].contains(&name) {
            return None;
        }
        on_activity(PersonalActivity::reading_practice());
        Some(match name {
            TRAINING_OVERVIEW => self.run_overview(&call.arguments).await,
            ACCOUNT_PUZZLE => self.account.run_puzzle(&call.arguments, self.time).await,
            _ => self.run(&call.arguments).await,
        })
    }

    async fn run_overview(&self, arguments: &str) -> Result<String, CoachError> {
        let request = match training_overview::request(arguments, &Local) {
            Ok(request) => request,
            Err(refusal) => return Ok(refusal),
        };
        let Some(store) = self.store.as_ref() else {
            return Ok(unavailable());
        };
        let mut records = match store
            .period(request.before_from, request.to, &self.cancellation)
            .await
        {
            Ok(records) => records,
            Err(error) => return self.failure(error, None),
        };
        with_period_notes(
            store,
            &self.notebook,
            &mut records,
            (request.before_from, request.to),
            &self.turn_id,
            &self.cancellation,
        )
        .await
        .map_err(|NotesCancelled| CoachError::Cancelled)?;
        let history = self
            .account
            .history(request.before_from, request.to)
            .await?;
        Ok(
            match training_overview::overview(&request, &records, &history, &self.time) {
                Ok((text, tail)) => {
                    bound_tool_result_with_tail("training_overview_result", &text, tail.as_deref())
                }
                Err(total) => past_the_end(total, "this period's puzzles"),
            },
        )
    }

    async fn run(&self, arguments: &str) -> Result<String, CoachError> {
        const EXPECTED: &str =
            "expected { session?: a session id from the list, offset?: integer from 0 }.";
        let args: SessionsArgs = match coded_tool_arguments(arguments, EXPECTED) {
            Ok(args) => args,
            Err(refusal) => return Ok(refusal),
        };
        let Some(store) = self.store.as_ref() else {
            return Ok(unavailable());
        };
        let time = self.time;
        let Some(id) = args.session.map(|id| id.trim().to_owned()) else {
            let offset = args.offset.unwrap_or(0);
            return match store
                .list(offset, LISTED_SESSIONS, &self.cancellation)
                .await
            {
                Ok((_, total)) if offset > 0 && offset >= total => {
                    Ok(past_the_end(total, "the list of sessions"))
                }
                Ok((sessions, total)) => {
                    let (text, tail) = format_list(
                        &sessions,
                        offset,
                        total,
                        &time,
                        MAX_TOOL_RESULT_BYTES - PAGE_RESERVE_BYTES,
                    );
                    Ok(bound_tool_result_with_tail(
                        "practice_sessions_result",
                        &text,
                        tail.as_deref(),
                    ))
                }
                Err(error) => self.failure(error, None),
            };
        };
        if !is_valid_session_id(&id) {
            return Ok(coded_invalid_arguments(EXPECTED));
        }
        let offset = args.offset.unwrap_or(0);
        let session = id.clone();
        match store
            .read(id, offset, ATTEMPTS_PER_READ, &self.cancellation)
            .await
        {
            Ok(Some((summary, _))) if offset > 0 && offset >= summary.attempts => {
                Ok(past_the_end(summary.attempts, "this session"))
            }
            Ok(Some((summary, mut attempts))) => {
                let notes_read = with_session_notes(
                    store,
                    &self.notebook,
                    &summary.id,
                    &mut attempts,
                    &self.turn_id,
                    &self.cancellation,
                )
                .await
                .map_err(|NotesCancelled| CoachError::Cancelled)?;
                Ok(session_result(
                    "practice_sessions_result",
                    &summary,
                    &attempts,
                    notes_read,
                    offset,
                    &time,
                ))
            }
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

fn past_the_end(total: u32, what: &str) -> String {
    coded_error_result(
        "invalidArguments",
        &format!("Invalid arguments: offset must be below {total} for {what}."),
    )
}

fn unavailable() -> String {
    coded_error_result(
        "unavailable",
        "Studio could not read the practice sessions on this computer.",
    )
}

#[cfg(test)]
pub(crate) mod tests;
