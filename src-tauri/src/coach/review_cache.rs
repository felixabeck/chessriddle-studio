//! Rebuildable SQLite cache for own-game reviews (O2).
//!
//! Lives at `reviews.db3` inside the private app-owned `coach` root (`0o700` on Unix). All opens
//! are descriptor-bound through [`AuthorizedDir`] and [`BoundDatabase`]; no open by path name.
//! One owner lives in [`crate::AppState`], opens lazily on first use, requires the application-data
//! instance lock, runs every statement as cancellable work on [`BLOCKING_GATEWAY`], and holds no
//! lock across `.await`.

use std::{
    collections::{HashMap, HashSet},
    ffi::OsStr,
    fmt,
    sync::Arc,
};

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use specta::Type;
use tokio_util::sync::CancellationToken;

#[cfg(test)]
use crate::{coach::sqlite_store::StoreLifecycle, db::sqlite_cancellation};
use crate::{
    coach::sqlite_store::{
        create_fresh_database, entry_exists, open_coach_dir, open_existing_and_validate,
        CoachSqliteStore, OpenOutcome, StoreOpError, StoreRunError,
    },
    db::bound_sqlite::BoundConnection,
    error::Error,
    infra::{
        fs::entry_identity_at,
        path_authority::{AppDataDir, AuthorizedDir},
    },
    AppState,
};

const CACHE_FILE_NAME: &str = "reviews.db3";
const CACHE_SIDE_FILES: &[&str] = &[
    "reviews.db3",
    "reviews.db3-wal",
    "reviews.db3-shm",
    "reviews.db3-journal",
];
const CACHE_REQUIRED_TABLES: &[&str] = &["Analyses", "GameSummaries"];
const SCHEMA_VERSION: i32 = 1;
/// Maximum failed attempts before a game stops being offered again until `rules_version` changes (O7).
const MAX_FAILED_ATTEMPTS: u32 = 2;
/// Number of consecutive complete listings missing a game before its summary is deleted (O7).
const UNSEEN_PASSES_FOR_DELETION: u32 = 2;

/// Maximum number of stored analyses (O2).
pub(crate) const MAX_ANALYSES: usize = 20_000;
/// Maximum byte size of one stored analysis JSON document (64 KiB, O2).
pub(crate) const MAX_ANALYSIS_BYTES: usize = 64 * 1024;
/// Maximum number of stored game summary rows (O2).
pub(crate) const MAX_GAME_SUMMARIES: usize = 50_000;
/// Maximum byte size of one stored game summary JSON document (4 KiB, O2).
pub(crate) const MAX_GAME_SUMMARY_BYTES: usize = 4 * 1024;
/// Maximum games accepted in a single listing reconcile call (O7 pass bound).
pub(crate) const MAX_RECONCILE_SEEN: usize = 5_000;
/// Maximum active sources accepted in a prune call.
pub(crate) const MAX_ACTIVE_SOURCES: usize = 256;
/// Maximum byte length of a source identifier.
pub(crate) const MAX_SOURCE_ID_BYTES: usize = 512;
/// Maximum byte length of a game time string.
pub(crate) const MAX_GAME_TIME_BYTES: usize = 32;
/// Maximum rows returned by a native reviewed-window query (O8).
pub(crate) const MAX_WINDOW_QUERY_ROWS: usize = 5_000;

const SHA256_HEX_LEN: usize = 64;
const DATE_KEY_LEN: usize = 8;

/// Closed, path-free error vocabulary for review cache commands (O2).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ReviewCacheError {
    /// No app-data instance lock, or the cache closed for the rest of the run.
    Unavailable,
    /// An argument failed validation (bad key, content id, source id, date key, or enum value).
    InvalidInput,
    /// A JSON document or batch exceeded its size bound.
    TooLarge,
    /// A run-time SQLite or filesystem failure occurred (details logged natively only).
    Storage,
    /// The operation was cancelled.
    Cancelled,
}

impl fmt::Display for ReviewCacheError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Unavailable => f.write_str("review cache unavailable"),
            Self::InvalidInput => f.write_str("invalid review cache input"),
            Self::TooLarge => f.write_str("review cache payload too large"),
            Self::Storage => f.write_str("review cache storage failure"),
            Self::Cancelled => f.write_str("review cache operation cancelled"),
        }
    }
}

impl std::error::Error for ReviewCacheError {}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum GameSummaryState {
    Reviewed,
    Skipped,
    Failed,
}

