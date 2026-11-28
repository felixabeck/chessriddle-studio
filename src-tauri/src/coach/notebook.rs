//! Coach notebook store (`coach/notebook.db3`).
//!
//! Stores user-authored principles, lessons, and notes in a single descriptor-bound SQLite file
//! inside the private app-owned `coach` root (`0o700` on Unix), with Markdown export, rotating
//! daily backups before the first validated write of each local calendar day, and explicit
//! user-driven recovery from a damaged file.
//! Unlike the rebuildable review cache, nothing in this module ever removes, renames, or
//! overwrites `notebook.db3` on its own: an unopenable or corrupt file puts the store in
//! `Damaged` and a newer `user_version` puts it in `TooNew`, leaving the file byte-identical.

use std::{
    ffi::{OsStr, OsString},
    fmt,
    sync::Arc,
};

use chrono::{DateTime, Local, NaiveDate, NaiveDateTime};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use specta::Type;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use crate::{
    coach::sqlite_store::{
        create_fresh_database, entry_exists, open_coach_dir, open_existing_and_validate,
        validate_existing_readonly, CoachSqliteStore, OpenExistingError, OpenOutcome,
        StoreLifecycle, StoreOpError, StoreRunError,
    },
    db::{
        bound_sqlite::{backup_bound_database, backup_connection_to_target, BoundConnection},
        BoardOrientation,
    },
    error::Error,
    infra::{
        fs::{create_regular_at, entry_identity_at, AtomicFileOutcome},
        path_authority::{AppDataDir, AuthorizedDir},
    },
    workspace_commands, AppState,
};

const NOTEBOOK_FILE_NAME: &str = "notebook.db3";
const BACKUPS_DIR_NAME: &str = "backups";
const MAX_DAILY_BACKUPS: usize = 7;
const BACKUP_DATE_STEM_LEN: usize = 8;
const MAX_DAMAGED_NAME_COLLISIONS: u32 = 1_000;
const SQLITE_SIDE_SUFFIXES: &[&str] = &["-wal", "-shm", "-journal"];
const NOTEBOOK_REQUIRED_TABLES: &[&str] = &["Entries"];
const SCHEMA_VERSION: i32 = 1;

/// Maximum number of stored entries (N1).
pub(crate) const MAX_ENTRIES: usize = 5_000;
/// Maximum character count of an entry title (N1).
pub(crate) const MAX_TITLE_CHARS: usize = 200;
/// Maximum UTF-8 byte length of an entry body (16 KiB, N1).
pub(crate) const MAX_BODY_BYTES: usize = 16 * 1024;
/// Maximum character count of a group label (N1).
pub(crate) const MAX_GROUP_CHARS: usize = 64;
/// Maximum character count of a source label (N1).
pub(crate) const MAX_SOURCE_CHARS: usize = 200;
/// Maximum character count of a lesson's normalised FEN (N1).
pub(crate) const MAX_POSITION_FEN_CHARS: usize = 128;
/// Maximum number of SAN moves in a lesson's line (N1).
pub(crate) const MAX_LINE_MOVES: usize = 40;
/// Maximum character count of a single SAN move in a lesson's line (N1).
pub(crate) const MAX_LINE_MOVE_CHARS: usize = 12;
/// Maximum principles simultaneously in focus (N2, D5).
pub(crate) const MAX_FOCUS_PRINCIPLES: usize = 5;
/// Maximum entries returned in a single list page (N2).
pub(crate) const MAX_PAGE_LIMIT: u32 = 200;
/// Maximum character count of a search query.
pub(crate) const MAX_SEARCH_CHARS: usize = 200;
const MAX_ID_CHARS: usize = 128;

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
    /// The referenced entry id does not exist.
    NotFound,
    /// The notebook has reached its maximum entry count (5,000).
    Full,
    /// At most five principles may be in focus at the same time.
    FocusLimit,
    /// A run-time SQLite or filesystem failure occurred (details logged natively only).
    Storage,
    /// An export write or its durability check failed (N5).
    WriteFailed,
    /// The operation was cancelled.
    Cancelled,
}

impl fmt::Display for NotebookError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Unavailable => f.write_str("notebook unavailable"),
            Self::Damaged => f.write_str("notebook file is damaged"),
            Self::TooNew => f.write_str("notebook requires a newer version"),
            Self::InvalidInput => f.write_str("invalid notebook input"),
            Self::NotFound => f.write_str("notebook entry not found"),
            Self::Full => f.write_str("notebook entry limit reached"),
            Self::FocusLimit => f.write_str("principle focus limit reached"),
            Self::Storage => f.write_str("notebook storage failure"),
            Self::WriteFailed => f.write_str("notebook export write failed"),
            Self::Cancelled => f.write_str("notebook operation cancelled"),
        }
    }
}

impl std::error::Error for NotebookError {}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum NotebookEntryKind {
    Principle,
    Lesson,
    Note,
}

