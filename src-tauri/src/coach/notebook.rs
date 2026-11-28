//! Coach notebook store (`coach/notebook.db3`, N1 & N2).
//!
//! Stores user-authored principles, lessons, and notes in a single descriptor-bound SQLite file
//! inside the private app-owned `coach` root (`0o700` on Unix).
//! Unlike the rebuildable review cache, nothing in this module ever removes, renames, or
//! overwrites `notebook.db3` on its own: an unopenable or corrupt file puts the store in
//! `Damaged` and a newer `user_version` puts it in `TooNew`, leaving the file byte-identical.

use std::{fmt, sync::Arc};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use specta::Type;
use uuid::Uuid;

#[cfg(test)]
use crate::coach::sqlite_store::StoreLifecycle;
use crate::{
    coach::sqlite_store::{
        create_fresh_database, entry_exists, open_coach_dir, open_existing_and_validate,
        CoachSqliteStore, OpenExistingError, OpenOutcome, StoreOpError, StoreRunError,
    },
    db::{bound_sqlite::BoundConnection, BoardOrientation},
    error::Error,
    infra::path_authority::AppDataDir,
    AppState,
};

const NOTEBOOK_FILE_NAME: &str = "notebook.db3";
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
    #[allow(dead_code)]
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
}

type ClockFn = Arc<dyn Fn() -> i64 + Send + Sync>;

/// Process-wide owner for the Coach notebook (`coach/notebook.db3`).
pub(crate) struct NotebookStore {
    store: Arc<CoachSqliteStore<OpenNotebook>>,
    max_entries: usize,
    clock: ClockFn,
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
        )
    }

    fn with_config(max_entries: usize, clock: ClockFn) -> Self {
        Self {
            store: Arc::new(CoachSqliteStore::new("notebook")),
            max_entries,
            clock,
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
        let notebook = Arc::new(Self::with_config(max_entries, clock));
        notebook.store.configure_for_test(app_data, app_data_locked);
        notebook
    }

    fn now_ms(&self) -> i64 {
        (self.clock)()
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
        let search_text =
            build_search_text(&title, &input.body, group.as_deref(), source.as_deref());
        let body = input.body;
        let kind = input.kind;
        let in_focus = input.in_focus;

        self.run_db("create_entry", move |open, max_entries, _cancel| {
            let tx = open.connection.unchecked_transaction()?;
            let count: i64 = tx.query_row("SELECT COUNT(*) FROM Entries", [], |row| row.get(0))?;
            if count >= max_entries as i64 {
                return Err(StoreOpError::Domain(NotebookError::Full));
            }
            if in_focus {
                ensure_focus_capacity(&tx)?;
            }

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
        let search_text =
            build_search_text(&title, &input.body, group.as_deref(), source.as_deref());
        let id = input.id;
        let body = input.body;
        let in_focus = input.in_focus;
        let raw_position_fen = input.position_fen;
        let raw_orientation = input.orientation;
        let raw_line_san = input.line_san;

        self.run_db("update_entry", move |open, _max_entries, _cancel| {
            let tx = open.connection.unchecked_transaction()?;
            let existing = fetch_entry_by_id(&tx, &id)?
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
                ensure_focus_capacity(&tx)?;
            }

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

        self.run_db("set_entry_archived", move |open, _bounds, _cancel| {
            let tx = open.connection.unchecked_transaction()?;
            let existing = fetch_entry_by_id(&tx, &id)?
                .ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
            let next_focus = if archived { false } else { existing.in_focus };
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

        self.run_db("set_principle_focus", move |open, _max_entries, _cancel| {
            let tx = open.connection.unchecked_transaction()?;
            let existing = fetch_entry_by_id(&tx, &id)?
                .ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
            if existing.kind != NotebookEntryKind::Principle {
                return Err(StoreOpError::Domain(NotebookError::InvalidInput));
            }
            if in_focus && existing.archived {
                return Err(StoreOpError::Domain(NotebookError::InvalidInput));
            }
            if in_focus && !existing.in_focus {
                ensure_focus_capacity(&tx)?;
            }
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

        self.run_db("delete_entry", move |open, _bounds, _cancel| {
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
            Ok(connection) => OpenOutcome::Opened(OpenNotebook { connection }),
            Err(OpenExistingError::TooNew { found, expected }) => OpenOutcome::TooNew(format!(
                "notebook schema version {found} is newer than supported {expected}"
            )),
            Err(error) => OpenOutcome::Damaged(error.to_string()),
        };
    }

    let schema_sql = format!(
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
    );

    match create_fresh_database(&dir, NOTEBOOK_FILE_NAME, &schema_sql) {
        Ok(connection) => OpenOutcome::Opened(OpenNotebook { connection }),
        Err(reason) => OpenOutcome::Unavailable(reason),
    }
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