impl GameSummaryState {
    fn as_str(self) -> &'static str {
        match self {
            Self::Reviewed => "reviewed",
            Self::Skipped => "skipped",
            Self::Failed => "failed",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ReviewTimeClass {
    Bullet,
    Blitz,
    Rapid,
    Classical,
}

impl ReviewTimeClass {
    fn as_str(self) -> &'static str {
        match self {
            Self::Bullet => "bullet",
            Self::Blitz => "blitz",
            Self::Rapid => "rapid",
            Self::Classical => "classical",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ReviewUserSide {
    White,
    Black,
}

impl ReviewUserSide {
    fn as_str(self) -> &'static str {
        match self {
            Self::White => "white",
            Self::Black => "black",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum InvalidDocumentKind {
    Analysis,
    GameSummary,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SeenGameInput {
    pub(crate) content_id: String,
    pub(crate) row_number: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReviewCacheCounts {
    pub(crate) reviewed: u32,
    pub(crate) failed: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PendingGame {
    pub(crate) content_id: String,
    pub(crate) prior_failed_attempts: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReconcileSourceResult {
    pub(crate) pending: Vec<PendingGame>,
    pub(crate) counts: ReviewCacheCounts,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PutGameSummaryInput {
    pub(crate) source_id: String,
    pub(crate) content_id: String,
    pub(crate) state: GameSummaryState,
    pub(crate) rules_version: u32,
    pub(crate) date_key: Option<String>,
    pub(crate) game_time: Option<String>,
    pub(crate) time_class: Option<ReviewTimeClass>,
    pub(crate) user_side: Option<ReviewUserSide>,
    pub(crate) row_number_hint: u32,
    pub(crate) failed_attempts: u32,
    pub(crate) document: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum ReviewedWindowMode {
    /// Newest `2 * count` matching reviewed rows (capped at `MAX_WINDOW_QUERY_ROWS`).
    Count { count: u32 },
    /// Matching reviewed rows with `start_date_key <= DateKey <= end_date_key` (dated rows only).
    #[serde(rename_all = "camelCase")]
    DateRange {
        start_date_key: String,
        end_date_key: String,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReviewedWindowQuery {
    pub(crate) rules_version: u32,
    pub(crate) mode: ReviewedWindowMode,
    /// Time classes a row must have one of; empty matches every row, including rows without a
    /// time class. Repeated entries are harmless.
    pub(crate) time_classes: Vec<ReviewTimeClass>,
    pub(crate) user_side: Option<ReviewUserSide>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReviewedSummaryRow {
    pub(crate) source_id: String,
    pub(crate) content_id: String,
    pub(crate) row_number_hint: u32,
    pub(crate) document: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReviewedWindowResult {
    pub(crate) rows: Vec<ReviewedSummaryRow>,
    pub(crate) cut: bool,
}

#[derive(Clone, Copy, Debug)]
struct CacheBounds {
    max_analyses: usize,
    max_analysis_bytes: usize,
    max_game_summaries: usize,
    max_game_summary_bytes: usize,
    max_window_rows: usize,
}

impl Default for CacheBounds {
    fn default() -> Self {
        Self {
            max_analyses: MAX_ANALYSES,
            max_analysis_bytes: MAX_ANALYSIS_BYTES,
            max_game_summaries: MAX_GAME_SUMMARIES,
            max_game_summary_bytes: MAX_GAME_SUMMARY_BYTES,
            max_window_rows: MAX_WINDOW_QUERY_ROWS,
        }
    }
}

struct OpenCache {
    connection: BoundConnection<Connection>,
    next_seq: i64,
}

/// Process-wide owner for the Coach review cache (`coach/reviews.db3`).
pub(crate) struct ReviewCache {
    store: Arc<CoachSqliteStore<OpenCache>>,
    bounds: CacheBounds,
    #[cfg(test)]
    storage_error_logs: std::sync::atomic::AtomicUsize,
}

#[cfg(test)]
struct ReviewCacheTestSnapshot {
    consecutive_failures: u32,
    closed: bool,
}

impl Default for ReviewCache {
    fn default() -> Self {
        Self::new()
    }
}

impl ReviewCache {
    pub(crate) fn new() -> Self {
        Self::with_bounds(CacheBounds::default())
    }

    fn with_bounds(bounds: CacheBounds) -> Self {
        Self {
            store: Arc::new(CoachSqliteStore::new("review cache")),
            bounds,
            #[cfg(test)]
            storage_error_logs: std::sync::atomic::AtomicUsize::new(0),
        }
    }

    /// Acquires the app-data root for `app` and configures the cache during startup.
    pub(crate) fn configure_for_app(
        &self,
        app: &tauri::AppHandle,
        app_data_locked: bool,
    ) -> Result<(), Error> {
        self.store.configure_for_app(app, app_data_locked)
    }

    #[cfg(test)]
    fn for_test(app_data: AppDataDir, app_data_locked: bool, bounds: CacheBounds) -> Arc<Self> {
        let cache = Arc::new(Self::with_bounds(bounds));
        cache.store.configure_for_test(app_data, app_data_locked);
        cache
    }

    #[cfg(test)]
    fn lock_inner(&self) -> ReviewCacheTestSnapshot {
        let inner = self.store.lock_inner();
        ReviewCacheTestSnapshot {
            consecutive_failures: inner.consecutive_failures,
            closed: inner.state == StoreLifecycle::Unavailable,
        }
    }

    /// Cancels any running statements and drops the open SQLite connection on exit.
    pub(crate) async fn shutdown(self: &Arc<Self>) {
        self.store.shutdown().await;
    }

    async fn run_db<T, F>(
        self: &Arc<Self>,
        operation_name: &'static str,
        work: F,
    ) -> Result<T, ReviewCacheError>
    where
        T: Send + 'static,
        F: FnOnce(&mut OpenCache, CacheBounds, &CancellationToken) -> Result<T, DbOpError>
            + Send
            + 'static,
    {
        let bounds = self.bounds;
        let outcome = self
            .store
            .run::<T, std::convert::Infallible, _, _>(
                operation_name,
                open_or_recreate_cache,
                move |open, cancel| {
                    work(open, bounds, cancel).map_err(|err| match err {
                        DbOpError::Sqlite(e) => StoreOpError::Sqlite(e),
                        DbOpError::Cancelled => StoreOpError::Cancelled,
                    })
                },
            )
            .await;

        match outcome {
            Ok(value) => Ok(value),
            Err(StoreRunError::Unavailable)
            | Err(StoreRunError::Damaged)
            | Err(StoreRunError::TooNew) => Err(ReviewCacheError::Unavailable),
            Err(StoreRunError::Cancelled) => Err(ReviewCacheError::Cancelled),
            Err(StoreRunError::Storage) => {
                #[cfg(test)]
                self.storage_error_logs
                    .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                Err(ReviewCacheError::Storage)
            }
            Err(StoreRunError::Domain(never)) => match never {},
        }
    }

    pub(crate) async fn reconcile_source(
        self: &Arc<Self>,
        source_id: String,
        rules_version: u32,
        seen: Vec<SeenGameInput>,
        listing_complete: bool,
    ) -> Result<ReconcileSourceResult, ReviewCacheError> {
        validate_source_id(&source_id)?;
        validate_rules_version(rules_version)?;
        if seen.len() > MAX_RECONCILE_SEEN {
            return Err(ReviewCacheError::TooLarge);
        }
        let mut unique_seen: HashMap<String, u32> = HashMap::with_capacity(seen.len());
        let mut ordered_ids: Vec<String> = Vec::with_capacity(seen.len());
        for item in seen {
            if !is_valid_sha256_hex(&item.content_id) || item.row_number == 0 {
                return Err(ReviewCacheError::InvalidInput);
            }
            if unique_seen
                .insert(item.content_id.clone(), item.row_number)
                .is_none()
            {
                ordered_ids.push(item.content_id);
            }
        }

        self.run_db("reconcile_source", move |open, _bounds, cancel| {
            let tx = open.connection.unchecked_transaction()?;
            let mut existing: HashMap<String, (String, u32, u32, u32)> = HashMap::new();
            {
                let mut stmt = tx.prepare(
                    "SELECT ContentId, State, RulesVersion, FailedAttempts, RowNumberHint \
                     FROM GameSummaries WHERE SourceId = ?1",
                )?;
                let rows = stmt.query_map(params![&source_id], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, u32>(2)?,
                        row.get::<_, u32>(3)?,
                        row.get::<_, u32>(4)?,
                    ))
                })?;
                for row in rows {
                    if cancel.is_cancelled() {
                        return Err(DbOpError::Cancelled);
                    }
                    let (cid, state, rv, attempts, row_hint) = row?;
                    existing.insert(cid, (state, rv, attempts, row_hint));
                }
            }

            let mut pending = Vec::new();
            let mut seen_set: HashSet<&str> = HashSet::with_capacity(ordered_ids.len());
            {
                let mut update_seen = tx.prepare(
                    "UPDATE GameSummaries \
                     SET RowNumberHint = ?1, UnseenPasses = CASE WHEN ?2 THEN 0 ELSE UnseenPasses END \
                     WHERE SourceId = ?3 AND ContentId = ?4",
                )?;
                for content_id in &ordered_ids {
                    if cancel.is_cancelled() {
                        return Err(DbOpError::Cancelled);
                    }
                    seen_set.insert(content_id.as_str());
                    let row_number = unique_seen[content_id];
                    match existing.get(content_id) {
                        Some((state, stored_rv, attempts, stored_hint)) => {
                            if *stored_hint != row_number || listing_complete {
                                update_seen.execute(params![
                                    row_number,
                                    listing_complete,
                                    &source_id,
                                    content_id
                                ])?;
                            }
                            if *stored_rv != rules_version {
                                pending.push(PendingGame {
                                    content_id: content_id.clone(),
                                    prior_failed_attempts: 0,
                                });
                            } else if state == "failed" && *attempts < MAX_FAILED_ATTEMPTS {
                                pending.push(PendingGame {
                                    content_id: content_id.clone(),
                                    prior_failed_attempts: *attempts,
                                });
                            }
                        }
                        None => {
                            pending.push(PendingGame {
                                content_id: content_id.clone(),
                                prior_failed_attempts: 0,
                            });
                        }
                    }
                }
            }

            if listing_complete {
                let mut bump_unseen = tx.prepare(
                    "UPDATE GameSummaries SET UnseenPasses = UnseenPasses + 1 \
                     WHERE SourceId = ?1 AND ContentId = ?2",
                )?;
                for content_id in existing.keys() {
                    if cancel.is_cancelled() {
                        return Err(DbOpError::Cancelled);
                    }
                    if !seen_set.contains(content_id.as_str()) {
                        bump_unseen.execute(params![&source_id, content_id])?;
                    }
                }
                tx.execute(
                    "DELETE FROM GameSummaries WHERE SourceId = ?1 AND UnseenPasses >= ?2",
                    params![&source_id, UNSEEN_PASSES_FOR_DELETION],
                )?;
            }

            let counts = query_counts(&tx, rules_version)?;
            tx.commit()?;
            Ok(ReconcileSourceResult { pending, counts })
        })
        .await
    }

    pub(crate) async fn prune_sources(
        self: &Arc<Self>,
        active_source_ids: Vec<String>,
        rules_version: u32,
    ) -> Result<ReviewCacheCounts, ReviewCacheError> {
        validate_rules_version(rules_version)?;
        if active_source_ids.len() > MAX_ACTIVE_SOURCES {
            return Err(ReviewCacheError::TooLarge);
        }
        for source_id in &active_source_ids {
            validate_source_id(source_id)?;
        }

        self.run_db("prune_sources", move |open, _bounds, cancel| {
            let tx = open.connection.unchecked_transaction()?;
            let active: HashSet<&str> = active_source_ids.iter().map(String::as_str).collect();
            let mut stored_sources: Vec<String> = Vec::new();
            {
                let mut stmt = tx.prepare("SELECT DISTINCT SourceId FROM GameSummaries")?;
                let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
                for row in rows {
                    if cancel.is_cancelled() {
                        return Err(DbOpError::Cancelled);
                    }
                    stored_sources.push(row?);
                }
            }
            {
                let mut delete_stmt =
                    tx.prepare("DELETE FROM GameSummaries WHERE SourceId = ?1")?;
                for source_id in stored_sources {
                    if cancel.is_cancelled() {
                        return Err(DbOpError::Cancelled);
                    }
                    if !active.contains(source_id.as_str()) {
                        delete_stmt.execute(params![source_id])?;
                    }
                }
            }
            let counts = query_counts(&tx, rules_version)?;
            tx.commit()?;
            Ok(counts)
        })
        .await
    }

    pub(crate) async fn get_analysis(
        self: &Arc<Self>,
        analysis_key: String,
        rules_version: u32,
    ) -> Result<Option<String>, ReviewCacheError> {
        if !is_valid_sha256_hex(&analysis_key) {
            return Err(ReviewCacheError::InvalidInput);
        }
        validate_rules_version(rules_version)?;

        self.run_db("get_analysis", move |open, _bounds, _cancel| {
            let mut stmt = open.connection.prepare(
                "SELECT Document FROM Analyses WHERE AnalysisKey = ?1 AND RulesVersion = ?2",
            )?;
            let mut rows = stmt.query(params![&analysis_key, rules_version])?;
            if let Some(row) = rows.next()? {
                let document: String = row.get(0)?;
                Ok(Some(document))
            } else {
                Ok(None)
            }
        })
        .await
    }

    pub(crate) async fn put_analysis(
        self: &Arc<Self>,
        analysis_key: String,
        rules_version: u32,
        document: String,
    ) -> Result<(), ReviewCacheError> {
        if !is_valid_sha256_hex(&analysis_key) {
            return Err(ReviewCacheError::InvalidInput);
        }
        validate_rules_version(rules_version)?;
        let max_bytes = self.bounds.max_analysis_bytes;
        if document.len() > max_bytes {
            return Err(ReviewCacheError::TooLarge);
        }

        self.run_db("put_analysis", move |open, bounds, _cancel| {
            let seq = open.next_seq;
            open.next_seq = open.next_seq.saturating_add(1);
            let tx = open.connection.unchecked_transaction()?;
            tx.execute(
                "INSERT INTO Analyses (AnalysisKey, RulesVersion, Document, UpdatedAt) \
                 VALUES (?1, ?2, ?3, ?4) \
                 ON CONFLICT(AnalysisKey) DO UPDATE SET \
                   RulesVersion = excluded.RulesVersion, \
                   Document = excluded.Document, \
                   UpdatedAt = excluded.UpdatedAt",
                params![&analysis_key, rules_version, &document, seq],
            )?;
            let count: i64 =
                tx.query_row("SELECT COUNT(*) FROM Analyses", [], |row| row.get(0))?;
            let max_analyses = bounds.max_analyses as i64;
            if count > max_analyses {
                let excess = count - max_analyses;
                tx.execute(
                    "DELETE FROM Analyses WHERE AnalysisKey IN ( \
                        SELECT AnalysisKey FROM Analyses ORDER BY UpdatedAt ASC, AnalysisKey ASC LIMIT ?1 \
                     )",
                    params![excess],
                )?;
            }
            tx.commit()?;
            Ok(())
        })
        .await
    }

    pub(crate) async fn put_game_summary(
        self: &Arc<Self>,
        input: PutGameSummaryInput,
    ) -> Result<ReviewCacheCounts, ReviewCacheError> {
        validate_source_id(&input.source_id)?;
        if !is_valid_sha256_hex(&input.content_id) {
            return Err(ReviewCacheError::InvalidInput);
        }
        validate_rules_version(input.rules_version)?;
        if input.row_number_hint == 0 {
            return Err(ReviewCacheError::InvalidInput);
        }
        if let Some(ref date_key) = input.date_key {
            if !is_valid_date_key(date_key) {
                return Err(ReviewCacheError::InvalidInput);
            }
        }
        if let Some(ref game_time) = input.game_time {
            if game_time.len() > MAX_GAME_TIME_BYTES {
                return Err(ReviewCacheError::InvalidInput);
            }
        }
        match input.state {
            GameSummaryState::Failed => {
                if input.failed_attempts == 0 {
                    return Err(ReviewCacheError::InvalidInput);
                }
            }
            GameSummaryState::Reviewed | GameSummaryState::Skipped => {
                if input.failed_attempts != 0 {
                    return Err(ReviewCacheError::InvalidInput);
                }
            }
        }
        let max_bytes = self.bounds.max_game_summary_bytes;
        if input.document.len() > max_bytes {
            return Err(ReviewCacheError::TooLarge);
        }

        self.run_db("put_game_summary", move |open, bounds, _cancel| {
            let seq = open.next_seq;
            open.next_seq = open.next_seq.saturating_add(1);
            let tx = open.connection.unchecked_transaction()?;
            tx.execute(
                "INSERT INTO GameSummaries ( \
                    SourceId, ContentId, State, RulesVersion, DateKey, GameTime, TimeClass, \
                    UserSide, RowNumberHint, FailedAttempts, UnseenPasses, Document, UpdatedAt \
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 0, ?11, ?12) \
                 ON CONFLICT(SourceId, ContentId) DO UPDATE SET \
                    State = excluded.State, \
                    RulesVersion = excluded.RulesVersion, \
                    DateKey = excluded.DateKey, \
                    GameTime = excluded.GameTime, \
                    TimeClass = excluded.TimeClass, \
                    UserSide = excluded.UserSide, \
                    RowNumberHint = excluded.RowNumberHint, \
                    FailedAttempts = excluded.FailedAttempts, \
                    UnseenPasses = 0, \
                    Document = excluded.Document, \
                    UpdatedAt = excluded.UpdatedAt",
                params![
                    &input.source_id,
                    &input.content_id,
                    input.state.as_str(),
                    input.rules_version,
                    input.date_key.as_deref(),
                    input.game_time.as_deref(),
                    input.time_class.map(ReviewTimeClass::as_str),
                    input.user_side.map(ReviewUserSide::as_str),
                    input.row_number_hint,
                    input.failed_attempts,
                    &input.document,
                    seq,
                ],
            )?;

            let count: i64 =
                tx.query_row("SELECT COUNT(*) FROM GameSummaries", [], |row| row.get(0))?;
            let max_summaries = bounds.max_game_summaries as i64;
            if count > max_summaries {
                let excess = count - max_summaries;
                tx.execute(
                    "DELETE FROM GameSummaries WHERE rowid IN ( \
                        SELECT rowid FROM GameSummaries \
                        ORDER BY UpdatedAt ASC, SourceId ASC, ContentId ASC \
                        LIMIT ?1 \
                     )",
                    params![excess],
                )?;
            }

            let counts = query_counts(&tx, input.rules_version)?;
            tx.commit()?;
            Ok(counts)
        })
        .await
    }

    pub(crate) async fn report_invalid_document(
        self: &Arc<Self>,
        kind: InvalidDocumentKind,
        key: String,
        source_id: Option<String>,
    ) -> Result<(), ReviewCacheError> {
        if !is_valid_sha256_hex(&key) {
            return Err(ReviewCacheError::InvalidInput);
        }
        match kind {
            InvalidDocumentKind::Analysis => {
                if source_id.is_some() {
                    return Err(ReviewCacheError::InvalidInput);
                }
            }
            InvalidDocumentKind::GameSummary => {
                let Some(ref sid) = source_id else {
                    return Err(ReviewCacheError::InvalidInput);
                };
                validate_source_id(sid)?;
            }
        }

        self.run_db("report_invalid_document", move |open, _bounds, _cancel| {
            let key_prefix = key.get(..12).unwrap_or(&key);
            match kind {
                InvalidDocumentKind::Analysis => {
                    log::warn!(
                        "review cache: deleting invalid analysis document reported by renderer (key={key_prefix})"
                    );
                    open.connection.execute(
                        "DELETE FROM Analyses WHERE AnalysisKey = ?1",
                        params![&key],
                    )?;
                }
                InvalidDocumentKind::GameSummary => {
                    let sid = source_id.as_deref().unwrap_or("");
                    log::warn!(
                        "review cache: deleting invalid game summary document reported by renderer (content_id={key_prefix})"
                    );
                    open.connection.execute(
                        "DELETE FROM GameSummaries WHERE SourceId = ?1 AND ContentId = ?2",
                        params![sid, &key],
                    )?;
                }
            }
            Ok(())
        })
        .await
    }

    /// Queries reviewed game summaries for Insights and the Reviewed games list (O8, O9).
    pub(crate) async fn query_reviewed_window(
        self: &Arc<Self>,
        query: ReviewedWindowQuery,
    ) -> Result<ReviewedWindowResult, ReviewCacheError> {
        validate_rules_version(query.rules_version)?;
        let limit = match &query.mode {
            ReviewedWindowMode::Count { count } => {
                if *count == 0 {
                    return Err(ReviewCacheError::InvalidInput);
                }
                (*count as usize).saturating_mul(2)
            }
            ReviewedWindowMode::DateRange {
                start_date_key,
                end_date_key,
            } => {
                if !is_valid_date_key(start_date_key)
                    || !is_valid_date_key(end_date_key)
                    || start_date_key > end_date_key
                {
                    return Err(ReviewCacheError::InvalidInput);
                }
                usize::MAX
            }
        };

        self.run_db("query_reviewed_window", move |open, bounds, cancel| {
            let effective_limit = limit.min(bounds.max_window_rows);
            let fetch_limit = effective_limit.saturating_add(1) as i64;
            // One slot per class, in a fixed order, so the statement stays static and a repeated
            // or reordered list selects the same rows. All slots NULL means no filter.
            let tc = [
                ReviewTimeClass::Bullet,
                ReviewTimeClass::Blitz,
                ReviewTimeClass::Rapid,
                ReviewTimeClass::Classical,
            ]
            .map(|class| query.time_classes.contains(&class).then_some(class.as_str()));
            let tc_filtered = tc.iter().any(Option::is_some);
            let side = query.user_side.map(ReviewUserSide::as_str);

            let (start_date, end_date) = match &query.mode {
                ReviewedWindowMode::Count { .. } => (None, None),
                ReviewedWindowMode::DateRange {
                    start_date_key,
                    end_date_key,
                } => (Some(start_date_key.as_str()), Some(end_date_key.as_str())),
            };

            let mut stmt = open.connection.prepare(
                "SELECT SourceId, ContentId, RowNumberHint, Document \
                 FROM GameSummaries \
                 WHERE State = 'reviewed' \
                   AND RulesVersion = ?1 \
                   AND UnseenPasses = 0 \
                   AND (?2 = 0 OR TimeClass IN (?3, ?4, ?5, ?6)) \
                   AND (?7 IS NULL OR UserSide = ?7) \
                   AND (?8 IS NULL OR (DateKey IS NOT NULL AND DateKey >= ?8 AND DateKey <= ?9)) \
                 ORDER BY (DateKey IS NULL) ASC, DateKey DESC, (GameTime IS NULL) ASC, GameTime DESC, SourceId ASC, ContentId ASC \
                 LIMIT ?10",
            )?;
            let mapped = stmt.query_map(
                params![
                    query.rules_version,
                    tc_filtered,
                    tc[0],
                    tc[1],
                    tc[2],
                    tc[3],
                    side,
                    start_date,
                    end_date,
                    fetch_limit
                ],
                |row| {
                    Ok(ReviewedSummaryRow {
                        source_id: row.get(0)?,
                        content_id: row.get(1)?,
                        row_number_hint: row.get(2)?,
                        document: row.get(3)?,
                    })
                },
            )?;
            let mut rows_out = Vec::new();
            for row in mapped {
                if cancel.is_cancelled() {
                    return Err(DbOpError::Cancelled);
                }
                rows_out.push(row?);
            }

            let cut = rows_out.len() > effective_limit;
            if cut {
                rows_out.truncate(effective_limit);
            }
            // In Count mode, `cut` is only true when the global bound `max_window_rows` clipped the
            // requested `2 * N` window (not merely because more than `2 * N` games exist in the DB).
            let cut_by_bound = match query.mode {
                ReviewedWindowMode::Count { count } => {
                    cut && (count as usize).saturating_mul(2) > bounds.max_window_rows
                }
                ReviewedWindowMode::DateRange { .. } => cut,
            };
            Ok(ReviewedWindowResult {
                rows: rows_out,
                cut: cut_by_bound,
            })
        })
        .await
    }
}

#[derive(Debug)]
enum DbOpError {
    Sqlite(rusqlite::Error),
    Cancelled,
}

impl From<rusqlite::Error> for DbOpError {
    fn from(error: rusqlite::Error) -> Self {
        Self::Sqlite(error)
    }
}

impl From<DbOpError> for Error {
    fn from(error: DbOpError) -> Self {
        match error {
            DbOpError::Sqlite(err) => Error::Conflict(err.to_string()),
            DbOpError::Cancelled => Error::Cancellation,
        }
    }
}

/// A summary whose content a complete listing of its source no longer holds (`UnseenPasses > 0`,
/// for example the copy before a game got its clock comments) is kept for reuse until deletion,
/// but counted and shown nowhere: the game's current content has its own row.
fn query_counts(tx: &Connection, rules_version: u32) -> Result<ReviewCacheCounts, rusqlite::Error> {
    let reviewed: u32 = tx.query_row(
        "SELECT COUNT(*) FROM GameSummaries WHERE State = 'reviewed' AND RulesVersion = ?1 AND UnseenPasses = 0",
        params![rules_version],
        |row| row.get(0),
    )?;
    let failed: u32 = tx.query_row(
        "SELECT COUNT(*) FROM GameSummaries WHERE State = 'failed' AND RulesVersion = ?1 AND UnseenPasses = 0",
        params![rules_version],
        |row| row.get(0),
    )?;
    Ok(ReviewCacheCounts { reviewed, failed })
}

fn validate_source_id(source_id: &str) -> Result<(), ReviewCacheError> {
    if source_id.is_empty() || source_id.len() > MAX_SOURCE_ID_BYTES {
        return Err(ReviewCacheError::InvalidInput);
    }
    Ok(())
}

fn validate_rules_version(rules_version: u32) -> Result<(), ReviewCacheError> {
    if rules_version == 0 {
        return Err(ReviewCacheError::InvalidInput);
    }
    Ok(())
}

pub(crate) fn is_valid_sha256_hex(value: &str) -> bool {
    value.len() == SHA256_HEX_LEN
        && value
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

/// Validates an O6 date key: 8 ASCII digits `YYYYMMDD` with a 4-digit year (`0001..=9999`),
/// month `00..=12` (`00` = unknown), and day `00..=31` (`00` = unknown; `00` month requires `00` day).
pub(crate) fn is_valid_date_key(value: &str) -> bool {
    if value.len() != DATE_KEY_LEN || !value.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    let Ok(year) = value[0..4].parse::<u32>() else {
        return false;
    };
    let Ok(month) = value[4..6].parse::<u32>() else {
        return false;
    };
    let Ok(day) = value[6..8].parse::<u32>() else {
        return false;
    };
    if year == 0 || month > 12 || day > 31 {
        return false;
    }
    if month == 0 && day != 0 {
        return false;
    }
    true
}

fn open_or_recreate_cache(
    app_data: &AppDataDir,
    _cancel: &CancellationToken,
) -> OpenOutcome<OpenCache> {
    let dir = match open_coach_dir(app_data) {
        Ok(dir) => dir,
        Err(reason) => return OpenOutcome::Unavailable(reason),
    };

    let existing = match entry_exists(&dir, CACHE_FILE_NAME) {
        Ok(exists) => exists,
        Err(reason) => {
            log::warn!("review cache: {reason}, attempting reset");
            true
        }
    };

    if existing {
        match open_existing_cache(&dir) {
            Ok(open) => return OpenOutcome::Opened(open),
            Err(reason) => {
                log::warn!("review cache: resetting invalid or incompatible cache: {reason}");
                // All handles from `open_existing_cache` are already dropped before removal.
                if let Err(remove_err) = remove_cache_files(&dir) {
                    return OpenOutcome::Unavailable(remove_err);
                }
            }
        }
    }

    match create_fresh_cache(&dir) {
        Ok(open) => OpenOutcome::Opened(open),
        Err(reason) => OpenOutcome::Unavailable(reason),
    }
}

fn open_existing_cache(dir: &AuthorizedDir) -> Result<OpenCache, String> {
    let connection =
        open_existing_and_validate(dir, CACHE_FILE_NAME, SCHEMA_VERSION, CACHE_REQUIRED_TABLES)
            .map_err(|error| error.to_string())?;
    let next_seq = read_next_seq(&connection)?;
    Ok(OpenCache {
        connection,
        next_seq,
    })
}

fn remove_cache_files(dir: &AuthorizedDir) -> Result<(), String> {
    for leaf in CACHE_SIDE_FILES {
        let leaf_os = OsStr::new(leaf);
        match entry_identity_at(dir.descriptor(), leaf_os, false) {
            Ok(identity) => match dir.remove_leaf_identified_pair(leaf_os, identity) {
                Ok(()) => {}
                Err(error) if error.is_missing_entry() => {}
                Err(error) => {
                    return Err(format!("could not remove {leaf}: {error}"));
                }
            },
            Err(error) if error.is_missing_entry() => {}
            Err(error) => {
                return Err(format!("could not inspect {leaf} for removal: {error}"));
            }
        }
    }
    dir.descriptor()
        .sync_all()
        .map_err(|error| format!("directory sync after removal failed: {error}"))?;
    Ok(())
}

fn create_fresh_cache(dir: &AuthorizedDir) -> Result<OpenCache, String> {
    let schema_sql = format!(
        "PRAGMA journal_mode=DELETE; \
         PRAGMA synchronous=NORMAL; \
         PRAGMA temp_store=FILE; \
         BEGIN IMMEDIATE; \
         CREATE TABLE Analyses ( \
             AnalysisKey TEXT PRIMARY KEY NOT NULL, \
             RulesVersion INTEGER NOT NULL, \
             Document TEXT NOT NULL, \
             UpdatedAt INTEGER NOT NULL \
         ); \
         CREATE INDEX AnalysesUpdatedAt ON Analyses(UpdatedAt, AnalysisKey); \
         CREATE TABLE GameSummaries ( \
             SourceId TEXT NOT NULL, \
             ContentId TEXT NOT NULL, \
             State TEXT NOT NULL, \
             RulesVersion INTEGER NOT NULL, \
             DateKey TEXT, \
             GameTime TEXT, \
             TimeClass TEXT, \
             UserSide TEXT, \
             RowNumberHint INTEGER NOT NULL, \
             FailedAttempts INTEGER NOT NULL, \
             UnseenPasses INTEGER NOT NULL, \
             Document TEXT NOT NULL, \
             UpdatedAt INTEGER NOT NULL, \
             PRIMARY KEY (SourceId, ContentId) \
         ); \
         CREATE INDEX GameSummariesUpdatedAt ON GameSummaries(UpdatedAt, SourceId, ContentId); \
         CREATE INDEX GameSummariesReviewedOrder \
             ON GameSummaries(State, TimeClass, UserSide, DateKey DESC, GameTime DESC, SourceId, ContentId); \
         PRAGMA user_version = {SCHEMA_VERSION}; \
         COMMIT;"
    );
    let connection = create_fresh_database(dir, CACHE_FILE_NAME, &schema_sql)?;
    Ok(OpenCache {
        connection,
        next_seq: 1,
    })
}

fn read_next_seq(connection: &Connection) -> Result<i64, String> {
    let max_a: i64 = connection
        .query_row(
            "SELECT COALESCE(MAX(UpdatedAt), 0) FROM Analyses",
            [],
            |r| r.get(0),
        )
        .map_err(|error| format!("read max seq (analyses) failed: {error}"))?;
    let max_s: i64 = connection
        .query_row(
            "SELECT COALESCE(MAX(UpdatedAt), 0) FROM GameSummaries",
            [],
            |r| r.get(0),
        )
        .map_err(|error| format!("read max seq (summaries) failed: {error}"))?;
    Ok(max_a.max(max_s).saturating_add(1))
}

// ---------------------------------------------------------------------------
// Tauri commands (Phase 2: only the commands called by the background driver)
// ---------------------------------------------------------------------------

#[tauri::command]
#[specta::specta]
pub(crate) async fn review_cache_reconcile_source(
    source_id: String,
    rules_version: u32,
    seen: Vec<SeenGameInput>,
    listing_complete: bool,
    state: tauri::State<'_, AppState>,
) -> Result<ReconcileSourceResult, ReviewCacheError> {
    state
        .review_cache
        .reconcile_source(source_id, rules_version, seen, listing_complete)
        .await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn review_cache_prune_sources(
    active_source_ids: Vec<String>,
    rules_version: u32,
    state: tauri::State<'_, AppState>,
) -> Result<ReviewCacheCounts, ReviewCacheError> {
    state
        .review_cache
        .prune_sources(active_source_ids, rules_version)
        .await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn review_cache_get_analysis(
    analysis_key: String,
    rules_version: u32,
    state: tauri::State<'_, AppState>,
) -> Result<Option<String>, ReviewCacheError> {
    state
        .review_cache
        .get_analysis(analysis_key, rules_version)
        .await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn review_cache_put_analysis(
    analysis_key: String,
    rules_version: u32,
    document: String,
    state: tauri::State<'_, AppState>,
) -> Result<(), ReviewCacheError> {
    state
        .review_cache
        .put_analysis(analysis_key, rules_version, document)
        .await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn review_cache_put_game_summary(
    input: PutGameSummaryInput,
    state: tauri::State<'_, AppState>,
) -> Result<ReviewCacheCounts, ReviewCacheError> {
    state.review_cache.put_game_summary(input).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn review_cache_report_invalid(
    kind: InvalidDocumentKind,
    key: String,
    source_id: Option<String>,
    state: tauri::State<'_, AppState>,
) -> Result<(), ReviewCacheError> {
    state
        .review_cache
        .report_invalid_document(kind, key, source_id)
        .await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn review_cache_query_reviewed_window(
    query: ReviewedWindowQuery,
    state: tauri::State<'_, AppState>,
) -> Result<ReviewedWindowResult, ReviewCacheError> {
    state.review_cache.query_reviewed_window(query).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn hex_key(ch: char) -> String {
        std::iter::repeat_n(ch, 64).collect()
    }

    fn hex_key_num(n: usize) -> String {
        format!("{n:064x}")
    }

    #[allow(clippy::too_many_arguments)]
    fn sample_summary(
        source_id: &str,
        content_id: String,
        state: GameSummaryState,
        rules_version: u32,
        date_key: Option<&str>,
        game_time: Option<&str>,
        time_class: Option<ReviewTimeClass>,
        user_side: Option<ReviewUserSide>,
        row_number_hint: u32,
        failed_attempts: u32,
    ) -> PutGameSummaryInput {
        PutGameSummaryInput {
            source_id: source_id.to_string(),
            content_id,
            state,
            rules_version,
            date_key: date_key.map(str::to_string),
            game_time: game_time.map(str::to_string),
            time_class,
            user_side,
            row_number_hint,
            failed_attempts,
            document: format!("{{\"state\":\"{}\"}}", state.as_str()),
        }
    }

    #[tokio::test]
    async fn creates_cache_and_roundtrips_analysis_and_summary() {
        let dir = tempfile::tempdir().unwrap();
        let cache = ReviewCache::for_test(
            AppDataDir::for_test(dir.path()),
            true,
            CacheBounds::default(),
        );
        let key = hex_key('a');
        assert_eq!(cache.get_analysis(key.clone(), 1).await.unwrap(), None);
        cache
            .put_analysis(key.clone(), 1, "{\"ok\":true}".into())
            .await
            .unwrap();
        assert_eq!(
            cache.get_analysis(key.clone(), 1).await.unwrap(),
            Some("{\"ok\":true}".into())
        );
        // Different rules version counts as absent.
        assert_eq!(cache.get_analysis(key, 2).await.unwrap(), None);
        assert!(dir.path().join("coach").join("reviews.db3").is_file());
    }

    #[tokio::test]
    async fn unavailable_without_instance_lock() {
        let dir = tempfile::tempdir().unwrap();
        let cache = ReviewCache::for_test(
            AppDataDir::for_test(dir.path()),
            false,
            CacheBounds::default(),
        );
        assert_eq!(
            cache.get_analysis(hex_key('a'), 1).await,
            Err(ReviewCacheError::Unavailable)
        );
        assert!(!dir.path().join("coach").exists());
    }

    #[tokio::test]
    async fn wrong_version_removes_file_and_side_files_and_recreates() {
        let dir = tempfile::tempdir().unwrap();
        let coach_dir = dir.path().join("coach");
        fs::create_dir_all(&coach_dir).unwrap();
        let db_path = coach_dir.join("reviews.db3");
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch("PRAGMA user_version = 99; CREATE TABLE Old(x INT);")
                .unwrap();
        }
        fs::write(coach_dir.join("reviews.db3-wal"), b"stale-wal").unwrap();
        fs::write(coach_dir.join("reviews.db3-shm"), b"stale-shm").unwrap();
        fs::write(coach_dir.join("reviews.db3-journal"), b"stale-journal").unwrap();

        let cache = ReviewCache::for_test(
            AppDataDir::for_test(dir.path()),
            true,
            CacheBounds::default(),
        );
        cache
            .put_analysis(hex_key('b'), 1, "{\"fresh\":true}".into())
            .await
            .unwrap();
        assert!(!coach_dir.join("reviews.db3-wal").exists());
        assert!(!coach_dir.join("reviews.db3-shm").exists());
        assert!(!coach_dir.join("reviews.db3-journal").exists());
        assert_eq!(
            cache.get_analysis(hex_key('b'), 1).await.unwrap(),
            Some("{\"fresh\":true}".into())
        );
    }

    #[tokio::test]
    async fn failed_integrity_check_and_unopenable_file_reset_with_side_files() {
        // 1. Corrupt bytes (fails open/integrity check)
        let dir = tempfile::tempdir().unwrap();
        let coach_dir = dir.path().join("coach");
        fs::create_dir_all(&coach_dir).unwrap();
        fs::write(
            coach_dir.join("reviews.db3"),
            b"not a valid sqlite database file",
        )
        .unwrap();
        fs::write(coach_dir.join("reviews.db3-wal"), b"wal").unwrap();

        let cache = ReviewCache::for_test(
            AppDataDir::for_test(dir.path()),
            true,
            CacheBounds::default(),
        );
        cache
            .put_analysis(hex_key('c'), 1, "{\"recovered\":1}".into())
            .await
            .unwrap();
        assert!(!coach_dir.join("reviews.db3-wal").exists());
        assert_eq!(
            cache.get_analysis(hex_key('c'), 1).await.unwrap(),
            Some("{\"recovered\":1}".into())
        );

        // 2. Valid header + right user_version, corrupted page payload (fails integrity_check)
        let dir2 = tempfile::tempdir().unwrap();
        let cache2 = ReviewCache::for_test(
            AppDataDir::for_test(dir2.path()),
            true,
            CacheBounds::default(),
        );
        cache2
            .put_analysis(hex_key('d'), 1, "{\"seed\":1}".into())
            .await
            .unwrap();
        cache2.shutdown().await;

        let db_path = dir2.path().join("coach").join("reviews.db3");
        let mut bytes = fs::read(&db_path).unwrap();
        // Corrupt page 2's B-tree header while leaving page 1's SQLite header & user_version intact.
        assert!(bytes.len() >= 8192);
        for byte in &mut bytes[4096..4128] {
            *byte = 0xff;
        }
        fs::write(&db_path, bytes).unwrap();
        fs::write(dir2.path().join("coach").join("reviews.db3-shm"), b"shm").unwrap();

        let cache2_reopened = ReviewCache::for_test(
            AppDataDir::for_test(dir2.path()),
            true,
            CacheBounds::default(),
        );
        assert_eq!(
            cache2_reopened.get_analysis(hex_key('d'), 1).await.unwrap(),
            None
        );
        assert!(!dir2.path().join("coach").join("reviews.db3-shm").exists());
    }

    #[tokio::test]
    async fn failed_removal_closes_cache_for_the_run() {
        let dir = tempfile::tempdir().unwrap();
        let coach_dir = dir.path().join("coach");
        // A directory named `reviews.db3` cannot be opened as a file or removed as a leaf file.
        fs::create_dir_all(coach_dir.join("reviews.db3")).unwrap();

        let cache = ReviewCache::for_test(
            AppDataDir::for_test(dir.path()),
            true,
            CacheBounds::default(),
        );
        assert_eq!(
            cache.get_analysis(hex_key('a'), 1).await,
            Err(ReviewCacheError::Unavailable)
        );
        // Even if the blocker is later cleared, the cache stays closed for the rest of the run.
        fs::remove_dir(coach_dir.join("reviews.db3")).unwrap();
        assert_eq!(
            cache.get_analysis(hex_key('a'), 1).await,
            Err(ReviewCacheError::Unavailable)
        );
    }

    #[tokio::test]
    async fn error_enum_variants_have_no_sqlite_text() {
        let dir = tempfile::tempdir().unwrap();
        let cache = ReviewCache::for_test(
            AppDataDir::for_test(dir.path()),
            true,
            CacheBounds {
                max_analysis_bytes: 16,
                max_game_summary_bytes: 16,
                ..CacheBounds::default()
            },
        );
        assert_eq!(
            cache.get_analysis("not-hex".into(), 1).await,
            Err(ReviewCacheError::InvalidInput)
        );
        assert_eq!(
            cache.put_analysis(hex_key('a'), 1, "x".repeat(32)).await,
            Err(ReviewCacheError::TooLarge)
        );
        for variant in [
            ReviewCacheError::Unavailable,
            ReviewCacheError::InvalidInput,
            ReviewCacheError::TooLarge,
            ReviewCacheError::Storage,
            ReviewCacheError::Cancelled,
        ] {
            let rendered = variant.to_string().to_lowercase();
            assert!(
                !rendered.contains("sqlite"),
                "leaked sqlite text: {rendered}"
            );
            assert!(!rendered.contains("reviews.db3"), "leaked path: {rendered}");
        }
    }

    #[tokio::test]
    async fn bounds_and_lru_eviction_order() {
        let dir = tempfile::tempdir().unwrap();
        let cache = ReviewCache::for_test(
            AppDataDir::for_test(dir.path()),
            true,
            CacheBounds {
                max_analyses: 2,
                max_game_summaries: 2,
                ..CacheBounds::default()
            },
        );
        let k1 = hex_key_num(1);
        let k2 = hex_key_num(2);
        let k3 = hex_key_num(3);
        cache.put_analysis(k1.clone(), 1, "1".into()).await.unwrap();
        cache.put_analysis(k2.clone(), 1, "2".into()).await.unwrap();
        // Refresh k1 so k2 is now least recently written.
        cache
            .put_analysis(k1.clone(), 1, "1b".into())
            .await
            .unwrap();
        cache.put_analysis(k3.clone(), 1, "3".into()).await.unwrap();

        assert_eq!(cache.get_analysis(k1, 1).await.unwrap(), Some("1b".into()));
        assert_eq!(cache.get_analysis(k2, 1).await.unwrap(), None);
        assert_eq!(cache.get_analysis(k3, 1).await.unwrap(), Some("3".into()));

        // Same for game summaries.
        let s1 = hex_key_num(11);
        let s2 = hex_key_num(12);
        let s3 = hex_key_num(13);
        cache
            .put_game_summary(sample_summary(
                "src",
                s1.clone(),
                GameSummaryState::Reviewed,
                1,
                Some("20261101"),
                None,
                Some(ReviewTimeClass::Blitz),
                Some(ReviewUserSide::White),
                1,
                0,
            ))
            .await
            .unwrap();
        cache
            .put_game_summary(sample_summary(
                "src",
                s2.clone(),
                GameSummaryState::Reviewed,
                1,
                Some("20261102"),
                None,
                Some(ReviewTimeClass::Blitz),
                Some(ReviewUserSide::White),
                2,
                0,
            ))
            .await
            .unwrap();
        // Refresh s1 so s2 is evicted when s3 arrives.
        cache
            .put_game_summary(sample_summary(
                "src",
                s1.clone(),
                GameSummaryState::Reviewed,
                1,
                Some("20261101"),
                None,
                Some(ReviewTimeClass::Blitz),
                Some(ReviewUserSide::White),
                1,
                0,
            ))
            .await
            .unwrap();
        cache
            .put_game_summary(sample_summary(
                "src",
                s3.clone(),
                GameSummaryState::Reviewed,
                1,
                Some("20261103"),
                None,
                Some(ReviewTimeClass::Blitz),
                Some(ReviewUserSide::White),
                3,
                0,
            ))
            .await
            .unwrap();

        let rec = cache
            .reconcile_source(
                "src".into(),
                1,
                vec![
                    SeenGameInput {
                        content_id: s1.clone(),
                        row_number: 1,
                    },
                    SeenGameInput {
                        content_id: s2.clone(),
                        row_number: 2,
                    },
                    SeenGameInput {
                        content_id: s3.clone(),
                        row_number: 3,
                    },
                ],
                false,
            )
            .await
            .unwrap();
        assert_eq!(
            rec.pending
                .iter()
                .map(|p| p.content_id.clone())
                .collect::<Vec<_>>(),
            vec![s2]
        );
    }

    #[tokio::test]
    async fn report_invalid_deletes_analysis_and_summary() {
        let dir = tempfile::tempdir().unwrap();
        let cache = ReviewCache::for_test(
            AppDataDir::for_test(dir.path()),
            true,
            CacheBounds::default(),
        );
        let key = hex_key('e');
        cache
            .put_analysis(key.clone(), 1, "{}".into())
            .await
            .unwrap();
        cache
            .report_invalid_document(InvalidDocumentKind::Analysis, key.clone(), None)
            .await
            .unwrap();
        assert_eq!(cache.get_analysis(key, 1).await.unwrap(), None);

        let cid = hex_key('f');
        cache
            .put_game_summary(sample_summary(
                "src",
                cid.clone(),
                GameSummaryState::Reviewed,
                1,
                Some("20261120"),
                None,
                None,
                Some(ReviewUserSide::White),
                1,
                0,
            ))
            .await
            .unwrap();
        cache
            .report_invalid_document(
                InvalidDocumentKind::GameSummary,
                cid.clone(),
                Some("src".into()),
            )
            .await
            .unwrap();
        let rec = cache
            .reconcile_source(
                "src".into(),
                1,
                vec![SeenGameInput {
                    content_id: cid.clone(),
                    row_number: 1,
                }],
                false,
            )
            .await
            .unwrap();
        assert_eq!(
            rec.pending
                .iter()
                .map(|p| p.content_id.clone())
                .collect::<Vec<_>>(),
            vec![cid]
        );
    }

    #[tokio::test]
    async fn reconcile_lookup_rules_row_hint_and_unseen_cleanup() {
        let dir = tempfile::tempdir().unwrap();
        let cache = ReviewCache::for_test(
            AppDataDir::for_test(dir.path()),
            true,
            CacheBounds::default(),
        );
        let unknown = hex_key_num(1);
        let failed_one = hex_key_num(2);
        let failed_two = hex_key_num(3);
        let skipped = hex_key_num(4);
        let reviewed = hex_key_num(5);
        let old_rules = hex_key_num(6);

        cache
            .put_game_summary(sample_summary(
                "s1",
                failed_one.clone(),
                GameSummaryState::Failed,
                2,
                None,
                None,
                None,
                None,
                10,
                1,
            ))
            .await
            .unwrap();
        cache
            .put_game_summary(sample_summary(
                "s1",
                failed_two.clone(),
                GameSummaryState::Failed,
                2,
                None,
                None,
                None,
                None,
                11,
                2,
            ))
            .await
            .unwrap();
        cache
            .put_game_summary(sample_summary(
                "s1",
                skipped.clone(),
                GameSummaryState::Skipped,
                2,
                None,
                None,
                None,
                None,
                12,
                0,
            ))
            .await
            .unwrap();
        cache
            .put_game_summary(sample_summary(
                "s1",
                reviewed.clone(),
                GameSummaryState::Reviewed,
                2,
                Some("20261125"),
                Some("12:00:00"),
                Some(ReviewTimeClass::Rapid),
                Some(ReviewUserSide::Black),
                13,
                0,
            ))
            .await
            .unwrap();
        cache
            .put_game_summary(sample_summary(
                "s1",
                old_rules.clone(),
                GameSummaryState::Reviewed,
                1,
                Some("20261124"),
                None,
                Some(ReviewTimeClass::Rapid),
                Some(ReviewUserSide::Black),
                14,
                0,
            ))
            .await
            .unwrap();

        let rec = cache
            .reconcile_source(
                "s1".into(),
                2,
                vec![
                    SeenGameInput {
                        content_id: unknown.clone(),
                        row_number: 1,
                    },
                    SeenGameInput {
                        content_id: failed_one.clone(),
                        row_number: 2,
                    },
                    SeenGameInput {
                        content_id: failed_two.clone(),
                        row_number: 3,
                    },
                    SeenGameInput {
                        content_id: skipped.clone(),
                        row_number: 4,
                    },
                    SeenGameInput {
                        content_id: reviewed.clone(),
                        row_number: 99,
                    },
                    SeenGameInput {
                        content_id: old_rules.clone(),
                        row_number: 6,
                    },
                ],
                false,
            )
            .await
            .unwrap();
        assert_eq!(
            rec.pending,
            vec![
                PendingGame {
                    content_id: unknown,
                    prior_failed_attempts: 0,
                },
                PendingGame {
                    content_id: failed_one,
                    prior_failed_attempts: 1,
                },
                PendingGame {
                    content_id: old_rules,
                    prior_failed_attempts: 0,
                },
            ]
        );

        // Row number hint was updated for `reviewed` from 13 to 99.
        let win = cache
            .query_reviewed_window(ReviewedWindowQuery {
                rules_version: 2,
                mode: ReviewedWindowMode::Count { count: 10 },
                time_classes: Vec::new(),
                user_side: None,
            })
            .await
            .unwrap();
        assert_eq!(win.rows.len(), 1);
        assert_eq!(win.rows[0].content_id, reviewed);
        assert_eq!(win.rows[0].row_number_hint, 99);

        // Incomplete listing does not bump unseen passes.
        cache
            .reconcile_source("s1".into(), 2, vec![], false)
            .await
            .unwrap();
        cache
            .reconcile_source("s1".into(), 2, vec![], false)
            .await
            .unwrap();
        let still_there = cache
            .query_reviewed_window(ReviewedWindowQuery {
                rules_version: 2,
                mode: ReviewedWindowMode::Count { count: 10 },
                time_classes: Vec::new(),
                user_side: None,
            })
            .await
            .unwrap();
        assert_eq!(still_there.rows.len(), 1);

        // One complete listing missing `reviewed` raises unseen to 1 (still kept).
        cache
            .reconcile_source("s1".into(), 2, vec![], true)
            .await
            .unwrap();
        // Seeing it again resets unseen to 0.
        cache
            .reconcile_source(
                "s1".into(),
                2,
                vec![SeenGameInput {
                    content_id: reviewed.clone(),
                    row_number: 100,
                }],
                true,
            )
            .await
            .unwrap();
        let window = || {
            cache.query_reviewed_window(ReviewedWindowQuery {
                rules_version: 2,
                mode: ReviewedWindowMode::Count { count: 10 },
                time_classes: Vec::new(),
                user_side: None,
            })
        };
        let seen_again = || {
            cache.reconcile_source(
                "s1".into(),
                2,
                vec![SeenGameInput {
                    content_id: reviewed.clone(),
                    row_number: 100,
                }],
                true,
            )
        };
        // Missing once -> unseen = 1: kept for reuse, but neither shown nor counted.
        let missed = cache
            .reconcile_source("s1".into(), 2, vec![], true)
            .await
            .unwrap();
        assert_eq!(missed.counts.reviewed, 0);
        assert!(window().await.unwrap().rows.is_empty());
        // Seen again, the kept summary returns without a new review.
        let returned = seen_again().await.unwrap();
        assert!(returned.pending.is_empty());
        assert_eq!(returned.counts.reviewed, 1);
        assert_eq!(window().await.unwrap().rows.len(), 1);

        // Missing two complete listings -> unseen = 2 -> deleted, so it is reviewed anew.
        for _ in 0..2 {
            cache
                .reconcile_source("s1".into(), 2, vec![], true)
                .await
                .unwrap();
        }
        let after_two_misses = seen_again().await.unwrap();
        assert_eq!(
            after_two_misses
                .pending
                .iter()
                .map(|game| game.content_id.clone())
                .collect::<Vec<_>>(),
            vec![reviewed.clone()]
        );
    }

    #[tokio::test]
    async fn prune_sources_deletes_dropped_source_summaries() {
        let dir = tempfile::tempdir().unwrap();
        let cache = ReviewCache::for_test(
            AppDataDir::for_test(dir.path()),
            true,
            CacheBounds::default(),
        );
        cache
            .put_game_summary(sample_summary(
                "keep",
                hex_key_num(1),
                GameSummaryState::Reviewed,
                1,
                Some("20261120"),
                None,
                None,
                Some(ReviewUserSide::White),
                1,
                0,
            ))
            .await
            .unwrap();
        cache
            .put_game_summary(sample_summary(
                "drop",
                hex_key_num(2),
                GameSummaryState::Reviewed,
                1,
                Some("20261121"),
                None,
                None,
                Some(ReviewUserSide::White),
                2,
                0,
            ))
            .await
            .unwrap();
        let counts = cache.prune_sources(vec!["keep".into()], 1).await.unwrap();
        assert_eq!(counts.reviewed, 1);
        let win = cache
            .query_reviewed_window(ReviewedWindowQuery {
                rules_version: 1,
                mode: ReviewedWindowMode::Count { count: 10 },
                time_classes: Vec::new(),
                user_side: None,
            })
            .await
            .unwrap();
        assert_eq!(win.rows.len(), 1);
        assert_eq!(win.rows[0].source_id, "keep");
    }

    #[tokio::test]
    async fn changed_game_content_replaces_its_old_summary_in_window_and_counts_at_once() {
        let dir = tempfile::tempdir().unwrap();
        let cache = ReviewCache::for_test(
            AppDataDir::for_test(dir.path()),
            true,
            CacheBounds::default(),
        );
        let without_clocks = hex_key_num(1);
        let with_clocks = hex_key_num(2);
        let reviewed = |content_id: String| {
            sample_summary(
                "s",
                content_id,
                GameSummaryState::Reviewed,
                1,
                Some("20261128"),
                Some("09:00:00"),
                Some(ReviewTimeClass::Rapid),
                Some(ReviewUserSide::White),
                1,
                0,
            )
        };
        cache
            .put_game_summary(reviewed(without_clocks.clone()))
            .await
            .unwrap();
        let failed = sample_summary(
            "s",
            hex_key_num(3),
            GameSummaryState::Failed,
            1,
            None,
            None,
            None,
            None,
            2,
            1,
        );
        cache.put_game_summary(failed).await.unwrap();
        // The game got its clock comments: a complete listing now holds only the new content.
        let reconciled = cache
            .reconcile_source(
                "s".into(),
                1,
                vec![SeenGameInput {
                    content_id: with_clocks.clone(),
                    row_number: 1,
                }],
                true,
            )
            .await
            .unwrap();
        assert_eq!(reconciled.counts.reviewed, 0);
        assert_eq!(
            reconciled.counts.failed, 0,
            "a game no longer listed counted as failed"
        );
        let counts = cache
            .put_game_summary(reviewed(with_clocks.clone()))
            .await
            .unwrap();
        assert_eq!(counts.reviewed, 1, "the game was counted twice");
        let window = cache
            .query_reviewed_window(ReviewedWindowQuery {
                rules_version: 1,
                mode: ReviewedWindowMode::Count { count: 10 },
                time_classes: Vec::new(),
                user_side: None,
            })
            .await
            .unwrap();
        assert_eq!(
            window
                .rows
                .iter()
                .map(|row| row.content_id.clone())
                .collect::<Vec<_>>(),
            vec![with_clocks],
            "the summary of the old content still counted beside the new one"
        );
    }

    #[tokio::test]
    async fn window_queries_filter_order_ties_undated_and_cut_flag() {
        let dir = tempfile::tempdir().unwrap();
        let cache = ReviewCache::for_test(
            AppDataDir::for_test(dir.path()),
            true,
            CacheBounds {
                max_window_rows: 3,
                ..CacheBounds::default()
            },
        );
        let c_newest_late = hex_key_num(1);
        let c_newest_early = hex_key_num(2);
        let c_older = hex_key_num(3);
        let c_undated = hex_key_num(4);
        let c_failed = hex_key_num(5);
        let c_skipped = hex_key_num(6);

        // Two games on the same day ordered by time.
        cache
            .put_game_summary(sample_summary(
                "s",
                c_newest_early.clone(),
                GameSummaryState::Reviewed,
                1,
                Some("20261128"),
                Some("09:00:00"),
                Some(ReviewTimeClass::Blitz),
                Some(ReviewUserSide::White),
                1,
                0,
            ))
            .await
            .unwrap();
        cache
            .put_game_summary(sample_summary(
                "s",
                c_newest_late.clone(),
                GameSummaryState::Reviewed,
                1,
                Some("20261128"),
                Some("18:30:00"),
                Some(ReviewTimeClass::Blitz),
                Some(ReviewUserSide::White),
                2,
                0,
            ))
            .await
            .unwrap();
        cache
            .put_game_summary(sample_summary(
                "s",
                c_older.clone(),
                GameSummaryState::Reviewed,
                1,
                Some("20261015"),
                None,
                Some(ReviewTimeClass::Rapid),
                Some(ReviewUserSide::Black),
                3,
                0,
            ))
            .await
            .unwrap();
        cache
            .put_game_summary(sample_summary(
                "s",
                c_undated.clone(),
                GameSummaryState::Reviewed,
                1,
                None,
                None,
                Some(ReviewTimeClass::Blitz),
                Some(ReviewUserSide::White),
                4,
                0,
            ))
            .await
            .unwrap();
        cache
            .put_game_summary(sample_summary(
                "s",
                c_failed,
                GameSummaryState::Failed,
                1,
                Some("20261128"),
                Some("23:00:00"),
                Some(ReviewTimeClass::Blitz),
                Some(ReviewUserSide::White),
                5,
                1,
            ))
            .await
            .unwrap();
        cache
            .put_game_summary(sample_summary(
                "s",
                c_skipped,
                GameSummaryState::Skipped,
                1,
                Some("20261128"),
                Some("23:30:00"),
                Some(ReviewTimeClass::Blitz),
                Some(ReviewUserSide::White),
                6,
                0,
            ))
            .await
            .unwrap();

        // Count(2) requests 2*2 = 4 > max_window_rows (3) -> cut = true, only reviewed rows,
        // newest first, ties by time, undated last.
        let all = cache
            .query_reviewed_window(ReviewedWindowQuery {
                rules_version: 1,
                mode: ReviewedWindowMode::Count { count: 2 },
                time_classes: Vec::new(),
                user_side: None,
            })
            .await
            .unwrap();
        assert!(all.cut);
        assert_eq!(
            all.rows
                .iter()
                .map(|r| r.content_id.clone())
                .collect::<Vec<_>>(),
            vec![
                c_newest_late.clone(),
                c_newest_early.clone(),
                c_older.clone()
            ]
        );

        // Filter by time class + side: Blitz + White with Count(1) returns the newest 2 rows.
        let blitz_white = cache
            .query_reviewed_window(ReviewedWindowQuery {
                rules_version: 1,
                mode: ReviewedWindowMode::Count { count: 1 }, // 2 * 1 = 2 <= max_window_rows
                time_classes: vec![ReviewTimeClass::Blitz],
                user_side: Some(ReviewUserSide::White),
            })
            .await
            .unwrap();
        assert!(!blitz_white.cut);
        assert_eq!(
            blitz_white
                .rows
                .iter()
                .map(|r| r.content_id.clone())
                .collect::<Vec<_>>(),
            vec![c_newest_late.clone(), c_newest_early.clone()]
        );

        // Count(2) for Blitz + White fits all 3 rows, with the undated row last.
        let blitz_white_all = cache
            .query_reviewed_window(ReviewedWindowQuery {
                rules_version: 1,
                mode: ReviewedWindowMode::Count { count: 2 },
                time_classes: vec![ReviewTimeClass::Blitz],
                user_side: Some(ReviewUserSide::White),
            })
            .await
            .unwrap();
        assert!(!blitz_white_all.cut);
        assert_eq!(
            blitz_white_all
                .rows
                .iter()
                .map(|r| r.content_id.clone())
                .collect::<Vec<_>>(),
            vec![c_newest_late.clone(), c_newest_early.clone(), c_undated]
        );

        // Undated rows are outside every dated window.
        let dated = cache
            .query_reviewed_window(ReviewedWindowQuery {
                rules_version: 1,
                mode: ReviewedWindowMode::DateRange {
                    start_date_key: "20260101".into(),
                    end_date_key: "20261231".into(),
                },
                time_classes: vec![ReviewTimeClass::Blitz],
                user_side: Some(ReviewUserSide::White),
            })
            .await
            .unwrap();
        assert!(!dated.cut);
        assert_eq!(
            dated
                .rows
                .iter()
                .map(|r| r.content_id.clone())
                .collect::<Vec<_>>(),
            vec![c_newest_late, c_newest_early]
        );

        // DateRange exceeding max_window_rows (3) truncates and sets cut == true.
        let c_fourth_dated = hex_key_num(7);
        cache
            .put_game_summary(sample_summary(
                "s",
                c_fourth_dated,
                GameSummaryState::Reviewed,
                1,
                Some("20260901"),
                None,
                Some(ReviewTimeClass::Classical),
                Some(ReviewUserSide::White),
                7,
                0,
            ))
            .await
            .unwrap();
        let dated_cut = cache
            .query_reviewed_window(ReviewedWindowQuery {
                rules_version: 1,
                mode: ReviewedWindowMode::DateRange {
                    start_date_key: "20260101".into(),
                    end_date_key: "20261231".into(),
                },
                time_classes: Vec::new(),
                user_side: None,
            })
            .await
            .unwrap();
        assert!(dated_cut.cut);
        assert_eq!(dated_cut.rows.len(), 3);
    }

    #[tokio::test]
    async fn window_query_filters_by_a_combination_of_time_classes_before_the_limit() {
        let dir = tempfile::tempdir().unwrap();
        let cache = ReviewCache::for_test(
            AppDataDir::for_test(dir.path()),
            true,
            CacheBounds::default(),
        );
        // Newest first: classical, blitz, rapid, bullet, no time class, rapid.
        let rows = [
            ("20261128", Some(ReviewTimeClass::Classical)),
            ("20261127", Some(ReviewTimeClass::Blitz)),
            ("20261126", Some(ReviewTimeClass::Rapid)),
            ("20261125", Some(ReviewTimeClass::Bullet)),
            ("20261124", None),
            ("20261123", Some(ReviewTimeClass::Rapid)),
        ];
        for (index, (date_key, time_class)) in rows.iter().enumerate() {
            cache
                .put_game_summary(sample_summary(
                    "s",
                    hex_key_num(index + 1),
                    GameSummaryState::Reviewed,
                    1,
                    Some(date_key),
                    None,
                    *time_class,
                    Some(ReviewUserSide::White),
                    index as u32 + 1,
                    0,
                ))
                .await
                .unwrap();
        }
        let query = |count: u32, time_classes: Vec<ReviewTimeClass>| {
            let cache = Arc::clone(&cache);
            async move {
                cache
                    .query_reviewed_window(ReviewedWindowQuery {
                        rules_version: 1,
                        mode: ReviewedWindowMode::Count { count },
                        time_classes,
                        user_side: None,
                    })
                    .await
                    .unwrap()
                    .rows
                    .into_iter()
                    .map(|row| row.content_id)
                    .collect::<Vec<_>>()
            }
        };

        // Count(1) asks for 2 rows: the newest two of classical or rapid, skipping the blitz
        // game between them, so "last N" counts only games of the chosen time controls.
        let classical_rapid = vec![hex_key_num(1), hex_key_num(3)];
        assert_eq!(
            query(1, vec![ReviewTimeClass::Classical, ReviewTimeClass::Rapid]).await,
            classical_rapid
        );
        // Order and repetition do not change the selection.
        assert_eq!(
            query(
                1,
                vec![
                    ReviewTimeClass::Rapid,
                    ReviewTimeClass::Classical,
                    ReviewTimeClass::Rapid
                ]
            )
            .await,
            classical_rapid
        );
        // One class behaves as the former single filter.
        assert_eq!(
            query(3, vec![ReviewTimeClass::Rapid]).await,
            vec![hex_key_num(3), hex_key_num(6)]
        );
        // Empty means every row, including the one without a time class.
        assert_eq!(
            query(3, Vec::new()).await,
            (1..=6).map(hex_key_num).collect::<Vec<_>>()
        );
        // All four classes named still leave out the row without a time class.
        assert_eq!(
            query(
                3,
                vec![
                    ReviewTimeClass::Bullet,
                    ReviewTimeClass::Blitz,
                    ReviewTimeClass::Rapid,
                    ReviewTimeClass::Classical
                ]
            )
            .await,
            vec![
                hex_key_num(1),
                hex_key_num(2),
                hex_key_num(3),
                hex_key_num(4),
                hex_key_num(6)
            ]
        );
    }

    #[tokio::test]
    async fn cancellation_in_flight_returns_cancelled_without_strike_or_log() {
        let dir = tempfile::tempdir().unwrap();
        let cache = ReviewCache::for_test(
            AppDataDir::for_test(dir.path()),
            true,
            CacheBounds::default(),
        );
        // Prime the connection and seed rows so the SQLite VM invokes the progress callback.
        for i in 1..=20 {
            cache
                .put_analysis(hex_key_num(i), 1, "{\"seed\":true}".into())
                .await
                .unwrap();
        }
        assert_eq!(
            cache
                .storage_error_logs
                .load(std::sync::atomic::Ordering::SeqCst),
            0
        );

        let res = cache
            .run_db("in_flight_cancel", move |open, _, cancel| {
                // Cancel mid-statement inside SQLite's VM progress callback.
                let _checkpoints = sqlite_cancellation::cancel_on_scoped_callback(cancel.clone(), 1);
                let mut stmt = open.connection.prepare(
                    "WITH RECURSIVE cnt(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM cnt WHERE x < 100000) \
                     SELECT COUNT(*) FROM cnt",
                )?;
                let _count: i64 = stmt.query_row([], |r| r.get(0))?;
                Ok(())
            })
            .await;
        assert_eq!(res, Err(ReviewCacheError::Cancelled));
        assert_eq!(cache.lock_inner().consecutive_failures, 0);
        assert!(!cache.lock_inner().closed);
        assert_eq!(
            cache
                .storage_error_logs
                .load(std::sync::atomic::Ordering::SeqCst),
            0,
            "cancelled statement must not log a storage error"
        );
    }

    #[tokio::test]
    async fn three_runtime_failures_close_cache_and_success_resets_count() {
        let dir = tempfile::tempdir().unwrap();
        let cache = ReviewCache::for_test(
            AppDataDir::for_test(dir.path()),
            true,
            CacheBounds::default(),
        );
        // Open the cache cleanly first.
        cache
            .put_analysis(hex_key('a'), 1, "{}".into())
            .await
            .unwrap();

        // Trigger 2 runtime SQLite failures, then 1 success -> counter resets to 0.
        for _ in 0..2 {
            let err = cache
                .run_db("test_fail", |open, _, _| {
                    open.connection.execute("SELECT * FROM NoSuchTable", [])?;
                    Ok(())
                })
                .await;
            assert_eq!(err, Err(ReviewCacheError::Storage));
        }
        assert_eq!(cache.lock_inner().consecutive_failures, 2);
        assert_eq!(
            cache
                .storage_error_logs
                .load(std::sync::atomic::Ordering::SeqCst),
            2
        );
        assert!(!cache.lock_inner().closed);

        // A success resets the strike count.
        assert_eq!(
            cache.get_analysis(hex_key('a'), 1).await.unwrap(),
            Some("{}".into())
        );
        assert_eq!(cache.lock_inner().consecutive_failures, 0);

        // Now 3 consecutive runtime failures close the cache.
        for _ in 0..3 {
            let err = cache
                .run_db("test_fail", |open, _, _| {
                    open.connection.execute("SELECT * FROM NoSuchTable", [])?;
                    Ok(())
                })
                .await;
            assert_eq!(err, Err(ReviewCacheError::Storage));
        }
        assert!(cache.lock_inner().closed);
        assert_eq!(
            cache.get_analysis(hex_key('a'), 1).await,
            Err(ReviewCacheError::Unavailable)
        );
    }

    #[test]
    fn date_key_validation_accepts_full_and_partial_and_rejects_malformed() {
        assert!(is_valid_date_key("20261128"));
        assert!(is_valid_date_key("20260307"));
        assert!(is_valid_date_key("20261100"));
        assert!(is_valid_date_key("20260000"));
        assert!(!is_valid_date_key("20260015"));
        assert!(!is_valid_date_key("00001128"));
        assert!(!is_valid_date_key("20261301"));
        assert!(!is_valid_date_key("20260232"));
        assert!(!is_valid_date_key("2026-11-28"));
        assert!(!is_valid_date_key("????0000"));
        assert!(!is_valid_date_key(""));
    }

    #[tokio::test]
    async fn source_id_validation_accepts_exact_512_utf8_bytes_and_rejects_513() {
        let exact_ascii_db = format!("database:{}", "a".repeat(MAX_SOURCE_ID_BYTES - 9));
        assert_eq!(exact_ascii_db.len(), MAX_SOURCE_ID_BYTES);
        assert!(validate_source_id(&exact_ascii_db).is_ok());

        let exact_multibyte_db = format!("database:{}ab", "棋".repeat(167));
        assert_eq!(exact_multibyte_db.len(), MAX_SOURCE_ID_BYTES);
        assert!(validate_source_id(&exact_multibyte_db).is_ok());

        let exact_ascii_col = format!("collection:{}", "c".repeat(MAX_SOURCE_ID_BYTES - 11));
        assert_eq!(exact_ascii_col.len(), MAX_SOURCE_ID_BYTES);
        assert!(validate_source_id(&exact_ascii_col).is_ok());

        let over_ascii = format!("database:{}", "a".repeat(MAX_SOURCE_ID_BYTES - 8));
        assert_eq!(over_ascii.len(), MAX_SOURCE_ID_BYTES + 1);
        assert_eq!(
            validate_source_id(&over_ascii),
            Err(ReviewCacheError::InvalidInput)
        );
        assert_eq!(validate_source_id(""), Err(ReviewCacheError::InvalidInput));

        let dir = tempfile::tempdir().unwrap();
        let cache = ReviewCache::for_test(
            AppDataDir::for_test(dir.path()),
            true,
            CacheBounds::default(),
        );
        assert!(cache
            .prune_sources(
                vec![
                    exact_ascii_db.clone(),
                    exact_multibyte_db.clone(),
                    exact_ascii_col
                ],
                1,
            )
            .await
            .is_ok());
        assert_eq!(
            cache.prune_sources(vec![over_ascii], 1).await,
            Err(ReviewCacheError::InvalidInput)
        );
        assert!(cache
            .reconcile_source(exact_multibyte_db, 1, vec![], true)
            .await
            .is_ok());
    }
}
