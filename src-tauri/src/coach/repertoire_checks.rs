//! What ChessDB answered for the positions of the player's repertoire (`d-20261229-06`).
//!
//! The renderer runs the check the Coach starts (`src/utils/coach/repertoireChecker.ts`): it asks
//! ChessDB one position at a time and keeps each answer here, in `coach/repertoire_checks.db3`, so
//! a check can be paused, survives a restart, and is read again without another request. The
//! renderer is the only reader and writer. This store bounds and keeps the answers; it never
//! interprets a score and never computes a position's key.
//!
//! The file is a cache: losing it costs a new check, nothing the player wrote.
//!
//! Bounds: the newest [`MAX_POSITIONS`] by the time they were asked, at most [`MAX_MOVES`] moves an
//! answer, [`MAX_KEYS_PER_READ`] positions a read.
//!
//! Open policy, as the saved conversations' store: a file of a newer schema or one that cannot be
//! read is left untouched and answered unavailable; a damaged file is removed with its side files
//! and created again empty.

use std::{fmt, sync::Arc};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use specta::Type;
use tokio_util::sync::CancellationToken;

use super::sqlite_store::{
    map_store_run, open_or_recreate_store, valid_renderer_time, CoachSqliteStore, OpenOutcome,
    StoreDomainError, StoreFileSpec, StoreOpError,
};
use crate::{db::bound_sqlite::BoundConnection, error::Error, infra::path_authority::AppDataDir};

/// The newest answers kept; a write beyond deletes the oldest by the time they were asked.
pub(crate) const MAX_POSITIONS: i64 = 50_000;
/// More legal moves than any chess position has (218).
const MAX_MOVES: usize = 256;
/// The most positions one read names.
const MAX_KEYS_PER_READ: usize = 1_000;
/// The longest position key: the first four fields of a FEN.
const MAX_KEY_BYTES: usize = 128;
/// The longest move in ChessDB's notation, with a promotion.
const MAX_UCI_BYTES: usize = 5;

const STORE_FILE_NAME: &str = "repertoire_checks.db3";
const STORE_SIDE_FILES: &[&str] = &[
    "repertoire_checks.db3",
    "repertoire_checks.db3-wal",
    "repertoire_checks.db3-shm",
    "repertoire_checks.db3-journal",
];
const SCHEMA_VERSION: i32 = 1;
const REQUIRED_TABLES: &[&str] = &["ChessDbAnswers"];

/// Closed, path-free error vocabulary of the repertoire check's commands.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum RepertoireCheckError {
    /// No app-data lock, a newer schema, or the store closed until Studio starts again.
    Unavailable,
    /// An argument failed validation.
    InvalidInput,
    /// A statement failed (details logged natively only).
    Storage,
    Cancelled,
}

impl RepertoireCheckError {
    fn category(self) -> &'static str {
        match self {
            Self::Unavailable => "unavailable",
            Self::InvalidInput => "invalidInput",
            Self::Storage => "storage",
            Self::Cancelled => "cancelled",
        }
    }
}

impl fmt::Display for RepertoireCheckError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "repertoire check: {}", self.category())
    }
}

impl std::error::Error for RepertoireCheckError {}

impl StoreDomainError for RepertoireCheckError {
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

/// One move of an answer as ChessDB gave it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ChessDbMove {
    pub uci: String,
    /// ChessDB's own number, from the side to move.
    pub score: i32,
}

/// What ChessDB answered for one position.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ChessDbAnswer {
    /// The renderer's key of the position (`getBoardState`).
    pub position: String,
    /// When it was asked, in milliseconds since the epoch.
    pub asked_at: f64,
    /// Empty when ChessDB does not know the position.
    pub moves: Vec<ChessDbMove>,
}

fn is_valid_key(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= MAX_KEY_BYTES
        && key.bytes().all(|byte| (b' '..=b'~').contains(&byte))
}

fn is_valid_uci(uci: &str) -> bool {
    (4..=MAX_UCI_BYTES).contains(&uci.len()) && uci.bytes().all(|byte| byte.is_ascii_alphanumeric())
}

type OpenChecks = BoundConnection<Connection>;

/// Process-wide owner of `coach/repertoire_checks.db3`.
pub(crate) struct RepertoireCheckStore {
    store: Arc<CoachSqliteStore<OpenChecks>>,
    max_positions: i64,
}

impl Default for RepertoireCheckStore {
    fn default() -> Self {
        Self::new()
    }
}

