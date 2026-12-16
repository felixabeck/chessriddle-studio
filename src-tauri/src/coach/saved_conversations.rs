//! Saved Coach conversations (2026-12-15, plan `2026-12-15-one-coach-saved-conversations`).
//!
//! The Coach's conversations are kept in a store of their own, `coach/conversations.db3`, so a
//! conversation survives closing Studio and earlier ones can be resumed, named or deleted. The renderer
//! is the only writer: it saves the conversation it shows, as JSON text it validates itself when
//! it reads it back; this store bounds and keeps that text, it never parses it into fields.
//! Nothing here is sent anywhere: a resumed conversation is sent to a provider only as the
//! history of the next question, as any conversation is.
//!
//! Bounds: the newest [`MAX_SAVED_CONVERSATIONS`] by their last change are kept (a save beyond
//! deletes the oldest), a title has at most [`MAX_TITLE_CHARS`] characters, a body at most
//! [`MAX_BODY_BYTES`] and must be a JSON object; anything else is refused, never cut.
//!
//! A name the user gave is kept apart from the title, which every save writes again from the first
//! question. Its column came later (2026-12-16) and is added to an existing file on opening; the
//! schema version stays, because an older file would be removed and an older Studio can ignore it.
//!
//! Open policy, as the practice sessions' store: a file of a newer schema is left untouched and
//! answered unavailable; a damaged file or one of an older version is removed with its side files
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

/// The newest conversations kept; a save beyond deletes the oldest by its last change.
pub(crate) const MAX_SAVED_CONVERSATIONS: i64 = 200;
/// The longest title, in characters: the first question, shortened by the renderer.
pub(crate) const MAX_TITLE_CHARS: usize = 200;
/// The largest body, in UTF-8 bytes. The renderer bounds a conversation to fit it.
pub(crate) const MAX_BODY_BYTES: usize = 1024 * 1024;
/// The most messages a summary may count (the renderer keeps 60).
const MAX_MESSAGES: u32 = 1000;

const STORE_FILE_NAME: &str = "conversations.db3";
const STORE_SIDE_FILES: &[&str] = &[
    "conversations.db3",
    "conversations.db3-wal",
    "conversations.db3-shm",
    "conversations.db3-journal",
];
const SCHEMA_VERSION: i32 = 1;
const REQUIRED_TABLES: &[&str] = &["Conversations"];

/// Closed, path-free error vocabulary of the saved-conversation commands.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum SavedConversationError {
    /// No app-data lock, a newer schema, or the store closed for the run.
    Unavailable,
    /// An argument failed validation.
    InvalidInput,
    /// A body larger than [`MAX_BODY_BYTES`].
    TooLarge,
    /// No conversation has that id.
    NotFound,
    /// A statement failed (details logged natively only).
    Storage,
    Cancelled,
}

impl SavedConversationError {
    fn category(self) -> &'static str {
        match self {
            Self::Unavailable => "unavailable",
            Self::InvalidInput => "invalidInput",
            Self::TooLarge => "tooLarge",
            Self::NotFound => "notFound",
            Self::Storage => "storage",
            Self::Cancelled => "cancelled",
        }
    }
}

impl fmt::Display for SavedConversationError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "saved conversation: {}", self.category())
    }
}

impl std::error::Error for SavedConversationError {}

impl StoreDomainError for SavedConversationError {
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

/// A conversation without its messages, as a save gives it. Times are milliseconds
/// since the epoch (`f64` over IPC, so the renderer gets a plain number).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct SavedConversationSummary {
    pub id: String,
    pub title: String,
    pub created_at: f64,
    pub updated_at: f64,
    pub messages: u32,
}

/// A saved conversation as the list shows it: its summary and the name the user gave it, if any.
#[derive(Clone, Debug, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SavedConversationEntry {
    pub id: String,
    pub title: String,
    pub name: Option<String>,
    pub created_at: f64,
    pub updated_at: f64,
    pub messages: u32,
}