impl NotebookEntryKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::Principle => "principle",
            Self::Lesson => "lesson",
            Self::Note => "note",
        }
    }

    fn from_db(value: &str) -> Result<Self, rusqlite::Error> {
        match value {
            "principle" => Ok(Self::Principle),
            "lesson" => Ok(Self::Lesson),
            "note" => Ok(Self::Note),
            other => Err(rusqlite::Error::FromSqlConversionFailure(
                1,
                rusqlite::types::Type::Text,
                Box::new(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    format!("unexpected notebook entry kind: {other}"),
                )),
            )),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NotebookEntry {
    pub(crate) id: String,
    pub(crate) kind: NotebookEntryKind,
    pub(crate) title: String,
    pub(crate) body: String,
    pub(crate) group: Option<String>,
    pub(crate) source: Option<String>,
    pub(crate) in_focus: bool,
    pub(crate) archived: bool,
    pub(crate) position_fen: Option<String>,
    pub(crate) orientation: Option<BoardOrientation>,
    pub(crate) line_san: Vec<String>,
    pub(crate) created_at: f64,
    pub(crate) updated_at: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NotebookKindCounts {
    pub(crate) principles: u32,
    pub(crate) lessons: u32,
    pub(crate) notes: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NotebookListQuery {
    pub(crate) kind: NotebookEntryKind,
    pub(crate) include_archived: bool,
    pub(crate) search: Option<String>,
    pub(crate) limit: u32,
    pub(crate) offset: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NotebookListResult {
    pub(crate) entries: Vec<NotebookEntry>,
    pub(crate) total: u32,
    pub(crate) counts: NotebookKindCounts,
    pub(crate) focus_count: u32,
    pub(crate) groups: Vec<String>,
    pub(crate) latest_backup_date: Option<String>,
}

/// Recovery options inspected when the notebook store is in the `Damaged` state (N5).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NotebookDamagedStatus {
    pub(crate) restorable_backup_date: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CreateNotebookEntryInput {
    pub(crate) kind: NotebookEntryKind,
    pub(crate) title: String,
    pub(crate) body: String,
    pub(crate) group: Option<String>,
    pub(crate) source: Option<String>,
    pub(crate) in_focus: bool,
    pub(crate) position_fen: Option<String>,
    pub(crate) orientation: Option<BoardOrientation>,
    pub(crate) line_san: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpdateNotebookEntryInput {
    pub(crate) id: String,
    pub(crate) title: String,
    pub(crate) body: String,
    pub(crate) group: Option<String>,
    pub(crate) source: Option<String>,
    pub(crate) in_focus: bool,
    pub(crate) position_fen: Option<String>,
    pub(crate) orientation: Option<BoardOrientation>,
    pub(crate) line_san: Vec<String>,
}

struct OpenNotebook {
    connection: BoundConnection<Connection>,
    coach_dir: AuthorizedDir,
    last_backup_attempt_date: Option<NaiveDate>,
    backups_inspect_error_logged: bool,
}

type ClockFn = Arc<dyn Fn() -> i64 + Send + Sync>;
type LocalDateTimeFn = Arc<dyn Fn() -> NaiveDateTime + Send + Sync>;

#[cfg(test)]
#[derive(Clone, Copy, Debug)]
enum RecoveryFault {
    FailRenameAt(usize),
    FailReplacementAfterPartialCreate,
    CancelBeforeBackupCopy,
}

enum RecoveryInstallError {
    Cancelled,
    Storage(String),
}

/// Process-wide owner for the Coach notebook (`coach/notebook.db3`).
pub(crate) struct NotebookStore {
    store: Arc<CoachSqliteStore<OpenNotebook>>,
    max_entries: usize,
    clock: ClockFn,
    local_clock: LocalDateTimeFn,
    #[cfg(test)]
    recovery_fault: std::sync::Mutex<Option<RecoveryFault>>,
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
            Arc::new(|| chrono::Utc::now().timestamp_millis()),
            Arc::new(|| Local::now().naive_local()),
        )
    }

    fn with_config(max_entries: usize, clock: ClockFn, local_clock: LocalDateTimeFn) -> Self {
        Self {
            store: Arc::new(CoachSqliteStore::new("notebook")),
            max_entries,
            clock,
            local_clock,
            #[cfg(test)]
            recovery_fault: std::sync::Mutex::new(None),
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
    fn for_test(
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

    #[cfg(test)]
    fn for_test_with_local_clock(
        app_data: AppDataDir,
        app_data_locked: bool,
        max_entries: usize,
        clock: ClockFn,
        local_clock: LocalDateTimeFn,
    ) -> Arc<Self> {
        let notebook = Arc::new(Self::with_config(max_entries, clock, local_clock));
        notebook.store.configure_for_test(app_data, app_data_locked);
        notebook
    }

    #[cfg(test)]
    fn set_recovery_fault(&self, fault: Option<RecoveryFault>) {
        *self.recovery_fault.lock().unwrap() = fault;
    }

    fn now_ms(&self) -> i64 {
        (self.clock)()
    }

    fn local_now(&self) -> NaiveDateTime {
        (self.local_clock)()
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
        let outcome = self
            .store
            .run(operation_name, open_notebook_store, move |open, cancel| {
                work(open, max_entries, cancel)
            })
            .await;

        map_store_run_outcome(outcome)
    }

    pub(crate) async fn list_entries(
        self: &Arc<Self>,
        query: NotebookListQuery,
    ) -> Result<NotebookListResult, NotebookError> {
        if query.limit == 0 || query.limit > MAX_PAGE_LIMIT {
            return Err(NotebookError::InvalidInput);
        }
        let search_lower = normalize_search(query.search.as_deref())?;

        self.run_db("list_entries", move |open, _max_entries, cancel| {
            let conn = &open.connection;
            let kind_str = query.kind.as_str();
            let include_archived = i32::from(query.include_archived);
            let search_param = search_lower.as_deref();

            let mut principles_count: u32 = 0;
            let mut lessons_count: u32 = 0;
            let mut notes_count: u32 = 0;
            {
                let mut stmt = conn.prepare(
                    "SELECT Kind, COUNT(*) FROM Entries \
                     WHERE (?1 = 1 OR Archived = 0) \
                       AND (?2 IS NULL OR INSTR(SearchText, ?2) > 0) \
                     GROUP BY Kind",
                )?;
                let rows = stmt.query_map(params![include_archived, search_param], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, u32>(1)?))
                })?;
                for row in rows {
                    if cancel.is_cancelled() {
                        return Err(StoreOpError::Cancelled);
                    }
                    let (row_kind, count) = row?;
                    match row_kind.as_str() {
                        "principle" => principles_count = count,
                        "lesson" => lessons_count = count,
                        "note" => notes_count = count,
                        _ => {}
                    }
                }
            }
            let total = match query.kind {
                NotebookEntryKind::Principle => principles_count,
                NotebookEntryKind::Lesson => lessons_count,
                NotebookEntryKind::Note => notes_count,
            };

            let focus_count: u32 = conn.query_row(
                "SELECT COUNT(*) FROM Entries \
                 WHERE Kind = 'principle' AND Archived = 0 AND InFocus = 1",
                [],
                |row| row.get(0),
            )?;

            let mut entries = Vec::new();
            {
                let mut stmt = conn.prepare(
                    "SELECT Id, Kind, Title, Body, GroupName, Source, InFocus, Archived, \
                            PositionFen, Orientation, LineSan, CreatedAt, UpdatedAt \
                     FROM Entries \
                     WHERE Kind = ?1 \
                       AND (?2 = 1 OR Archived = 0) \
                       AND (?3 IS NULL OR INSTR(SearchText, ?3) > 0) \
                     ORDER BY InFocus DESC, (GroupName IS NOT NULL) ASC, LOWER(COALESCE(GroupName, '')) ASC, GroupName ASC, UpdatedAt DESC, Id ASC \
                     LIMIT ?4 OFFSET ?5",
                )?;
                let rows = stmt.query_map(
                    params![
                        kind_str,
                        include_archived,
                        search_param,
                        query.limit,
                        query.offset
                    ],
                    row_to_entry,
                )?;
                for row in rows {
                    if cancel.is_cancelled() {
                        return Err(StoreOpError::Cancelled);
                    }
                    entries.push(row?);
                }
            }

            let mut groups = Vec::new();
            {
                let mut stmt = conn.prepare(
                    "SELECT DISTINCT GroupName FROM Entries \
                     WHERE GroupName IS NOT NULL \
                     ORDER BY LOWER(GroupName) ASC, GroupName ASC",
                )?;
                let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
                for row in rows {
                    if cancel.is_cancelled() {
                        return Err(StoreOpError::Cancelled);
                    }
                    groups.push(row?);
                }
            }

            let latest_backup_date =
                latest_backup_date_in(&open.coach_dir, &mut open.backups_inspect_error_logged);

            Ok(NotebookListResult {
                entries,
                total,
                counts: NotebookKindCounts {
                    principles: principles_count,
                    lessons: lessons_count,
                    notes: notes_count,
                },
                focus_count,
                groups,
                latest_backup_date,
            })
        })
        .await
    }

    pub(crate) async fn create_entry(
        self: &Arc<Self>,
        input: CreateNotebookEntryInput,
    ) -> Result<NotebookEntry, NotebookError> {
        let title = validate_title(&input.title)?;
        validate_body(&input.body)?;
        let group = validate_optional_short(&input.group, MAX_GROUP_CHARS)?;
        let source = validate_optional_short(&input.source, MAX_SOURCE_CHARS)?;
        if input.in_focus && input.kind != NotebookEntryKind::Principle {
            return Err(NotebookError::InvalidInput);
        }
        let lesson = validate_lesson_fields(
            input.kind,
            &input.position_fen,
            input.orientation,
            &input.line_san,
        )?;
        let position_fen = lesson.position_fen;
        let orientation = lesson.orientation;
        let line_san_db = if lesson.line_san.is_empty() {
            None
        } else {
            Some(lesson.line_san.join(" "))
        };

        let id = Uuid::new_v4().to_string();
        let now = self.now_ms();
        let today = self.local_now().date();
        let search_text =
            build_search_text(&title, &input.body, group.as_deref(), source.as_deref());
        let body = input.body;
        let kind = input.kind;
        let in_focus = input.in_focus;

        self.run_db("create_entry", move |open, max_entries, cancel| {
            let count: i64 =
                open.connection
                    .query_row("SELECT COUNT(*) FROM Entries", [], |row| row.get(0))?;
            if count >= max_entries as i64 {
                return Err(StoreOpError::Domain(NotebookError::Full));
            }
            if in_focus {
                ensure_focus_capacity(&open.connection)?;
            }

            maybe_run_daily_backup(open, today, cancel);

            let tx = open.connection.unchecked_transaction()?;
            tx.execute(
                "INSERT INTO Entries ( \
                    Id, Kind, Title, Body, GroupName, Source, InFocus, Archived, \
                    PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt \
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0, ?8, ?9, ?10, ?11, ?12, ?13)",
                params![
                    &id,
                    kind.as_str(),
                    &title,
                    &body,
                    group.as_deref(),
                    source.as_deref(),
                    i32::from(in_focus),
                    position_fen.as_deref(),
                    orientation.map(BoardOrientation::as_pgn),
                    line_san_db.as_deref(),
                    &search_text,
                    now,
                    now,
                ],
            )?;
            let entry = fetch_entry_by_id(&tx, &id)?
                .ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
            tx.commit()?;
            Ok(entry)
        })
        .await
    }

    pub(crate) async fn update_entry(
        self: &Arc<Self>,
        input: UpdateNotebookEntryInput,
    ) -> Result<NotebookEntry, NotebookError> {
        validate_id(&input.id)?;
        let title = validate_title(&input.title)?;
        validate_body(&input.body)?;
        let group = validate_optional_short(&input.group, MAX_GROUP_CHARS)?;
        let source = validate_optional_short(&input.source, MAX_SOURCE_CHARS)?;

        let now = self.now_ms();
        let today = self.local_now().date();
        let search_text =
            build_search_text(&title, &input.body, group.as_deref(), source.as_deref());
        let id = input.id;
        let body = input.body;
        let in_focus = input.in_focus;
        let raw_position_fen = input.position_fen;
        let raw_orientation = input.orientation;
        let raw_line_san = input.line_san;

        self.run_db("update_entry", move |open, _max_entries, cancel| {
            let existing = fetch_entry_by_id(&open.connection, &id)?
                .ok_or(StoreOpError::Domain(NotebookError::NotFound))?;

            if in_focus && (existing.kind != NotebookEntryKind::Principle || existing.archived) {
                return Err(StoreOpError::Domain(NotebookError::InvalidInput));
            }
            let lesson = validate_lesson_fields(
                existing.kind,
                &raw_position_fen,
                raw_orientation,
                &raw_line_san,
            )
            .map_err(StoreOpError::Domain)?;
            let position_fen = lesson.position_fen;
            let orientation = lesson.orientation;
            let line_san_db = if lesson.line_san.is_empty() {
                None
            } else {
                Some(lesson.line_san.join(" "))
            };
            if in_focus && !existing.in_focus {
                ensure_focus_capacity(&open.connection)?;
            }

            maybe_run_daily_backup(open, today, cancel);

            let tx = open.connection.unchecked_transaction()?;
            tx.execute(
                "UPDATE Entries \
                 SET Title = ?1, Body = ?2, GroupName = ?3, Source = ?4, InFocus = ?5, \
                     PositionFen = ?6, Orientation = ?7, LineSan = ?8, SearchText = ?9, UpdatedAt = ?10 \
                 WHERE Id = ?11",
                params![
                    &title,
                    &body,
                    group.as_deref(),
                    source.as_deref(),
                    i32::from(in_focus),
                    position_fen.as_deref(),
                    orientation.map(BoardOrientation::as_pgn),
                    line_san_db.as_deref(),
                    &search_text,
                    now,
                    &id,
                ],
            )?;
            let updated = fetch_entry_by_id(&tx, &id)?
                .ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
            tx.commit()?;
            Ok(updated)
        })
        .await
    }

    pub(crate) async fn set_entry_archived(
        self: &Arc<Self>,
        id: String,
        archived: bool,
    ) -> Result<NotebookEntry, NotebookError> {
        validate_id(&id)?;
        let now = self.now_ms();
        let today = self.local_now().date();

        self.run_db("set_entry_archived", move |open, _max_entries, cancel| {
            let existing = fetch_entry_by_id(&open.connection, &id)?
                .ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
            let next_focus = if archived { false } else { existing.in_focus };

            maybe_run_daily_backup(open, today, cancel);

            let tx = open.connection.unchecked_transaction()?;
            tx.execute(
                "UPDATE Entries SET Archived = ?1, InFocus = ?2, UpdatedAt = ?3 WHERE Id = ?4",
                params![i32::from(archived), i32::from(next_focus), now, &id],
            )?;
            let updated = fetch_entry_by_id(&tx, &id)?
                .ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
            tx.commit()?;
            Ok(updated)
        })
        .await
    }

    pub(crate) async fn set_principle_focus(
        self: &Arc<Self>,
        id: String,
        in_focus: bool,
    ) -> Result<NotebookEntry, NotebookError> {
        validate_id(&id)?;
        let now = self.now_ms();
        let today = self.local_now().date();

        self.run_db("set_principle_focus", move |open, _max_entries, cancel| {
            let existing = fetch_entry_by_id(&open.connection, &id)?
                .ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
            if existing.kind != NotebookEntryKind::Principle {
                return Err(StoreOpError::Domain(NotebookError::InvalidInput));
            }
            if in_focus && existing.archived {
                return Err(StoreOpError::Domain(NotebookError::InvalidInput));
            }
            if in_focus && !existing.in_focus {
                ensure_focus_capacity(&open.connection)?;
            }

            maybe_run_daily_backup(open, today, cancel);

            let tx = open.connection.unchecked_transaction()?;
            tx.execute(
                "UPDATE Entries SET InFocus = ?1, UpdatedAt = ?2 WHERE Id = ?3",
                params![i32::from(in_focus), now, &id],
            )?;
            let updated = fetch_entry_by_id(&tx, &id)?
                .ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
            tx.commit()?;
            Ok(updated)
        })
        .await
    }

    pub(crate) async fn delete_entry(self: &Arc<Self>, id: String) -> Result<(), NotebookError> {
        validate_id(&id)?;
        let today = self.local_now().date();

        self.run_db("delete_entry", move |open, _max_entries, cancel| {
            if fetch_entry_by_id(&open.connection, &id)?.is_none() {
                return Err(StoreOpError::Domain(NotebookError::NotFound));
            }

            maybe_run_daily_backup(open, today, cancel);

            let affected = open
                .connection
                .execute("DELETE FROM Entries WHERE Id = ?1", params![&id])?;
            if affected == 0 {
                return Err(StoreOpError::Domain(NotebookError::NotFound));
            }
            Ok(())
        })
        .await
    }

    /// Reads every entry from the notebook and builds the Markdown export document (N5).
    pub(crate) async fn export_markdown(self: &Arc<Self>) -> Result<String, NotebookError> {
        self.run_db("export_markdown", move |open, _max_entries, cancel| {
            let mut stmt = open.connection.prepare(
                "SELECT Id, Kind, Title, Body, GroupName, Source, InFocus, Archived, \
                        PositionFen, Orientation, LineSan, CreatedAt, UpdatedAt \
                 FROM Entries \
                 ORDER BY Archived ASC, InFocus DESC, (GroupName IS NOT NULL) ASC, \
                          LOWER(COALESCE(GroupName, '')) ASC, GroupName ASC, UpdatedAt DESC, Id ASC",
            )?;
            let rows = stmt.query_map([], row_to_entry)?;
            let mut entries = Vec::new();
            for row in rows {
                if cancel.is_cancelled() {
                    return Err(StoreOpError::Cancelled);
                }
                entries.push(row?);
            }
            Ok(build_notebook_markdown(&entries))
        })
        .await
    }

    /// Dialog-free export seam (CR-1): reads the notebook first (surfacing the store's own error
    /// code on failure), then invokes `write_markdown` and maps any write/durability/cancel error
    /// through [`map_native_export_error`].
    #[cfg(test)]
    async fn export_markdown_with_writer<F>(
        self: &Arc<Self>,
        write_markdown: F,
    ) -> Result<(), NotebookError>
    where
        F: FnOnce(String) -> Result<(), Error>,
    {
        let markdown = self.export_markdown().await?;
        write_markdown(markdown).map_err(map_native_export_error)
    }

    /// Inspects the `backups/` folder for the newest backup passing integrity and schema version
    /// validation when the notebook is in the `Damaged` state (N5).
    pub(crate) async fn damaged_status(
        self: &Arc<Self>,
    ) -> Result<NotebookDamagedStatus, NotebookError> {
        let outcome: Result<NotebookDamagedStatus, StoreRunError<NotebookError>> = self
            .store
            .run_locked("damaged_status", move |inner, cancel| {
                if !inner.app_data_locked {
                    return Err(StoreRunError::Unavailable);
                }
                match inner.state {
                    StoreLifecycle::Unavailable => return Err(StoreRunError::Unavailable),
                    StoreLifecycle::TooNew => return Err(StoreRunError::TooNew),
                    StoreLifecycle::Ready | StoreLifecycle::Damaged => {}
                }
                if cancel.is_cancelled() {
                    return Err(StoreRunError::Cancelled);
                }
                let Some(app_data) = inner.app_data.as_ref() else {
                    return Err(StoreRunError::Unavailable);
                };
                let coach_dir = match open_coach_dir(app_data) {
                    Ok(dir) => dir,
                    Err(reason) => {
                        log::warn!(
                            "notebook: damaged_status could not open coach dir (category=coach_dir): {reason}"
                        );
                        return Err(StoreRunError::Storage);
                    }
                };
                let restorable_backup_date = find_newest_valid_backup(&coach_dir)
                    .map_err(|reason| {
                        log::warn!(
                            "notebook: damaged_status backup inspection failed (category=backups_inspect): {reason}"
                        );
                        StoreRunError::Storage
                    })?
                    .map(|(date, _)| format_iso_date(date));
                Ok(NotebookDamagedStatus {
                    restorable_backup_date,
                })
            })
            .await;

        map_store_run_outcome(outcome)
    }

    async fn recover_from_damaged<P, PrepareFn, InstallFn>(
        self: &Arc<Self>,
        operation_name: &'static str,
        prepare: PrepareFn,
        install_replacement: InstallFn,
    ) -> Result<(), NotebookError>
    where
        P: Send + 'static,
        PrepareFn:
            FnOnce(&AuthorizedDir) -> Result<P, StoreRunError<NotebookError>> + Send + 'static,
        InstallFn: FnOnce(
                &AuthorizedDir,
                P,
                &CancellationToken,
            ) -> Result<BoundConnection<Connection>, RecoveryInstallError>
            + Send
            + 'static,
    {
        let local_now = self.local_now();
        #[cfg(test)]
        let fault = self.recovery_fault.lock().unwrap().take();

        let outcome: Result<(), StoreRunError<NotebookError>> = self
            .store
            .run_locked(operation_name, move |inner, cancel| {
                if !inner.app_data_locked {
                    return Err(StoreRunError::Unavailable);
                }
                match inner.state {
                    StoreLifecycle::Damaged => {}
                    StoreLifecycle::TooNew => return Err(StoreRunError::TooNew),
                    StoreLifecycle::Unavailable => return Err(StoreRunError::Unavailable),
                    StoreLifecycle::Ready => {
                        return Err(StoreRunError::Domain(NotebookError::InvalidInput));
                    }
                }
                if cancel.is_cancelled() {
                    return Err(StoreRunError::Cancelled);
                }
                let Some(app_data) = inner.app_data.as_ref() else {
                    return Err(StoreRunError::Unavailable);
                };

                // Close every handle before inspecting or moving files (required on Windows).
                inner.open = None;

                let coach_dir = match open_coach_dir(app_data) {
                    Ok(dir) => dir,
                    Err(reason) => {
                        log::warn!("notebook: {operation_name} could not open coach dir: {reason}");
                        return Err(StoreRunError::Storage);
                    }
                };
                let prepared = prepare(&coach_dir)?;

                let moved = move_damaged_files_aside(
                    &coach_dir,
                    local_now,
                    #[cfg(test)]
                    fault,
                )
                .map_err(|reason| {
                    log::warn!("notebook: {operation_name} move failed: {reason}");
                    StoreRunError::Storage
                })?;

                match install_replacement(&coach_dir, prepared, cancel) {
                    Ok(connection) => {
                        inner.open = Some(OpenNotebook {
                            connection,
                            coach_dir,
                            last_backup_attempt_date: None,
                            backups_inspect_error_logged: false,
                        });
                        inner.state = StoreLifecycle::Ready;
                        inner.consecutive_failures = 0;
                        Ok(())
                    }
                    Err(RecoveryInstallError::Cancelled) => {
                        remove_partial_notebook_files(&coach_dir);
                        rollback_moved_files(&coach_dir, &moved);
                        Err(StoreRunError::Cancelled)
                    }
                    Err(RecoveryInstallError::Storage(reason)) => {
                        log::warn!("notebook: {operation_name} replacement failed: {reason}");
                        remove_partial_notebook_files(&coach_dir);
                        rollback_moved_files(&coach_dir, &moved);
                        Err(StoreRunError::Storage)
                    }
                }
            })
            .await;

        map_store_run_outcome(outcome)
    }

    /// Recovery action (N5): from `Damaged` only, closes every handle, moves `notebook.db3` and
    /// its SQLite side files to `notebook.damaged-<yyyymmdd-hhmmss>.db3`, and restores the newest
    /// backup passing integrity and version checks. Rolls back on any move or restore failure.
    pub(crate) async fn restore_backup(self: &Arc<Self>) -> Result<(), NotebookError> {
        #[cfg(test)]
        let replacement_fault = *self.recovery_fault.lock().unwrap();
        self.recover_from_damaged(
            "restore_backup",
            |coach_dir| {
                let Some((_, backup_name)) = find_newest_valid_backup(coach_dir).map_err(|reason| {
                    log::warn!(
                        "notebook: restore_backup backup inspection failed (category=backups_inspect): {reason}"
                    );
                    StoreRunError::Storage
                })? else {
                    return Err(StoreRunError::Domain(NotebookError::NotFound));
                };
                let backups_dir = match open_existing_backups_dir(coach_dir) {
                    Ok(Some(dir)) => dir,
                    Ok(None) => return Err(StoreRunError::Domain(NotebookError::NotFound)),
                    Err(reason) => {
                        log::warn!(
                            "notebook: restore_backup backups open failed (category=backups_dir): {reason}"
                        );
                        return Err(StoreRunError::Storage);
                    }
                };
                Ok((backups_dir, backup_name))
            },
            move |coach_dir, (backups_dir, backup_name), cancel| {
                copy_backup_to_notebook(
                    coach_dir,
                    &backups_dir,
                    &backup_name,
                    cancel,
                    #[cfg(test)]
                    replacement_fault,
                )
            },
        )
        .await
    }

    /// Recovery action (N5): from `Damaged` only, closes every handle, moves `notebook.db3` and
    /// its SQLite side files to `notebook.damaged-<yyyymmdd-hhmmss>.db3`, and creates a fresh
    /// empty notebook. Rolls back on any move or creation failure.
    pub(crate) async fn start_empty(self: &Arc<Self>) -> Result<(), NotebookError> {
        #[cfg(test)]
        let fail_after_partial_create = matches!(
            *self.recovery_fault.lock().unwrap(),
            Some(RecoveryFault::FailReplacementAfterPartialCreate)
        );
        self.recover_from_damaged(
            "start_empty",
            |_coach_dir| Ok(()),
            move |coach_dir, (), _cancel| {
                #[cfg(test)]
                if fail_after_partial_create {
                    let (file, _) =
                        create_regular_at(coach_dir.descriptor(), OsStr::new(NOTEBOOK_FILE_NAME))
                            .map_err(|error| {
                            RecoveryInstallError::Storage(format!(
                                "partial file creation failed: {error}"
                            ))
                        })?;
                    drop(file);
                    return Err(RecoveryInstallError::Storage(
                        "injected failure after partial notebook creation".into(),
                    ));
                }
                let schema_sql = notebook_schema_sql();
                create_fresh_database(coach_dir, NOTEBOOK_FILE_NAME, &schema_sql)
                    .map_err(RecoveryInstallError::Storage)
            },
        )
        .await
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
fn map_native_export_error(error: Error) -> NotebookError {
    match error {
        Error::Cancellation => NotebookError::Cancelled,
        other => {
            log::warn!("notebook: markdown export write failed: {other}");
            NotebookError::WriteFailed
        }
    }
}

fn notebook_schema_sql() -> String {
    format!(
        "PRAGMA journal_mode=DELETE; \
         PRAGMA synchronous=NORMAL; \
         PRAGMA temp_store=FILE; \
         BEGIN IMMEDIATE; \
         CREATE TABLE Entries ( \
             Id TEXT PRIMARY KEY NOT NULL, \
             Kind TEXT NOT NULL CHECK (Kind IN ('principle', 'lesson', 'note')), \
             Title TEXT NOT NULL, \
             Body TEXT NOT NULL, \
             GroupName TEXT, \
             Source TEXT, \
             InFocus INTEGER NOT NULL DEFAULT 0 CHECK (InFocus IN (0, 1)), \
             Archived INTEGER NOT NULL DEFAULT 0 CHECK (Archived IN (0, 1)), \
             PositionFen TEXT, \
             Orientation TEXT CHECK (Orientation IS NULL OR Orientation IN ('white', 'black')), \
             LineSan TEXT, \
             SearchText TEXT NOT NULL, \
             CreatedAt INTEGER NOT NULL, \
             UpdatedAt INTEGER NOT NULL \
         ); \
         CREATE INDEX EntriesListOrder \
             ON Entries(Kind, Archived, InFocus DESC, GroupName, UpdatedAt DESC, Id ASC); \
         PRAGMA user_version = {SCHEMA_VERSION}; \
         COMMIT;"
    )
}

fn open_notebook_store(app_data: &AppDataDir) -> OpenOutcome<OpenNotebook> {
    let dir = match open_coach_dir(app_data) {
        Ok(dir) => dir,
        Err(reason) => return OpenOutcome::Unavailable(reason),
    };

    let existing = match entry_exists(&dir, NOTEBOOK_FILE_NAME) {
        Ok(exists) => exists,
        Err(reason) => return OpenOutcome::Damaged(reason),
    };

    if existing {
        return match open_existing_and_validate(
            &dir,
            NOTEBOOK_FILE_NAME,
            SCHEMA_VERSION,
            NOTEBOOK_REQUIRED_TABLES,
        ) {
            Ok(connection) => OpenOutcome::Opened(OpenNotebook {
                connection,
                coach_dir: dir,
                last_backup_attempt_date: None,
                backups_inspect_error_logged: false,
            }),
            Err(OpenExistingError::TooNew { found, expected }) => OpenOutcome::TooNew(format!(
                "notebook schema version {found} is newer than supported {expected}"
            )),
            Err(error) => OpenOutcome::Damaged(error.to_string()),
        };
    }

    let schema_sql = notebook_schema_sql();
    match create_fresh_database(&dir, NOTEBOOK_FILE_NAME, &schema_sql) {
        Ok(connection) => OpenOutcome::Opened(OpenNotebook {
            connection,
            coach_dir: dir,
            last_backup_attempt_date: None,
            backups_inspect_error_logged: false,
        }),
        Err(reason) => OpenOutcome::Unavailable(reason),
    }
}

// ---------------------------------------------------------------------------
// Daily backups and rotation (N5)
// ---------------------------------------------------------------------------

fn parse_backup_filename(name: &OsStr) -> Option<NaiveDate> {
    let raw = name.to_str()?;
    let stem = raw.strip_prefix("notebook-")?.strip_suffix(".db3")?;
    if stem.len() != BACKUP_DATE_STEM_LEN || !stem.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    NaiveDate::parse_from_str(stem, "%Y%m%d").ok()
}

fn format_backup_filename(date: NaiveDate) -> String {
    format!("notebook-{}.db3", date.format("%Y%m%d"))
}

fn format_iso_date(date: NaiveDate) -> String {
    date.format("%Y-%m-%d").to_string()
}

fn open_existing_backups_dir(coach_dir: &AuthorizedDir) -> Result<Option<AuthorizedDir>, Error> {
    match entry_identity_at(coach_dir.descriptor(), OsStr::new(BACKUPS_DIR_NAME), true) {
        Ok(_) => coach_dir
            .ensure_child(OsStr::new(BACKUPS_DIR_NAME))
            .map(Some),
        Err(error) if error.is_missing_entry() => Ok(None),
        Err(error) => Err(error),
    }
}

struct BackupEntry {
    date: NaiveDate,
    name: OsString,
    identity: (u64, u64),
}

fn list_backup_entries(backups_dir: &AuthorizedDir) -> Result<Vec<BackupEntry>, Error> {
    let entries = backups_dir.entries(&mut |name| parse_backup_filename(name).is_some())?;
    let mut parsed = Vec::new();
    for entry in entries {
        if entry.kind != crate::infra::fs::DirectoryEntryKind::RegularFile {
            continue;
        }
        if let Some(date) = parse_backup_filename(&entry.name) {
            parsed.push(BackupEntry {
                date,
                name: entry.name,
                identity: entry.identity,
            });
        }
    }
    parsed.sort_by_key(|entry| std::cmp::Reverse(entry.date));
    Ok(parsed)
}

fn latest_backup_date_in(coach_dir: &AuthorizedDir, error_logged: &mut bool) -> Option<String> {
    let backups_dir = match open_existing_backups_dir(coach_dir) {
        Ok(Some(dir)) => dir,
        Ok(None) => return None,
        Err(error) => {
            if !*error_logged {
                *error_logged = true;
                log::warn!(
                    "notebook: could not open backups directory (category=backups_dir): {error}"
                );
            }
            return None;
        }
    };
    let entries = match list_backup_entries(&backups_dir) {
        Ok(entries) => entries,
        Err(error) => {
            if !*error_logged {
                *error_logged = true;
                log::warn!(
                    "notebook: could not enumerate backups directory (category=backups_list): {error}"
                );
            }
            return None;
        }
    };
    entries.first().map(|entry| format_iso_date(entry.date))
}

fn find_newest_valid_backup(
    coach_dir: &AuthorizedDir,
) -> Result<Option<(NaiveDate, OsString)>, String> {
    let Some(backups_dir) = open_existing_backups_dir(coach_dir)
        .map_err(|error| format!("backups directory open failed: {error}"))?
    else {
        return Ok(None);
    };
    let entries = list_backup_entries(&backups_dir)
        .map_err(|error| format!("backups directory listing failed: {error}"))?;
    for entry in entries {
        let Some(name_str) = entry.name.to_str() else {
            continue;
        };
        if validate_existing_readonly(
            &backups_dir,
            name_str,
            SCHEMA_VERSION,
            NOTEBOOK_REQUIRED_TABLES,
        )
        .is_ok()
        {
            return Ok(Some((entry.date, entry.name)));
        }
    }
    Ok(None)
}

fn remove_file_if_present(dir: &AuthorizedDir, leaf: &OsStr) {
    if let Ok(identity) = entry_identity_at(dir.descriptor(), leaf, false) {
        let _ = dir.remove_leaf_identified_pair(leaf, identity);
    }
}

/// Runs the daily backup before the first validated write of a local calendar day (N5).
/// Never blocks the write and never counts as a storage failure: failures are logged once per day
/// with category and date and retried on the next local calendar day.
fn maybe_run_daily_backup(open: &mut OpenNotebook, today: NaiveDate, cancel: &CancellationToken) {
    if open.last_backup_attempt_date == Some(today) {
        return;
    }
    open.last_backup_attempt_date = Some(today);
    let date_label = format_iso_date(today);

    let backups_dir = match open.coach_dir.ensure_child(OsStr::new(BACKUPS_DIR_NAME)) {
        Ok(dir) => dir,
        Err(error) => {
            log::warn!(
                "notebook: daily backup failed (category=directory, date={date_label}): {error}"
            );
            return;
        }
    };

    let target_name = format_backup_filename(today);
    match entry_exists(&backups_dir, &target_name) {
        Ok(true) => return,
        Ok(false) => {}
        Err(reason) => {
            log::warn!(
                "notebook: daily backup failed (category=check, date={date_label}): {reason}"
            );
            return;
        }
    }

    let tmp_name = format!(".notebook-backup-{}.tmp", Uuid::new_v4());
    let tmp_os = OsStr::new(&tmp_name);
    let created = create_regular_at(backups_dir.descriptor(), tmp_os).and_then(|(file, _)| {
        file.sync_all().map_err(Error::from)?;
        drop(file);
        backups_dir.descriptor().sync_all().map_err(Error::from)
    });
    if let Err(error) = created {
        remove_file_if_present(&backups_dir, tmp_os);
        log::warn!("notebook: daily backup failed (category=create, date={date_label}): {error}");
        return;
    }

    let backup_result = backups_dir.database_target(tmp_os).and_then(|dest_target| {
        backup_connection_to_target(&open.connection, &dest_target, cancel)
    });
    if let Err(error) = backup_result {
        remove_file_if_present(&backups_dir, tmp_os);
        log::warn!("notebook: daily backup failed (category=backup, date={date_label}): {error}");
        return;
    }

    let rename_result =
        entry_identity_at(backups_dir.descriptor(), tmp_os, false).and_then(|identity| {
            backups_dir.rename_entry_into_child(
                tmp_os,
                identity,
                false,
                &backups_dir,
                OsStr::new(&target_name),
            )
        });
    match rename_result {
        Ok(AtomicFileOutcome::DurableCommit) => {}
        Ok(AtomicFileOutcome::CommittedDurabilityUncertain(error)) => {
            log::warn!(
                "notebook: daily backup durability uncertain (category=durability, date={date_label}): {error}"
            );
        }
        Err(error) => {
            remove_file_if_present(&backups_dir, tmp_os);
            log::warn!(
                "notebook: daily backup failed (category=commit, date={date_label}): {error}"
            );
            return;
        }
    }

    if let Err(error) = prune_old_backups(&backups_dir) {
        log::warn!(
            "notebook: daily backup cleanup failed (category=cleanup, date={date_label}): {error}"
        );
    }
}

fn prune_old_backups(backups_dir: &AuthorizedDir) -> Result<(), Error> {
    let entries = list_backup_entries(backups_dir)?;
    let mut first_err: Option<Error> = None;
    for entry in entries.into_iter().skip(MAX_DAILY_BACKUPS) {
        if let Err(error) = backups_dir.remove_leaf_identified_pair(&entry.name, entry.identity) {
            if first_err.is_none() {
                first_err = Some(error);
            }
        }
    }
    match first_err {
        Some(error) => Err(error),
        None => Ok(()),
    }
}

// ---------------------------------------------------------------------------
// Damaged recovery helpers (N5)
// ---------------------------------------------------------------------------

struct MovedDamagedFile {
    original_name: OsString,
    damaged_name: OsString,
    identity: (u64, u64),
    is_dir: bool,
}

fn leaf_exists_any_kind(dir: &AuthorizedDir, name: &OsStr) -> Result<bool, Error> {
    match entry_identity_at(dir.descriptor(), name, false) {
        Ok(_) => Ok(true),
        Err(error) if error.is_missing_entry() => Ok(false),
        Err(Error::InvalidInput(_)) => Ok(true),
        Err(error) => Err(error),
    }
}

fn pick_damaged_base_name(
    coach_dir: &AuthorizedDir,
    local_now: NaiveDateTime,
) -> Result<String, String> {
    let stamp = local_now.format("%Y%m%d-%H%M%S");
    for suffix in 0..MAX_DAMAGED_NAME_COLLISIONS {
        let candidate = if suffix == 0 {
            format!("notebook.damaged-{stamp}.db3")
        } else {
            format!("notebook.damaged-{stamp}-{suffix}.db3")
        };
        let mut occupied = leaf_exists_any_kind(coach_dir, OsStr::new(&candidate))
            .map_err(|error| format!("damaged name probe failed: {error}"))?;
        if !occupied {
            for side in SQLITE_SIDE_SUFFIXES {
                let side_candidate = format!("{candidate}{side}");
                if leaf_exists_any_kind(coach_dir, OsStr::new(&side_candidate))
                    .map_err(|error| format!("damaged side name probe failed: {error}"))?
                {
                    occupied = true;
                    break;
                }
            }
        }
        if !occupied {
            return Ok(candidate);
        }
    }
    Err("could not allocate unique damaged notebook filename".into())
}

fn rename_damaged_leaf(
    coach_dir: &AuthorizedDir,
    src: &OsStr,
    id: (u64, u64),
    is_dir: bool,
    dst: &OsStr,
    #[cfg(test)] index: usize,
    #[cfg(test)] fault: Option<RecoveryFault>,
) -> Result<AtomicFileOutcome, Error> {
    #[cfg(test)]
    if matches!(fault, Some(RecoveryFault::FailRenameAt(target_index)) if target_index == index) {
        return Err(Error::Io(Box::new(std::io::Error::other(format!(
            "injected rename failure at index {index}"
        )))));
    }
    coach_dir.rename_entry_into_child(src, id, is_dir, coach_dir, dst)
}

fn move_damaged_files_aside(
    coach_dir: &AuthorizedDir,
    local_now: NaiveDateTime,
    #[cfg(test)] fault: Option<RecoveryFault>,
) -> Result<Vec<MovedDamagedFile>, String> {
    let damaged_base = pick_damaged_base_name(coach_dir, local_now)?;
    let mut plan: Vec<(OsString, OsString, (u64, u64), bool)> = Vec::new();

    match entry_identity_at(
        coach_dir.descriptor(),
        OsStr::new(NOTEBOOK_FILE_NAME),
        false,
    ) {
        Ok(id) => plan.push((
            OsString::from(NOTEBOOK_FILE_NAME),
            OsString::from(&damaged_base),
            id,
            false,
        )),
        Err(error) if error.is_missing_entry() => {}
        Err(Error::InvalidInput(_)) => {
            let id =
                entry_identity_at(coach_dir.descriptor(), OsStr::new(NOTEBOOK_FILE_NAME), true)
                    .map_err(|error| format!("damaged main entry identity failed: {error}"))?;
            plan.push((
                OsString::from(NOTEBOOK_FILE_NAME),
                OsString::from(&damaged_base),
                id,
                true,
            ));
        }
        Err(error) => {
            return Err(format!("damaged main entry probe failed: {error}"));
        }
    }

    for suffix in SQLITE_SIDE_SUFFIXES {
        let src_name = format!("{NOTEBOOK_FILE_NAME}{suffix}");
        let dst_name = format!("{damaged_base}{suffix}");
        match entry_identity_at(coach_dir.descriptor(), OsStr::new(&src_name), false) {
            Ok(id) => plan.push((
                OsString::from(src_name),
                OsString::from(dst_name),
                id,
                false,
            )),
            Err(error) if error.is_missing_entry() => {}
            Err(error) => {
                return Err(format!(
                    "damaged side file probe failed ({src_name}): {error}"
                ));
            }
        }
    }

    let mut moved = Vec::with_capacity(plan.len());
    for (index, (src, dst, id, is_dir)) in plan.into_iter().enumerate() {
        #[cfg(not(test))]
        let _ = index;

        match rename_damaged_leaf(
            coach_dir,
            &src,
            id,
            is_dir,
            &dst,
            #[cfg(test)]
            index,
            #[cfg(test)]
            fault,
        ) {
            Ok(AtomicFileOutcome::DurableCommit) => {}
            Ok(AtomicFileOutcome::CommittedDurabilityUncertain(error)) => {
                log::warn!(
                    "notebook: damaged quarantine durability uncertain (category=recovery_quarantine_durability): {error}"
                );
            }
            Err(error) => {
                rollback_moved_files(coach_dir, &moved);
                return Err(format!("rename damaged entry failed: {error}"));
            }
        }
        moved.push(MovedDamagedFile {
            original_name: src,
            damaged_name: dst,
            identity: id,
            is_dir,
        });
    }

    Ok(moved)
}

fn rollback_moved_files(coach_dir: &AuthorizedDir, moved: &[MovedDamagedFile]) {
    for item in moved.iter().rev() {
        match coach_dir.rename_entry_into_child(
            &item.damaged_name,
            item.identity,
            item.is_dir,
            coach_dir,
            &item.original_name,
        ) {
            Ok(AtomicFileOutcome::DurableCommit) => {}
            Ok(AtomicFileOutcome::CommittedDurabilityUncertain(error)) => {
                log::warn!(
                    "notebook: recovery rollback durability uncertain (category=recovery_rollback_durability): {error}"
                );
            }
            Err(error) => {
                log::warn!(
                    "notebook: rollback rename failed for {:?}: {error}",
                    item.original_name
                );
            }
        }
    }
}

fn remove_partial_notebook_files(coach_dir: &AuthorizedDir) {
    remove_file_if_present(coach_dir, OsStr::new(NOTEBOOK_FILE_NAME));
    for suffix in SQLITE_SIDE_SUFFIXES {
        let side = format!("{NOTEBOOK_FILE_NAME}{suffix}");
        remove_file_if_present(coach_dir, OsStr::new(&side));
    }
}

fn copy_backup_to_notebook(
    coach_dir: &AuthorizedDir,
    backups_dir: &AuthorizedDir,
    backup_name: &OsStr,
    cancel: &CancellationToken,
    #[cfg(test)] fault: Option<RecoveryFault>,
) -> Result<BoundConnection<Connection>, RecoveryInstallError> {
    if cancel.is_cancelled() {
        return Err(RecoveryInstallError::Cancelled);
    }
    let (file, _) = create_regular_at(coach_dir.descriptor(), OsStr::new(NOTEBOOK_FILE_NAME))
        .map_err(|error| {
            RecoveryInstallError::Storage(format!(
                "could not create restored notebook file: {error}"
            ))
        })?;
    file.sync_all().map_err(|error| {
        RecoveryInstallError::Storage(format!("could not sync restored notebook file: {error}"))
    })?;
    drop(file);
    coach_dir.descriptor().sync_all().map_err(|error| {
        RecoveryInstallError::Storage(format!("could not sync coach dir: {error}"))
    })?;

    #[cfg(test)]
    if matches!(
        fault,
        Some(RecoveryFault::FailReplacementAfterPartialCreate)
    ) {
        return Err(RecoveryInstallError::Storage(
            "injected failure after partial restore file creation".into(),
        ));
    }

    let source_target = backups_dir
        .database_target(backup_name)
        .map_err(|error| RecoveryInstallError::Storage(format!("backup target failed: {error}")))?;
    let dest_target = coach_dir
        .database_target(OsStr::new(NOTEBOOK_FILE_NAME))
        .map_err(|error| {
            RecoveryInstallError::Storage(format!("notebook target failed: {error}"))
        })?;

    #[cfg(test)]
    if matches!(fault, Some(RecoveryFault::CancelBeforeBackupCopy)) {
        cancel.cancel();
    }

    backup_bound_database(&source_target, &dest_target, cancel).map_err(|error| match error {
        Error::Cancellation => RecoveryInstallError::Cancelled,
        other => RecoveryInstallError::Storage(format!("backup restore copy failed: {other}")),
    })?;

    if cancel.is_cancelled() {
        return Err(RecoveryInstallError::Cancelled);
    }

    open_existing_and_validate(
        coach_dir,
        NOTEBOOK_FILE_NAME,
        SCHEMA_VERSION,
        NOTEBOOK_REQUIRED_TABLES,
    )
    .map_err(|error| {
        RecoveryInstallError::Storage(format!("restored notebook failed validation: {error}"))
    })
}

// ---------------------------------------------------------------------------
// Markdown export builder (N5)
// ---------------------------------------------------------------------------

fn escape_markdown_inline(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '\r' | '\n' => out.push(' '),
            '\\' | '#' | '*' | '_' | '`' | '[' | ']' | '<' | '>' | '~' | '|' => {
                out.push('\\');
                out.push(ch);
            }
            other => out.push(other),
        }
    }
    out
}

fn format_utc_date(timestamp_ms: f64) -> String {
    DateTime::from_timestamp_millis(timestamp_ms as i64)
        .map(|dt| dt.format("%Y-%m-%d").to_string())
        .unwrap_or_else(|| "1970-01-01".to_owned())
}

/// Formats a lesson's SAN move list with move numbers anchored to `position_fen`'s side to move
/// and fullmove counter (e.g. Black to move at move 15 starts `15... `).
fn format_lesson_line_san(position_fen: &str, line_san: &[String]) -> String {
    if line_san.is_empty() {
        return String::new();
    }
    let mut fields = position_fen.split_ascii_whitespace();
    let _board = fields.next();
    let mut black_to_move = fields.next() == Some("b");
    let _castling = fields.next();
    let _ep = fields.next();
    let _halfmove = fields.next();
    let mut fullmove: u32 = fields
        .next()
        .and_then(|raw| raw.parse::<u32>().ok())
        .filter(|&n| n > 0)
        .unwrap_or(1);

    let mut parts = Vec::with_capacity(line_san.len());
    for (idx, san) in line_san.iter().enumerate() {
        if black_to_move {
            if idx == 0 {
                parts.push(format!("{fullmove}... {san}"));
            } else {
                parts.push(san.clone());
            }
            fullmove = fullmove.saturating_add(1);
            black_to_move = false;
        } else {
            parts.push(format!("{fullmove}. {san}"));
            black_to_move = true;
        }
    }
    parts.join(" ")
}

fn append_markdown_entry(out: &mut String, entry: &NotebookEntry, include_group_line: bool) {
    out.push_str("#### ");
    out.push_str(&escape_markdown_inline(&entry.title));
    out.push('\n');
    out.push('\n');

    if include_group_line {
        if let Some(group) = entry.group.as_deref() {
            out.push_str("- Group: ");
            out.push_str(&escape_markdown_inline(group));
            out.push('\n');
        }
    }
    if let Some(source) = entry.source.as_deref() {
        out.push_str("- Source: ");
        out.push_str(&escape_markdown_inline(source));
        out.push('\n');
    }
    out.push_str("- Created: ");
    out.push_str(&format_utc_date(entry.created_at));
    out.push('\n');
    out.push_str("- Updated: ");
    out.push_str(&format_utc_date(entry.updated_at));
    out.push('\n');

    if entry.kind == NotebookEntryKind::Lesson {
        if let Some(fen) = entry.position_fen.as_deref() {
            out.push_str("- Position (FEN): `");
            out.push_str(&fen.replace('`', ""));
            out.push_str("`\n");
            if !entry.line_san.is_empty() {
                out.push_str("- Line: ");
                out.push_str(&format_lesson_line_san(fen, &entry.line_san));
                out.push('\n');
            }
        }
    }

    if !entry.body.trim().is_empty() {
        out.push('\n');
        out.push_str(entry.body.trim_end());
        out.push('\n');
    }
    out.push('\n');
}

/// Builds a single Markdown document containing all active entries grouped by kind and group,
/// followed by an appendix for archived entries (N5).
fn build_notebook_markdown(entries: &[NotebookEntry]) -> String {
    let mut out = String::from("# Coach Notebook\n\n");

    let kind_sections = [
        (NotebookEntryKind::Principle, "Principles"),
        (NotebookEntryKind::Lesson, "Lessons"),
        (NotebookEntryKind::Note, "Notes"),
    ];

    for (kind, heading) in kind_sections {
        let active: Vec<&NotebookEntry> = entries
            .iter()
            .filter(|e| !e.archived && e.kind == kind)
            .collect();
        if active.is_empty() {
            continue;
        }
        out.push_str("## ");
        out.push_str(heading);
        out.push_str("\n\n");

        let mut focused: Vec<&NotebookEntry> = Vec::new();
        let mut ungrouped: Vec<&NotebookEntry> = Vec::new();
        let mut named_groups: Vec<(&str, Vec<&NotebookEntry>)> = Vec::new();

        for entry in active {
            if kind == NotebookEntryKind::Principle && entry.in_focus {
                focused.push(entry);
                continue;
            }
            match entry.group.as_deref() {
                None => ungrouped.push(entry),
                Some(label) => {
                    if let Some((_, bucket)) = named_groups.iter_mut().find(|(g, _)| *g == label) {
                        bucket.push(entry);
                    } else {
                        named_groups.push((label, vec![entry]));
                    }
                }
            }
        }

        if !focused.is_empty() {
            out.push_str("### In focus\n\n");
            for entry in focused {
                append_markdown_entry(&mut out, entry, true);
            }
        }

        if !ungrouped.is_empty() {
            if !named_groups.is_empty() || kind == NotebookEntryKind::Principle {
                out.push_str("### Ungrouped\n\n");
            }
            for entry in ungrouped {
                append_markdown_entry(&mut out, entry, false);
            }
        }

        for (group_label, bucket) in named_groups {
            out.push_str("### ");
            out.push_str(&escape_markdown_inline(group_label));
            out.push_str("\n\n");
            for entry in bucket {
                append_markdown_entry(&mut out, entry, false);
            }
        }
    }

    let archived: Vec<&NotebookEntry> = entries.iter().filter(|e| e.archived).collect();
    if !archived.is_empty() {
        out.push_str("## Appendix: Archived\n\n");
        for (kind, heading) in kind_sections {
            let bucket: Vec<&NotebookEntry> = archived
                .iter()
                .copied()
                .filter(|e| e.kind == kind)
                .collect();
            if bucket.is_empty() {
                continue;
            }
            out.push_str("### ");
            out.push_str(heading);
            out.push_str("\n\n");
            for entry in bucket {
                append_markdown_entry(&mut out, entry, true);
            }
        }
    }

    out
}

fn row_to_entry(row: &rusqlite::Row<'_>) -> rusqlite::Result<NotebookEntry> {
    let kind_raw: String = row.get(1)?;
    let kind = NotebookEntryKind::from_db(&kind_raw)?;
    let in_focus: i32 = row.get(6)?;
    let archived: i32 = row.get(7)?;
    let position_fen: Option<String> = row.get(8)?;
    let orientation_raw: Option<String> = row.get(9)?;
    let orientation = orientation_raw
        .as_deref()
        .map(|raw| {
            BoardOrientation::from_pgn(raw).ok_or_else(|| {
                rusqlite::Error::FromSqlConversionFailure(
                    9,
                    rusqlite::types::Type::Text,
                    Box::new(std::io::Error::new(
                        std::io::ErrorKind::InvalidData,
                        format!("unexpected notebook orientation: {raw}"),
                    )),
                )
            })
        })
        .transpose()?;
    let line_san_raw: Option<String> = row.get(10)?;
    let line_san = line_san_raw
        .map(|s| s.split_ascii_whitespace().map(str::to_owned).collect())
        .unwrap_or_default();
    let created_at: i64 = row.get(11)?;
    let updated_at: i64 = row.get(12)?;
    Ok(NotebookEntry {
        id: row.get(0)?,
        kind,
        title: row.get(2)?,
        body: row.get(3)?,
        group: row.get(4)?,
        source: row.get(5)?,
        in_focus: in_focus != 0,
        archived: archived != 0,
        position_fen,
        orientation,
        line_san,
        created_at: created_at as f64,
        updated_at: updated_at as f64,
    })
}

fn ensure_focus_capacity(tx: &Connection) -> Result<(), StoreOpError<NotebookError>> {
    let focused: i64 = tx.query_row(
        "SELECT COUNT(*) FROM Entries WHERE Kind = 'principle' AND Archived = 0 AND InFocus = 1",
        [],
        |row| row.get(0),
    )?;
    if focused >= MAX_FOCUS_PRINCIPLES as i64 {
        return Err(StoreOpError::Domain(NotebookError::FocusLimit));
    }
    Ok(())
}

fn fetch_entry_by_id(conn: &Connection, id: &str) -> rusqlite::Result<Option<NotebookEntry>> {
    conn.query_row(
        "SELECT Id, Kind, Title, Body, GroupName, Source, InFocus, Archived, \
                PositionFen, Orientation, LineSan, CreatedAt, UpdatedAt \
         FROM Entries WHERE Id = ?1",
        params![id],
        row_to_entry,
    )
    .optional()
}

fn validate_id(id: &str) -> Result<(), NotebookError> {
    if id.is_empty() || id.chars().count() > MAX_ID_CHARS || id.chars().any(char::is_control) {
        return Err(NotebookError::InvalidInput);
    }
    Ok(())
}

fn validate_title(title: &str) -> Result<String, NotebookError> {
    let trimmed = title.trim();
    if trimmed.is_empty()
        || trimmed.chars().count() > MAX_TITLE_CHARS
        || trimmed.chars().any(char::is_control)
    {
        return Err(NotebookError::InvalidInput);
    }
    Ok(trimmed.to_owned())
}

fn validate_body(body: &str) -> Result<(), NotebookError> {
    if body.len() > MAX_BODY_BYTES || body.contains('\0') {
        return Err(NotebookError::InvalidInput);
    }
    Ok(())
}

fn validate_optional_short(
    value: &Option<String>,
    max_chars: usize,
) -> Result<Option<String>, NotebookError> {
    let Some(raw) = value.as_deref() else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.chars().count() > max_chars || trimmed.chars().any(char::is_control) {
        return Err(NotebookError::InvalidInput);
    }
    Ok(Some(trimmed.to_owned()))
}

struct ValidatedLessonFields {
    position_fen: Option<String>,
    orientation: Option<BoardOrientation>,
    line_san: Vec<String>,
}

fn validate_lesson_fields(
    kind: NotebookEntryKind,
    position_fen: &Option<String>,
    orientation: Option<BoardOrientation>,
    line_san: &[String],
) -> Result<ValidatedLessonFields, NotebookError> {
    if kind != NotebookEntryKind::Lesson {
        let has_position = position_fen
            .as_deref()
            .is_some_and(|raw| !raw.trim().is_empty());
        if has_position || orientation.is_some() || !line_san.is_empty() {
            return Err(NotebookError::InvalidInput);
        }
        return Ok(ValidatedLessonFields {
            position_fen: None,
            orientation: None,
            line_san: Vec::new(),
        });
    }

    let normalized_fen = match position_fen.as_deref() {
        None => None,
        Some(raw) => {
            if raw.chars().any(char::is_control) {
                return Err(NotebookError::InvalidInput);
            }
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                None
            } else if trimmed.chars().count() > MAX_POSITION_FEN_CHARS
                || !trimmed.bytes().all(|b| (0x20..=0x7e).contains(&b))
            {
                return Err(NotebookError::InvalidInput);
            } else {
                Some(trimmed.to_owned())
            }
        }
    };

    if normalized_fen.is_none() {
        if orientation.is_some() || !line_san.is_empty() {
            return Err(NotebookError::InvalidInput);
        }
        return Ok(ValidatedLessonFields {
            position_fen: None,
            orientation: None,
            line_san: Vec::new(),
        });
    }

    let resolved_orientation = Some(orientation.unwrap_or(BoardOrientation::White));

    if line_san.len() > MAX_LINE_MOVES {
        return Err(NotebookError::InvalidInput);
    }
    let mut validated_line = Vec::with_capacity(line_san.len());
    for raw_move in line_san {
        if raw_move.is_empty()
            || raw_move.chars().count() > MAX_LINE_MOVE_CHARS
            || !raw_move.bytes().all(|b| (0x21..=0x7e).contains(&b))
        {
            return Err(NotebookError::InvalidInput);
        }
        validated_line.push(raw_move.clone());
    }

    Ok(ValidatedLessonFields {
        position_fen: normalized_fen,
        orientation: resolved_orientation,
        line_san: validated_line,
    })
}

fn normalize_search(value: Option<&str>) -> Result<Option<String>, NotebookError> {
    let Some(raw) = value else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.chars().count() > MAX_SEARCH_CHARS || trimmed.contains('\0') {
        return Err(NotebookError::InvalidInput);
    }
    Ok(Some(trimmed.to_lowercase()))
}

fn build_search_text(title: &str, body: &str, group: Option<&str>, source: Option<&str>) -> String {
    let mut combined = String::with_capacity(
        title.len() + body.len() + group.map_or(0, str::len) + source.map_or(0, str::len) + 3,
    );
    combined.push_str(title);
    combined.push('\n');
    combined.push_str(body);
    combined.push('\n');
    if let Some(g) = group {
        combined.push_str(g);
    }
    combined.push('\n');
    if let Some(s) = source {
        combined.push_str(s);
    }
    combined.to_lowercase()
}

// ---------------------------------------------------------------------------
// Tauri commands
// ---------------------------------------------------------------------------

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_list_entries(
    query: NotebookListQuery,
    state: tauri::State<'_, AppState>,
) -> Result<NotebookListResult, NotebookError> {
    state.notebook.list_entries(query).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_create_entry(
    input: CreateNotebookEntryInput,
    state: tauri::State<'_, AppState>,
) -> Result<NotebookEntry, NotebookError> {
    state.notebook.create_entry(input).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_update_entry(
    input: UpdateNotebookEntryInput,
    state: tauri::State<'_, AppState>,
) -> Result<NotebookEntry, NotebookError> {
    state.notebook.update_entry(input).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_set_entry_archived(
    id: String,
    archived: bool,
    state: tauri::State<'_, AppState>,
) -> Result<NotebookEntry, NotebookError> {
    state.notebook.set_entry_archived(id, archived).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_set_principle_focus(
    id: String,
    in_focus: bool,
    state: tauri::State<'_, AppState>,
) -> Result<NotebookEntry, NotebookError> {
    state.notebook.set_principle_focus(id, in_focus).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_delete_entry(
    id: String,
    state: tauri::State<'_, AppState>,
) -> Result<(), NotebookError> {
    state.notebook.delete_entry(id).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_export_markdown(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<(), NotebookError> {
    let markdown = state.notebook.export_markdown().await?;
    workspace_commands::save_native_export(
        &app,
        &state.operations,
        "notebook_export_markdown",
        "notebook.md",
        "md",
        markdown.as_bytes(),
    )
    .await
    .map_err(map_native_export_error)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_damaged_status(
    state: tauri::State<'_, AppState>,
) -> Result<NotebookDamagedStatus, NotebookError> {
    state.notebook.damaged_status().await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_restore_backup(
    state: tauri::State<'_, AppState>,
) -> Result<(), NotebookError> {
    state.notebook.restore_backup().await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_start_empty(
    state: tauri::State<'_, AppState>,
) -> Result<(), NotebookError> {
    state.notebook.start_empty().await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        sync::atomic::{AtomicI64, Ordering},
    };

    use crate::db::sqlite_cancellation;

    fn test_clock(start: i64) -> ClockFn {
        let counter = Arc::new(AtomicI64::new(start));
        Arc::new(move || counter.fetch_add(1_000, Ordering::SeqCst))
    }

    fn make_store(dir: &tempfile::TempDir, locked: bool, max_entries: usize) -> Arc<NotebookStore> {
        NotebookStore::for_test(
            AppDataDir::for_test(dir.path()),
            locked,
            max_entries,
            test_clock(1_700_000_000_000),
        )
    }

    fn principle_input(title: &str) -> CreateNotebookEntryInput {
        CreateNotebookEntryInput {
            kind: NotebookEntryKind::Principle,
            title: title.into(),
            body: "Check forcing moves first.".into(),
            group: None,
            source: None,
            in_focus: false,
            position_fen: None,
            orientation: None,
            line_san: Vec::new(),
        }
    }

    fn note_input(title: &str) -> CreateNotebookEntryInput {
        CreateNotebookEntryInput {
            kind: NotebookEntryKind::Note,
            title: title.into(),
            body: "Free note body.".into(),
            group: None,
            source: None,
            in_focus: false,
            position_fen: None,
            orientation: None,
            line_san: Vec::new(),
        }
    }

    fn lesson_input(title: &str) -> CreateNotebookEntryInput {
        CreateNotebookEntryInput {
            kind: NotebookEntryKind::Lesson,
            title: title.into(),
            body: "Keep the bishop pair.".into(),
            group: None,
            source: None,
            in_focus: false,
            position_fen: Some("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1".into()),
            orientation: Some(BoardOrientation::Black),
            line_san: vec!["c5".into(), "Nf3".into()],
        }
    }

    fn update_input(id: String, title: &str) -> UpdateNotebookEntryInput {
        UpdateNotebookEntryInput {
            id,
            title: title.into(),
            body: String::new(),
            group: None,
            source: None,
            in_focus: false,
            position_fen: None,
            orientation: None,
            line_san: Vec::new(),
        }
    }

    fn default_query(kind: NotebookEntryKind) -> NotebookListQuery {
        NotebookListQuery {
            kind,
            include_archived: false,
            search: None,
            limit: MAX_PAGE_LIMIT,
            offset: 0,
        }
    }

    #[tokio::test]
    async fn unavailable_without_instance_lock_and_creates_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, false, MAX_ENTRIES);
        assert_eq!(
            store
                .list_entries(default_query(NotebookEntryKind::Principle))
                .await,
            Err(NotebookError::Unavailable)
        );
        assert_eq!(
            store.create_entry(principle_input("A")).await,
            Err(NotebookError::Unavailable)
        );
        assert!(!dir.path().join("coach").exists());
    }

    #[tokio::test]
    async fn validates_all_bounds_and_refusals() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, 2);

        // Empty / whitespace / too-long / control-char title
        assert_eq!(
            store.create_entry(principle_input("   ")).await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store
                .create_entry(principle_input(&"a".repeat(MAX_TITLE_CHARS + 1)))
                .await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store.create_entry(principle_input("line1\nline2")).await,
            Err(NotebookError::InvalidInput)
        );

        // Body > 16 KiB or NUL byte
        let mut big_body = principle_input("Big");
        big_body.body = "x".repeat(MAX_BODY_BYTES + 1);
        assert_eq!(
            store.create_entry(big_body).await,
            Err(NotebookError::InvalidInput)
        );
        let mut nul_body = principle_input("Nul");
        nul_body.body = "a\0b".into();
        assert_eq!(
            store.create_entry(nul_body).await,
            Err(NotebookError::InvalidInput)
        );

        // Group > 64 chars or control char
        let mut long_group = principle_input("G");
        long_group.group = Some("g".repeat(MAX_GROUP_CHARS + 1));
        assert_eq!(
            store.create_entry(long_group).await,
            Err(NotebookError::InvalidInput)
        );
        let mut ctrl_group = principle_input("G");
        ctrl_group.group = Some("bad\tgroup".into());
        assert_eq!(
            store.create_entry(ctrl_group).await,
            Err(NotebookError::InvalidInput)
        );

        // Source > 200 chars or control char
        let mut long_source = principle_input("S");
        long_source.source = Some("s".repeat(MAX_SOURCE_CHARS + 1));
        assert_eq!(
            store.create_entry(long_source).await,
            Err(NotebookError::InvalidInput)
        );
        let mut ctrl_source = principle_input("S");
        ctrl_source.source = Some("bad\nsource".into());
        assert_eq!(
            store.create_entry(ctrl_source).await,
            Err(NotebookError::InvalidInput)
        );

        // validate_id: empty, overlong, control char
        for bad_id in [
            String::new(),
            "i".repeat(MAX_ID_CHARS + 1),
            "bad\nid".into(),
        ] {
            assert_eq!(
                store.delete_entry(bad_id.clone()).await,
                Err(NotebookError::InvalidInput)
            );
            assert_eq!(
                store.set_entry_archived(bad_id.clone(), true).await,
                Err(NotebookError::InvalidInput)
            );
            assert_eq!(
                store.set_principle_focus(bad_id.clone(), true).await,
                Err(NotebookError::InvalidInput)
            );
            assert_eq!(
                store.update_entry(update_input(bad_id, "Valid")).await,
                Err(NotebookError::InvalidInput)
            );
        }

        // normalize_search: > MAX_SEARCH_CHARS and NUL
        assert_eq!(
            store
                .list_entries(NotebookListQuery {
                    search: Some("q".repeat(MAX_SEARCH_CHARS + 1)),
                    ..default_query(NotebookEntryKind::Principle)
                })
                .await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store
                .list_entries(NotebookListQuery {
                    search: Some("abc\0def".into()),
                    ..default_query(NotebookEntryKind::Principle)
                })
                .await,
            Err(NotebookError::InvalidInput)
        );

        // Note cannot be in focus
        let mut focused_note = note_input("N");
        focused_note.in_focus = true;
        assert_eq!(
            store.create_entry(focused_note).await,
            Err(NotebookError::InvalidInput)
        );

        // List limit 0 or > 200
        assert_eq!(
            store
                .list_entries(NotebookListQuery {
                    limit: 0,
                    ..default_query(NotebookEntryKind::Principle)
                })
                .await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store
                .list_entries(NotebookListQuery {
                    limit: MAX_PAGE_LIMIT + 1,
                    ..default_query(NotebookEntryKind::Principle)
                })
                .await,
            Err(NotebookError::InvalidInput)
        );

        // Full notebook cap
        store.create_entry(principle_input("One")).await.unwrap();
        store.create_entry(note_input("Two")).await.unwrap();
        assert_eq!(
            store.create_entry(principle_input("Three")).await,
            Err(NotebookError::Full)
        );
    }

    #[tokio::test]
    async fn crud_archive_restore_delete_and_not_found() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);

        let created = store
            .create_entry(CreateNotebookEntryInput {
                kind: NotebookEntryKind::Principle,
                title: "  Develop pieces  ".into(),
                body: "Before attacking.".into(),
                group: Some("  Opening  ".into()),
                source: Some("  Club game  ".into()),
                in_focus: true,
                position_fen: None,
                orientation: None,
                line_san: Vec::new(),
            })
            .await
            .unwrap();
        assert_eq!(created.title, "Develop pieces");
        assert_eq!(created.group.as_deref(), Some("Opening"));
        assert_eq!(created.source.as_deref(), Some("Club game"));
        assert!(created.in_focus);
        assert!(!created.archived);
        assert_eq!(created.created_at, created.updated_at);

        // Update
        let updated = store
            .update_entry(UpdateNotebookEntryInput {
                id: created.id.clone(),
                title: "Develop before attacking".into(),
                body: "Castle early.".into(),
                group: Some("   ".into()), // whitespace normalizes to None
                source: None,
                in_focus: true,
                position_fen: None,
                orientation: None,
                line_san: Vec::new(),
            })
            .await
            .unwrap();
        assert_eq!(updated.title, "Develop before attacking");
        assert_eq!(updated.group, None);
        assert_eq!(updated.source, None);
        assert!(updated.updated_at > created.updated_at);

        // Archive clears focus
        let archived = store
            .set_entry_archived(created.id.clone(), true)
            .await
            .unwrap();
        assert!(archived.archived);
        assert!(!archived.in_focus);

        // Cannot focus while archived
        assert_eq!(
            store.set_principle_focus(created.id.clone(), true).await,
            Err(NotebookError::InvalidInput)
        );

        // Hidden by default, visible with include_archived
        let active_list = store
            .list_entries(default_query(NotebookEntryKind::Principle))
            .await
            .unwrap();
        assert_eq!(active_list.entries.len(), 0);
        assert_eq!(active_list.total, 0);

        let with_archived = store
            .list_entries(NotebookListQuery {
                include_archived: true,
                ..default_query(NotebookEntryKind::Principle)
            })
            .await
            .unwrap();
        assert_eq!(with_archived.entries.len(), 1);
        assert_eq!(with_archived.entries[0].id, created.id);

        // Restore (remains unfocused)
        let restored = store
            .set_entry_archived(created.id.clone(), false)
            .await
            .unwrap();
        assert!(!restored.archived);
        assert!(!restored.in_focus);

        // Delete
        store.delete_entry(created.id.clone()).await.unwrap();
        assert_eq!(
            store.delete_entry(created.id.clone()).await,
            Err(NotebookError::NotFound)
        );
        assert_eq!(
            store.set_entry_archived(created.id, true).await,
            Err(NotebookError::NotFound)
        );
    }

    #[tokio::test]
    async fn focus_limit_and_archiving_clears_slot() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);

        let mut ids = Vec::new();
        for i in 1..=5 {
            let mut input = principle_input(&format!("P{i}"));
            input.in_focus = true;
            let entry = store.create_entry(input).await.unwrap();
            ids.push(entry.id);
        }

        // 6th focused principle on create -> FocusLimit
        let mut sixth = principle_input("P6");
        sixth.in_focus = true;
        assert_eq!(
            store.create_entry(sixth).await,
            Err(NotebookError::FocusLimit)
        );

        // Create 6th unfocused, then try focusing -> FocusLimit
        let p6 = store.create_entry(principle_input("P6")).await.unwrap();
        assert_eq!(
            store.set_principle_focus(p6.id.clone(), true).await,
            Err(NotebookError::FocusLimit)
        );

        // Updating an already-focused principle keeps focus
        store
            .update_entry(UpdateNotebookEntryInput {
                id: ids[0].clone(),
                title: "P1 edited".into(),
                body: "Updated".into(),
                group: None,
                source: None,
                in_focus: true,
                position_fen: None,
                orientation: None,
                line_san: Vec::new(),
            })
            .await
            .unwrap();

        // Archiving one focused principle frees a focus slot
        let archived = store
            .set_entry_archived(ids[0].clone(), true)
            .await
            .unwrap();
        assert!(!archived.in_focus);
        let focused_p6 = store
            .set_principle_focus(p6.id.clone(), true)
            .await
            .unwrap();
        assert!(focused_p6.in_focus);

        // Note cannot be focused via set_principle_focus
        let note = store.create_entry(note_input("A note")).await.unwrap();
        assert_eq!(
            store.set_principle_focus(note.id.clone(), true).await,
            Err(NotebookError::InvalidInput)
        );

        // update_entry domain errors: NotFound, focus on note, focus on archived principle, 6th focus
        assert_eq!(
            store
                .update_entry(update_input("does-not-exist".into(), "Missing"))
                .await,
            Err(NotebookError::NotFound)
        );
        assert_eq!(
            store
                .update_entry(UpdateNotebookEntryInput {
                    in_focus: true,
                    ..update_input(note.id, "Note focused")
                })
                .await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store
                .update_entry(UpdateNotebookEntryInput {
                    in_focus: true,
                    ..update_input(ids[0].clone(), "Archived focused")
                })
                .await,
            Err(NotebookError::InvalidInput)
        );
        // Currently 5 principles are in focus (ids[1..=4] + p6); focusing an unfocused 6th via update_entry fails
        let p7 = store.create_entry(principle_input("P7")).await.unwrap();
        assert_eq!(
            store
                .update_entry(UpdateNotebookEntryInput {
                    in_focus: true,
                    ..update_input(p7.id, "P7 focused")
                })
                .await,
            Err(NotebookError::FocusLimit)
        );
    }

    #[tokio::test]
    async fn listing_order_paging_totals_counts_groups_and_unicode_search() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);

        // Create in deliberate order so UpdatedAt differs monotonically:
        // 1. Group "Endgame", not focused
        let mut e1 = principle_input("Rook activity");
        e1.group = Some("Endgame".into());
        let p_endgame = store.create_entry(e1).await.unwrap();

        // 2. Ungrouped, not focused (older)
        let p_ungrouped_old = store
            .create_entry(principle_input("Blunder check"))
            .await
            .unwrap();

        // 3. Group "Calculation", not focused
        let mut e3 = principle_input("Übersicht behalten");
        e3.group = Some("Calculation".into());
        e3.body = "Ändere den Plan bei 100% Taktik_Check.".into();
        let p_calc = store.create_entry(e3).await.unwrap();

        // 4. Ungrouped, not focused (newer)
        let p_ungrouped_new = store
            .create_entry(principle_input("King safety"))
            .await
            .unwrap();

        // 5. Group "Endgame", IN FOCUS
        let mut e5 = principle_input("Activate the king");
        e5.group = Some("Endgame".into());
        e5.in_focus = true;
        let p_focus = store.create_entry(e5).await.unwrap();

        // 6. A note with its own group
        let mut n1 = note_input("Match reflection");
        n1.group = Some("Tournaments".into());
        n1.source = Some("Дмитрий".into());
        store.create_entry(n1).await.unwrap();

        let page1 = store
            .list_entries(NotebookListQuery {
                kind: NotebookEntryKind::Principle,
                include_archived: false,
                search: None,
                limit: 3,
                offset: 0,
            })
            .await
            .unwrap();
        assert_eq!(page1.total, 5);
        assert_eq!(
            page1.counts,
            NotebookKindCounts {
                principles: 5,
                lessons: 0,
                notes: 1
            }
        );
        assert_eq!(page1.focus_count, 1);
        assert_eq!(page1.groups, vec!["Calculation", "Endgame", "Tournaments"]);
        // Order: focus first, then ungrouped (newest first), then groups alphabetically
        assert_eq!(
            page1
                .entries
                .iter()
                .map(|e| e.id.as_str())
                .collect::<Vec<_>>(),
            vec![
                p_focus.id.as_str(),
                p_ungrouped_new.id.as_str(),
                p_ungrouped_old.id.as_str(),
            ]
        );

        let page2 = store
            .list_entries(NotebookListQuery {
                kind: NotebookEntryKind::Principle,
                include_archived: false,
                search: None,
                limit: 3,
                offset: 3,
            })
            .await
            .unwrap();
        assert_eq!(
            page2
                .entries
                .iter()
                .map(|e| e.id.as_str())
                .collect::<Vec<_>>(),
            vec![p_calc.id.as_str(), p_endgame.id.as_str()]
        );

        // Non-ASCII case-insensitive search (Ü/ü, Ä/ä) and literal % / _
        let found_umlaut = store
            .list_entries(NotebookListQuery {
                search: Some("übersicht".into()),
                ..default_query(NotebookEntryKind::Principle)
            })
            .await
            .unwrap();
        assert_eq!(found_umlaut.entries.len(), 1);
        assert_eq!(found_umlaut.entries[0].id, p_calc.id);

        let found_percent = store
            .list_entries(NotebookListQuery {
                search: Some("100% taktik_check".into()),
                ..default_query(NotebookEntryKind::Principle)
            })
            .await
            .unwrap();
        assert_eq!(found_percent.entries.len(), 1);
        assert_eq!(found_percent.entries[0].id, p_calc.id);

        // `%` does not act as a wildcard matching everything
        let percent_only = store
            .list_entries(NotebookListQuery {
                search: Some("%".into()),
                ..default_query(NotebookEntryKind::Principle)
            })
            .await
            .unwrap();
        assert_eq!(percent_only.entries.len(), 1);

        // Non-ASCII Cyrillic search against source field
        let found_cyrillic = store
            .list_entries(NotebookListQuery {
                search: Some("дмитрий".into()),
                ..default_query(NotebookEntryKind::Note)
            })
            .await
            .unwrap();
        assert_eq!(found_cyrillic.entries.len(), 1);
    }

    async fn assert_all_commands_return(store: &Arc<NotebookStore>, expected: NotebookError) {
        assert_eq!(
            store
                .list_entries(default_query(NotebookEntryKind::Principle))
                .await,
            Err(expected)
        );
        assert_eq!(
            store.create_entry(principle_input("Title")).await,
            Err(expected)
        );
        assert_eq!(
            store
                .update_entry(update_input("any-id".into(), "Title"))
                .await,
            Err(expected)
        );
        assert_eq!(
            store.set_entry_archived("any-id".into(), true).await,
            Err(expected)
        );
        assert_eq!(
            store.set_principle_focus("any-id".into(), true).await,
            Err(expected)
        );
        assert_eq!(store.delete_entry("any-id".into()).await, Err(expected));
    }

    #[tokio::test]
    async fn unopenable_directory_and_garbage_file_stay_untouched_and_answer_damaged() {
        // 1. Directory named `notebook.db3` (cross-platform unopenable fixture)
        let dir1 = tempfile::tempdir().unwrap();
        let blocker = dir1.path().join("coach").join("notebook.db3");
        fs::create_dir_all(&blocker).unwrap();
        let store1 = make_store(&dir1, true, MAX_ENTRIES);
        assert_all_commands_return(&store1, NotebookError::Damaged).await;
        assert!(blocker.is_dir(), "directory fixture must not be removed");

        // 2. Garbage bytes at `notebook.db3`
        let dir2 = tempfile::tempdir().unwrap();
        let coach_dir = dir2.path().join("coach");
        fs::create_dir_all(&coach_dir).unwrap();
        let db_path = coach_dir.join("notebook.db3");
        let original = b"not a valid sqlite notebook file at all".to_vec();
        fs::write(&db_path, &original).unwrap();
        let store2 = make_store(&dir2, true, MAX_ENTRIES);
        assert_all_commands_return(&store2, NotebookError::Damaged).await;
        assert_eq!(
            fs::read(&db_path).unwrap(),
            original,
            "damaged file must remain byte-identical"
        );
    }

    #[tokio::test]
    async fn failed_integrity_check_leaves_file_byte_identical_and_answers_damaged() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        for i in 0..20 {
            store
                .create_entry(principle_input(&format!("Entry {i}")))
                .await
                .unwrap();
        }
        store.shutdown().await;

        let db_path = dir.path().join("coach").join("notebook.db3");
        let mut bytes = fs::read(&db_path).unwrap();
        assert!(bytes.len() >= 8192);
        for byte in &mut bytes[4096..4128] {
            *byte = 0xff;
        }
        fs::write(&db_path, &bytes).unwrap();

        let reopened = make_store(&dir, true, MAX_ENTRIES);
        assert_all_commands_return(&reopened, NotebookError::Damaged).await;
        assert_eq!(
            fs::read(&db_path).unwrap(),
            bytes,
            "corrupted file must remain byte-identical"
        );
    }

    #[tokio::test]
    async fn newer_schema_version_leaves_file_byte_identical_and_answers_too_new() {
        let dir = tempfile::tempdir().unwrap();
        let coach_dir = dir.path().join("coach");
        fs::create_dir_all(&coach_dir).unwrap();
        let db_path = coach_dir.join("notebook.db3");
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch("PRAGMA user_version = 2; CREATE TABLE Entries(Id TEXT);")
                .unwrap();
        }
        let original = fs::read(&db_path).unwrap();

        let store = make_store(&dir, true, MAX_ENTRIES);
        assert_all_commands_return(&store, NotebookError::TooNew).await;
        assert_eq!(
            fs::read(&db_path).unwrap(),
            original,
            "too-new file must remain byte-identical"
        );
    }

    #[tokio::test]
    async fn in_flight_cancellation_and_shutdown_behave_cleanly() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        store.create_entry(principle_input("Seed")).await.unwrap();

        let res: Result<(), NotebookError> = store
            .run_db("in_flight_cancel", |open, _, cancel| {
                let _guard = sqlite_cancellation::cancel_on_scoped_callback(cancel.clone(), 1);
                let mut stmt = open.connection.prepare(
                    "WITH RECURSIVE cnt(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM cnt WHERE x < 100000) \
                     SELECT COUNT(*) FROM cnt",
                )?;
                let _count: i64 = stmt.query_row([], |r| r.get(0))?;
                Ok(())
            })
            .await;
        assert_eq!(res, Err(NotebookError::Cancelled));
        assert_eq!(store.store.lock_inner().consecutive_failures, 0);
        assert_eq!(store.store.lock_inner().state, StoreLifecycle::Ready);

        // Shutdown cancels the shutdown token and drops the open connection
        store.shutdown().await;
        assert_eq!(store.store.lock_inner().state, StoreLifecycle::Unavailable);
        assert!(store.store.lock_inner().open.is_none());
        assert_eq!(
            store
                .list_entries(default_query(NotebookEntryKind::Principle))
                .await,
            Err(NotebookError::Cancelled)
        );
    }

    #[tokio::test]
    async fn three_consecutive_storage_failures_close_store_while_domain_errors_do_not_count() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        store.create_entry(principle_input("Seed")).await.unwrap();

        // 2 runtime storage failures
        for _ in 0..2 {
            let err: Result<(), NotebookError> = store
                .run_db("test_fail", |open, _, _| {
                    open.connection.execute("SELECT * FROM NoSuchTable", [])?;
                    Ok(())
                })
                .await;
            assert_eq!(err, Err(NotebookError::Storage));
        }
        assert_eq!(store.store.lock_inner().consecutive_failures, 2);

        // A domain error does not trip the 3rd strike
        assert_eq!(
            store.delete_entry("missing-id".into()).await,
            Err(NotebookError::NotFound)
        );
        assert_eq!(store.store.lock_inner().consecutive_failures, 2);

        // A success resets the counter
        store
            .list_entries(default_query(NotebookEntryKind::Principle))
            .await
            .unwrap();
        assert_eq!(store.store.lock_inner().consecutive_failures, 0);

        // 3 consecutive storage failures close the store for the run
        for _ in 0..3 {
            let err: Result<(), NotebookError> = store
                .run_db("test_fail", |open, _, _| {
                    open.connection.execute("SELECT * FROM NoSuchTable", [])?;
                    Ok(())
                })
                .await;
            assert_eq!(err, Err(NotebookError::Storage));
        }
        assert_eq!(
            store
                .list_entries(default_query(NotebookEntryKind::Principle))
                .await,
            Err(NotebookError::Unavailable)
        );
    }

    #[tokio::test]
    async fn lesson_crud_and_native_bounds_validation() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);

        // Create lesson with position, orientation, and line
        let created = store
            .create_entry(lesson_input("Sicilian idea"))
            .await
            .unwrap();
        assert_eq!(created.kind, NotebookEntryKind::Lesson);
        assert_eq!(
            created.position_fen.as_deref(),
            Some("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1")
        );
        assert_eq!(created.orientation, Some(BoardOrientation::Black));
        assert_eq!(created.line_san, vec!["c5", "Nf3"]);

        // Create lesson without position (optional)
        let text_only = store
            .create_entry(CreateNotebookEntryInput {
                kind: NotebookEntryKind::Lesson,
                title: "Text-only lesson".into(),
                body: "No board attached yet.".into(),
                group: Some("Endgame".into()),
                source: None,
                in_focus: false,
                position_fen: Some("   ".into()),
                orientation: None,
                line_san: Vec::new(),
            })
            .await
            .unwrap();
        assert_eq!(text_only.position_fen, None);
        assert_eq!(text_only.orientation, None);
        assert!(text_only.line_san.is_empty());

        // Default orientation to White when position is set and orientation omitted
        let default_white = store
            .create_entry(CreateNotebookEntryInput {
                orientation: None,
                line_san: Vec::new(),
                ..lesson_input("White default")
            })
            .await
            .unwrap();
        assert_eq!(default_white.orientation, Some(BoardOrientation::White));

        // Listing lessons updates counts and returns stored position/line
        let listed = store
            .list_entries(default_query(NotebookEntryKind::Lesson))
            .await
            .unwrap();
        assert_eq!(listed.total, 3);
        assert_eq!(
            listed.counts,
            NotebookKindCounts {
                principles: 0,
                lessons: 3,
                notes: 0,
            }
        );
        let found = listed.entries.iter().find(|e| e.id == created.id).unwrap();
        assert_eq!(found.line_san, vec!["c5", "Nf3"]);

        // Update lesson position, orientation, and line; then clear them
        let updated = store
            .update_entry(UpdateNotebookEntryInput {
                id: created.id.clone(),
                title: "Sicilian updated".into(),
                body: "Updated note.".into(),
                group: None,
                source: Some("Club rapid".into()),
                in_focus: false,
                position_fen: Some(
                    "rnbqkbnr/pp1ppppp/8/2p5/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2".into(),
                ),
                orientation: Some(BoardOrientation::White),
                line_san: vec!["d6".into(), "d4".into(), "cxd4".into()],
            })
            .await
            .unwrap();
        assert_eq!(updated.orientation, Some(BoardOrientation::White));
        assert_eq!(updated.line_san, vec!["d6", "d4", "cxd4"]);

        let cleared = store
            .update_entry(UpdateNotebookEntryInput {
                id: created.id.clone(),
                title: "Sicilian cleared".into(),
                body: String::new(),
                group: None,
                source: None,
                in_focus: false,
                position_fen: None,
                orientation: None,
                line_san: Vec::new(),
            })
            .await
            .unwrap();
        assert_eq!(cleared.position_fen, None);
        assert_eq!(cleared.orientation, None);
        assert!(cleared.line_san.is_empty());

        // Lesson cannot be in focus
        let mut focused_lesson = lesson_input("Focused lesson");
        focused_lesson.in_focus = true;
        assert_eq!(
            store.create_entry(focused_lesson).await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store.set_principle_focus(created.id.clone(), true).await,
            Err(NotebookError::InvalidInput)
        );

        // Principles and notes reject lesson fields
        let mut principle_with_pos = principle_input("Bad principle");
        principle_with_pos.position_fen =
            Some("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1".into());
        assert_eq!(
            store.create_entry(principle_with_pos).await,
            Err(NotebookError::InvalidInput)
        );
        let mut note_with_line = note_input("Bad note");
        note_with_line.line_san = vec!["e4".into()];
        assert_eq!(
            store.create_entry(note_with_line).await,
            Err(NotebookError::InvalidInput)
        );
        let p = store.create_entry(principle_input("P")).await.unwrap();
        assert_eq!(
            store
                .update_entry(UpdateNotebookEntryInput {
                    orientation: Some(BoardOrientation::White),
                    ..update_input(p.id, "P")
                })
                .await,
            Err(NotebookError::InvalidInput)
        );

        // Lesson rejects orientation or line without position
        assert_eq!(
            store
                .create_entry(CreateNotebookEntryInput {
                    position_fen: None,
                    orientation: Some(BoardOrientation::Black),
                    line_san: Vec::new(),
                    ..lesson_input("No pos orientation")
                })
                .await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store
                .create_entry(CreateNotebookEntryInput {
                    position_fen: None,
                    orientation: None,
                    line_san: vec!["e4".into()],
                    ..lesson_input("No pos line")
                })
                .await,
            Err(NotebookError::InvalidInput)
        );

        // Position bounds: > 128 chars, control char, non-ASCII
        for bad_fen in [
            "a".repeat(MAX_POSITION_FEN_CHARS + 1),
            "8/8/8/8/8/8/8/8\nw - - 0 1".into(),
            "8/8/8/8/8/8/8/♔ w - - 0 1".into(),
        ] {
            let mut input = lesson_input("Bad FEN");
            input.position_fen = Some(bad_fen);
            assert_eq!(
                store.create_entry(input).await,
                Err(NotebookError::InvalidInput)
            );
        }

        // Line bounds: > 40 moves, empty move, move > 12 chars, whitespace/control/non-ASCII in move
        let mut too_many = lesson_input("Too many moves");
        too_many.line_san = vec!["e4".into(); MAX_LINE_MOVES + 1];
        assert_eq!(
            store.create_entry(too_many).await,
            Err(NotebookError::InvalidInput)
        );
        for bad_move in [
            String::new(),
            "   ".into(),
            "a".repeat(MAX_LINE_MOVE_CHARS + 1),
            "e4 e5".into(),
            "Nf3\n".into(),
            "♘f3".into(),
        ] {
            let mut input = lesson_input("Bad move");
            input.line_san = vec![bad_move];
            assert_eq!(
                store.create_entry(input).await,
                Err(NotebookError::InvalidInput)
            );
        }
    }

    fn controllable_local_clock(
        initial: NaiveDateTime,
    ) -> (Arc<std::sync::Mutex<NaiveDateTime>>, LocalDateTimeFn) {
        let cell = Arc::new(std::sync::Mutex::new(initial));
        let reader = Arc::clone(&cell);
        let clock: LocalDateTimeFn = Arc::new(move || *reader.lock().unwrap());
        (cell, clock)
    }

    fn ymd_hms(y: i32, m: u32, d: u32, h: u32, min: u32, s: u32) -> NaiveDateTime {
        NaiveDate::from_ymd_opt(y, m, d)
            .and_then(|date| date.and_hms_opt(h, min, s))
            .unwrap()
    }

    #[tokio::test]
    async fn daily_backup_runs_once_per_day_after_validation_before_write_rotates_and_preserves_foreign_files(
    ) {
        let dir = tempfile::tempdir().unwrap();
        let (local_cell, local_clock) = controllable_local_clock(ymd_hms(2026, 11, 1, 9, 0, 0));
        let store = NotebookStore::for_test_with_local_clock(
            AppDataDir::for_test(dir.path()),
            true,
            MAX_ENTRIES,
            test_clock(1_700_000_000_000),
            local_clock,
        );

        let backups_dir = dir.path().join("coach").join("backups");

        // Failed validation must NOT trigger a daily backup.
        assert_eq!(
            store.create_entry(principle_input("   ")).await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store.delete_entry("does-not-exist".into()).await,
            Err(NotebookError::NotFound)
        );
        assert!(
            !backups_dir.exists(),
            "failed validation must not create backups"
        );

        // First validated write on 2026-11-01 creates backup of pre-write state (0 entries).
        store
            .create_entry(principle_input("Day 1 first"))
            .await
            .unwrap();
        let day1_backup = backups_dir.join("notebook-20261101.db3");
        assert!(day1_backup.exists());

        // Check backup captures pre-write state (0 rows).
        {
            let conn = Connection::open(&day1_backup).unwrap();
            let count: i64 = conn
                .query_row("SELECT COUNT(*) FROM Entries", [], |r| r.get(0))
                .unwrap();
            assert_eq!(count, 0, "backup must capture pre-write state");
        }

        // Place foreign files in backups/ — rotation must never touch them.
        let foreign_txt = backups_dir.join("notes.txt");
        let foreign_near = backups_dir.join("notebook-20261101.db3.bak");
        let foreign_bad_date = backups_dir.join("notebook-99999999.db3");
        fs::write(&foreign_txt, b"keep me").unwrap();
        fs::write(&foreign_near, b"keep me too").unwrap();
        fs::write(&foreign_bad_date, b"not a valid date").unwrap();

        // Second write on the same day does NOT overwrite the day's backup.
        let day1_bytes = fs::read(&day1_backup).unwrap();
        store
            .create_entry(principle_input("Day 1 second"))
            .await
            .unwrap();
        assert_eq!(fs::read(&day1_backup).unwrap(), day1_bytes);

        // Advance through days 2..=9 (total 9 days -> keeps newest 7: Nov 3..Nov 9).
        for day in 2..=9u32 {
            *local_cell.lock().unwrap() = ymd_hms(2026, 11, day, 10, 0, 0);
            store
                .create_entry(principle_input(&format!("Day {day}")))
                .await
                .unwrap();
        }

        assert!(!backups_dir.join("notebook-20261101.db3").exists());
        assert!(!backups_dir.join("notebook-20261102.db3").exists());
        for day in 3..=9u32 {
            assert!(
                backups_dir
                    .join(format!("notebook-2026110{day}.db3"))
                    .exists(),
                "expected day {day} backup to be retained"
            );
        }
        assert!(foreign_txt.exists());
        assert!(foreign_near.exists());
        assert!(foreign_bad_date.exists());

        // Newest backup date is reported in list_entries.
        let listed = store
            .list_entries(default_query(NotebookEntryKind::Principle))
            .await
            .unwrap();
        assert_eq!(listed.latest_backup_date.as_deref(), Some("2026-11-09"));
    }

    #[tokio::test]
    async fn failed_backup_does_not_block_writes_or_count_as_storage_failure_and_retries_next_day()
    {
        let dir = tempfile::tempdir().unwrap();
        let (local_cell, local_clock) = controllable_local_clock(ymd_hms(2026, 11, 10, 8, 0, 0));
        let store = NotebookStore::for_test_with_local_clock(
            AppDataDir::for_test(dir.path()),
            true,
            MAX_ENTRIES,
            test_clock(1_700_000_000_000),
            local_clock,
        );

        // Block `backups` directory creation with a regular file (cross-platform).
        let coach_dir = dir.path().join("coach");
        fs::create_dir_all(&coach_dir).unwrap();
        let blocker = coach_dir.join("backups");
        fs::write(&blocker, b"blocks directory creation").unwrap();

        // Multiple writes on 2026-11-10 succeed even though backup fails; store stays Ready
        // (failed backups do not count toward the 3-failure unavailable threshold).
        for i in 0..4 {
            store
                .create_entry(principle_input(&format!("Write {i}")))
                .await
                .unwrap();
        }
        assert_eq!(store.store.lock_inner().consecutive_failures, 0);
        assert_eq!(store.store.lock_inner().state, StoreLifecycle::Ready);

        // Remove the blocker on the same day: still not retried until next local calendar day.
        fs::remove_file(&blocker).unwrap();
        store
            .create_entry(principle_input("Same day"))
            .await
            .unwrap();
        assert!(!blocker.exists(), "must not retry backup on the same day");

        // Advance to next local calendar day: backup is retried and succeeds.
        *local_cell.lock().unwrap() = ymd_hms(2026, 11, 11, 8, 0, 0);
        store
            .create_entry(principle_input("Next day"))
            .await
            .unwrap();
        assert!(blocker.join("notebook-20261111.db3").exists());
    }

    #[tokio::test]
    async fn restore_picks_newest_valid_backup_skipping_broken_and_preserves_damaged_with_side_files(
    ) {
        let dir = tempfile::tempdir().unwrap();
        let (local_cell, local_clock) = controllable_local_clock(ymd_hms(2026, 11, 1, 10, 0, 0));
        let store = NotebookStore::for_test_with_local_clock(
            AppDataDir::for_test(dir.path()),
            true,
            MAX_ENTRIES,
            test_clock(1_700_000_000_000),
            local_clock,
        );

        // Day 1: create entry "Alpha".
        store.create_entry(principle_input("Alpha")).await.unwrap();
        // Day 2: create entry "Beta" -> creates backup of Day 1 (has "Alpha").
        *local_cell.lock().unwrap() = ymd_hms(2026, 11, 2, 10, 0, 0);
        store.create_entry(principle_input("Beta")).await.unwrap();
        // Day 3: create entry "Gamma" -> creates backup of Day 2 (has "Alpha", "Beta").
        *local_cell.lock().unwrap() = ymd_hms(2026, 11, 3, 10, 0, 0);
        store.create_entry(principle_input("Gamma")).await.unwrap();

        // Close handles before corrupting notebook.db3 (required on Windows).
        store.shutdown().await;

        let coach_dir = dir.path().join("coach");
        let backups_dir = coach_dir.join("backups");
        // Corrupt the newest backup (2026-11-03) and add an even newer too-new backup (2026-11-04).
        fs::write(backups_dir.join("notebook-20261103.db3"), b"corrupt backup").unwrap();
        {
            let future_conn = Connection::open(backups_dir.join("notebook-20261104.db3")).unwrap();
            future_conn
                .execute_batch("PRAGMA user_version = 99;")
                .unwrap();
        }

        // Corrupt main notebook.db3.
        let main_path = coach_dir.join("notebook.db3");
        let wal_path = coach_dir.join("notebook.db3-wal");
        let shm_path = coach_dir.join("notebook.db3-shm");
        let journal_path = coach_dir.join("notebook.db3-journal");
        let damaged_bytes = b"not a valid sqlite database".to_vec();
        fs::write(&main_path, &damaged_bytes).unwrap();

        // Fresh store sees Damaged.
        let (local_cell2, local_clock2) =
            controllable_local_clock(ymd_hms(2026, 11, 5, 14, 30, 45));
        let store2 = NotebookStore::for_test_with_local_clock(
            AppDataDir::for_test(dir.path()),
            true,
            MAX_ENTRIES,
            test_clock(1_700_000_100_000),
            local_clock2,
        );
        assert_eq!(
            store2
                .list_entries(default_query(NotebookEntryKind::Principle))
                .await,
            Err(NotebookError::Damaged)
        );

        // Place SQLite side files alongside the damaged main file for recovery quarantine.
        fs::write(&wal_path, b"wal-bytes").unwrap();
        fs::write(&shm_path, b"shm-bytes").unwrap();
        fs::write(&journal_path, b"journal-bytes").unwrap();

        // damaged_status skips broken 2026-11-03 and future 2026-11-04, picks 2026-11-02!
        let status = store2.damaged_status().await.unwrap();
        assert_eq!(status.restorable_backup_date.as_deref(), Some("2026-11-02"));

        // Restore succeeds and moves damaged files to Windows-safe names (no ':').
        store2.restore_backup().await.unwrap();
        let expected_damaged = "notebook.damaged-20261105-143045.db3";
        assert!(!expected_damaged.contains(':'));
        assert_eq!(
            fs::read(coach_dir.join(expected_damaged)).unwrap(),
            damaged_bytes
        );
        assert_eq!(
            fs::read(coach_dir.join(format!("{expected_damaged}-wal"))).unwrap(),
            b"wal-bytes"
        );
        assert_eq!(
            fs::read(coach_dir.join(format!("{expected_damaged}-shm"))).unwrap(),
            b"shm-bytes"
        );
        assert_eq!(
            fs::read(coach_dir.join(format!("{expected_damaged}-journal"))).unwrap(),
            b"journal-bytes"
        );

        // Restored notebook has "Alpha" from the 2026-11-02 backup.
        let listed = store2
            .list_entries(default_query(NotebookEntryKind::Principle))
            .await
            .unwrap();
        let titles: Vec<&str> = listed.entries.iter().map(|e| e.title.as_str()).collect();
        assert_eq!(titles, vec!["Alpha"]);

        // Recovery is refused once healthy.
        let _ = local_cell2;
        assert_eq!(
            store2.restore_backup().await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(store2.start_empty().await, Err(NotebookError::InvalidInput));
    }

    #[tokio::test]
    async fn start_empty_preserves_damaged_and_recovery_rollback_restores_original_on_failure() {
        let dir = tempfile::tempdir().unwrap();
        let coach_dir = dir.path().join("coach");
        fs::create_dir_all(&coach_dir).unwrap();
        let main_path = coach_dir.join("notebook.db3");
        let wal_path = coach_dir.join("notebook.db3-wal");
        fs::write(&main_path, b"corrupt-main").unwrap();

        let (_cell, local_clock) = controllable_local_clock(ymd_hms(2026, 11, 6, 9, 15, 0));
        let store = NotebookStore::for_test_with_local_clock(
            AppDataDir::for_test(dir.path()),
            true,
            MAX_ENTRIES,
            test_clock(1_700_000_000_000),
            local_clock,
        );
        assert_eq!(
            store
                .list_entries(default_query(NotebookEntryKind::Principle))
                .await,
            Err(NotebookError::Damaged)
        );
        fs::write(&wal_path, b"corrupt-wal").unwrap();
        assert_eq!(
            store.damaged_status().await.unwrap().restorable_backup_date,
            None
        );
        assert_eq!(store.restore_backup().await, Err(NotebookError::NotFound));

        // 1. Injected rename failure on the 2nd leaf exercises production `rollback_moved_files`.
        store.set_recovery_fault(Some(RecoveryFault::FailRenameAt(1)));
        assert_eq!(store.start_empty().await, Err(NotebookError::Storage));
        assert_eq!(fs::read(&main_path).unwrap(), b"corrupt-main");
        assert_eq!(fs::read(&wal_path).unwrap(), b"corrupt-wal");
        assert!(!coach_dir
            .join("notebook.damaged-20261106-091500.db3")
            .exists());
        assert_eq!(store.store.lock_inner().state, StoreLifecycle::Damaged);

        // 2. Injected replacement failure after creating a partial `notebook.db3` exercises
        // production `remove_partial_notebook_files` + `rollback_moved_files`.
        store.set_recovery_fault(Some(RecoveryFault::FailReplacementAfterPartialCreate));
        assert_eq!(store.start_empty().await, Err(NotebookError::Storage));
        assert_eq!(fs::read(&main_path).unwrap(), b"corrupt-main");
        assert_eq!(fs::read(&wal_path).unwrap(), b"corrupt-wal");
        assert!(!coach_dir
            .join("notebook.damaged-20261106-091500.db3")
            .exists());
        assert_eq!(store.store.lock_inner().state, StoreLifecycle::Damaged);

        // 3. Normal start_empty succeeds, keeps damaged files, and opens an empty notebook.
        store.start_empty().await.unwrap();
        assert_eq!(
            fs::read(coach_dir.join("notebook.damaged-20261106-091500.db3")).unwrap(),
            b"corrupt-main"
        );
        assert_eq!(
            fs::read(coach_dir.join("notebook.damaged-20261106-091500.db3-wal")).unwrap(),
            b"corrupt-wal"
        );
        let listed = store
            .list_entries(default_query(NotebookEntryKind::Principle))
            .await
            .unwrap();
        assert_eq!(listed.total, 0);
    }

    #[tokio::test]
    async fn hot_rollback_journal_recovers_ready_and_keeps_committed_entries() {
        let src_dir = tempfile::tempdir().unwrap();
        let src_store = make_store(&src_dir, true, MAX_ENTRIES);
        src_store
            .create_entry(principle_input("Committed before crash"))
            .await
            .unwrap();
        src_store.shutdown().await;

        let src_coach = src_dir.path().join("coach");
        let src_db = src_coach.join("notebook.db3");
        let src_journal = src_coach.join("notebook.db3-journal");

        // Open a separate connection with a tiny cache so an uncommitted write transaction spills
        // dirty pages into a real hot rollback journal on disk.
        let dst_dir = tempfile::tempdir().unwrap();
        let dst_coach = dst_dir.path().join("coach");
        fs::create_dir_all(&dst_coach).unwrap();
        {
            let writer = Connection::open(&src_db).unwrap();
            writer
                .execute_batch("PRAGMA journal_mode=DELETE; PRAGMA cache_size=1; BEGIN IMMEDIATE;")
                .unwrap();
            let filler = "x".repeat(2048);
            for i in 0..80 {
                writer
                    .execute(
                        "INSERT INTO Entries ( \
                            Id, Kind, Title, Body, GroupName, Source, InFocus, Archived, \
                            PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt \
                         ) VALUES (?1, 'note', ?2, ?3, NULL, NULL, 0, 0, NULL, NULL, NULL, ?4, 1, 1)",
                        params![
                            format!("spilled-{i}"),
                            format!("Uncommitted {i}"),
                            &filler,
                            "uncommitted"
                        ],
                    )
                    .unwrap();
            }
            assert!(
                src_journal.exists() && fs::metadata(&src_journal).unwrap().len() > 0,
                "expected a non-empty hot rollback journal"
            );
            // Snapshot both files mid-transaction to simulate a process crash.
            fs::copy(&src_db, dst_coach.join("notebook.db3")).unwrap();
            fs::copy(&src_journal, dst_coach.join("notebook.db3-journal")).unwrap();
            // Roll back and close source writer cleanly before tempdir drop (Windows).
            writer.execute_batch("ROLLBACK;").unwrap();
        }

        // Opening the crashed copy recovers via SQLite hot-journal rollback and stays Ready.
        let recovered_store = make_store(&dst_dir, true, MAX_ENTRIES);
        let listed = recovered_store
            .list_entries(default_query(NotebookEntryKind::Principle))
            .await
            .unwrap();
        let titles: Vec<&str> = listed.entries.iter().map(|e| e.title.as_str()).collect();
        assert_eq!(titles, vec!["Committed before crash"]);
        let notes = recovered_store
            .list_entries(default_query(NotebookEntryKind::Note))
            .await
            .unwrap();
        assert_eq!(
            notes.total, 0,
            "uncommitted spilled rows must be rolled back"
        );
    }

    #[test]
    fn durability_uncertain_rename_continues_in_quarantine_and_rollback() {
        use crate::infra::fs::{install_test_atomic_file_injector, ParentSyncFault};

        let dir = tempfile::tempdir().unwrap();
        let coach_dir = open_coach_dir(&AppDataDir::for_test(dir.path())).unwrap();
        let main_path = coach_dir.path().join("notebook.db3");
        fs::write(&main_path, b"corrupt-main").unwrap();

        let _guard = install_test_atomic_file_injector(Arc::new(ParentSyncFault(
            "injected parent sync fault",
        )));
        let moved = move_damaged_files_aside(&coach_dir, ymd_hms(2026, 11, 7, 10, 0, 0), None)
            .expect("durability-uncertain rename must continue");
        assert_eq!(moved.len(), 1);
        assert!(coach_dir
            .path()
            .join("notebook.damaged-20261107-100000.db3")
            .exists());

        rollback_moved_files(&coach_dir, &moved);
        assert_eq!(fs::read(&main_path).unwrap(), b"corrupt-main");
    }

    #[tokio::test]
    async fn daily_backup_triggered_by_all_write_operations_and_survives_same_day_restart() {
        let dir = tempfile::tempdir().unwrap();
        let (local_cell, local_clock) = controllable_local_clock(ymd_hms(2026, 11, 1, 9, 0, 0));
        let store = NotebookStore::for_test_with_local_clock(
            AppDataDir::for_test(dir.path()),
            true,
            MAX_ENTRIES,
            test_clock(1_700_000_000_000),
            local_clock,
        );
        let backups_dir = dir.path().join("coach").join("backups");

        // Day 1: create_entry
        let entry = store
            .create_entry(principle_input("Original"))
            .await
            .unwrap();
        assert!(backups_dir.join("notebook-20261101.db3").exists());

        // Day 2: update_entry
        *local_cell.lock().unwrap() = ymd_hms(2026, 11, 2, 9, 0, 0);
        store
            .update_entry(update_input(entry.id.clone(), "Updated"))
            .await
            .unwrap();
        assert!(backups_dir.join("notebook-20261102.db3").exists());

        // Day 3: set_principle_focus
        *local_cell.lock().unwrap() = ymd_hms(2026, 11, 3, 9, 0, 0);
        store
            .set_principle_focus(entry.id.clone(), true)
            .await
            .unwrap();
        assert!(backups_dir.join("notebook-20261103.db3").exists());

        // Day 4: set_entry_archived
        *local_cell.lock().unwrap() = ymd_hms(2026, 11, 4, 9, 0, 0);
        store
            .set_entry_archived(entry.id.clone(), true)
            .await
            .unwrap();
        assert!(backups_dir.join("notebook-20261104.db3").exists());

        // Day 5: delete_entry
        *local_cell.lock().unwrap() = ymd_hms(2026, 11, 5, 9, 0, 0);
        store.delete_entry(entry.id).await.unwrap();
        let day5_backup = backups_dir.join("notebook-20261105.db3");
        assert!(day5_backup.exists());
        let day5_bytes = fs::read(&day5_backup).unwrap();

        // Same-day restart (new store instance on 2026-11-05): must NOT overwrite existing backup.
        store.shutdown().await;
        let (_cell2, local_clock2) = controllable_local_clock(ymd_hms(2026, 11, 5, 18, 0, 0));
        let restarted = NotebookStore::for_test_with_local_clock(
            AppDataDir::for_test(dir.path()),
            true,
            MAX_ENTRIES,
            test_clock(1_700_000_500_000),
            local_clock2,
        );
        restarted
            .create_entry(principle_input("After restart"))
            .await
            .unwrap();
        assert_eq!(
            fs::read(&day5_backup).unwrap(),
            day5_bytes,
            "same-day restart must not overwrite today's existing backup"
        );
    }

    #[tokio::test]
    async fn recovery_and_damaged_status_answer_unavailable_without_instance_lock() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, false, MAX_ENTRIES);
        assert_eq!(
            store.damaged_status().await,
            Err(NotebookError::Unavailable)
        );
        assert_eq!(
            store.restore_backup().await,
            Err(NotebookError::Unavailable)
        );
        assert_eq!(store.start_empty().await, Err(NotebookError::Unavailable));
    }

    #[tokio::test]
    async fn directory_shaped_notebook_is_recovered_by_start_empty() {
        let dir = tempfile::tempdir().unwrap();
        let coach_dir = dir.path().join("coach");
        let dir_shaped = coach_dir.join("notebook.db3");
        fs::create_dir_all(&dir_shaped).unwrap();
        fs::write(dir_shaped.join("marker.txt"), b"keep-inside-dir").unwrap();

        let (_cell, local_clock) = controllable_local_clock(ymd_hms(2026, 11, 8, 11, 22, 33));
        let store = NotebookStore::for_test_with_local_clock(
            AppDataDir::for_test(dir.path()),
            true,
            MAX_ENTRIES,
            test_clock(1_700_000_000_000),
            local_clock,
        );
        assert_eq!(
            store
                .list_entries(default_query(NotebookEntryKind::Principle))
                .await,
            Err(NotebookError::Damaged)
        );

        store.start_empty().await.unwrap();
        let moved_dir = coach_dir.join("notebook.damaged-20261108-112233.db3");
        assert!(moved_dir.is_dir());
        assert_eq!(
            fs::read(moved_dir.join("marker.txt")).unwrap(),
            b"keep-inside-dir"
        );
        let created = store
            .create_entry(principle_input("Fresh after dir recovery"))
            .await
            .unwrap();
        assert_eq!(created.title, "Fresh after dir recovery");
    }

    #[tokio::test]
    async fn restore_backup_cancellation_removes_partial_file_and_rolls_back_damaged_files() {
        let dir = tempfile::tempdir().unwrap();
        let (local_cell, local_clock) = controllable_local_clock(ymd_hms(2026, 11, 1, 10, 0, 0));
        let store = NotebookStore::for_test_with_local_clock(
            AppDataDir::for_test(dir.path()),
            true,
            MAX_ENTRIES,
            test_clock(1_700_000_000_000),
            local_clock,
        );
        store.create_entry(principle_input("Alpha")).await.unwrap();
        *local_cell.lock().unwrap() = ymd_hms(2026, 11, 2, 10, 0, 0);
        store.create_entry(principle_input("Beta")).await.unwrap();
        store.shutdown().await;

        let coach_dir = dir.path().join("coach");
        let main_path = coach_dir.join("notebook.db3");
        let wal_path = coach_dir.join("notebook.db3-wal");
        fs::write(&main_path, b"corrupt-main").unwrap();

        let (_cell2, local_clock2) = controllable_local_clock(ymd_hms(2026, 11, 9, 12, 0, 0));
        let store2 = NotebookStore::for_test_with_local_clock(
            AppDataDir::for_test(dir.path()),
            true,
            MAX_ENTRIES,
            test_clock(1_700_000_100_000),
            local_clock2,
        );
        assert_eq!(
            store2
                .list_entries(default_query(NotebookEntryKind::Principle))
                .await,
            Err(NotebookError::Damaged)
        );
        fs::write(&wal_path, b"corrupt-wal").unwrap();

        store2.set_recovery_fault(Some(RecoveryFault::CancelBeforeBackupCopy));
        assert_eq!(store2.restore_backup().await, Err(NotebookError::Cancelled));
        assert_eq!(fs::read(&main_path).unwrap(), b"corrupt-main");
        assert_eq!(fs::read(&wal_path).unwrap(), b"corrupt-wal");
        assert!(!coach_dir
            .join("notebook.damaged-20261109-120000.db3")
            .exists());
        assert!(!coach_dir
            .join("notebook.damaged-20261109-120000.db3-wal")
            .exists());
        assert_eq!(store2.store.lock_inner().state, StoreLifecycle::Damaged);
    }

    #[tokio::test]
    async fn non_directory_backups_entry_answers_storage_and_moves_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let coach_dir = dir.path().join("coach");
        fs::create_dir_all(&coach_dir).unwrap();
        let main_path = coach_dir.join("notebook.db3");
        let wal_path = coach_dir.join("notebook.db3-wal");
        fs::write(&main_path, b"corrupt-main").unwrap();
        fs::write(coach_dir.join("backups"), b"not-a-directory").unwrap();

        let (_cell, local_clock) = controllable_local_clock(ymd_hms(2026, 11, 10, 13, 0, 0));
        let store = NotebookStore::for_test_with_local_clock(
            AppDataDir::for_test(dir.path()),
            true,
            MAX_ENTRIES,
            test_clock(1_700_000_000_000),
            local_clock,
        );
        assert_eq!(
            store
                .list_entries(default_query(NotebookEntryKind::Principle))
                .await,
            Err(NotebookError::Damaged)
        );
        fs::write(&wal_path, b"corrupt-wal").unwrap();

        assert_eq!(store.damaged_status().await, Err(NotebookError::Storage));
        assert_eq!(store.restore_backup().await, Err(NotebookError::Storage));
        assert_eq!(fs::read(&main_path).unwrap(), b"corrupt-main");
        assert_eq!(fs::read(&wal_path).unwrap(), b"corrupt-wal");
        assert!(!coach_dir
            .join("notebook.damaged-20261110-130000.db3")
            .exists());
        assert_eq!(store.store.lock_inner().state, StoreLifecycle::Damaged);
    }

    #[tokio::test]
    async fn damaged_status_answers_storage_when_coach_dir_cannot_be_opened() {
        let dir = tempfile::tempdir().unwrap();
        let coach_dir = dir.path().join("coach");
        fs::create_dir_all(&coach_dir).unwrap();
        fs::write(coach_dir.join("notebook.db3"), b"corrupt-main").unwrap();

        let store = make_store(&dir, true, MAX_ENTRIES);
        assert_eq!(
            store
                .list_entries(default_query(NotebookEntryKind::Principle))
                .await,
            Err(NotebookError::Damaged)
        );

        // Replace `coach/` with a regular file so `open_coach_dir` fails on every platform.
        fs::remove_dir_all(&coach_dir).unwrap();
        fs::write(&coach_dir, b"blocks-coach-dir").unwrap();

        assert_eq!(store.damaged_status().await, Err(NotebookError::Storage));
        assert_eq!(store.store.lock_inner().state, StoreLifecycle::Damaged);
    }

    #[tokio::test]
    async fn too_new_refuses_both_recovery_actions() {
        let dir = tempfile::tempdir().unwrap();
        let coach_dir = dir.path().join("coach");
        fs::create_dir_all(&coach_dir).unwrap();
        let db_path = coach_dir.join("notebook.db3");
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch("PRAGMA user_version = 99;").unwrap();
        }
        let original_bytes = fs::read(&db_path).unwrap();

        let store = make_store(&dir, true, MAX_ENTRIES);
        assert_eq!(
            store
                .list_entries(default_query(NotebookEntryKind::Principle))
                .await,
            Err(NotebookError::TooNew)
        );
        assert_eq!(store.damaged_status().await, Err(NotebookError::TooNew));
        assert_eq!(store.restore_backup().await, Err(NotebookError::TooNew));
        assert_eq!(store.start_empty().await, Err(NotebookError::TooNew));
        assert_eq!(fs::read(&db_path).unwrap(), original_bytes);
    }

    #[tokio::test]
    async fn export_markdown_includes_all_kinds_archived_appendix_escaped_titles_and_black_move_line(
    ) {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);

        let mut p1 = principle_input("Check *forcing* [moves] #1 <fast>");
        p1.in_focus = true;
        p1.group = Some("Tactics".into());
        p1.source = Some("Coach [notes]".into());
        p1.body = "Look at **checks**, captures, threats.".into();
        store.create_entry(p1).await.unwrap();

        let mut l1 = lesson_input("Sicilian counterplay");
        l1.group = Some("Middlegame".into());
        l1.source = Some("Felix – Elena, 2026".into());
        l1.position_fen =
            Some("r1bq1rk1/pp2bppp/2n1pn2/3p4/3P4/2NBPN2/PP3PPP/R1BQ1RK1 b - - 4 15".into());
        l1.line_san = vec!["Bd7".into(), "a3".into(), "Rc8".into()];
        store.create_entry(l1).await.unwrap();

        let n1 = store
            .create_entry(note_input("Tournament reflection"))
            .await
            .unwrap();
        let archived_note = store.create_entry(note_input("Old prep")).await.unwrap();
        store
            .set_entry_archived(archived_note.id, true)
            .await
            .unwrap();
        let _ = n1;

        let md = store.export_markdown().await.unwrap();
        assert!(md.starts_with("# Coach Notebook\n"));
        assert!(md.contains("## Principles"));
        assert!(md.contains("### In focus"));
        assert!(md.contains(r"#### Check \*forcing\* \[moves\] \#1 \<fast\>"));
        assert!(md.contains(r"- Source: Coach \[notes\]"));
        assert!(md.contains("## Lessons"));
        assert!(md.contains("### Middlegame"));
        assert!(md.contains(
            "- Position (FEN): `r1bq1rk1/pp2bppp/2n1pn2/3p4/3P4/2NBPN2/PP3PPP/R1BQ1RK1 b - - 4 15`"
        ));
        assert!(md.contains("- Line: 15... Bd7 16. a3 Rc8"));
        assert!(md.contains("## Notes"));
        assert!(md.contains("#### Tournament reflection"));
        assert!(md.contains("## Appendix: Archived"));
        assert!(md.contains("#### Old prep"));
    }

    #[tokio::test]
    async fn export_writes_md_file_and_maps_write_durability_cancel_and_store_failures_cr1() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        store
            .create_entry(principle_input("Export me"))
            .await
            .unwrap();

        // 1. Real native export write to an `.md` file via `save_native_export_blocking`.
        let export_dir = tempfile::tempdir().unwrap();
        let md_path = export_dir.path().join("my-notebook.md");
        let md_path_for_write = md_path.clone();
        store
            .export_markdown_with_writer(move |markdown| {
                workspace_commands::save_native_export_blocking(
                    md_path_for_write,
                    "md".into(),
                    markdown.into_bytes(),
                )
            })
            .await
            .unwrap();
        assert_eq!(md_path.extension().and_then(OsStr::to_str), Some("md"));
        let written = fs::read_to_string(&md_path).unwrap();
        assert!(written.contains("# Coach Notebook"));
        assert!(written.contains("Export me"));

        // 2. Dismissed dialog -> Cancelled.
        assert_eq!(
            store
                .export_markdown_with_writer(|_| Err(Error::Cancellation))
                .await,
            Err(NotebookError::Cancelled)
        );

        // 3. Write failure (real IO failure via missing parent dir) -> WriteFailed.
        let missing_dir_path = export_dir.path().join("no-such-dir").join("out.md");
        assert_eq!(
            store
                .export_markdown_with_writer(move |markdown| {
                    workspace_commands::save_native_export_blocking(
                        missing_dir_path,
                        "md".into(),
                        markdown.into_bytes(),
                    )
                })
                .await,
            Err(NotebookError::WriteFailed)
        );

        // 4. Durability failure -> WriteFailed.
        let durability_err = crate::infra::fs::require_durable(
            crate::infra::fs::AtomicFileOutcome::CommittedDurabilityUncertain(
                std::io::Error::other("sync failed"),
            ),
            crate::error::DurabilityStage::NativeExport,
        )
        .unwrap_err();
        assert_eq!(
            map_native_export_error(durability_err),
            NotebookError::WriteFailed
        );

        // 5. Store failure (Damaged / Unavailable) surfaces store's own code and does not write.
        let unavailable_dir = tempfile::tempdir().unwrap();
        let unavailable_store = make_store(&unavailable_dir, false, MAX_ENTRIES);
        let writer_called = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let writer_called_clone = Arc::clone(&writer_called);
        assert_eq!(
            unavailable_store
                .export_markdown_with_writer(move |_| {
                    writer_called_clone.store(true, Ordering::SeqCst);
                    Ok(())
                })
                .await,
            Err(NotebookError::Unavailable)
        );
        assert!(!writer_called.load(Ordering::SeqCst));

        let damaged_dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(damaged_dir.path().join("coach")).unwrap();
        fs::write(
            damaged_dir.path().join("coach").join("notebook.db3"),
            b"broken",
        )
        .unwrap();
        let damaged_store = make_store(&damaged_dir, true, MAX_ENTRIES);
        assert_eq!(
            damaged_store.export_markdown_with_writer(|_| Ok(())).await,
            Err(NotebookError::Damaged)
        );
    }

    #[test]
    fn error_variants_never_leak_sqlite_or_paths() {
        for variant in [
            NotebookError::Unavailable,
            NotebookError::Damaged,
            NotebookError::TooNew,
            NotebookError::InvalidInput,
            NotebookError::NotFound,
            NotebookError::Full,
            NotebookError::FocusLimit,
            NotebookError::Storage,
            NotebookError::WriteFailed,
            NotebookError::Cancelled,
        ] {
            let rendered = variant.to_string().to_lowercase();
            assert!(!rendered.contains("sqlite"), "leaked sqlite: {rendered}");
            assert!(
                !rendered.contains("notebook.db3"),
                "leaked path: {rendered}"
            );
        }
    }
}
