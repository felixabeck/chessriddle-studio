//! Coach notebook store (`coach/notebook.db3`).
//!
//! Stores user- and Coach-authored principles, lessons, notes, Coach's notes (`coachNote` kind,
//! with a `Writer` column distinguishing `'user'` from `'coach'`; lessons and any entry the user
//! edits, archives, restores, or focuses are always `'user'`), the bounded `CoachChanges` log
//! (newest 500 Coach writes/changes/archives ordered monotonically by `Seq`, with undo), game notes
//! (with takeaways and principle marks), mistake categories, and Training records (one training
//! plan with areas and review questions, up to 500 materials, up to 20,000 session notes, and up
//! to 1,000 weekly/monthly review records, written or skipped), and the notes on ChessRiddle
//! puzzles, each with its own copy of the puzzle (`puzzle_notes.rs`), in a single descriptor-bound SQLite
//! file inside the private app-owned `coach` root (`0o700` on Unix), with Markdown export,
//! rotating daily backups before the first validated write of each local calendar day, and
//! explicit user-driven recovery from a damaged file.
//! Unlike the rebuildable review cache, nothing in this module ever removes, renames, or
//! overwrites `notebook.db3` on its own: an unopenable or corrupt file puts the store in
//! `Damaged` and a newer `user_version` puts it in `TooNew`, leaving the file byte-identical.

use std::{
    collections::HashMap,
    ffi::{OsStr, OsString},
    fmt,
    num::NonZeroU32,
    sync::Arc,
};

use chrono::{DateTime, Local, NaiveDate, NaiveDateTime, TimeZone};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use shakmaty::{
    fen::Fen, Bitboard, CastlingMode, Chess, Color, EnPassantMode, FromSetup, Position,
    PositionError, Rank, Setup,
};
use specta::Type;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

mod activity;
pub(crate) mod auto_log;
pub(crate) mod calendar;
mod coach_access;
mod coach_changes;
mod coach_reads;
pub(crate) mod coach_training;
mod entries;
mod export;
mod game_notes;
pub(crate) mod jobs;
mod kept_moves;
pub(crate) mod profile;
mod puzzle_notes;
mod recovery;
mod schema;
mod training;
pub(crate) use activity::*;
use auto_log::{V20_ADDITIONS_SQL, V22_ADDITIONS_SQL};
use calendar::{V23_ADDITIONS_SQL, V27_ADDITIONS_SQL, V8_ADDITIONS_SQL};
pub(crate) use coach_access::*;
pub(crate) use coach_changes::*;
pub(crate) use entries::*;
pub(crate) use export::*;
pub(crate) use game_notes::*;
#[cfg(test)]
pub(crate) use jobs::tests as job_tests;
use jobs::V26_ADDITIONS_SQL;
pub(crate) use jobs::*;
use kept_moves::V25_ADDITIONS_SQL;
pub(crate) use kept_moves::*;
pub(crate) use profile::PlayerProfile;
pub(crate) use puzzle_notes::*;
pub(crate) use recovery::*;
use schema::*;
pub(crate) use training::*;