impl RepertoireCheckStore {
    pub(crate) fn new() -> Self {
        Self {
            store: Arc::new(CoachSqliteStore::new("repertoire checks")),
            max_positions: MAX_POSITIONS,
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
    fn for_test(app_data: AppDataDir, max_positions: i64) -> Self {
        let store = Self {
            max_positions,
            ..Self::new()
        };
        store.store.configure_for_test(app_data, true);
        store
    }

    /// Cancels running statements and drops the connection on exit.
    pub(crate) async fn shutdown(&self) {
        self.store.shutdown().await;
    }

    async fn run<R, F>(&self, operation: &'static str, work: F) -> Result<R, RepertoireCheckError>
    where
        R: Send + 'static,
        F: FnOnce(
                &mut OpenChecks,
                &CancellationToken,
            ) -> Result<R, StoreOpError<RepertoireCheckError>>
            + Send
            + 'static,
    {
        map_store_run(self.store.run(operation, open_or_recreate, work).await)
    }

    /// The stored answers of `positions`, in their order. A position never asked is left out, and
    /// so is one whose stored moves cannot be read: it is asked again.
    pub(crate) async fn read(
        &self,
        positions: Vec<String>,
    ) -> Result<Vec<ChessDbAnswer>, RepertoireCheckError> {
        if positions.len() > MAX_KEYS_PER_READ || !positions.iter().all(|key| is_valid_key(key)) {
            return Err(RepertoireCheckError::InvalidInput);
        }
        self.run("read", move |open, cancel| {
            let mut select =
                open.prepare("SELECT AskedAt, Moves FROM ChessDbAnswers WHERE Position = ?1")?;
            let mut answers = Vec::with_capacity(positions.len());
            for position in positions {
                if cancel.is_cancelled() {
                    return Err(StoreOpError::Cancelled);
                }
                let Some((asked_at, moves)) = select
                    .query_row([&position], |row| {
                        Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
                    })
                    .optional()?
                else {
                    continue;
                };
                match serde_json::from_str(&moves) {
                    Ok(moves) => answers.push(ChessDbAnswer {
                        position,
                        asked_at: asked_at as f64,
                        moves,
                    }),
                    Err(error) => log::warn!(
                        "repertoire checks: the stored answer for {position} cannot be read \
                         and is asked again: {error}"
                    ),
                }
            }
            Ok(answers)
        })
        .await
    }

    /// Stores `answer`, replacing an earlier one of its position, then deletes the oldest beyond
    /// the bound; both in one transaction.
    pub(crate) async fn write(&self, answer: ChessDbAnswer) -> Result<(), RepertoireCheckError> {
        let Some(asked_at) = valid_renderer_time(answer.asked_at) else {
            return Err(RepertoireCheckError::InvalidInput);
        };
        if !is_valid_key(&answer.position)
            || answer.moves.len() > MAX_MOVES
            || !answer.moves.iter().all(|known| is_valid_uci(&known.uci))
        {
            return Err(RepertoireCheckError::InvalidInput);
        }
        let moves = serde_json::to_string(&answer.moves).map_err(|error| {
            log::warn!("repertoire checks: an answer could not be written as JSON: {error}");
            RepertoireCheckError::Storage
        })?;
        let max_positions = self.max_positions;
        self.run("write", move |open, _cancel| {
            let transaction = open.unchecked_transaction()?;
            transaction.execute(
                "INSERT INTO ChessDbAnswers (Position, AskedAt, Moves) VALUES (?1, ?2, ?3) \
                 ON CONFLICT(Position) DO UPDATE SET AskedAt = excluded.AskedAt, \
                 Moves = excluded.Moves",
                params![answer.position, asked_at, moves],
            )?;
            let count: i64 =
                transaction
                    .query_row("SELECT COUNT(*) FROM ChessDbAnswers", [], |row| row.get(0))?;
            if count > max_positions {
                transaction.execute(
                    "DELETE FROM ChessDbAnswers WHERE Position IN \
                     (SELECT Position FROM ChessDbAnswers ORDER BY AskedAt, Position LIMIT ?1)",
                    [count - max_positions],
                )?;
            }
            transaction.commit()?;
            Ok(())
        })
        .await
    }
}

fn open_or_recreate(app_data: &AppDataDir, _cancel: &CancellationToken) -> OpenOutcome<OpenChecks> {
    let schema = format!(
        "PRAGMA journal_mode=DELETE; \
         PRAGMA synchronous=NORMAL; \
         PRAGMA temp_store=FILE; \
         BEGIN IMMEDIATE; \
         CREATE TABLE ChessDbAnswers ( \
             Position TEXT PRIMARY KEY NOT NULL, \
             AskedAt INTEGER NOT NULL, \
             Moves TEXT NOT NULL \
         ); \
         CREATE INDEX ChessDbAnswersByTime ON ChessDbAnswers(AskedAt); \
         PRAGMA user_version = {SCHEMA_VERSION}; \
         COMMIT;"
    );
    open_or_recreate_store(
        app_data,
        &StoreFileSpec {
            log_label: "repertoire checks",
            file_name: STORE_FILE_NAME,
            side_files: STORE_SIDE_FILES,
            schema_version: SCHEMA_VERSION,
            required_tables: REQUIRED_TABLES,
            schema_sql: &schema,
        },
        |_connection| Ok(()),
    )
}

/// A failure as the command answers it; an unavailable store logged once when it closed.
fn logged(error: RepertoireCheckError, operation: &str) -> RepertoireCheckError {
    if !matches!(
        error,
        RepertoireCheckError::Unavailable | RepertoireCheckError::Cancelled
    ) {
        log::warn!(
            "repertoire checks: {operation} failed: {}",
            error.category()
        );
    }
    error
}

/// What ChessDB answered earlier for `positions`; one never asked is left out.
#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_chessdb_answers(
    positions: Vec<String>,
    state: tauri::State<'_, crate::StudioState>,
) -> Result<Vec<ChessDbAnswer>, RepertoireCheckError> {
    state
        .repertoire_checks
        .read(positions)
        .await
        .map_err(|error| logged(error, "read"))
}

/// Keeps what ChessDB answered for one position.
#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_chessdb_answer_save(
    answer: ChessDbAnswer,
    state: tauri::State<'_, crate::StudioState>,
) -> Result<(), RepertoireCheckError> {
    state
        .repertoire_checks
        .write(answer)
        .await
        .map_err(|error| logged(error, "write"))
}

#[cfg(test)]
mod tests;