/// Whether `id` is a conversation id the renderer mints: a UUID in its hyphenated lower-case form.
fn is_valid_id(id: &str) -> bool {
    uuid::Uuid::parse_str(id).is_ok_and(|uuid| uuid.hyphenated().to_string() == id)
}

fn valid_title(title: &str) -> bool {
    !title.trim().is_empty()
        && title.chars().count() <= MAX_TITLE_CHARS
        && !title.chars().any(char::is_control)
}

/// A save's input, checked: id, title, times and count in bounds, the body a JSON object within
/// [`MAX_BODY_BYTES`].
fn validate_save(
    summary: &SavedConversationSummary,
    body: &str,
) -> Result<(i64, i64), SavedConversationError> {
    if !is_valid_id(&summary.id)
        || !valid_title(&summary.title)
        || summary.messages == 0
        || summary.messages > MAX_MESSAGES
    {
        return Err(SavedConversationError::InvalidInput);
    }
    let (Some(created), Some(updated)) = (
        valid_renderer_time(summary.created_at),
        valid_renderer_time(summary.updated_at),
    ) else {
        return Err(SavedConversationError::InvalidInput);
    };
    if updated < created {
        return Err(SavedConversationError::InvalidInput);
    }
    if body.len() > MAX_BODY_BYTES {
        return Err(SavedConversationError::TooLarge);
    }
    match serde_json::from_str::<serde_json::Value>(body) {
        Ok(serde_json::Value::Object(_)) => Ok((created, updated)),
        _ => Err(SavedConversationError::InvalidInput),
    }
}

type OpenConversations = BoundConnection<Connection>;

/// Process-wide owner of `coach/conversations.db3`.
pub(crate) struct SavedConversationStore {
    store: Arc<CoachSqliteStore<OpenConversations>>,
}

impl Default for SavedConversationStore {
    fn default() -> Self {
        Self::new()
    }
}