use crate::{
    coach::{
        game_comments::NativeCoachGames,
        game_note_proposal::{
            merge_conclusion, merge_takeaway_text, PARAGRAPH_SEPARATOR, TAKEAWAY_SEPARATOR,
        },
        game_note_tools::ReviewSourceInput,
        lines::{self, resolve_line, LineError},
        material_file::{
            remove_after_material_delete, summaries_or_unavailable, MaterialFileInfo,
            MaterialFileStore, MaterialStoreError,
        },
        practice_sessions::PracticeSessionStore,
        puzzle_notes::copy_old_notes,
        puzzle_records::puzzle_label,
        review_cache::{
            is_valid_date_key, is_valid_sha256_hex, ReviewCache, ReviewTimeClass,
            MAX_SOURCE_ID_BYTES,
        },
        scoresheet_photo_store::is_valid_photo_id,
        sqlite_store::{
            create_fresh_database, entry_exists, open_bound_connection, open_coach_dir,
            open_existing_and_validate, validate_existing_readonly, CoachSqliteStore,
            OpenExistingError, OpenOutcome, StoreLifecycle, StoreOpError, StoreRunError,
        },
        training_overview::listed_puzzle_text,
    },
    db::{
        bound_sqlite::{
            backup_bound_database, backup_connection_to_target, BoundConnection, SqliteMode,
        },
        sqlite_cancellation,
        time_class::{known_time_class_mask, time_class_mask, time_classes_in},
        BoardOrientation,
    },
    error::{Error, ErrorCategory},
    infra::{
        fs::{create_regular_at, entry_identity_at, AtomicFileOutcome, NewEntryAccess},
        path_authority::{
            open_existing_app_owned_default_dir, AppDataDir, AppOwnedDefaultRoot, AuthorizedDir,
        },
    },
    workspace_commands, StudioState,
};

const NOTEBOOK_FILE_NAME: &str = "notebook.db3";
const META_DEFAULT_CATEGORIES_SEEDED: &str = "default_categories_seeded";
const META_TRAINING_SETUP_DISMISSED: &str = "training_setup_dismissed";
const MIN_CALENDAR_YEAR: i32 = 1970;
const MAX_CALENDAR_YEAR: i32 = 2199;
pub(crate) const MAX_ID_CHARS: usize = 128;

/// Closed, path-free error vocabulary for notebook commands (N1).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum NotebookError {
    /// No app-data instance lock, or the store closed for the rest of the run.
    Unavailable,
    /// `notebook.db3` could not be opened or failed its integrity check; left untouched.
    Damaged,
    /// `notebook.db3` has a newer schema version than this build supports; left untouched.
    TooNew,
    /// An argument failed validation (bounds, empty title, focus on non-principle/archived).
    InvalidInput,
    /// The referenced entry, game note, mistake category, training material, session note, or review id does not exist, or no puzzle to note is stored there.
    NotFound,
    /// A notebook capacity limit was reached (5,000 entries, 5,000 game notes, 16 mistake categories, 500 materials, 20,000 session notes, 1,000 reviews, or 5,000 notes on puzzles).
    Full,
    /// At most five principles may be in focus at the same time.
    FocusLimit,
    /// A run-time SQLite or filesystem failure occurred (details logged natively only).
    Storage,
    /// An export write or its durability check failed (N5).
    WriteFailed,
    /// The operation was cancelled.
    Cancelled,
    /// A game the Coach wrote could not be restored (its database or file failed); the notebook
    /// itself is fine.
    GameNotRestored,
    /// A player's save was refused because the item changed after the editor loaded it (the Coach,
    /// an import or another window wrote it meanwhile); nothing was written.
    Conflict,
}

impl fmt::Display for NotebookError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Unavailable => f.write_str("notebook unavailable"),
            Self::Damaged => f.write_str("notebook file is damaged"),
            Self::TooNew => f.write_str("notebook requires a newer version"),
            Self::InvalidInput => f.write_str("invalid notebook input"),
            Self::NotFound => f.write_str("notebook item not found"),
            Self::Full => f.write_str("notebook limit reached"),
            Self::FocusLimit => f.write_str("principle focus limit reached"),
            Self::Storage => f.write_str("notebook storage failure"),
            Self::WriteFailed => f.write_str("notebook export write failed"),
            Self::Cancelled => f.write_str("notebook operation cancelled"),
            Self::GameNotRestored => f.write_str("a game could not be restored"),
            Self::Conflict => f.write_str("notebook item changed since it was loaded"),
        }
    }
}

impl std::error::Error for NotebookError {}