impl SavedConversationStore {
    pub(crate) fn new() -> Self {
        Self {
            store: Arc::new(CoachSqliteStore::new("saved conversations")),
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

    async fn run<R, F>(&self, operation: &'static str, work: F) -> Result<R, SavedConversationError>
    where
        R: Send + 'static,
        F: FnOnce(
                &mut OpenConversations,
                &CancellationToken,
            ) -> Result<R, StoreOpError<SavedConversationError>>
            + Send
            + 'static,
    {
        map_store_run(self.store.run(operation, open_or_recreate, work).await)
    }

    /// Every saved conversation, the most recently changed first.
    pub(crate) async fn list(&self) -> Result<Vec<SavedConversationEntry>, SavedConversationError> {
        self.run("list", |open, cancel| {
            let mut select = open.prepare(
                "SELECT Id, Title, Name, CreatedAt, UpdatedAt, Messages FROM Conversations \
                 ORDER BY UpdatedAt DESC, Id LIMIT ?1",
            )?;
            let rows = select.query_map([MAX_SAVED_CONVERSATIONS], |row| {
                Ok(SavedConversationEntry {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    name: row.get(2)?,
                    created_at: row.get::<_, i64>(3)? as f64,
                    updated_at: row.get::<_, i64>(4)? as f64,
                    messages: row.get(5)?,
                })
            })?;
            let mut summaries = Vec::new();
            for row in rows {
                if cancel.is_cancelled() {
                    return Err(StoreOpError::Cancelled);
                }
                summaries.push(row?);
            }
            Ok(summaries)
        })
        .await
    }

    /// The body of conversation `id`; `NotFound` when none has that id.
    pub(crate) async fn read(&self, id: String) -> Result<String, SavedConversationError> {
        self.run("read", move |open, _cancel| {
            open.query_row(
                "SELECT Body FROM Conversations WHERE Id = ?1",
                [&id],
                |row| row.get::<_, String>(0),
            )
            .optional()?
            .ok_or(StoreOpError::Domain(SavedConversationError::NotFound))
        })
        .await
    }

    /// Stores the conversation under its id, keeping its first creation time and its name, then deletes the
    /// oldest beyond [`MAX_SAVED_CONVERSATIONS`]; both in one transaction.
    pub(crate) async fn save(
        &self,
        summary: SavedConversationSummary,
        created: i64,
        updated: i64,
        body: String,
    ) -> Result<(), SavedConversationError> {
        self.run("save", move |open, _cancel| {
            let transaction = open.unchecked_transaction()?;
            transaction.execute(
                "INSERT INTO Conversations (Id, Title, CreatedAt, UpdatedAt, Messages, Body) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6) \
                 ON CONFLICT(Id) DO UPDATE SET Title = excluded.Title, \
                 UpdatedAt = excluded.UpdatedAt, Messages = excluded.Messages, \
                 Body = excluded.Body",
                params![
                    summary.id,
                    summary.title,
                    created,
                    updated,
                    summary.messages,
                    body
                ],
            )?;
            transaction.execute(
                "DELETE FROM Conversations WHERE Id NOT IN \
                 (SELECT Id FROM Conversations ORDER BY UpdatedAt DESC, Id LIMIT ?1)",
                [MAX_SAVED_CONVERSATIONS],
            )?;
            transaction.commit()?;
            Ok(())
        })
        .await
    }

    /// Names conversation `id`, or takes its name away with `None`; its times stay, so the list
    /// keeps its order. `NotFound` when none has that id.
    pub(crate) async fn rename(
        &self,
        id: String,
        name: Option<String>,
    ) -> Result<(), SavedConversationError> {
        self.run("rename", move |open, _cancel| {
            let changed = open.execute(
                "UPDATE Conversations SET Name = ?2 WHERE Id = ?1",
                params![id, name],
            )?;
            if changed == 0 {
                return Err(StoreOpError::Domain(SavedConversationError::NotFound));
            }
            Ok(())
        })
        .await
    }

    /// Deletes conversation `id`; `false` when none has that id.
    pub(crate) async fn delete(&self, id: String) -> Result<bool, SavedConversationError> {
        self.run("delete", move |open, _cancel| {
            Ok(open.execute("DELETE FROM Conversations WHERE Id = ?1", [&id])? > 0)
        })
        .await
    }
}

/// Adds the `Name` column to a file written before conversations could be named.
fn add_name_column(connection: &Connection) -> Result<(), String> {
    let present: bool = connection
        .query_row(
            "SELECT EXISTS (SELECT 1 FROM pragma_table_info('Conversations') WHERE name = 'Name')",
            [],
            |row| row.get(0),
        )
        .map_err(|error| format!("reading the columns failed: {error}"))?;
    if present {
        return Ok(());
    }
    connection
        .execute_batch("ALTER TABLE Conversations ADD COLUMN Name TEXT;")
        .map_err(|error| format!("adding the name column failed: {error}"))
}

fn open_or_recreate(
    app_data: &AppDataDir,
    _cancel: &CancellationToken,
) -> OpenOutcome<OpenConversations> {
    let schema = format!(
        "PRAGMA journal_mode=DELETE; \
         PRAGMA synchronous=NORMAL; \
         PRAGMA temp_store=FILE; \
         BEGIN IMMEDIATE; \
         CREATE TABLE Conversations ( \
             Id TEXT PRIMARY KEY NOT NULL, \
             Title TEXT NOT NULL, \
             CreatedAt INTEGER NOT NULL, \
             UpdatedAt INTEGER NOT NULL, \
             Messages INTEGER NOT NULL, \
             Body TEXT NOT NULL, \
             Name TEXT \
         ); \
         CREATE INDEX ConversationsByUpdate ON Conversations(UpdatedAt); \
         PRAGMA user_version = {SCHEMA_VERSION}; \
         COMMIT;"
    );
    open_or_recreate_store(
        app_data,
        &StoreFileSpec {
            log_label: "saved conversations",
            file_name: STORE_FILE_NAME,
            side_files: STORE_SIDE_FILES,
            schema_version: SCHEMA_VERSION,
            required_tables: REQUIRED_TABLES,
            schema_sql: &schema,
        },
        |connection| add_name_column(connection),
    )
}

/// A failure as the command answers it. An unavailable store is not logged per call: the store
/// logs once when it closes.
fn logged(error: SavedConversationError, operation: &str) -> SavedConversationError {
    if !matches!(
        error,
        SavedConversationError::Unavailable
            | SavedConversationError::NotFound
            | SavedConversationError::Cancelled
    ) {
        log::warn!(
            "saved conversations: {operation} failed: {}",
            error.category()
        );
    }
    error
}

// ---------------------------------------------------------------------------------------------
// The commands
// ---------------------------------------------------------------------------------------------

/// The saved conversations, the most recently changed first.
#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_conversations_list(
    state: tauri::State<'_, crate::AppState>,
) -> Result<Vec<SavedConversationEntry>, SavedConversationError> {
    state
        .saved_conversations
        .list()
        .await
        .map_err(|error| logged(error, "list"))
}

/// The stored body of conversation `id`, the JSON text the renderer saved.
#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_conversation_read(
    id: String,
    state: tauri::State<'_, crate::AppState>,
) -> Result<String, SavedConversationError> {
    read_conversation(&state.saved_conversations, id).await
}

/// See [`coach_conversation_read`]: validation and the store.
pub(crate) async fn read_conversation(
    store: &SavedConversationStore,
    id: String,
) -> Result<String, SavedConversationError> {
    if !is_valid_id(&id) {
        return Err(SavedConversationError::InvalidInput);
    }
    store.read(id).await.map_err(|error| logged(error, "read"))
}

/// Saves a conversation under its id, replacing what was saved under it before.
#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_conversation_save(
    summary: SavedConversationSummary,
    body: String,
    state: tauri::State<'_, crate::AppState>,
) -> Result<(), SavedConversationError> {
    save_conversation(&state.saved_conversations, summary, body).await
}

/// See [`coach_conversation_save`]: validation and the store.
pub(crate) async fn save_conversation(
    store: &SavedConversationStore,
    summary: SavedConversationSummary,
    body: String,
) -> Result<(), SavedConversationError> {
    let (created, updated) = validate_save(&summary, &body)?;
    store
        .save(summary, created, updated, body)
        .await
        .map_err(|error| logged(error, "save"))
}

/// Gives a saved conversation a name of the user's own, or takes it away with `None`, so the list
/// shows its title again.
#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_conversation_rename(
    id: String,
    name: Option<String>,
    state: tauri::State<'_, crate::AppState>,
) -> Result<(), SavedConversationError> {
    rename_conversation(&state.saved_conversations, id, name).await
}

/// See [`coach_conversation_rename`]: validation (a name is bounded as a title) and the store.
pub(crate) async fn rename_conversation(
    store: &SavedConversationStore,
    id: String,
    name: Option<String>,
) -> Result<(), SavedConversationError> {
    if !is_valid_id(&id) || name.as_deref().is_some_and(|name| !valid_title(name)) {
        return Err(SavedConversationError::InvalidInput);
    }
    store
        .rename(id, name)
        .await
        .map_err(|error| logged(error, "rename"))
}

/// Deletes a saved conversation; `false` when none has that id.
#[tauri::command]
#[specta::specta]
pub(crate) async fn coach_conversation_delete(
    id: String,
    state: tauri::State<'_, crate::AppState>,
) -> Result<bool, SavedConversationError> {
    delete_conversation(&state.saved_conversations, id).await
}

/// See [`coach_conversation_delete`]: validation and the store.
pub(crate) async fn delete_conversation(
    store: &SavedConversationStore,
    id: String,
) -> Result<bool, SavedConversationError> {
    if !is_valid_id(&id) {
        return Err(SavedConversationError::InvalidInput);
    }
    store
        .delete(id)
        .await
        .map_err(|error| logged(error, "delete"))
}

#[cfg(test)]
mod tests;