/// What a player's editor loaded before it saves (f-20261211-05). A player's save replaces the
/// whole item, so without this a write the Coach, an import or another window made after the load
/// would be lost without notice.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum EditBase {
    /// The editor loaded the item as stored at this `updatedAt` (a material file's `addedAt`).
    Loaded {
        #[serde(rename = "updatedAt")]
        updated_at: f64,
    },
    /// The editor found no stored item (a game without a note, no training plan yet, a
    /// period without a review).
    Nothing,
    /// The player was told the item changed meanwhile and saves their version anyway.
    Replace,
}

impl EditBase {
    /// Whether the stored item is still the one the editor loaded, or the player replaces it on
    /// purpose. `stored_version` is the item's current version, `None` when there is no item.
    pub(crate) fn allows(self, stored_version: Option<f64>) -> bool {
        match self {
            Self::Replace => true,
            Self::Nothing => stored_version.is_none(),
            Self::Loaded { updated_at } => stored_version == Some(updated_at),
        }
    }
}

/// Refuses a player's save with [`NotebookError::Conflict`] when the stored item is no longer the
/// one the editor loaded. `stored_updated_at` is the item's current `updatedAt`, `None` when there
/// is none. Callers run it inside the same `run_db` operation as the write, so no other writer can
/// come between the check and the write.
pub(super) fn ensure_edit_base(
    base: EditBase,
    stored_updated_at: Option<f64>,
) -> Result<(), StoreOpError<NotebookError>> {
    if base.allows(stored_updated_at) {
        Ok(())
    } else {
        Err(StoreOpError::Domain(NotebookError::Conflict))
    }
}

struct OpenNotebook {
    connection: BoundConnection<Connection>,
    coach_dir: AuthorizedDir,
    last_backup_attempt_date: Option<NaiveDate>,
    backups_inspect_error_logged: bool,
}

type ClockFn = Arc<dyn Fn() -> i64 + Send + Sync>;
type LocalDateTimeFn = Arc<dyn Fn() -> NaiveDateTime + Send + Sync>;
/// The player's local calendar day of a store timestamp in epoch milliseconds (`CreatedAt`,
/// `UpdatedAt`): `chrono::Local` in the app, a fixed zone in tests.
pub(crate) type LocalDayFn = Arc<dyn Fn(f64) -> Option<NaiveDate> + Send + Sync>;

/// The calendar day in `zone` of a store timestamp in epoch milliseconds.
fn date_of_millis_in<Tz: TimeZone>(timestamp_ms: f64, zone: &Tz) -> Option<NaiveDate> {
    DateTime::from_timestamp_millis(timestamp_ms as i64)
        .map(|at| at.with_timezone(zone).date_naive())
}

#[cfg(test)]
#[derive(Clone, Copy, Debug)]
enum RecoveryFault {
    FailRenameAt(usize),
    FailReplacementAfterPartialCreate,
    CancelBeforeBackupCopy,
}

#[cfg(test)]
#[derive(Clone, Copy, Debug)]
enum MigrationFault {
    FailBackupCopy,
    FailBackupRename,
    FailMigrationSql,
    CancelBeforeBackup,
    CancelBeforeMigration,
}

#[cfg(test)]
#[derive(Clone, Copy, Debug)]
struct TargetedMigrationFault {
    fault: MigrationFault,
    /// When `Some(v)`, only triggers on the step whose `to_version == v`;
    /// when `None`, triggers on the first step executed.
    to_version: Option<i32>,
}

enum RecoveryInstallError {
    Cancelled,
    Storage(String),
}

/// Process-wide owner for the Coach notebook (`coach/notebook.db3`).
pub(crate) struct NotebookStore {
    store: Arc<CoachSqliteStore<OpenNotebook>>,
    max_entries: usize,
    max_game_notes: usize,
    max_materials: usize,
    max_session_notes: usize,
    max_reviews: usize,
    clock: ClockFn,
    local_clock: LocalDateTimeFn,
    local_day: LocalDayFn,
    #[cfg(test)]
    recovery_fault: std::sync::Mutex<Option<RecoveryFault>>,
    #[cfg(test)]
    migration_fault: std::sync::Mutex<Option<TargetedMigrationFault>>,
    #[cfg(test)]
    coach_change_log_fault: std::sync::Mutex<bool>,
    #[cfg(test)]
    coach_write_gate: std::sync::Mutex<
        Option<(
            tokio::sync::oneshot::Sender<()>,
            std::sync::mpsc::Receiver<()>,
        )>,
    >,
    #[cfg(test)]
    wait_fault: std::sync::Mutex<bool>,
}

impl Default for NotebookStore {
    fn default() -> Self {
        Self::new()
    }
}

impl NotebookStore {
    pub(crate) fn new() -> Self {
        Self::with_config(
            MAX_ENTRIES,
            MAX_GAME_NOTES,
            MAX_TRAINING_MATERIALS,
            MAX_TRAINING_SESSION_NOTES,
            MAX_TRAINING_REVIEWS,
            Arc::new(|| chrono::Utc::now().timestamp_millis()),
            Arc::new(|| Local::now().naive_local()),
            Arc::new(|timestamp_ms| date_of_millis_in(timestamp_ms, &Local)),
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn with_config(
        max_entries: usize,
        max_game_notes: usize,
        max_materials: usize,
        max_session_notes: usize,
        max_reviews: usize,
        clock: ClockFn,
        local_clock: LocalDateTimeFn,
        local_day: LocalDayFn,
    ) -> Self {
        Self {
            store: Arc::new(CoachSqliteStore::new("notebook")),
            max_entries,
            max_game_notes,
            max_materials,
            max_session_notes,
            max_reviews,
            clock,
            local_clock,
            local_day,
            #[cfg(test)]
            recovery_fault: std::sync::Mutex::new(None),
            #[cfg(test)]
            migration_fault: std::sync::Mutex::new(None),
            #[cfg(test)]
            coach_change_log_fault: std::sync::Mutex::new(false),
            #[cfg(test)]
            coach_write_gate: std::sync::Mutex::new(None),
            #[cfg(test)]
            wait_fault: std::sync::Mutex::new(false),
        }
    }

    /// Acquires the app-data root for `app` and configures the notebook store during startup.
    pub(crate) fn configure_for_app(
        &self,
        app: &tauri::AppHandle,
        app_data_locked: bool,
    ) -> Result<(), Error> {
        self.store.configure_for_app(app, app_data_locked)
    }

    #[cfg(test)]
    pub(crate) fn for_test(
        app_data: AppDataDir,
        app_data_locked: bool,
        max_entries: usize,
        clock: ClockFn,
    ) -> Arc<Self> {
        let local_clock: LocalDateTimeFn = Arc::new(|| {
            NaiveDate::from_ymd_opt(2026, 11, 28)
                .and_then(|d| d.and_hms_opt(12, 0, 0))
                .unwrap_or_default()
        });
        Self::for_test_with_local_clock(app_data, app_data_locked, max_entries, clock, local_clock)
    }

    /// A test store whose local day is the day in `zone` (the default test store uses UTC).
    #[cfg(test)]
    pub(crate) fn for_test_in_zone(
        app_data: AppDataDir,
        app_data_locked: bool,
        max_entries: usize,
        clock: ClockFn,
        zone: chrono::FixedOffset,
    ) -> Arc<Self> {
        let local_clock: LocalDateTimeFn = Arc::new(|| {
            NaiveDate::from_ymd_opt(2026, 11, 28)
                .and_then(|d| d.and_hms_opt(12, 0, 0))
                .unwrap_or_default()
        });
        Self::for_test_with_zone(
            app_data,
            app_data_locked,
            max_entries,
            clock,
            local_clock,
            zone,
        )
    }

    #[cfg(test)]
    fn for_test_with_local_clock(
        app_data: AppDataDir,
        app_data_locked: bool,
        max_entries: usize,
        clock: ClockFn,
        local_clock: LocalDateTimeFn,
    ) -> Arc<Self> {
        Self::for_test_with_zone(
            app_data,
            app_data_locked,
            max_entries,
            clock,
            local_clock,
            chrono::FixedOffset::east_opt(0).expect("zero offset is valid"),
        )
    }

    #[cfg(test)]
    fn for_test_with_zone(
        app_data: AppDataDir,
        app_data_locked: bool,
        max_entries: usize,
        clock: ClockFn,
        local_clock: LocalDateTimeFn,
        zone: chrono::FixedOffset,
    ) -> Arc<Self> {
        let notebook = Arc::new(Self::with_config(
            max_entries,
            max_entries,
            max_entries,
            max_entries,
            max_entries,
            clock,
            local_clock,
            Arc::new(move |timestamp_ms| date_of_millis_in(timestamp_ms, &zone)),
        ));
        notebook.store.configure_for_test(app_data, app_data_locked);
        notebook
    }

    #[cfg(test)]
    fn set_recovery_fault(&self, fault: Option<RecoveryFault>) {
        *self.recovery_fault.lock().unwrap() = fault;
    }

    #[cfg(test)]
    fn set_migration_fault(&self, fault: Option<MigrationFault>) {
        *self.migration_fault.lock().unwrap() = fault.map(|fault| TargetedMigrationFault {
            fault,
            to_version: None,
        });
    }

    #[cfg(test)]
    fn set_migration_fault_for_step(&self, to_version: i32, fault: MigrationFault) {
        *self.migration_fault.lock().unwrap() = Some(TargetedMigrationFault {
            fault,
            to_version: Some(to_version),
        });
    }

    #[cfg(test)]
    fn set_coach_change_log_fault(&self, fail: bool) {
        *self.coach_change_log_fault.lock().unwrap() = fail;
    }

    #[cfg(test)]
    fn take_coach_change_log_fault(&self) -> bool {
        let mut guard = self.coach_change_log_fault.lock().unwrap();
        let value = *guard;
        *guard = false;
        value
    }

    #[cfg(test)]
    pub(crate) fn set_coach_write_gate(
        &self,
        entered: tokio::sync::oneshot::Sender<()>,
        release: std::sync::mpsc::Receiver<()>,
    ) {
        *self.coach_write_gate.lock().unwrap() = Some((entered, release));
    }

    #[cfg(test)]
    fn take_coach_write_gate(
        &self,
    ) -> Option<(
        tokio::sync::oneshot::Sender<()>,
        std::sync::mpsc::Receiver<()>,
    )> {
        self.coach_write_gate.lock().unwrap().take()
    }

    #[cfg(test)]
    pub(crate) fn set_wait_fault(&self, fail: bool) {
        *self.wait_fault.lock().unwrap() = fail;
    }

    #[cfg(test)]
    fn take_wait_fault(&self) -> bool {
        let mut guard = self.wait_fault.lock().unwrap();
        let value = *guard;
        *guard = false;
        value
    }

    /// Waits behind any in-flight store operation by acquiring the store's own lock once on
    /// [`BLOCKING_GATEWAY`], governed only by the store's shutdown token (never a caller's turn
    /// cancellation). Used after a personal Coach turn driver returns so any store change running
    /// at cancellation or deadline finishes before the command settles (C5).
    pub(crate) async fn wait_for_pending_operations(self: &Arc<Self>) -> Result<(), NotebookError> {
        #[cfg(test)]
        if self.take_wait_fault() {
            return Err(NotebookError::Storage);
        }
        let outcome: Result<(), StoreRunError<NotebookError>> = self
            .store
            .run_locked("wait_for_pending_operations", |_inner, _cancel| Ok(()))
            .await;
        map_store_run_outcome(outcome)
    }

    fn now_ms(&self) -> i64 {
        (self.clock)()
    }

    fn local_now(&self) -> NaiveDateTime {
        (self.local_clock)()
    }

    /// The player's local calendar day of a store timestamp (see [`LocalDayFn`]).
    pub(crate) fn local_day(&self) -> LocalDayFn {
        Arc::clone(&self.local_day)
    }

    /// Cancels any running statements and drops the open SQLite connection on exit.
    pub(crate) async fn shutdown(self: &Arc<Self>) {
        self.store.shutdown().await;
    }

    async fn run_db<R, F>(
        self: &Arc<Self>,
        operation_name: &'static str,
        work: F,
    ) -> Result<R, NotebookError>
    where
        R: Send + 'static,
        F: FnOnce(
                &mut OpenNotebook,
                usize,
                &tokio_util::sync::CancellationToken,
            ) -> Result<R, StoreOpError<NotebookError>>
            + Send
            + 'static,
    {
        let max_entries = self.max_entries;
        #[cfg(test)]
        let migration_fault = self.migration_fault.lock().unwrap().take();
        let outcome = self
            .store
            .run(
                operation_name,
                move |app_data, cancel| {
                    open_notebook_store(
                        app_data,
                        cancel,
                        #[cfg(test)]
                        migration_fault,
                    )
                },
                move |open, cancel| work(open, max_entries, cancel),
            )
            .await;

        map_store_run_outcome(outcome)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum PersonalSearchKind {
    Principle,
    Lesson,
    Note,
    CoachNote,
    Procedure,
    GameNote,
}

impl PersonalSearchKind {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Principle => "principle",
            Self::Lesson => "lesson",
            Self::Note => "note",
            Self::CoachNote => "coachNote",
            Self::Procedure => "procedure",
            Self::GameNote => "gameNote",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct PersonalSearchHit {
    pub id: String,
    pub kind: PersonalSearchKind,
    pub title: String,
    pub group: Option<String>,
    pub snippet: String,
    pub archived: bool,
    /// The Coach wrote it and the player has not saved it since.
    pub coach_written: bool,
    pub created_at: i64,
}

/// One page of the Coach's notebook search and how many items matched in all.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct PersonalSearchPage {
    pub hits: Vec<PersonalSearchHit>,
    pub total: u32,
}

#[derive(Clone, Debug)]
pub(crate) enum PersonalReadItem {
    Entry(NotebookEntry),
    GameNote {
        note: GameNote,
        category_names: std::collections::HashMap<String, String>,
    },
    NotFound(String),
}

pub(crate) fn truncate_chars(text: &str, max_chars: usize) -> String {
    let mut chars = text.chars();
    let taken: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{taken}…")
    } else {
        taken
    }
}

fn map_store_run_outcome<R>(
    outcome: Result<R, StoreRunError<NotebookError>>,
) -> Result<R, NotebookError> {
    match outcome {
        Ok(value) => Ok(value),
        Err(StoreRunError::Unavailable) => Err(NotebookError::Unavailable),
        Err(StoreRunError::Damaged) => Err(NotebookError::Damaged),
        Err(StoreRunError::TooNew) => Err(NotebookError::TooNew),
        Err(StoreRunError::Storage) => Err(NotebookError::Storage),
        Err(StoreRunError::Cancelled) => Err(NotebookError::Cancelled),
        Err(StoreRunError::Domain(err)) => Err(err),
    }
}

/// Maps any error from [`workspace_commands::save_native_export`] to [`NotebookError`] (N5, CR-1).
fn map_native_export_error(export: &str, error: Error) -> NotebookError {
    match error {
        Error::Cancellation => NotebookError::Cancelled,
        other => {
            log::warn!("notebook: {export} export write failed: {other}");
            NotebookError::WriteFailed
        }
    }
}
// ---------------------------------------------------------------------------
// Tauri commands
// ---------------------------------------------------------------------------

#[cfg(test)]
pub(crate) mod tests;
