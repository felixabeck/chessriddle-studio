//! Rebuildable SQLite cache for own-game reviews (O2).
//!
//! Lives at `reviews.db3` inside the private app-owned `coach` root (`0o700` on Unix). All opens
//! are descriptor-bound through [`AuthorizedDir`] and [`BoundDatabase`]; no open by path name.
//! One owner lives in [`crate::StudioState`], opens lazily on first use, requires the application-data
//! instance lock, runs every statement as cancellable work on [`BLOCKING_GATEWAY`], and holds no
//! lock across `.await`.

use std::{
    collections::{HashMap, HashSet},
    fmt,
    sync::Arc,
};

use rusqlite::{params, Connection, ErrorCode, OptionalExtension};
use serde::{Deserialize, Serialize};
use specta::Type;
use tokio_util::sync::CancellationToken;

#[cfg(test)]
use crate::coach::sqlite_store::StoreLifecycle;
use crate::{
    coach::personal_game_links::PersonalGameLink,
    coach::search_text::{FoldedSearchText, NameSearchText},
    coach::sqlite_store::{
        create_fresh_database, entry_exists, open_coach_dir, open_existing_and_validate,
        remove_database_files, validate_schema_and_integrity, CoachSqliteStore, OpenExistingError,
        OpenOutcome, StoreOpError, StoreRunError,
    },
    db::{bound_sqlite::BoundConnection, sqlite_cancellation},
    error::Error,
    infra::path_authority::{AppDataDir, AuthorizedDir},
    StudioState,
};

const CACHE_FILE_NAME: &str = "reviews.db3";
const CACHE_SIDE_FILES: &[&str] = &[
    "reviews.db3",
    "reviews.db3-wal",
    "reviews.db3-shm",
    "reviews.db3-journal",
];
const CACHE_REQUIRED_TABLES: &[&str] = &[
    "Analyses",
    "GameSummaries",
    "GameSheets",
    "FormerGameIds",
    "SwitchedOffSources",
];
const SCHEMA_VERSION: i32 = 9;
const SCHEMA_VERSION_V1: i32 = 1;
const SCHEMA_VERSION_V2: i32 = 2;
const SCHEMA_VERSION_V3: i32 = 3;
const SCHEMA_VERSION_V4: i32 = 4;
const SCHEMA_VERSION_V5: i32 = 5;
const SCHEMA_VERSION_V6: i32 = 6;
const SCHEMA_VERSION_V7: i32 = 7;
const SCHEMA_VERSION_V8: i32 = 8;
/// Tables a version-1 file must hold before it migrates (kept apart from
/// [`CACHE_REQUIRED_TABLES`], which names the tables of [`SCHEMA_VERSION`]).
const CACHE_V1_REQUIRED_TABLES: &[&str] = &["Analyses", "GameSummaries"];
/// Tables a version-2 file must hold before it migrates.
const CACHE_V2_REQUIRED_TABLES: &[&str] = &["Analyses", "GameSummaries"];
/// Tables a version-3 file must hold before it migrates.
const CACHE_V3_REQUIRED_TABLES: &[&str] = &["Analyses", "GameSummaries", "GameSheets"];
/// Tables a version-4 file must hold before it migrates.
const CACHE_V4_REQUIRED_TABLES: &[&str] = &["Analyses", "GameSummaries", "GameSheets"];
/// Tables a version-5 file must hold before it migrates.
const CACHE_V5_REQUIRED_TABLES: &[&str] =
    &["Analyses", "GameSummaries", "GameSheets", "FormerGameIds"];
/// Tables a version-6 file must hold before it migrates.
const CACHE_V6_REQUIRED_TABLES: &[&str] =
    &["Analyses", "GameSummaries", "GameSheets", "FormerGameIds"];
/// Tables a version-7 file must hold before it migrates.
const CACHE_V7_REQUIRED_TABLES: &[&str] = &[
    "Analyses",
    "GameSummaries",
    "GameSheets",
    "FormerGameIds",
    "SwitchedOffSources",
];
/// Tables a version-8 file must hold before it migrates.
const CACHE_V8_REQUIRED_TABLES: &[&str] = CACHE_V7_REQUIRED_TABLES;
/// Version 2 adds the player's rating, the opponent's rating and the platform per game (step 3c).
const V2_ADDITIONS_SQL: &str = "ALTER TABLE GameSummaries ADD COLUMN UserRating INTEGER; \
     ALTER TABLE GameSummaries ADD COLUMN OpponentRating INTEGER; \
     ALTER TABLE GameSummaries ADD COLUMN Platform TEXT;";
/// The game sheets of step 4b: one row per reviewed summary, holding either the sheet the Coach
/// reads (with its search fields) or the record that the sheet of `SheetVersion` could not be built
/// (`Sheet` NULL, `SheetAttempts` the failed tries). The trigger deletes a sheet row with its
/// summary inside the same statement, whichever path deletes the summary.
const GAME_SHEETS_SQL: &str = "CREATE TABLE GameSheets ( \
         SourceId TEXT NOT NULL, \
         ContentId TEXT NOT NULL, \
         SheetVersion INTEGER NOT NULL, \
         SheetAttempts INTEGER NOT NULL, \
         AnalysisKey TEXT, \
         Players TEXT, \
         OpponentLower TEXT, \
         UserResult TEXT, \
         OpeningLower TEXT, \
         Eco TEXT, \
         Line TEXT, \
         Sheet TEXT, \
         PRIMARY KEY (SourceId, ContentId) \
     ); \
     CREATE INDEX GameSheetsContentId ON GameSheets(ContentId); \
     CREATE TRIGGER GameSummariesDeleteSheet AFTER DELETE ON GameSummaries BEGIN \
         DELETE FROM GameSheets WHERE SourceId = old.SourceId AND ContentId = old.ContentId; \
     END;";
/// The most former identifiers kept, the newest; a macro because the trigger's text is built from
/// literals.
macro_rules! max_former_game_ids {
    () => {
        5000
    };
}
/// The content identifiers of deleted games, with what still names the game: a content identifier
/// covers the move text, so editing a comment replaces it, and a conversation may hold the old one
/// ([`find_game_by_id`]). The trigger runs before the one that deletes the sheet, keeps
/// [`max_former_game_ids`] rows, and [`ReviewCache::prune_sources`] drops the rows of a source that
/// left.
const FORMER_GAME_IDS_SQL: &str = concat!(
    "CREATE TABLE FormerGameIds ( \
         ContentId TEXT NOT NULL, \
         SourceId TEXT NOT NULL, \
         AnalysisKey TEXT NOT NULL, \
         Players TEXT NOT NULL, \
         DateKey TEXT, \
         PRIMARY KEY (ContentId, SourceId) \
     ); \
     CREATE TRIGGER GameSummariesKeepFormerId BEFORE DELETE ON GameSummaries BEGIN \
         INSERT OR REPLACE INTO FormerGameIds (ContentId, SourceId, AnalysisKey, Players, DateKey) \
             SELECT s.ContentId, s.SourceId, s.AnalysisKey, s.Players, old.DateKey \
             FROM GameSheets s \
             WHERE s.SourceId = old.SourceId AND s.ContentId = old.ContentId \
               AND s.AnalysisKey IS NOT NULL AND s.Players IS NOT NULL; \
         DELETE FROM FormerGameIds \
             WHERE rowid <= (SELECT MAX(rowid) FROM FormerGameIds) - ",
    max_former_game_ids!(),
    "; \
     END;"
);
/// Version 7: the sources the user switched off that still hold reviews. Their games are shown
/// nowhere ([`SHOWN_SQL`]) and return as they were when the source is switched on again. Kept
/// apart from `UnseenPasses`, which is about one game.
/// [`ReviewCache::prune_sources`] is the only writer.
const SWITCHED_OFF_SOURCES_SQL: &str =
    "CREATE TABLE SwitchedOffSources (SourceId TEXT PRIMARY KEY NOT NULL);";
/// Version 9 adds which repertoire a review compared the game with (f-20261229-45). The rows stored
/// before name none, so each is compared once with the repertoire of today.
const V9_ADDITIONS_SQL: &str = "ALTER TABLE GameSummaries ADD COLUMN RepertoireKey TEXT;";
/// Version 3 adds the game sheets (step 4b); nothing stored before is touched.
const V3_ADDITIONS_SQL: &str = GAME_SHEETS_SQL;
/// The longest `timeControl` a stored summary document carries uncut
/// (`MAX_STORED_TIME_CONTROL_LENGTH` in `src/utils/coach/reviewDocuments.ts`); a tag of that length
/// may have been cut, so the reclassifying repairs (versions 4 and 6) do not classify it.
const MAX_STORED_TIME_CONTROL_BYTES: usize = 128;

/// Version 4 gives a class to reviewed games stored without one whose `TimeControl` tag the
/// classifier reads now: before f-20261215-06 a one-day bound on a period refused Chess.com's
/// daily games of two days or more per move (`1/259200`), so they matched no time-class filter.
fn reclassify_unclassified_summaries(connection: &Connection) -> rusqlite::Result<()> {
    reclassify_summaries(connection, true)
}

/// Version 6 classifies every reviewed game again: before f-20261218-13 a tag written in minutes
/// ("90+30") counted as seconds and a tag in words ("Rapid") had no class.
fn reclassify_all_summaries(connection: &Connection) -> rusqlite::Result<()> {
    reclassify_summaries(connection, false)
}

/// Version 8 offers every failed game again: before f-20261229-42 a broken engine used up the tries
/// of the games it was started for.
fn reset_failed_attempts(connection: &Connection) -> rusqlite::Result<()> {
    connection
        .execute(
            "UPDATE GameSummaries SET FailedAttempts = 0 WHERE State = 'failed'",
            [],
        )
        .map(|_| ())
}

/// Stores the class [`crate::db::time_class::classify_time_control`], the renderer's rule, gives
/// a reviewed game's `TimeControl` tag where it differs from the stored one (with
/// `only_unclassified`, only for games stored without a class). The column and the document's
/// `timeClass` change together, and a tag that does not parse keeps what it has. A changed game's
/// sheet is deleted, because its line names the class; the next pass builds it again.
fn reclassify_summaries(connection: &Connection, only_unclassified: bool) -> rusqlite::Result<()> {
    let rows = connection
        .prepare(
            "SELECT SourceId, ContentId, json_extract(Document, '$.timeControl'), TimeClass \
             FROM GameSummaries \
             WHERE State = 'reviewed' AND (?1 = 0 OR TimeClass IS NULL) AND json_valid(Document) \
               AND json_type(Document, '$.timeControl') = 'text'",
        )?
        .query_map([only_unclassified], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, Option<String>>(3)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut update = connection.prepare(
        "UPDATE GameSummaries SET TimeClass = ?3, Document = json_set(Document, '$.timeClass', ?3) \
         WHERE SourceId = ?1 AND ContentId = ?2 \
           AND length(CAST(json_set(Document, '$.timeClass', ?3) AS BLOB)) <= ?4",
    )?;
    let mut delete_sheet =
        connection.prepare("DELETE FROM GameSheets WHERE SourceId = ?1 AND ContentId = ?2")?;
    for (source_id, content_id, time_control, stored_class) in rows {
        if time_control.len() >= MAX_STORED_TIME_CONTROL_BYTES {
            continue;
        }
        let Some(class) = crate::db::time_class::classify_time_control(&time_control) else {
            continue;
        };
        if stored_class.as_deref() == Some(class.as_str()) {
            continue;
        }
        let changed = update.execute(params![
            source_id,
            content_id,
            class.as_str(),
            MAX_GAME_SUMMARY_BYTES as i64
        ])?;
        if changed > 0 {
            delete_sheet.execute(params![source_id, content_id])?;
        }
    }
    Ok(())
}

/// One in-place cache migration from `from_version` to `to_version`, run as one transaction.
///
/// The cache is rebuildable, so a step takes no backup: a step that fails on the file's content
/// falls back to the reset of an incompatible cache. Later steps append one entry each.
struct CacheMigrationStep {
    from_version: i32,
    to_version: i32,
    /// Tables a file at `from_version` must hold before the step runs.
    from_required_tables: &'static [&'static str],
    additions_sql: &'static str,
    /// Rewrites stored rows inside the step's transaction, after `additions_sql`.
    repair: Option<fn(&Connection) -> rusqlite::Result<()>>,
}

/// Ordered migration table of the review cache; the last entry ends at [`SCHEMA_VERSION`].
const CACHE_MIGRATION_STEPS: &[CacheMigrationStep] = &[
    CacheMigrationStep {
        from_version: SCHEMA_VERSION_V1,
        to_version: SCHEMA_VERSION_V2,
        from_required_tables: CACHE_V1_REQUIRED_TABLES,
        additions_sql: V2_ADDITIONS_SQL,
        repair: None,
    },
    CacheMigrationStep {
        from_version: SCHEMA_VERSION_V2,
        to_version: SCHEMA_VERSION_V3,
        from_required_tables: CACHE_V2_REQUIRED_TABLES,
        additions_sql: V3_ADDITIONS_SQL,
        repair: None,
    },
    CacheMigrationStep {
        from_version: SCHEMA_VERSION_V3,
        to_version: SCHEMA_VERSION_V4,
        from_required_tables: CACHE_V3_REQUIRED_TABLES,
        additions_sql: "",
        repair: Some(reclassify_unclassified_summaries),
    },
    CacheMigrationStep {
        from_version: SCHEMA_VERSION_V4,
        to_version: SCHEMA_VERSION_V5,
        from_required_tables: CACHE_V4_REQUIRED_TABLES,
        additions_sql: FORMER_GAME_IDS_SQL,
        repair: None,
    },
    CacheMigrationStep {
        from_version: SCHEMA_VERSION_V5,
        to_version: SCHEMA_VERSION_V6,
        from_required_tables: CACHE_V5_REQUIRED_TABLES,
        additions_sql: "",
        repair: Some(reclassify_all_summaries),
    },
    CacheMigrationStep {
        from_version: SCHEMA_VERSION_V6,
        to_version: SCHEMA_VERSION_V7,
        from_required_tables: CACHE_V6_REQUIRED_TABLES,
        additions_sql: SWITCHED_OFF_SOURCES_SQL,
        repair: None,
    },
    CacheMigrationStep {
        from_version: SCHEMA_VERSION_V7,
        to_version: SCHEMA_VERSION_V8,
        from_required_tables: CACHE_V7_REQUIRED_TABLES,
        additions_sql: "",
        repair: Some(reset_failed_attempts),
    },
    CacheMigrationStep {
        from_version: SCHEMA_VERSION_V8,
        to_version: SCHEMA_VERSION,
        from_required_tables: CACHE_V8_REQUIRED_TABLES,
        additions_sql: V9_ADDITIONS_SQL,
        repair: None,
    },
];
/// Maximum failed attempts before a game stops being offered again until `rules_version` changes (O7).
const MAX_FAILED_ATTEMPTS: u32 = 2;
/// Number of consecutive listings missing a game before its summary is deleted (O7). A review of the
/// current rules is only hidden ([`ReviewCache::reconcile_source`]).
const UNSEEN_PASSES_FOR_DELETION: u32 = 2;

/// `UnseenPasses` of a listed game whose review was written for the other player's side. Not above
/// zero, which says that the game is not listed: only such a review can be the one of an edited
/// game ([`delete_replaced_summary`]).
const HIDDEN_FOR_SIDE: i32 = -1;

/// `SheetVersion` of a review that is due although its sheet has the current format. No sheet is
/// written with it: sheet versions start at 1.
const SHEET_VERSION_DUE: u32 = 0;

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
/// Maximum switched-off sources accepted in a prune call: every database Studio lists that is not
/// one of the player's sources.
pub(crate) const MAX_SWITCHED_OFF_SOURCES: usize = 5_000;
/// Maximum byte length of a source identifier.
pub(crate) const MAX_SOURCE_ID_BYTES: usize = 512;
/// Maximum byte length of a game time string.
pub(crate) const MAX_GAME_TIME_BYTES: usize = 32;
/// Maximum rows returned by a native reviewed-window query (O8).
pub(crate) const MAX_WINDOW_QUERY_ROWS: usize = 5_000;
/// Highest game rating the cache accepts; the lowest is 1. Anything else is "no rating".
pub(crate) const MAX_GAME_RATING: u32 = 4_000;
/// Maximum byte size of one game sheet's text (16 KiB, step 4b L1).
pub(crate) const MAX_GAME_SHEET_BYTES: usize = 16 * 1024;
/// Maximum byte size of a sheet's line for `find_games` (L1).
pub(crate) const MAX_SHEET_LINE_BYTES: usize = 512;
/// Maximum byte size of the sheet's `Players` field, both players' names for the activity line (L1).
pub(crate) const MAX_SHEET_PLAYERS_BYTES: usize = 200;
/// Maximum characters of the opponent's name handed over with a sheet (the summary's own bound).
pub(crate) const MAX_SHEET_OPPONENT_CHARS: usize = 512;
/// Maximum characters of the opening's name handed over with a sheet (L1).
pub(crate) const MAX_SHEET_OPENING_CHARS: usize = 128;
/// Maximum failed tries of a sheet before it is left out until the sheet version changes (L3).
const MAX_SHEET_ATTEMPTS: u32 = MAX_FAILED_ATTEMPTS;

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

pub(crate) use crate::db::ReviewTimeClass;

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

    fn from_stored(value: &str) -> Option<Self> {
        match value {
            "white" => Some(Self::White),
            "black" => Some(Self::Black),
            _ => None,
        }
    }
}

/// Where a game was played, derived by the renderer from the game's `Site` header. The raw `Site`
/// text is never stored or sent; these three values are its only spelling on both sides.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ReviewPlatform {
    Lichess,
    Chesscom,
    /// Over the board or another site.
    Other,
}

impl ReviewPlatform {
    fn as_str(self) -> &'static str {
        match self {
            Self::Lichess => "lichess",
            Self::Chesscom => "chesscom",
            Self::Other => "other",
        }
    }

    fn from_stored(value: &str) -> Option<Self> {
        match value {
            "lichess" => Some(Self::Lichess),
            "chesscom" => Some(Self::Chesscom),
            "other" => Some(Self::Other),
            _ => None,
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
    /// The player's side as the names of today have it.
    pub(crate) user_side: ReviewUserSide,
    pub(crate) date_key: Option<String>,
    pub(crate) user_rating: Option<u32>,
    pub(crate) opponent_rating: Option<u32>,
    pub(crate) platform: ReviewPlatform,
}

/// What a listing of a source can say about a game it does not hold.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum ListingCoverage {
    /// Every game was read: a game that is not listed is gone.
    Full,
    /// The listing, newest first, stopped at its bound. `date_key` is the last date it reached: a
    /// game strictly newer that is not listed is gone, every other one may lie behind the bound.
    #[serde(rename_all = "camelCase")]
    NewerThan { date_key: String },
    /// A game could not be read, or no date was reached: nothing is known to be gone.
    Unknown,
}

impl ListingCoverage {
    /// Whether an unlisted game of `date_key` is certainly gone.
    fn covers(&self, date_key: Option<&str>) -> bool {
        match self {
            Self::Full => true,
            Self::NewerThan { date_key: reached } => {
                date_key.is_some_and(|key| key > reached.as_str())
            }
            Self::Unknown => false,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReviewCacheCounts {
    pub(crate) reviewed: u32,
    pub(crate) failed: u32,
}

/// Why a listed game is due. `Side`, `Sheet` and `Moved` are first tried without the engine, from the
/// stored analysis and whatever the game's age.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum PendingReason {
    /// It has no current review.
    Review,
    /// It is reviewed, and only its sheet is missing or old.
    Sheet,
    /// It is reviewed for the other player's side, and hidden until it is written again.
    Side,
    /// It may be a reviewed game whose text was edited: it is at the row, or of the day, of a
    /// hidden one. Only a stored analysis of its moves proves it.
    Moved,
    /// Its review is current, but compared the game with another repertoire than today's. Only the
    /// stored analysis serves it, never the engine.
    Repertoire,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PendingGame {
    pub(crate) content_id: String,
    pub(crate) prior_failed_attempts: u32,
    pub(crate) reason: PendingReason,
}

/// How automatic review is done with a listed game. A request tries only a `Failed` one again.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum SettledGameState {
    /// `read_game` can read its review.
    Reviewed,
    /// Too short or too long to review.
    Skipped,
    /// Given up after [`MAX_FAILED_ATTEMPTS`] failed tries.
    Failed,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SettledGame {
    pub(crate) content_id: String,
    pub(crate) state: SettledGameState,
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
    pub(crate) user_rating: Option<u32>,
    pub(crate) opponent_rating: Option<u32>,
    pub(crate) platform: ReviewPlatform,
    /// Which repertoire the review compared the game with (a SHA-256), only for a reviewed summary;
    /// `None` when the repertoire could not be read in full.
    pub(crate) repertoire_key: Option<String>,
    /// For a reviewed summary, and only for one: its game sheet, or the mark that the sheet could
    /// not be built (step 4b L2). Absent for every other state.
    #[specta(optional)]
    #[serde(default)]
    pub(crate) sheet: Option<GameSheetWrite>,
}

/// The result of a game from the player's side, as a game sheet stores it (step 4b L1).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum SheetUserResult {
    Win,
    Draw,
    Loss,
    /// Any other result token.
    Unknown,
}

impl SheetUserResult {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Win => "win",
            Self::Draw => "draw",
            Self::Loss => "loss",
            Self::Unknown => "unknown",
        }
    }

    fn from_stored(value: &str) -> Option<Self> {
        match value {
            "win" => Some(Self::Win),
            "draw" => Some(Self::Draw),
            "loss" => Some(Self::Loss),
            "unknown" => Some(Self::Unknown),
            _ => None,
        }
    }
}

/// One game's sheet as the reviewer writes it (step 4b L1): the text the Coach reads and the few
/// fields a search and the activity line need. The opponent's and the opening's names are stored
/// only folded to lower case natively; what is shown of them is in `line` and `text`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct GameSheetInput {
    pub(crate) analysis_key: String,
    /// Both players' names, at most [`MAX_SHEET_PLAYERS_BYTES`].
    pub(crate) players: String,
    /// The other side's name as the summary has it.
    pub(crate) opponent: String,
    pub(crate) user_result: SheetUserResult,
    /// The opening's name, at most [`MAX_SHEET_OPENING_CHARS`] characters.
    pub(crate) opening: Option<String>,
    /// The ECO code in upper case (`A00`..`E99`).
    pub(crate) eco: Option<String>,
    /// The game's line for `find_games`, at most [`MAX_SHEET_LINE_BYTES`].
    pub(crate) line: String,
    /// The sheet's text, at most [`MAX_GAME_SHEET_BYTES`].
    pub(crate) text: String,
}

/// What `put_game_summary` writes into a reviewed game's sheet row (step 4b L2).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum GameSheetWrite {
    /// The sheet replaces the row.
    #[serde(rename_all = "camelCase")]
    Sheet {
        sheet_version: u32,
        sheet: GameSheetInput,
    },
    /// The sheet of `sheet_version` could not be built: the row becomes a failed row.
    #[serde(rename_all = "camelCase")]
    Failed { sheet_version: u32 },
}

impl GameSheetWrite {
    fn sheet_version(&self) -> u32 {
        match self {
            Self::Sheet { sheet_version, .. } | Self::Failed { sheet_version } => *sheet_version,
        }
    }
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
    /// The player's rating; an optional key, absent when unknown or stored out of range.
    #[specta(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) user_rating: Option<u32>,
    /// The opponent's rating; an optional key, absent when unknown or stored out of range.
    #[specta(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) opponent_rating: Option<u32>,
    /// The platform; an optional key, absent when not yet known or stored as an unknown text.
    #[specta(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) platform: Option<ReviewPlatform>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReviewedWindowResult {
    pub(crate) rows: Vec<ReviewedSummaryRow>,
    pub(crate) cut: bool,
}

/// Visible sheets that share an analysis key, for opening a game note's source.
const ANALYSIS_KEY_LOOKUP_LIMIT: usize = 9;
const ANALYSIS_KEY_LOOKUP_KEEP: usize = 8;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AnalysisKeyLookupResult {
    pub(crate) rows: Vec<PersonalGameLink>,
    pub(crate) cut: bool,
}

/// The length of the identifier by which the Coach names a game (step 4b L4).
pub(crate) const GAME_ID_LENGTH: usize = 12;
/// The most games one `find_games` call answers.
pub(crate) const MAX_FOUND_GAMES: u32 = 20;
/// The most of the newest matching games one `find_games` call counts by opening (plan 13, T5).
pub(crate) const MAX_NEWEST_COUNTED: u32 = 500;

/// Which of the games the Coach's tools may see a search takes (step 4b L5), shared by the game
/// list and the counts by opening (step 7b).
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct GameSheetFilter {
    pub(crate) rules_version: u32,
    /// Inclusive `YYYYMMDD` bounds; a game known only by year or month matches when all of that
    /// year or month lies inside them, a game without a date key matches no date bound.
    pub(crate) start_date_key: Option<String>,
    pub(crate) end_date_key: Option<String>,
    pub(crate) opponent: Option<NameSearchText>,
    pub(crate) user_side: Option<ReviewUserSide>,
    pub(crate) user_result: Option<SheetUserResult>,
    /// Time classes a game must have one of; empty matches every game, including games without a
    /// time class.
    pub(crate) time_classes: Vec<ReviewTimeClass>,
    /// Found anywhere in the opening's name.
    pub(crate) opening: Option<FoldedSearchText>,
    /// Found as the start of the ECO code (upper case), when the opening text has its form.
    pub(crate) eco_prefix: Option<String>,
    /// Only games with, or only games without, a game note (area 1): the analysis keys of the
    /// notes the notebook holds, read once by the caller.
    pub(crate) note: Option<NoteFilter>,
}

/// Which games a search keeps by their game note (area 1).
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum NoteFilter {
    With(HashSet<String>),
    Without(HashSet<String>),
}

impl NoteFilter {
    fn keeps(&self, analysis_key: Option<&str>) -> bool {
        match self {
            Self::With(keys) => analysis_key.is_some_and(|key| keys.contains(key)),
            Self::Without(keys) => !analysis_key.is_some_and(|key| keys.contains(key)),
        }
    }
}

/// A search of the games the Coach's tools may see, answered as a list (step 4b L5).
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct GameSheetQuery {
    pub(crate) filter: GameSheetFilter,
    /// 1 to [`MAX_FOUND_GAMES`].
    pub(crate) limit: u32,
}

/// The counts by opening of a search, and how many games the search matched in all (plan 13, T5).
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct OpeningCounts {
    pub(crate) groups: Vec<OpeningGroup>,
    pub(crate) matched: u32,
}

/// The games of one opening and colour among the games a filter takes (step 7b, T4).
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct OpeningGroup {
    /// The stored opening name before its first colon, trimmed; `None` for a game without a name
    /// or with nothing before the colon.
    pub(crate) opening: Option<String>,
    /// The player's colour; `None` when the stored side is neither colour.
    pub(crate) side: Option<ReviewUserSide>,
    pub(crate) games: u32,
    pub(crate) wins: u32,
    pub(crate) draws: u32,
    pub(crate) losses: u32,
}

/// The opening of a stored (lower-case) opening name: its part before the first colon, trimmed.
fn opening_family(opening_lower: Option<&str>) -> Option<String> {
    let family = opening_lower?.split(':').next()?.trim();
    (!family.is_empty()).then(|| family.to_owned())
}

/// One game `find_games` answers: its identifier and its stored line.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct FoundGame {
    pub(crate) id: String,
    pub(crate) line: String,
}

/// The games a search found, newest first, and how many matched in all.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct FoundGames {
    pub(crate) games: Vec<FoundGame>,
    pub(crate) total: u32,
}

/// The most game identifiers one [`ReviewCache::resolve_game_links`] call takes (step 9, D3):
/// an answer about a batch of game notes links every game of up to three calls of 20 (area 1).
pub(crate) const MAX_GAME_LINK_IDS: usize = 60;

/// Where a reviewed game lives and what names it: for the Coach's writes (area 1) and for opening
/// it in Studio.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct GameNoteTarget {
    pub(crate) source_id: String,
    pub(crate) content_id: String,
    pub(crate) row_number_hint: i64,
    /// Empty when the review stores none.
    pub(crate) analysis_key: String,
    pub(crate) user_side: Option<ReviewUserSide>,
    /// Both players as the review stores them, empty when none are stored.
    pub(crate) players: String,
    pub(crate) date_key: Option<String>,
}

impl GameNoteTarget {
    /// What the window finds the game by, as an answer's game link has it.
    pub(crate) fn into_link(self) -> PersonalGameLink {
        PersonalGameLink {
            source_id: self.source_id,
            content_id: self.content_id,
            // 0 names no row: the window then searches at once.
            row_number_hint: u32::try_from(self.row_number_hint).unwrap_or(0),
            players: self.players,
            date_key: self.date_key,
            // An empty key would name a main line that no game has.
            analysis_key: Some(self.analysis_key).filter(|key| !key.is_empty()),
        }
    }
}

/// What an identifier the Coach names stands for.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum NamedGame<T> {
    Found(T),
    /// A replaced identifier that fits more than one game now; none of them is picked.
    Ambiguous,
    Missing,
}

impl<T> NamedGame<T> {
    pub(crate) fn found(self) -> Option<T> {
        match self {
            Self::Found(game) => Some(game),
            Self::Ambiguous | Self::Missing => None,
        }
    }
}

/// A content identifier a game had when something else was stored with it, and what names the game
/// since ([`ReviewCache::note_former_ids`]).
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct FormerGameId {
    pub(crate) content_id: String,
    pub(crate) source_id: String,
    pub(crate) analysis_key: String,
    /// `White – Black`, as a sheet stores the players.
    pub(crate) players: String,
    pub(crate) date_key: Option<String>,
}

/// One game's sheet as `read_game` reads it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct GameSheetRead {
    /// The identifier the game has now, which is not the one asked for when that was replaced.
    pub(crate) id: String,
    pub(crate) players: String,
    pub(crate) analysis_key: String,
    /// The sheet's text.
    pub(crate) text: String,
}

/// The sheet found for the board's game ([`ReviewCache::board_game_sheet`]).
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct BoardGameSheet {
    /// The identifier by which the Coach names the game.
    pub(crate) id: String,
    pub(crate) text: String,
}

/// What the board's headers say about its game, to tell games with the same moves apart.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct BoardGameIdentity {
    /// `White – Black`, as a sheet stores the players.
    pub(crate) players: String,
    /// `YYYYMMDD`, `00` for an unknown month or day; `None` without a usable date.
    pub(crate) date_key: Option<String>,
}

impl BoardGameIdentity {
    /// How well a stored game with the same main line fits, higher first, or `None` when it is
    /// another game: two known dates that contradict each other, or other players without a date
    /// that confirms them (names are written differently from one database to the next).
    fn rank(&self, players: &str, date_key: Option<&str>) -> Option<u8> {
        let same_players = self.players.to_lowercase() == players.to_lowercase();
        let same_date = match (self.date_key.as_deref(), date_key) {
            (Some(board), Some(stored)) if date_keys_agree(board, stored) => true,
            (Some(_), Some(_)) => return None,
            _ => false,
        };
        match (same_players, same_date) {
            (true, true) => Some(3),
            (true, false) => Some(2),
            (false, true) => Some(1),
            (false, false) => None,
        }
    }
}

/// Whether two valid date keys can be the same day; a month or day of `00` is unknown and fits any.
fn date_keys_agree(a: &str, b: &str) -> bool {
    [(0, 4), (4, 6), (6, 8)].into_iter().all(|(from, to)| {
        match (a.get(from..to), b.get(from..to)) {
            (Some(a), Some(b)) => a == b || a == "00" || b == "00",
            _ => false,
        }
    })
}

/// The text of [`SHOWN_SQL`]; a macro because [`VISIBLE_SHEETS_SQL`] is built from literals.
macro_rules! shown_sql {
    () => {
        "g.UnseenPasses = 0 AND g.SourceId NOT IN (SELECT SourceId FROM SwitchedOffSources)"
    };
}
/// Whether the summary `g` is shown and counted: no listing left it out or gave it another side,
/// and its source is on.
const SHOWN_SQL: &str = shown_sql!();
/// Which games the Coach's tools see (step 4b L5): a sheet row holding a sheet, of a summary that
/// is reviewed, of the current rules version (`?1`) and shown ([`SHOWN_SQL`]). The sheet version is
/// deliberately not filtered: a sheet of an older format stays readable until the next pass writes
/// it again.
const VISIBLE_SHEETS_SQL: &str = concat!(
    "FROM GameSummaries g \
     JOIN GameSheets s ON s.SourceId = g.SourceId AND s.ContentId = g.ContentId \
     WHERE g.State = 'reviewed' AND g.RulesVersion = ?1 AND s.Sheet IS NOT NULL AND ",
    shown_sql!()
);
/// The conditions of a [`GameSheetFilter`] that SQL checks over [`VISIBLE_SHEETS_SQL`], with the
/// parameters [`for_each_filtered_sheet`] binds; [`SheetNames::fit`] checks the names. The dates
/// compare the first and the last day a key can mean (`00` is an unknown month or day), as
/// `matches_date` in `db/search.rs` does for databases and `isDateKeyInRange` in the renderer. A
/// game without a key compares as NULL and matches no bound.
const SHEET_FILTER_SQL: &str = "AND (?2 IS NULL OR ?2 <= CASE \
         WHEN substr(g.DateKey, 5) = '0000' THEN substr(g.DateKey, 1, 4) || '0101' \
         WHEN substr(g.DateKey, 7) = '00' THEN substr(g.DateKey, 1, 6) || '01' \
         ELSE g.DateKey END) \
     AND (?3 IS NULL OR ?3 >= CASE \
         WHEN substr(g.DateKey, 5) = '0000' THEN substr(g.DateKey, 1, 4) || '1231' \
         WHEN substr(g.DateKey, 7) = '00' THEN strftime('%Y%m%d', substr(g.DateKey, 1, 4) || '-' \
             || substr(g.DateKey, 5, 2) || '-01', '+1 month', '-1 day') \
         ELSE g.DateKey END) \
     AND (?4 IS NULL OR g.UserSide = ?4) \
     AND (?5 IS NULL OR s.UserResult = ?5) \
     AND (?6 = 0 OR g.TimeClass IN (?7, ?8, ?9, ?10))";
/// Newest by date, then by source: the order of the reviewed window and of the Coach's tools.
const NEWEST_FIRST_SQL: &str = "ORDER BY (g.DateKey IS NULL) ASC, g.DateKey DESC, \
     (g.GameTime IS NULL) ASC, g.GameTime DESC, g.SourceId ASC, g.ContentId ASC";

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

    /// A cache with the default bounds in `app_data`, for the tests of the Coach's games tools.
    #[cfg(test)]
    pub(crate) fn for_test_default(app_data: AppDataDir) -> Arc<Self> {
        Self::for_test(app_data, true, CacheBounds::default())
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

    /// Brings the stored games of a source in line with a listing of it, and answers which of the
    /// listed games are due and why. A game the listing holds is shown, one that is certainly gone
    /// is not; the `coverage` says what is certain. With a `repertoire_key`, a current review that
    /// names another one is due as well ([`PendingReason::Repertoire`]).
    pub(crate) async fn reconcile_source(
        self: &Arc<Self>,
        source_id: String,
        rules_version: u32,
        sheet_version: u32,
        repertoire_key: Option<String>,
        seen: Vec<SeenGameInput>,
        coverage: ListingCoverage,
    ) -> Result<ReconcileSourceResult, ReviewCacheError> {
        validate_source_id(&source_id)?;
        validate_rules_version(rules_version)?;
        // A sheet version follows the same contract as a rules version: a positive number.
        validate_rules_version(sheet_version)?;
        validate_optional_sha256(repertoire_key.as_deref())?;
        if seen.len() > MAX_RECONCILE_SEEN {
            return Err(ReviewCacheError::TooLarge);
        }
        let mut unique_seen: HashMap<String, SeenGameInput> = HashMap::with_capacity(seen.len());
        let mut ordered_ids: Vec<String> = Vec::with_capacity(seen.len());
        if let ListingCoverage::NewerThan { date_key } = &coverage {
            if !is_valid_date_key(date_key) {
                return Err(ReviewCacheError::InvalidInput);
            }
        }
        for item in seen {
            if !is_valid_sha256_hex(&item.content_id)
                || item.row_number == 0
                || item
                    .date_key
                    .as_deref()
                    .is_some_and(|key| !is_valid_date_key(key))
            {
                return Err(ReviewCacheError::InvalidInput);
            }
            validate_game_ratings(item.user_rating, item.opponent_rating)?;
            if !unique_seen.contains_key(&item.content_id) {
                ordered_ids.push(item.content_id.clone());
            }
            unique_seen.insert(item.content_id.clone(), item);
        }

        self.run_db("reconcile_source", move |open, _bounds, cancel| {
            let tx = open.connection.unchecked_transaction()?;
            let mut existing: HashMap<String, ExistingSummary> = HashMap::new();
            {
                let mut stmt = tx.prepare(
                    "SELECT g.ContentId, g.State, g.RulesVersion, g.FailedAttempts, g.RowNumberHint, \
                            g.UserRating, g.OpponentRating, g.Platform, \
                            s.SheetVersion, s.SheetAttempts, s.Sheet IS NOT NULL, \
                            g.UserSide, g.DateKey, g.UnseenPasses, g.RepertoireKey \
                     FROM GameSummaries g \
                     LEFT JOIN GameSheets s ON s.SourceId = g.SourceId AND s.ContentId = g.ContentId \
                     WHERE g.SourceId = ?1",
                )?;
                let rows = stmt.query_map(params![&source_id], |row| {
                    let sheet = match row.get::<_, Option<u32>>(8)? {
                        None => None,
                        Some(version) => Some(StoredSheet {
                            version,
                            attempts: row.get(9)?,
                            has_sheet: row.get(10)?,
                        }),
                    };
                    Ok((
                        row.get::<_, String>(0)?,
                        ExistingSummary {
                            state: row.get(1)?,
                            rules_version: row.get(2)?,
                            failed_attempts: row.get(3)?,
                            row_hint: row.get(4)?,
                            facts: read_game_facts(row, 5)?,
                            sheet,
                            user_side: row
                                .get::<_, Option<String>>(11)?
                                .as_deref()
                                .and_then(ReviewUserSide::from_stored),
                            date_key: row.get(12)?,
                            unseen_passes: row.get(13)?,
                            repertoire_key: row.get(14)?,
                        },
                    ))
                })?;
                for row in rows {
                    if cancel.is_cancelled() {
                        return Err(DbOpError::Cancelled);
                    }
                    let (cid, summary) = row?;
                    existing.insert(cid, summary);
                }
            }

            // The games the listing does not hold. A reviewed one is only hidden: an edit gives a
            // game a new content id, and its review stays until the one of the new text is stored
            // (`put_game_summary`), unless it is of other rules and has to be done anew anyway. An
            // unknown listed game may be the edited text of a hidden one.
            let mut hidden_rows: HashSet<u32> = HashSet::new();
            let mut hidden_dates: HashSet<&str> = HashSet::new();
            {
                // A review hidden for its side ([`HIDDEN_FOR_SIDE`]) was listed until now.
                let mut miss = tx.prepare(
                    "UPDATE GameSummaries SET UnseenPasses = MAX(UnseenPasses, 0) + 1 \
                     WHERE SourceId = ?1 AND ContentId = ?2",
                )?;
                for (content_id, stored) in &existing {
                    if cancel.is_cancelled() {
                        return Err(DbOpError::Cancelled);
                    }
                    if unique_seen.contains_key(content_id) {
                        continue;
                    }
                    let gone = coverage.covers(stored.date_key.as_deref());
                    let kept = stored.state == GameSummaryState::Reviewed.as_str()
                        && stored.rules_version == rules_version;
                    if gone && !(kept && stored.unseen_passes > 0) {
                        miss.execute(params![&source_id, content_id])?;
                    }
                    if kept && (gone || stored.unseen_passes > 0) {
                        hidden_rows.insert(stored.row_hint);
                        hidden_dates.extend(stored.date_key.as_deref());
                    }
                }
                tx.execute(
                    "DELETE FROM GameSummaries \
                     WHERE SourceId = ?1 AND UnseenPasses >= ?2 \
                       AND NOT (State = 'reviewed' AND RulesVersion = ?3)",
                    params![&source_id, UNSEEN_PASSES_FOR_DELETION, rules_version],
                )?;
            }

            let mut pending = Vec::new();
            {
                // One statement for the hint, the unseen counter and the game facts: it runs only
                // when one of them differs from the listing's.
                let mut update_seen = tx.prepare(
                    "UPDATE GameSummaries \
                     SET RowNumberHint = ?1, UnseenPasses = ?2, \
                         UserRating = ?3, OpponentRating = ?4, Platform = ?5 \
                     WHERE SourceId = ?6 AND ContentId = ?7",
                )?;
                for content_id in &ordered_ids {
                    if cancel.is_cancelled() {
                        return Err(DbOpError::Cancelled);
                    }
                    let seen = &unique_seen[content_id];
                    let stored = existing.get(content_id);
                    if let Some(stored) = stored {
                        let facts = ListedGameFacts {
                            user_rating: seen.user_rating,
                            opponent_rating: seen.opponent_rating,
                            platform: seen.platform,
                        };
                        // Reviewed for the other player: hidden until it is written again.
                        let unseen_passes = if stored.is_of_other_side(seen.user_side) {
                            HIDDEN_FOR_SIDE
                        } else {
                            0
                        };
                        if stored.row_hint != seen.row_number
                            || stored.unseen_passes != unseen_passes
                            || !facts.is_stored_as(stored.facts)
                        {
                            update_seen.execute(params![
                                seen.row_number,
                                unseen_passes,
                                facts.user_rating,
                                facts.opponent_rating,
                                facts.platform.as_str(),
                                &source_id,
                                content_id
                            ])?;
                        }
                    }
                    let may_be_moved = || {
                        hidden_rows.contains(&seen.row_number)
                            || seen
                                .date_key
                                .as_deref()
                                .is_some_and(|key| hidden_dates.contains(key))
                    };
                    let unreviewed = |prior_failed_attempts| {
                        let reason = if may_be_moved() {
                            PendingReason::Moved
                        } else {
                            PendingReason::Review
                        };
                        (reason, prior_failed_attempts)
                    };
                    let due = match stored {
                        None => Some(unreviewed(0)),
                        Some(stored) if stored.rules_version != rules_version => {
                            Some((PendingReason::Review, 0))
                        }
                        Some(stored) if stored.state == "failed" => (stored.failed_attempts
                            < MAX_FAILED_ATTEMPTS)
                            .then(|| unreviewed(stored.failed_attempts)),
                        Some(stored) if stored.state != "reviewed" => None,
                        Some(stored) if stored.is_of_other_side(seen.user_side) => {
                            Some((PendingReason::Side, 0))
                        }
                        // A reviewed game without a current sheet goes through the pass again; its
                        // stored analysis is found, so no engine runs (L2).
                        Some(stored) if sheet_is_pending(stored.sheet, sheet_version) => {
                            Some((PendingReason::Sheet, 0))
                        }
                        Some(stored) => (repertoire_key.is_some()
                            && stored.repertoire_key != repertoire_key)
                            .then_some((PendingReason::Repertoire, 0)),
                    };
                    if let Some((reason, prior_failed_attempts)) = due {
                        pending.push(PendingGame {
                            content_id: content_id.clone(),
                            prior_failed_attempts,
                            reason,
                        });
                    }
                }
            }

            let counts = query_counts(&tx, rules_version)?;
            tx.commit()?;
            Ok(ReconcileSourceResult { pending, counts })
        })
        .await
    }

    /// Which of `content_ids` are settled in `source_id`, in their order; every other game is open
    /// for automatic review or a request. Reads only.
    pub(crate) async fn settled_games(
        self: &Arc<Self>,
        source_id: String,
        rules_version: u32,
        content_ids: Vec<String>,
    ) -> Result<Vec<SettledGame>, ReviewCacheError> {
        validate_source_id(&source_id)?;
        validate_rules_version(rules_version)?;
        if content_ids.len() > MAX_RECONCILE_SEEN {
            return Err(ReviewCacheError::TooLarge);
        }
        if content_ids.iter().any(|id| !is_valid_sha256_hex(id)) {
            return Err(ReviewCacheError::InvalidInput);
        }
        self.run_db("settled_games", move |open, _bounds, cancel| {
            // `Reviewed` asks what `VISIBLE_SHEETS_SQL` asks: the sheet `read_game` reads.
            let mut stmt = open.connection.prepare(&format!(
                "SELECT g.State, g.FailedAttempts, {SHOWN_SQL} AND s.Sheet IS NOT NULL \
                 FROM GameSummaries g \
                 LEFT JOIN GameSheets s ON s.SourceId = g.SourceId AND s.ContentId = g.ContentId \
                 WHERE g.SourceId = ?1 AND g.ContentId = ?2 AND g.RulesVersion = ?3",
            ))?;
            let mut settled = Vec::new();
            for content_id in content_ids {
                if cancel.is_cancelled() {
                    return Err(DbOpError::Cancelled);
                }
                let row = stmt
                    .query_row(params![&source_id, &content_id, rules_version], |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, u32>(1)?,
                            row.get::<_, bool>(2)?,
                        ))
                    })
                    .optional()?;
                let state = match row {
                    Some((state, _, true)) if state == "reviewed" => SettledGameState::Reviewed,
                    Some((state, _, _)) if state == "skipped" => SettledGameState::Skipped,
                    Some((state, attempts, _))
                        if state == "failed" && attempts >= MAX_FAILED_ATTEMPTS =>
                    {
                        SettledGameState::Failed
                    }
                    _ => continue,
                };
                settled.push(SettledGame { content_id, state });
            }
            Ok(settled)
        })
        .await
    }

    /// Brings the stored sources in line with the chosen ones: a switched-off source keeps its
    /// reviews, which are shown nowhere until it is active again; a source in neither list is gone
    /// and loses them.
    pub(crate) async fn prune_sources(
        self: &Arc<Self>,
        active_source_ids: Vec<String>,
        switched_off_source_ids: Vec<String>,
        rules_version: u32,
    ) -> Result<ReviewCacheCounts, ReviewCacheError> {
        validate_rules_version(rules_version)?;
        if active_source_ids.len() > MAX_ACTIVE_SOURCES
            || switched_off_source_ids.len() > MAX_SWITCHED_OFF_SOURCES
        {
            return Err(ReviewCacheError::TooLarge);
        }
        for source_id in active_source_ids.iter().chain(&switched_off_source_ids) {
            validate_source_id(source_id)?;
        }

        self.run_db("prune_sources", move |open, _bounds, cancel| {
            let tx = open.connection.unchecked_transaction()?;
            let active: HashSet<&str> = active_source_ids.iter().map(String::as_str).collect();
            let switched_off: HashSet<&str> =
                switched_off_source_ids.iter().map(String::as_str).collect();
            let mut stored_sources: Vec<String> = Vec::new();
            {
                let mut stmt = tx.prepare(
                    "SELECT SourceId FROM GameSummaries UNION SELECT SourceId FROM FormerGameIds",
                )?;
                let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
                for row in rows {
                    if cancel.is_cancelled() {
                        return Err(DbOpError::Cancelled);
                    }
                    stored_sources.push(row?);
                }
            }
            tx.execute("DELETE FROM SwitchedOffSources", [])?;
            {
                let mut switch_off_stmt =
                    tx.prepare("INSERT INTO SwitchedOffSources (SourceId) VALUES (?1)")?;
                let mut delete_stmt =
                    tx.prepare("DELETE FROM GameSummaries WHERE SourceId = ?1")?;
                // After the summaries, whose delete notes their identifiers.
                let mut forget_stmt =
                    tx.prepare("DELETE FROM FormerGameIds WHERE SourceId = ?1")?;
                for source_id in stored_sources {
                    if cancel.is_cancelled() {
                        return Err(DbOpError::Cancelled);
                    }
                    if active.contains(source_id.as_str()) {
                        continue;
                    }
                    if switched_off.contains(source_id.as_str()) {
                        switch_off_stmt.execute(params![source_id])?;
                    } else {
                        delete_stmt.execute(params![source_id])?;
                        forget_stmt.execute(params![source_id])?;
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

    /// Stores an analysis in place of an older one of the same played moves. With the
    /// `whole_line_key` of the board, moves added after the game's end included, it is a report of
    /// the player, and the reviews built from the older analysis become due. The reviewer, which
    /// writes the review itself, gives none.
    pub(crate) async fn put_analysis(
        self: &Arc<Self>,
        analysis_key: String,
        rules_version: u32,
        document: String,
        whole_line_key: Option<String>,
    ) -> Result<(), ReviewCacheError> {
        if !is_valid_sha256_hex(&analysis_key) {
            return Err(ReviewCacheError::InvalidInput);
        }
        validate_optional_sha256(whole_line_key.as_deref())?;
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
            if let Some(whole_line_key) = &whole_line_key {
                // The stored game may lack the moves the board has after the end.
                mark_reviews_due(&tx, whole_line_key)?;
                mark_reviews_due(&tx, &analysis_key)?;
            }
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

    /// Stores what was found about a game. A failure never replaces a review of the same rules: such
    /// a game is only written again, and stays due when that fails.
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
        validate_game_ratings(input.user_rating, input.opponent_rating)?;
        // A reviewed summary carries exactly one of a sheet or the mark; no other state carries
        // either (step 4b L2).
        match (input.state, &input.sheet) {
            (GameSummaryState::Reviewed, Some(write)) => validate_sheet_write(write)?,
            (GameSummaryState::Reviewed, None) | (_, Some(_)) => {
                return Err(ReviewCacheError::InvalidInput)
            }
            (_, None) => {}
        }
        validate_optional_sha256(input.repertoire_key.as_deref())?;
        if input.repertoire_key.is_some() && input.state != GameSummaryState::Reviewed {
            return Err(ReviewCacheError::InvalidInput);
        }
        let max_bytes = self.bounds.max_game_summary_bytes;
        if input.document.len() > max_bytes {
            return Err(ReviewCacheError::TooLarge);
        }

        self.run_db("put_game_summary", move |open, bounds, _cancel| {
            let seq = open.next_seq;
            open.next_seq = open.next_seq.saturating_add(1);
            let tx = open.connection.unchecked_transaction()?;
            if input.state == GameSummaryState::Failed
                && has_review(&tx, &input.source_id, &input.content_id, input.rules_version)?
            {
                return Ok(query_counts(&tx, input.rules_version)?);
            }
            let kept = if input.state == GameSummaryState::Reviewed && input.repertoire_key.is_none()
            {
                with_kept_comparison(&tx, &input, bounds.max_game_summary_bytes)?
            } else {
                None
            };
            let new_key = match &input.sheet {
                Some(GameSheetWrite::Sheet { sheet, .. })
                    if stored_analysis_key(&tx, &input.source_id, &input.content_id)?.is_none() =>
                {
                    Some(sheet.analysis_key.as_str())
                }
                _ => None,
            };
            tx.execute(
                "INSERT INTO GameSummaries ( \
                    SourceId, ContentId, State, RulesVersion, DateKey, GameTime, TimeClass, \
                    UserSide, RowNumberHint, FailedAttempts, UnseenPasses, Document, UpdatedAt, \
                    UserRating, OpponentRating, Platform, RepertoireKey \
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 0, ?11, ?12, ?13, ?14, ?15, ?16) \
                 ON CONFLICT(SourceId, ContentId) DO UPDATE SET \
                    State = excluded.State, \
                    RulesVersion = excluded.RulesVersion, \
                    DateKey = excluded.DateKey, \
                    GameTime = excluded.GameTime, \
                    TimeClass = excluded.TimeClass, \
                    UserSide = excluded.UserSide, \
                    RowNumberHint = excluded.RowNumberHint, \
                    FailedAttempts = CASE \
                        WHEN excluded.State = 'failed' AND GameSummaries.State = 'failed' \
                            AND GameSummaries.RulesVersion = excluded.RulesVersion \
                        THEN MAX(excluded.FailedAttempts, GameSummaries.FailedAttempts + 1) \
                        ELSE excluded.FailedAttempts END, \
                    UnseenPasses = 0, \
                    Document = excluded.Document, \
                    UpdatedAt = excluded.UpdatedAt, \
                    UserRating = excluded.UserRating, \
                    OpponentRating = excluded.OpponentRating, \
                    Platform = excluded.Platform, \
                    RepertoireKey = excluded.RepertoireKey",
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
                    kept.as_ref().unwrap_or(&input.document),
                    seq,
                    input.user_rating,
                    input.opponent_rating,
                    input.platform.as_str(),
                    input.repertoire_key.as_deref(),
                ],
            )?;
            write_sheet_row(
                &tx,
                &input.source_id,
                &input.content_id,
                input.sheet.as_ref(),
            )?;
            if let Some(analysis_key) = new_key {
                delete_replaced_summary(&tx, &input, analysis_key)?;
            }

            let count: i64 =
                tx.query_row("SELECT COUNT(*) FROM GameSummaries", [], |row| row.get(0))?;
            let max_summaries = bounds.max_game_summaries as i64;
            if count > max_summaries {
                let excess = count - max_summaries;
                tx.execute(
                    // What no listing holds any more goes first.
                    "DELETE FROM GameSummaries WHERE rowid IN ( \
                        SELECT rowid FROM GameSummaries \
                        ORDER BY (UnseenPasses > 0) DESC, UpdatedAt ASC, SourceId ASC, ContentId ASC \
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
            // One transaction: the summary's delete and its sheet row's (the trigger) commit
            // together or not at all.
            let tx = open.connection.unchecked_transaction()?;
            let key_prefix = key.get(..12).unwrap_or(&key);
            match kind {
                InvalidDocumentKind::Analysis => {
                    log::warn!(
                        "review cache: deleting invalid analysis document reported by renderer (key={key_prefix})"
                    );
                    tx.execute(
                        "DELETE FROM Analyses WHERE AnalysisKey = ?1",
                        params![&key],
                    )?;
                }
                InvalidDocumentKind::GameSummary => {
                    let sid = source_id.as_deref().unwrap_or("");
                    log::warn!(
                        "review cache: deleting invalid game summary document reported by renderer (content_id={key_prefix})"
                    );
                    tx.execute(
                        "DELETE FROM GameSummaries WHERE SourceId = ?1 AND ContentId = ?2",
                        params![sid, &key],
                    )?;
                }
            }
            tx.commit()?;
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
            let (tc, tc_filtered) = time_class_slots(&query.time_classes);
            let side = query.user_side.map(ReviewUserSide::as_str);

            let (start_date, end_date) = match &query.mode {
                ReviewedWindowMode::Count { .. } => (None, None),
                ReviewedWindowMode::DateRange {
                    start_date_key,
                    end_date_key,
                } => (Some(start_date_key.as_str()), Some(end_date_key.as_str())),
            };

            let mut stmt = open.connection.prepare(&format!(
                "SELECT g.SourceId, g.ContentId, g.RowNumberHint, g.Document, \
                        g.UserRating, g.OpponentRating, g.Platform \
                 FROM GameSummaries g \
                 WHERE g.State = 'reviewed' \
                   AND g.RulesVersion = ?1 \
                   AND {SHOWN_SQL} \
                   AND (?2 = 0 OR g.TimeClass IN (?3, ?4, ?5, ?6)) \
                   AND (?7 IS NULL OR g.UserSide = ?7) \
                   AND (?8 IS NULL OR (g.DateKey IS NOT NULL AND g.DateKey >= ?8 AND g.DateKey <= ?9)) \
                 {NEWEST_FIRST_SQL}",
            ))?;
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
                    end_date
                ],
                |row| {
                    let facts = read_game_facts(row, 4)?;
                    Ok(ReviewedSummaryRow {
                        source_id: row.get(0)?,
                        content_id: row.get(1)?,
                        row_number_hint: row.get(2)?,
                        document: row.get(3)?,
                        user_rating: facts.user_rating,
                        opponent_rating: facts.opponent_rating,
                        platform: facts.platform,
                    })
                },
            )?;
            // One row per content, the newest, like the Coach's tools (`for_each_filtered_sheet`):
            // the same game in two sources is one game. No SQL `LIMIT`, which would cut before
            // this step; the walk stops at the first content past the limit.
            let mut rows_out = Vec::new();
            let mut seen: HashSet<String> = HashSet::new();
            for row in mapped {
                if cancel.is_cancelled() {
                    return Err(DbOpError::Cancelled);
                }
                let row = row?;
                if !seen.insert(row.content_id.clone()) {
                    continue;
                }
                rows_out.push(row);
                if rows_out.len() > effective_limit {
                    break;
                }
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

impl ReviewCache {
    /// The games the Coach's tools see that match `query`, newest first, one per content (step
    /// 4b L5), at most `query.limit`, and how many contents matched in all.
    pub(crate) async fn find_game_sheets(
        self: &Arc<Self>,
        query: GameSheetQuery,
    ) -> Result<FoundGames, ReviewCacheError> {
        validate_sheet_filter(&query.filter)?;
        if !(1..=MAX_FOUND_GAMES).contains(&query.limit) {
            return Err(ReviewCacheError::InvalidInput);
        }
        self.run_db("find_game_sheets", move |open, _bounds, cancel| {
            let mut games = Vec::new();
            let total = for_each_filtered_sheet(
                &open.connection,
                &query.filter,
                "s.Line",
                |row| row.get::<_, String>(1),
                cancel,
                |content_id, line| {
                    if games.len() < query.limit as usize {
                        games.push(FoundGame {
                            id: short_game_id(content_id).to_owned(),
                            line,
                        });
                    }
                },
            )?;
            Ok(FoundGames {
                games,
                total: u32::try_from(total).unwrap_or(u32::MAX),
            })
        })
        .await
    }

    /// The games the Coach's tools see that match `filter`, one per content as
    /// [`Self::find_game_sheets`] counts them, counted by opening and the player's colour (step
    /// 7b, T4), in no particular order. With `newest` (1 to [`MAX_NEWEST_COUNTED`]) only the
    /// newest that many games are counted, in the list's order (plan 13, T5); `matched` is how many
    /// matched in all. A result that is not a win, a draw or a loss counts in `games` only.
    pub(crate) async fn count_game_sheets_by_opening(
        self: &Arc<Self>,
        filter: GameSheetFilter,
        newest: Option<u32>,
    ) -> Result<OpeningCounts, ReviewCacheError> {
        validate_sheet_filter(&filter)?;
        if newest.is_some_and(|newest| !(1..=MAX_NEWEST_COUNTED).contains(&newest)) {
            return Err(ReviewCacheError::InvalidInput);
        }
        self.run_db(
            "count_game_sheets_by_opening",
            move |open, _bounds, cancel| {
                let mut groups: Vec<OpeningGroup> = Vec::new();
                // The walk yields one row per content, newest first, so the first `newest`
                // contents are the newest games; it goes on to the end to count the matches. A
                // row limit in SQL would cut before the one-per-content step.
                let mut counted: u32 = 0;
                let matched = for_each_filtered_sheet(
                    &open.connection,
                    &filter,
                    "g.UserSide, s.UserResult, s.OpeningLower",
                    |row| {
                        Ok((
                            row.get::<_, Option<String>>(1)?,
                            row.get::<_, Option<String>>(2)?,
                            row.get::<_, Option<String>>(3)?,
                        ))
                    },
                    cancel,
                    |_content_id, (side, result, opening)| {
                        if newest.is_some_and(|newest| counted >= newest) {
                            return;
                        }
                        counted += 1;
                        let opening = opening_family(opening.as_deref());
                        let side = side.as_deref().and_then(ReviewUserSide::from_stored);
                        let index = match groups
                            .iter()
                            .position(|group| group.opening == opening && group.side == side)
                        {
                            Some(index) => index,
                            None => {
                                groups.push(OpeningGroup {
                                    opening,
                                    side,
                                    games: 0,
                                    wins: 0,
                                    draws: 0,
                                    losses: 0,
                                });
                                groups.len() - 1
                            }
                        };
                        let group = &mut groups[index];
                        group.games += 1;
                        match result.as_deref().and_then(SheetUserResult::from_stored) {
                            Some(SheetUserResult::Win) => group.wins += 1,
                            Some(SheetUserResult::Draw) => group.draws += 1,
                            Some(SheetUserResult::Loss) => group.losses += 1,
                            Some(SheetUserResult::Unknown) | None => {}
                        }
                    },
                )?;
                Ok(OpeningCounts {
                    groups,
                    matched: u32::try_from(matched).unwrap_or(u32::MAX),
                })
            },
        )
        .await
    }

    /// The sheet of the game the Coach names by `id` (the first [`GAME_ID_LENGTH`] characters of
    /// its content identifier), among the games the tools see; the newest by date and source when
    /// several match (step 4b L4).
    pub(crate) async fn read_game_sheet(
        self: &Arc<Self>,
        id: String,
        rules_version: u32,
    ) -> Result<NamedGame<GameSheetRead>, ReviewCacheError> {
        validate_rules_version(rules_version)?;
        if !is_valid_game_id(&id) {
            return Err(ReviewCacheError::InvalidInput);
        }
        self.run_db("read_game_sheet", move |open, _bounds, _cancel| {
            find_game_by_id(
                &open.connection,
                "s.Players, s.AnalysisKey, s.Sheet, s.ContentId",
                rules_version,
                &id,
                |row| {
                    Ok(GameSheetRead {
                        id: short_game_id(&row.get::<_, String>(3)?).to_owned(),
                        players: row.get::<_, Option<String>>(0)?.unwrap_or_default(),
                        analysis_key: row.get::<_, Option<String>>(1)?.unwrap_or_default(),
                        text: row.get(2)?,
                    })
                },
            )
            .map_err(DbOpError::from)
        })
        .await
    }

    /// The time class of each main line of `analysis_keys` whose reviewed games state one. Games of
    /// two classes can share a main line; such a key is left out.
    pub(crate) async fn time_classes_of(
        self: &Arc<Self>,
        analysis_keys: Vec<String>,
    ) -> Result<Vec<(String, ReviewTimeClass)>, ReviewCacheError> {
        let keys =
            serde_json::to_string(&analysis_keys).map_err(|_| ReviewCacheError::InvalidInput)?;
        self.run_db("time_classes_of", move |open, _bounds, cancel| {
            let mut stmt = open.connection.prepare(
                "SELECT s.AnalysisKey, MIN(g.TimeClass) FROM GameSheets s \
                 JOIN GameSummaries g ON g.SourceId = s.SourceId AND g.ContentId = s.ContentId \
                 WHERE g.TimeClass IS NOT NULL \
                   AND s.AnalysisKey IN (SELECT value FROM json_each(?1)) \
                 GROUP BY s.AnalysisKey HAVING COUNT(DISTINCT g.TimeClass) = 1",
            )?;
            let rows = stmt.query_map(params![keys], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?;
            let mut found = Vec::new();
            for row in rows {
                if cancel.is_cancelled() {
                    return Err(DbOpError::Cancelled);
                }
                let (key, class) = row?;
                if let Some(class) = ReviewTimeClass::from_stored(&class) {
                    found.push((key, class));
                }
            }
            Ok(found)
        })
        .await
    }

    /// Where the game the Coach names by `id` lives and what names it: its source, row
    /// hint, identifiers, players, date and the player's side, for the game
    /// [`Self::read_game_sheet`] would read.
    pub(crate) async fn note_target(
        self: &Arc<Self>,
        id: String,
        rules_version: u32,
    ) -> Result<NamedGame<GameNoteTarget>, ReviewCacheError> {
        validate_rules_version(rules_version)?;
        if !is_valid_game_id(&id) {
            return Err(ReviewCacheError::InvalidInput);
        }
        self.run_db("note_target", move |open, _bounds, _cancel| {
            find_game_by_id(
                &open.connection,
                "g.SourceId, g.ContentId, g.RowNumberHint, s.AnalysisKey, g.UserSide, s.Players, \
                 g.DateKey",
                rules_version,
                &id,
                |row| {
                    Ok(GameNoteTarget {
                        source_id: row.get(0)?,
                        content_id: row.get(1)?,
                        row_number_hint: row.get(2)?,
                        analysis_key: row.get::<_, Option<String>>(3)?.unwrap_or_default(),
                        user_side: row
                            .get::<_, Option<String>>(4)?
                            .as_deref()
                            .and_then(ReviewUserSide::from_stored),
                        players: row.get::<_, Option<String>>(5)?.unwrap_or_default(),
                        date_key: row.get(6)?,
                    })
                },
            )
            .map_err(DbOpError::from)
        })
        .await
    }

    /// Notes the identifiers `former` gives for games of this cache that have another one now, so
    /// [`find_game_by_id`] answers them too. The trigger notes every identifier replaced since
    /// version 5; this adds those replaced before it or while the cache was rebuilt. Only a game of
    /// the same source, main line, players and date is taken. Answers how many were new.
    pub(crate) async fn note_former_ids(
        self: &Arc<Self>,
        former: Vec<FormerGameId>,
    ) -> Result<usize, ReviewCacheError> {
        if former.is_empty() {
            return Ok(0);
        }
        self.run_db("note_former_ids", move |open, _bounds, cancel| {
            let tx = open.connection.unchecked_transaction()?;
            let mut noted = 0;
            {
                let mut known = tx.prepare(
                    "SELECT EXISTS (SELECT 1 FROM GameSummaries \
                         WHERE SourceId = ?1 AND ContentId = ?2) \
                     OR EXISTS (SELECT 1 FROM FormerGameIds \
                         WHERE SourceId = ?1 AND ContentId = ?2)",
                )?;
                let mut note = tx.prepare(
                    "INSERT INTO FormerGameIds (ContentId, SourceId, AnalysisKey, Players, DateKey) \
                     SELECT ?2, s.SourceId, s.AnalysisKey, s.Players, g.DateKey \
                     FROM GameSheets s JOIN GameSummaries g \
                       ON g.SourceId = s.SourceId AND g.ContentId = s.ContentId \
                     WHERE s.SourceId = ?1 AND s.AnalysisKey = ?3 AND s.Players = ?4 \
                       AND g.DateKey IS ?5 LIMIT 1",
                )?;
                for game in &former {
                    if cancel.is_cancelled() {
                        return Err(DbOpError::Cancelled);
                    }
                    if known.query_row(params![game.source_id, game.content_id], |row| row.get(0))? {
                        continue;
                    }
                    noted += note.execute(params![
                        game.source_id,
                        game.content_id,
                        game.analysis_key,
                        game.players,
                        game.date_key
                    ])?;
                }
            }
            tx.commit()?;
            Ok(noted)
        })
        .await
    }

    /// Where each of the games a Coach answer marks lives (step 9): for each `id`, the game
    /// [`Self::read_game_sheet`] would read for it, by the same look-up, or nothing. Up to
    /// [`MAX_GAME_LINK_IDS`] valid ids, answered in one read and in the order given.
    pub(crate) async fn resolve_game_links(
        self: &Arc<Self>,
        ids: Vec<String>,
        rules_version: u32,
    ) -> Result<Vec<Option<PersonalGameLink>>, ReviewCacheError> {
        validate_rules_version(rules_version)?;
        if ids.len() > MAX_GAME_LINK_IDS || !ids.iter().all(|id| is_valid_game_id(id)) {
            return Err(ReviewCacheError::InvalidInput);
        }
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        self.run_db("resolve_game_links", move |open, _bounds, _cancel| {
            let mut targets = Vec::with_capacity(ids.len());
            for id in &ids {
                let named = find_game_by_id(
                    &open.connection,
                    GAME_LINK_COLUMNS,
                    rules_version,
                    id,
                    read_game_link,
                )?;
                targets.push(named.found());
            }
            Ok(targets)
        })
        .await
    }

    /// The stored review of a game open on a board that shows none: the sheet of a visible game
    /// with the same main line (`analysis_key`). Games with the same moves are told apart by their
    /// dates and players ([`BoardGameIdentity::rank`]); of equally good ones the newest wins.
    pub(crate) async fn board_game_sheet(
        self: &Arc<Self>,
        analysis_key: String,
        game: BoardGameIdentity,
        rules_version: u32,
    ) -> Result<Option<BoardGameSheet>, ReviewCacheError> {
        validate_rules_version(rules_version)?;
        if !is_valid_sha256_hex(&analysis_key) {
            return Err(ReviewCacheError::InvalidInput);
        }
        self.run_db("board_game_sheet", move |open, _bounds, cancel| {
            let mut stmt = open.connection.prepare(&format!(
                "SELECT s.ContentId, s.Players, g.DateKey, s.Sheet \
                 {VISIBLE_SHEETS_SQL} AND s.AnalysisKey = ?2 {NEWEST_FIRST_SQL}"
            ))?;
            let mut rows = stmt.query(params![rules_version, &analysis_key])?;
            let mut best: Option<(u8, BoardGameSheet)> = None;
            while let Some(row) = rows.next()? {
                if cancel.is_cancelled() {
                    return Err(DbOpError::Cancelled);
                }
                let players = row.get::<_, Option<String>>(1)?.unwrap_or_default();
                let date_key: Option<String> = row.get(2)?;
                let Some(rank) = game.rank(&players, date_key.as_deref()) else {
                    continue;
                };
                if best.as_ref().is_some_and(|(held, _)| *held >= rank) {
                    continue;
                }
                let content_id: String = row.get(0)?;
                best = Some((
                    rank,
                    BoardGameSheet {
                        id: short_game_id(&content_id).to_owned(),
                        text: row.get(3)?,
                    },
                ));
            }
            Ok(best.map(|(_, sheet)| sheet))
        })
        .await
    }

    /// Visible reviewed sheets of `analysis_key`, at most eight rows. `cut` is true when a ninth
    /// exists (ambiguous; the caller treats that as no cache origin).
    pub(crate) async fn lookup_by_analysis_key(
        self: &Arc<Self>,
        analysis_key: String,
        rules_version: u32,
    ) -> Result<AnalysisKeyLookupResult, ReviewCacheError> {
        validate_rules_version(rules_version)?;
        if !is_valid_sha256_hex(&analysis_key) {
            return Err(ReviewCacheError::InvalidInput);
        }
        self.run_db("lookup_by_analysis_key", move |open, _bounds, cancel| {
            let mut stmt = open.connection.prepare(&format!(
                "SELECT {GAME_LINK_COLUMNS} \
                 {VISIBLE_SHEETS_SQL} AND s.AnalysisKey = ?2 LIMIT {ANALYSIS_KEY_LOOKUP_LIMIT}"
            ))?;
            let mapped = stmt.query_map(params![rules_version, &analysis_key], read_game_link)?;
            let mut rows = Vec::new();
            for row in mapped {
                if cancel.is_cancelled() {
                    return Err(DbOpError::Cancelled);
                }
                rows.push(row?);
            }
            let cut = rows.len() >= ANALYSIS_KEY_LOOKUP_LIMIT;
            if cut {
                rows.truncate(ANALYSIS_KEY_LOOKUP_KEEP);
            }
            Ok(AnalysisKeyLookupResult { rows, cut })
        })
        .await
    }
}

/// The columns [`read_game_link`] reads, over [`VISIBLE_SHEETS_SQL`].
const GAME_LINK_COLUMNS: &str =
    "g.SourceId, g.ContentId, g.RowNumberHint, s.Players, g.DateKey, s.AnalysisKey";

fn read_game_link(row: &rusqlite::Row<'_>) -> rusqlite::Result<PersonalGameLink> {
    Ok(PersonalGameLink {
        source_id: row.get(0)?,
        content_id: row.get(1)?,
        row_number_hint: row.get(2)?,
        players: row.get::<_, Option<String>>(3)?.unwrap_or_default(),
        date_key: row.get(4)?,
        analysis_key: row.get(5)?,
    })
}

/// The one game the Coach names by an identifier (step 4b L4), `columns` of it read by `read`:
/// among the games the tools see, the newest by date and source whose content id starts with `id`.
/// Shared by `read_game`, the note and comment tools and the answer's game links, so they never
/// name different games of a shared prefix (step 9).
///
/// An identifier from before the game's comments were edited matches none. It then names the game
/// its content id stood for: the visible one of the same source with the same main line, players
/// and date. The old row is read from the sheets while it waits hidden, and from `FormerGameIds`
/// once it is replaced. When such games differ in their text, the identifier is ambiguous.
fn find_game_by_id<T>(
    connection: &Connection,
    columns: &str,
    rules_version: u32,
    id: &str,
    read: impl Fn(&rusqlite::Row<'_>) -> rusqlite::Result<T>,
) -> rusqlite::Result<NamedGame<T>> {
    let current = "s.ContentId >= ?2 AND s.ContentId < ?3";
    let former = "EXISTS (SELECT 1 FROM FormerGameIds f \
             WHERE f.ContentId >= ?2 AND f.ContentId < ?3 AND f.SourceId = g.SourceId \
               AND f.AnalysisKey = s.AnalysisKey AND f.Players = s.Players \
               AND f.DateKey IS g.DateKey) \
         OR EXISTS (SELECT 1 FROM GameSheets o \
             JOIN GameSummaries p ON p.SourceId = o.SourceId AND p.ContentId = o.ContentId \
             WHERE o.ContentId >= ?2 AND o.ContentId < ?3 AND o.SourceId = g.SourceId \
               AND o.AnalysisKey = s.AnalysisKey AND o.Players = s.Players \
               AND p.DateKey IS g.DateKey)";
    let upper_bound = game_id_upper_bound(id);
    let sql = |condition: &str, limit: &str| {
        format!(
            "SELECT {columns}, s.ContentId AS NamedContentId \
             {VISIBLE_SHEETS_SQL} AND ({condition}) {NEWEST_FIRST_SQL} {limit}"
        )
    };
    let found = connection
        .prepare_cached(&sql(current, "LIMIT 1"))?
        .query_row(params![rules_version, id, &upper_bound], |row| read(row))
        .optional()?;
    if let Some(game) = found {
        return Ok(NamedGame::Found(game));
    }
    let mut statement = connection.prepare_cached(&sql(former, ""))?;
    let mut rows = statement.query(params![rules_version, id, &upper_bound])?;
    let Some(first) = rows.next()? else {
        return Ok(NamedGame::Missing);
    };
    let content_id: String = first.get("NamedContentId")?;
    let game = read(first)?;
    while let Some(other) = rows.next()? {
        // The same text in another source is the same game.
        if other.get::<_, String>("NamedContentId")? != content_id {
            return Ok(NamedGame::Ambiguous);
        }
    }
    Ok(NamedGame::Found(game))
}

/// The identifier by which the Coach names the game of `content_id`.
pub(crate) fn short_game_id(content_id: &str) -> &str {
    content_id.get(..GAME_ID_LENGTH).unwrap_or(content_id)
}

/// The upper bound of [`find_game_by_id`]'s range. Hex content ids sort below `g`, so the range is
/// exactly the ids starting with `id` and uses the index on ContentId.
fn game_id_upper_bound(id: &str) -> String {
    format!("{id}g")
}

/// The identifier `written` names as the Coach's tools take it (surrounding blanks dropped, lower
/// case), or `None` when it is no valid identifier. Shared by `read_game` and an answer's game
/// marks (step 9), so both accept the same spellings.
pub(crate) fn normalized_game_id(written: &str) -> Option<String> {
    let id = written.trim().to_ascii_lowercase();
    is_valid_game_id(&id).then_some(id)
}

/// A game identifier as the Coach writes it: exactly [`GAME_ID_LENGTH`] lower-case hex digits.
fn is_valid_game_id(value: &str) -> bool {
    value.len() == GAME_ID_LENGTH
        && value
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

/// Whether the game has a review of these rules, shown or hidden.
fn has_review(
    tx: &Connection,
    source_id: &str,
    content_id: &str,
    rules_version: u32,
) -> rusqlite::Result<bool> {
    tx.query_row(
        "SELECT EXISTS (SELECT 1 FROM GameSummaries \
             WHERE SourceId = ?1 AND ContentId = ?2 AND State = 'reviewed' AND RulesVersion = ?3)",
        params![source_id, content_id, rules_version],
        |row| row.get(0),
    )
}

/// The analysis key a stored sheet has, if the game has one.
fn stored_analysis_key(
    tx: &Connection,
    source_id: &str,
    content_id: &str,
) -> rusqlite::Result<Option<String>> {
    Ok(tx
        .query_row(
            "SELECT AnalysisKey FROM GameSheets WHERE SourceId = ?1 AND ContentId = ?2",
            params![source_id, content_id],
            |row| row.get::<_, Option<String>>(0),
        )
        .optional()?
        .flatten())
}

/// Makes the reviews of the game with this whole main line due, in every source. What is stored
/// stays readable until it is written again ([`VISIBLE_SHEETS_SQL`]). A review whose sheet could not
/// be built has no key in its sheet row; its document names the game.
fn mark_reviews_due(tx: &Connection, analysis_key: &str) -> rusqlite::Result<()> {
    tx.execute(
        "UPDATE GameSheets SET SheetVersion = ?2 \
         WHERE AnalysisKey = ?1 \
            OR (Sheet IS NULL AND EXISTS (SELECT 1 FROM GameSummaries g \
                WHERE g.SourceId = GameSheets.SourceId AND g.ContentId = GameSheets.ContentId \
                  AND CASE WHEN json_valid(g.Document) \
                      THEN json_extract(g.Document, '$.analysisKey') END = ?1))",
        params![analysis_key, SHEET_VERSION_DUE],
    )?;
    Ok(())
}

/// The document of `written`, whose repertoire could not be read in full, with the comparison an
/// earlier review of the same moves and side has; `None` when there is none to keep. The review
/// names no repertoire, so it is compared again once that is readable.
fn with_kept_comparison(
    tx: &Connection,
    written: &PutGameSummaryInput,
    max_bytes: usize,
) -> rusqlite::Result<Option<String>> {
    let analysis_key = match &written.sheet {
        Some(GameSheetWrite::Sheet { sheet, .. }) => Some(sheet.analysis_key.as_str()),
        _ => None,
    };
    let document: Option<String> = tx
        .query_row(
            "SELECT json_set(?1, '$.repertoire', json_extract(g.Document, '$.repertoire')) \
             FROM GameSummaries g \
             LEFT JOIN GameSheets s ON s.SourceId = g.SourceId AND s.ContentId = g.ContentId \
             WHERE g.SourceId = ?2 AND (g.ContentId = ?3 OR s.AnalysisKey = ?4) \
               AND g.State = 'reviewed' AND g.UserSide = ?5 \
               AND json_valid(?1) AND json_valid(g.Document) \
               AND json_extract(g.Document, '$.repertoire.status') <> 'unknown' \
             ORDER BY (g.ContentId = ?3) DESC, g.UpdatedAt DESC LIMIT 1",
            params![
                &written.document,
                &written.source_id,
                &written.content_id,
                analysis_key,
                written.user_side.map(ReviewUserSide::as_str),
            ],
            |row| row.get(0),
        )
        .optional()?;
    Ok(document.filter(|document| document.len() <= max_bytes))
}

/// Deletes the hidden review that the first review of `written` replaces: the game before its text
/// was edited, with the same moves, at the same row or of the same day. At most one, because games
/// can share their moves and each edited one replaces only its own.
fn delete_replaced_summary(
    tx: &Connection,
    written: &PutGameSummaryInput,
    analysis_key: &str,
) -> rusqlite::Result<()> {
    tx.execute(
        "DELETE FROM GameSummaries WHERE rowid IN ( \
             SELECT g.rowid FROM GameSummaries g \
             JOIN GameSheets s ON s.SourceId = g.SourceId AND s.ContentId = g.ContentId \
             WHERE g.SourceId = ?1 AND g.ContentId <> ?2 AND g.State = 'reviewed' \
               AND g.UnseenPasses > 0 AND s.AnalysisKey = ?3 \
               AND (g.RowNumberHint = ?4 OR g.DateKey = ?5) \
             ORDER BY (g.RowNumberHint = ?4) DESC, g.UpdatedAt DESC LIMIT 1 \
         )",
        params![
            written.source_id,
            written.content_id,
            analysis_key,
            written.row_number_hint,
            written.date_key
        ],
    )?;
    Ok(())
}

/// Writes the sheet row of the summary just written, in its transaction (step 4b L2): a sheet
/// replaces the row; the mark makes it a failed row of that sheet version, one attempt more than
/// before when it already was a failed row of the same version and 1 otherwise; no sheet (a
/// summary of another state) removes the row.
fn write_sheet_row(
    tx: &Connection,
    source_id: &str,
    content_id: &str,
    sheet: Option<&GameSheetWrite>,
) -> Result<(), rusqlite::Error> {
    let (sheet_version, attempts, fields) = match sheet {
        None => {
            tx.execute(
                "DELETE FROM GameSheets WHERE SourceId = ?1 AND ContentId = ?2",
                params![source_id, content_id],
            )?;
            return Ok(());
        }
        Some(GameSheetWrite::Sheet {
            sheet_version,
            sheet,
        }) => (*sheet_version, 0, Some(sheet)),
        Some(GameSheetWrite::Failed { sheet_version }) => {
            let prior: Option<(u32, u32)> = {
                let mut stmt = tx.prepare(
                    "SELECT SheetVersion, SheetAttempts FROM GameSheets \
                     WHERE SourceId = ?1 AND ContentId = ?2 AND Sheet IS NULL",
                )?;
                let mut rows = stmt.query(params![source_id, content_id])?;
                match rows.next()? {
                    Some(row) => Some((row.get(0)?, row.get(1)?)),
                    None => None,
                }
            };
            let attempts = match prior {
                Some((version, attempts)) if version == *sheet_version => {
                    attempts.saturating_add(1)
                }
                _ => 1,
            };
            (*sheet_version, attempts, None)
        }
    };
    tx.execute(
        "INSERT OR REPLACE INTO GameSheets ( \
            SourceId, ContentId, SheetVersion, SheetAttempts, AnalysisKey, Players, \
            OpponentLower, UserResult, OpeningLower, Eco, Line, Sheet \
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
        params![
            source_id,
            content_id,
            sheet_version,
            attempts,
            fields.map(|f| f.analysis_key.as_str()),
            fields.map(|f| f.players.as_str()),
            fields.map(|f| f.opponent.to_lowercase()),
            fields.map(|f| f.user_result.as_str()),
            fields.and_then(|f| f.opening.as_deref().map(str::to_lowercase)),
            fields.and_then(|f| f.eco.as_deref()),
            fields.map(|f| f.line.as_str()),
            fields.map(|f| f.text.as_str()),
        ],
    )?;
    Ok(())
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

/// One stored summary as `reconcile_source` reads it, with its sheet row.
struct ExistingSummary {
    state: String,
    user_side: Option<ReviewUserSide>,
    date_key: Option<String>,
    unseen_passes: i32,
    rules_version: u32,
    /// The summary's `FailedAttempts`.
    failed_attempts: u32,
    row_hint: u32,
    facts: StoredGameFacts,
    sheet: Option<StoredSheet>,
    /// The repertoire its review compared the game with.
    repertoire_key: Option<String>,
}

impl ExistingSummary {
    /// Whether this is a review of the game for the player who is not the user (any more).
    fn is_of_other_side(&self, user_side: ReviewUserSide) -> bool {
        self.state == GameSummaryState::Reviewed.as_str()
            && self.user_side.is_some_and(|stored| stored != user_side)
    }
}

/// The sheet row of a summary: its version, its failed tries (`SheetAttempts`) and whether it
/// holds a sheet.
#[derive(Clone, Copy)]
struct StoredSheet {
    version: u32,
    attempts: u32,
    has_sheet: bool,
}

/// Whether a reviewed game of the current rules version needs its sheet (re)built (step 4b L2):
/// no sheet row, a row of another sheet version, or a failed row with tries left.
fn sheet_is_pending(sheet: Option<StoredSheet>, sheet_version: u32) -> bool {
    match sheet {
        None => true,
        Some(sheet) if sheet.version != sheet_version => true,
        Some(sheet) => !sheet.has_sheet && sheet.attempts < MAX_SHEET_ATTEMPTS,
    }
}

/// A summary that is not shown ([`SHOWN_SQL`]), for example the copy from before a game got its
/// clock comments, is kept but counted nowhere: the game's current content has its own row.
///
/// Counted per content, like the reviewed window: the same game in two sources is one game, and a
/// game reviewed in one source and failed in another counts as reviewed.
fn query_counts(tx: &Connection, rules_version: u32) -> Result<ReviewCacheCounts, rusqlite::Error> {
    tx.query_row(
        &format!(
            "SELECT COALESCE(SUM(Reviewed), 0), COALESCE(SUM(1 - Reviewed), 0) FROM ( \
                 SELECT MAX(g.State = 'reviewed') AS Reviewed FROM GameSummaries g \
                 WHERE g.State IN ('reviewed', 'failed') AND g.RulesVersion = ?1 AND {SHOWN_SQL} \
                 GROUP BY g.ContentId \
             )"
        ),
        params![rules_version],
        |row| {
            Ok(ReviewCacheCounts {
                reviewed: row.get(0)?,
                failed: row.get(1)?,
            })
        },
    )
}

/// The time-class filter as four statement slots, one per class in a fixed order, so the
/// statement stays static and a repeated or reordered list selects the same rows; the flag is
/// false (no filter, rows without a time class included) when the list is empty.
fn time_class_slots(classes: &[ReviewTimeClass]) -> ([Option<&'static str>; 4], bool) {
    let slots = [
        ReviewTimeClass::Bullet,
        ReviewTimeClass::Blitz,
        ReviewTimeClass::Rapid,
        ReviewTimeClass::Classical,
    ]
    .map(|class| classes.contains(&class).then_some(class.as_str()));
    let filtered = slots.iter().any(Option::is_some);
    (slots, filtered)
}

fn validate_source_id(source_id: &str) -> Result<(), ReviewCacheError> {
    if source_id.is_empty() || source_id.len() > MAX_SOURCE_ID_BYTES {
        return Err(ReviewCacheError::InvalidInput);
    }
    Ok(())
}

/// The checks a [`GameSheetFilter`] needs before it reaches the store: a rules version and valid
/// date keys.
fn validate_sheet_filter(filter: &GameSheetFilter) -> Result<(), ReviewCacheError> {
    validate_rules_version(filter.rules_version)?;
    if filter
        .start_date_key
        .iter()
        .chain(filter.end_date_key.iter())
        .any(|key| !is_valid_date_key(key))
    {
        return Err(ReviewCacheError::InvalidInput);
    }
    Ok(())
}

/// The stored search fields of a sheet that a [`GameSheetFilter`]'s texts are looked up in.
struct SheetNames {
    opponent_lower: Option<String>,
    opening_lower: Option<String>,
    eco: Option<String>,
}

impl SheetNames {
    fn fit(&self, filter: &GameSheetFilter) -> bool {
        let opponent_fits = filter.opponent.as_ref().is_none_or(|name| {
            self.opponent_lower
                .as_deref()
                .is_some_and(|stored| name.is_in(stored))
        });
        let has_opening = |text: &FoldedSearchText| {
            self.opening_lower
                .as_deref()
                .is_some_and(|stored| text.is_in(stored))
        };
        let has_eco_prefix = || match (&filter.eco_prefix, &self.eco) {
            (Some(prefix), Some(eco)) => eco.starts_with(prefix.as_str()),
            _ => false,
        };
        opponent_fits
            && filter
                .opening
                .as_ref()
                .is_none_or(|text| has_opening(text) || has_eco_prefix())
    }
}

/// Runs the search of `filter` over the sheets the Coach's tools see, newest first, selecting
/// `columns` after `g.ContentId`, and hands `each` the newest row of every content (the same game
/// in two sources is one game), read by `read`. Checks `cancel` before every row. Returns how many
/// contents matched.
fn for_each_filtered_sheet<T>(
    connection: &Connection,
    filter: &GameSheetFilter,
    columns: &str,
    mut read: impl FnMut(&rusqlite::Row<'_>) -> rusqlite::Result<T>,
    cancel: &CancellationToken,
    mut each: impl FnMut(&str, T),
) -> Result<usize, DbOpError> {
    let (tc, tc_filtered) = time_class_slots(&filter.time_classes);
    // The columns the filter itself reads come last, so `read` keeps its column numbers.
    let mut stmt = connection.prepare(&format!(
        "SELECT g.ContentId, {columns}, s.AnalysisKey, s.OpponentLower, s.OpeningLower, s.Eco \
         {VISIBLE_SHEETS_SQL} {SHEET_FILTER_SQL} {NEWEST_FIRST_SQL}"
    ))?;
    let key_column = stmt.column_count() - 4;
    let rows = stmt.query_map(
        params![
            filter.rules_version,
            filter.start_date_key,
            filter.end_date_key,
            filter.user_side.map(ReviewUserSide::as_str),
            filter.user_result.map(SheetUserResult::as_str),
            tc_filtered,
            tc[0],
            tc[1],
            tc[2],
            tc[3],
        ],
        |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(key_column)?,
                SheetNames {
                    opponent_lower: row.get(key_column + 1)?,
                    opening_lower: row.get(key_column + 2)?,
                    eco: row.get(key_column + 3)?,
                },
                read(row)?,
            ))
        },
    )?;
    let mut seen: HashSet<String> = HashSet::new();
    for row in rows {
        if cancel.is_cancelled() {
            return Err(DbOpError::Cancelled);
        }
        let (content_id, analysis_key, names, value) = row?;
        // Filtered before counting, so the total and the limit count only the games kept.
        if !names.fit(filter)
            || filter
                .note
                .as_ref()
                .is_some_and(|note| !note.keeps(analysis_key.as_deref()))
        {
            continue;
        }
        if seen.insert(content_id.clone()) {
            each(&content_id, value);
        }
    }
    Ok(seen.len())
}

fn validate_optional_sha256(key: Option<&str>) -> Result<(), ReviewCacheError> {
    if key.is_some_and(|key| !is_valid_sha256_hex(key)) {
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

/// An ECO code as a sheet stores it: one upper-case letter `A`..`E` and two digits.
pub(crate) fn is_valid_eco(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 3
        && (b'A'..=b'E').contains(&bytes[0])
        && bytes[1].is_ascii_digit()
        && bytes[2].is_ascii_digit()
}

/// Checks a sheet write against every bound of step 4b L1/L2; a refusal writes nothing.
fn validate_sheet_write(write: &GameSheetWrite) -> Result<(), ReviewCacheError> {
    // A sheet version is at least 1, like the rules version.
    validate_rules_version(write.sheet_version())?;
    let GameSheetWrite::Sheet { sheet, .. } = write else {
        return Ok(());
    };
    let no_nul = |text: &str| !text.contains('\0');
    if !is_valid_sha256_hex(&sheet.analysis_key)
        || sheet.text.is_empty()
        || sheet.text.len() > MAX_GAME_SHEET_BYTES
        || sheet.line.trim().is_empty()
        || sheet.line.len() > MAX_SHEET_LINE_BYTES
        || sheet.players.len() > MAX_SHEET_PLAYERS_BYTES
        || sheet.opponent.chars().count() > MAX_SHEET_OPPONENT_CHARS
        || sheet.opening.as_deref().is_some_and(|name| {
            name.trim().is_empty() || name.chars().count() > MAX_SHEET_OPENING_CHARS
        })
        || sheet.eco.as_deref().is_some_and(|eco| !is_valid_eco(eco))
        || ![
            sheet.text.as_str(),
            sheet.line.as_str(),
            sheet.players.as_str(),
            sheet.opponent.as_str(),
            sheet.opening.as_deref().unwrap_or(""),
        ]
        .into_iter()
        .all(no_nul)
    {
        return Err(ReviewCacheError::InvalidInput);
    }
    Ok(())
}

/// The player's rating, the opponent's rating and the platform of one game as a listing names
/// them: the platform is always known there.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct ListedGameFacts {
    user_rating: Option<u32>,
    opponent_rating: Option<u32>,
    platform: ReviewPlatform,
}

/// The same three values as read from a row: a column may hold nothing usable (a row from
/// before step 3c, or a hand-edited value), so the platform is optional too.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct StoredGameFacts {
    user_rating: Option<u32>,
    opponent_rating: Option<u32>,
    platform: Option<ReviewPlatform>,
}

impl ListedGameFacts {
    /// Whether `stored` already holds exactly these values (then reconcile need not write them).
    fn is_stored_as(self, stored: StoredGameFacts) -> bool {
        stored.user_rating == self.user_rating
            && stored.opponent_rating == self.opponent_rating
            && stored.platform == Some(self.platform)
    }
}

/// Boundary guard for renderer input: a rating outside `1..=MAX_GAME_RATING` is refused (the
/// renderer maps such values to null before sending).
fn validate_game_ratings(
    user_rating: Option<u32>,
    opponent_rating: Option<u32>,
) -> Result<(), ReviewCacheError> {
    for rating in [user_rating, opponent_rating].into_iter().flatten() {
        if !is_valid_game_rating(i64::from(rating)) {
            return Err(ReviewCacheError::InvalidInput);
        }
    }
    Ok(())
}

fn is_valid_game_rating(value: i64) -> bool {
    (1..=i64::from(MAX_GAME_RATING)).contains(&value)
}

/// Reads `UserRating`, `OpponentRating` and `Platform` from columns `index..index + 3`. A stored
/// rating outside `1..=MAX_GAME_RATING`, a non-integer, or an unknown platform text reads as none,
/// never as an error, so a hand-edited cache cannot fail a window read.
fn read_game_facts(
    row: &rusqlite::Row<'_>,
    index: usize,
) -> Result<StoredGameFacts, rusqlite::Error> {
    use rusqlite::types::ValueRef;
    let rating = |offset: usize| -> Result<Option<u32>, rusqlite::Error> {
        Ok(match row.get_ref(index + offset)? {
            ValueRef::Integer(value) if is_valid_game_rating(value) => u32::try_from(value).ok(),
            _ => None,
        })
    };
    let platform = match row.get_ref(index + 2)? {
        ValueRef::Text(bytes) => std::str::from_utf8(bytes)
            .ok()
            .and_then(ReviewPlatform::from_stored),
        _ => None,
    };
    Ok(StoredGameFacts {
        user_rating: rating(0)?,
        opponent_rating: rating(1)?,
        platform,
    })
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
    cancel: &CancellationToken,
) -> OpenOutcome<OpenCache> {
    let dir = match open_coach_dir(app_data) {
        Ok(dir) => dir,
        Err(reason) => return OpenOutcome::Unavailable(reason),
    };

    let existing = match entry_exists(&dir, CACHE_FILE_NAME) {
        Ok(exists) => exists,
        Err(reason) => return OpenOutcome::Unavailable(reason),
    };

    if existing {
        match open_existing_cache(&dir, cancel) {
            ExistingCacheOpen::Opened(open) => return OpenOutcome::Opened(open),
            // A cancelled migration keeps the file at its last committed version; the store stays
            // closed and the next operation opens (and migrates on from) there.
            ExistingCacheOpen::Cancelled => return OpenOutcome::Cancelled,
            ExistingCacheOpen::Unreadable(reason) => return OpenOutcome::Unavailable(reason),
            ExistingCacheOpen::Reset(reason) => {
                log::warn!("review cache: resetting invalid or incompatible cache: {reason}");
                // All handles from `open_existing_cache` are already dropped before removal.
                if let Err(remove_err) = remove_database_files(&dir, CACHE_SIDE_FILES) {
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

/// Result of opening an existing cache file. Every handle is dropped before `Reset` returns, so
/// the caller's reset can remove the files.
enum ExistingCacheOpen {
    Opened(OpenCache),
    Cancelled,
    /// The file could not be read or written; its content may be good, so it stays.
    Unreadable(String),
    /// The content cannot be used: the caller resets.
    Reset(String),
}

impl ExistingCacheOpen {
    fn from_error(context: &str, error: OpenExistingError) -> Self {
        match error {
            OpenExistingError::Unreadable(reason) => {
                Self::Unreadable(format!("{context}: {reason}"))
            }
            OpenExistingError::Damaged(_)
            | OpenExistingError::TooNew { .. }
            | OpenExistingError::WrongVersion { .. } => Self::Reset(format!("{context}: {error}")),
        }
    }
}

/// A failed statement on a cache whose version and tables passed the check. An SQL error, a broken
/// constraint or a value of another type means that its tables are not the ones its version
/// promises, which only a reset repairs; everything else is [`OpenExistingError::from_statement`].
fn cache_statement_error(context: &str, error: &rusqlite::Error) -> OpenExistingError {
    match error.sqlite_error_code() {
        None
        | Some(ErrorCode::Unknown | ErrorCode::ConstraintViolation | ErrorCode::TypeMismatch) => {
            OpenExistingError::Damaged(format!("{context} failed: {error}"))
        }
        Some(_) => OpenExistingError::from_statement(context, error),
    }
}

fn open_existing_cache(dir: &AuthorizedDir, cancel: &CancellationToken) -> ExistingCacheOpen {
    match open_existing_and_validate(dir, CACHE_FILE_NAME, SCHEMA_VERSION, CACHE_REQUIRED_TABLES) {
        Ok(connection) => match read_next_seq(&connection) {
            Ok(next_seq) => ExistingCacheOpen::Opened(OpenCache {
                connection,
                next_seq,
            }),
            Err(error) => ExistingCacheOpen::from_error("cache order", error),
        },
        Err(OpenExistingError::WrongVersion { found, .. })
            if CACHE_MIGRATION_STEPS
                .iter()
                .any(|step| step.from_version == found) =>
        {
            migrate_cache_from(
                dir,
                found,
                CACHE_MIGRATION_STEPS,
                cancel,
                #[cfg(test)]
                None,
            )
        }
        // A version without a step (such as 0), a newer version and damage reset the cache; a file
        // that could not be read stays.
        Err(error) => ExistingCacheOpen::from_error("cache check", error),
    }
}

#[cfg(test)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum CacheMigrationFault {
    /// Sets the cancellation token after the last step committed, before the final check.
    CancelAfterLastCommit,
    /// As `CancelAfterLastCommit`, and the final check then fails.
    CancelAndFailCheckAfterLastCommit,
}

/// Migrates the cache file from version `found` through every step of `steps` in place, on one
/// connection, and keeps that connection.
///
/// The file is opened once at `found` (version, integrity and the old version's tables checked
/// first, runtime pragmas applied). Each step is one transaction that applies its SQL and sets
/// `user_version`; a rolled-back step leaves the file at the last committed version. After the
/// last commit the same connection is checked at the reached version and `read_next_seq` runs, as
/// a plain open of such a file would. A failure while the cancellation token is set answers
/// `Cancelled` and one that says nothing about the content (a lock, a full disk) `Unreadable`
/// (both keep the file); any other failure answers `Reset`.
fn migrate_cache_from(
    dir: &AuthorizedDir,
    found: i32,
    steps: &[CacheMigrationStep],
    cancel: &CancellationToken,
    #[cfg(test)] fault: Option<CacheMigrationFault>,
) -> ExistingCacheOpen {
    let Some(first) = steps.iter().find(|step| step.from_version == found) else {
        return ExistingCacheOpen::Reset(format!("no migration from cache version {found}"));
    };
    if cancel.is_cancelled() {
        return ExistingCacheOpen::Cancelled;
    }
    let connection =
        match open_existing_and_validate(dir, CACHE_FILE_NAME, found, first.from_required_tables) {
            Ok(connection) => connection,
            Err(_) if cancel.is_cancelled() => return ExistingCacheOpen::Cancelled,
            Err(error) => {
                return ExistingCacheOpen::from_error(
                    &format!("version {found} cache validation"),
                    error,
                )
            }
        };

    let mut version = found;
    while let Some(step) = steps.iter().find(|step| step.from_version == version) {
        if cancel.is_cancelled() {
            return ExistingCacheOpen::Cancelled;
        }
        let applied = sqlite_cancellation::with_sqlite_cancellation(cancel, || {
            Ok::<_, Error>(apply_migration_step(&connection, step))
        })
        // The cancellation scope itself failed, not a statement.
        .unwrap_or_else(|error| Err(OpenExistingError::Unreadable(error.to_string())));
        match applied {
            Ok(()) => {}
            Err(_) if cancel.is_cancelled() => return ExistingCacheOpen::Cancelled,
            Err(failure) => {
                return ExistingCacheOpen::from_error(
                    &format!(
                        "cache migration v{}->v{}",
                        step.from_version, step.to_version
                    ),
                    failure,
                );
            }
        }
        version = step.to_version;
    }

    #[cfg(test)]
    if fault.is_some() {
        cancel.cancel();
    }
    let checked = validate_schema_and_integrity(&connection, version, CACHE_REQUIRED_TABLES)
        .and_then(|()| read_next_seq(&connection));
    #[cfg(test)]
    let checked = match fault {
        Some(CacheMigrationFault::CancelAndFailCheckAfterLastCommit) => checked.and(Err(
            OpenExistingError::Damaged("injected check failure".into()),
        )),
        _ => checked,
    };
    match checked {
        Ok(next_seq) => ExistingCacheOpen::Opened(OpenCache {
            connection,
            next_seq,
        }),
        Err(_) if cancel.is_cancelled() => ExistingCacheOpen::Cancelled,
        Err(error) => {
            ExistingCacheOpen::from_error(&format!("migrated cache at version {version}"), error)
        }
    }
}

/// Applies one migration step and its `user_version` in one transaction.
fn apply_migration_step(
    connection: &Connection,
    step: &CacheMigrationStep,
) -> Result<(), OpenExistingError> {
    let failed = |context: &'static str| {
        move |error: rusqlite::Error| cache_statement_error(context, &error)
    };
    let tx = connection
        .unchecked_transaction()
        .map_err(failed("tx begin"))?;
    tx.execute_batch(step.additions_sql)
        .map_err(failed("schema batch"))?;
    if let Some(repair) = step.repair {
        repair(&tx).map_err(failed("row repair"))?;
    }
    tx.execute_batch(&format!("PRAGMA user_version = {};", step.to_version))
        .map_err(failed("user_version update"))?;
    tx.commit().map_err(failed("tx commit"))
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
             UserRating INTEGER, \
             OpponentRating INTEGER, \
             Platform TEXT, \
             RepertoireKey TEXT, \
             PRIMARY KEY (SourceId, ContentId) \
         ); \
         CREATE INDEX GameSummariesUpdatedAt ON GameSummaries(UpdatedAt, SourceId, ContentId); \
         CREATE INDEX GameSummariesReviewedOrder \
             ON GameSummaries(State, TimeClass, UserSide, DateKey DESC, GameTime DESC, SourceId, ContentId); \
         {GAME_SHEETS_SQL} \
         {FORMER_GAME_IDS_SQL} \
         {SWITCHED_OFF_SOURCES_SQL} \
         PRAGMA user_version = {SCHEMA_VERSION}; \
         COMMIT;"
    );
    let connection = create_fresh_database(dir, CACHE_FILE_NAME, &schema_sql)?;
    Ok(OpenCache {
        connection,
        next_seq: 1,
    })
}

fn read_next_seq(connection: &Connection) -> Result<i64, OpenExistingError> {
    let max_a: i64 = connection
        .query_row(
            "SELECT COALESCE(MAX(UpdatedAt), 0) FROM Analyses",
            [],
            |r| r.get(0),
        )
        .map_err(|error| cache_statement_error("read max seq (analyses)", &error))?;
    let max_s: i64 = connection
        .query_row(
            "SELECT COALESCE(MAX(UpdatedAt), 0) FROM GameSummaries",
            [],
            |r| r.get(0),
        )
        .map_err(|error| cache_statement_error("read max seq (summaries)", &error))?;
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
    sheet_version: u32,
    repertoire_key: Option<String>,
    seen: Vec<SeenGameInput>,
    coverage: ListingCoverage,
    state: tauri::State<'_, StudioState>,
) -> Result<ReconcileSourceResult, ReviewCacheError> {
    state
        .review_cache
        .reconcile_source(
            source_id,
            rules_version,
            sheet_version,
            repertoire_key,
            seen,
            coverage,
        )
        .await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn review_cache_settled_games(
    source_id: String,
    rules_version: u32,
    content_ids: Vec<String>,
    state: tauri::State<'_, StudioState>,
) -> Result<Vec<SettledGame>, ReviewCacheError> {
    state
        .review_cache
        .settled_games(source_id, rules_version, content_ids)
        .await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn review_cache_prune_sources(
    active_source_ids: Vec<String>,
    switched_off_source_ids: Vec<String>,
    rules_version: u32,
    state: tauri::State<'_, StudioState>,
) -> Result<ReviewCacheCounts, ReviewCacheError> {
    state
        .review_cache
        .prune_sources(active_source_ids, switched_off_source_ids, rules_version)
        .await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn review_cache_get_analysis(
    analysis_key: String,
    rules_version: u32,
    state: tauri::State<'_, StudioState>,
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
    whole_line_key: Option<String>,
    state: tauri::State<'_, StudioState>,
) -> Result<(), ReviewCacheError> {
    state
        .review_cache
        .put_analysis(analysis_key, rules_version, document, whole_line_key)
        .await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn review_cache_put_game_summary(
    input: PutGameSummaryInput,
    state: tauri::State<'_, StudioState>,
) -> Result<ReviewCacheCounts, ReviewCacheError> {
    state.review_cache.put_game_summary(input).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn review_cache_report_invalid(
    kind: InvalidDocumentKind,
    key: String,
    source_id: Option<String>,
    state: tauri::State<'_, StudioState>,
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
    state: tauri::State<'_, StudioState>,
) -> Result<ReviewedWindowResult, ReviewCacheError> {
    state.review_cache.query_reviewed_window(query).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn review_cache_lookup_by_analysis_key(
    analysis_key: String,
    rules_version: u32,
    state: tauri::State<'_, StudioState>,
) -> Result<AnalysisKeyLookupResult, ReviewCacheError> {
    state
        .review_cache
        .lookup_by_analysis_key(analysis_key, rules_version)
        .await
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

    const TEST_SHEET_VERSION: u32 = 1;

    /// A valid sheet write of [`TEST_SHEET_VERSION`] whose analysis key is the content id.
    fn sample_sheet_write(content_id: String) -> GameSheetWrite {
        GameSheetWrite::Sheet {
            sheet_version: TEST_SHEET_VERSION,
            sheet: sample_sheet(content_id),
        }
    }

    fn sample_sheet(analysis_key: String) -> GameSheetInput {
        GameSheetInput {
            analysis_key,
            players: "Me – Müller".into(),
            opponent: "Müller".into(),
            user_result: SheetUserResult::Win,
            opening: Some("Sicilian Defense: Najdorf Variation".into()),
            eco: Some("B90".into()),
            line: "2026-11-20 | White vs Müller | 1-0 | blitz | acc 90.0% | 1 mistake(s) | opening Sicilian Defense: Najdorf Variation (B90)".into(),
            text: "Game: Me vs Müller\n1. e4 c5 *".into(),
        }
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
        let content_id_for_sheet = content_id.clone();
        PutGameSummaryInput {
            repertoire_key: None,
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
            user_rating: None,
            opponent_rating: None,
            platform: ReviewPlatform::Other,
            sheet: (state == GameSummaryState::Reviewed)
                .then(|| sample_sheet_write(content_id_for_sheet)),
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
            .put_analysis(key.clone(), 1, "{\"ok\":true}".into(), None)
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
    async fn settled_games_are_what_read_game_reads_the_skipped_and_the_given_up() {
        let dir = tempfile::tempdir().unwrap();
        let cache = ReviewCache::for_test(
            AppDataDir::for_test(dir.path()),
            true,
            CacheBounds::default(),
        );
        let put = |id: char, state, rules, attempts| {
            let input = sample_summary(
                "src",
                hex_key(id),
                state,
                rules,
                Some("20240501"),
                None,
                None,
                Some(ReviewUserSide::White),
                1,
                attempts,
            );
            cache.put_game_summary(input)
        };
        put('a', GameSummaryState::Reviewed, 1, 0).await.unwrap();
        put('b', GameSummaryState::Skipped, 1, 0).await.unwrap();
        put('c', GameSummaryState::Failed, 1, 1).await.unwrap();
        put('d', GameSummaryState::Failed, 1, MAX_FAILED_ATTEMPTS)
            .await
            .unwrap();
        // Reviewed under older rules, and reviewed without a sheet: `read_game` reads neither.
        put('e', GameSummaryState::Reviewed, 2, 0).await.unwrap();
        let mut sheetless = sample_summary(
            "src",
            hex_key('f'),
            GameSummaryState::Reviewed,
            1,
            None,
            None,
            None,
            None,
            1,
            0,
        );
        sheetless.sheet = Some(GameSheetWrite::Failed {
            sheet_version: TEST_SHEET_VERSION,
        });
        cache.put_game_summary(sheetless).await.unwrap();

        let all: Vec<String> = ['f', 'e', 'd', 'c', 'b', 'a', '0'].map(hex_key).into();
        let settled = |id, state| SettledGame {
            content_id: hex_key(id),
            state,
        };
        assert_eq!(
            cache
                .settled_games("src".into(), 1, all.clone())
                .await
                .unwrap(),
            [
                settled('d', SettledGameState::Failed),
                settled('b', SettledGameState::Skipped),
                settled('a', SettledGameState::Reviewed),
            ]
        );
        assert_eq!(
            cache.settled_games("other".into(), 1, all).await.unwrap(),
            []
        );

        // A complete listing that no longer holds the game hides its review.
        cache
            .reconcile_source(
                "src".into(),
                1,
                TEST_SHEET_VERSION,
                None,
                vec![],
                ListingCoverage::Full,
            )
            .await
            .unwrap();
        assert_eq!(
            cache
                .settled_games("src".into(), 1, vec![hex_key('a')])
                .await
                .unwrap(),
            []
        );

        for (ids, error) in [
            (vec!["nothex".to_owned()], ReviewCacheError::InvalidInput),
            (
                vec![hex_key('a'); MAX_RECONCILE_SEEN + 1],
                ReviewCacheError::TooLarge,
            ),
        ] {
            assert_eq!(cache.settled_games("src".into(), 1, ids).await, Err(error));
        }
    }

    #[tokio::test]
    async fn a_failed_retry_never_lowers_the_count_of_failures() {
        let dir = tempfile::tempdir().unwrap();
        let cache = ReviewCache::for_test(
            AppDataDir::for_test(dir.path()),
            true,
            CacheBounds::default(),
        );
        let failed = |rules, attempts| {
            let input = sample_summary(
                "src",
                hex_key('a'),
                GameSummaryState::Failed,
                rules,
                None,
                None,
                None,
                None,
                1,
                attempts,
            );
            cache.put_game_summary(input)
        };
        let given_up = || async {
            !cache
                .settled_games("src".into(), 1, vec![hex_key('a')])
                .await
                .unwrap()
                .is_empty()
        };
        failed(1, 1).await.unwrap();
        assert!(!given_up().await);
        // The retry a request asked for counts from 1 again; the stored count goes on.
        failed(1, 1).await.unwrap();
        assert!(given_up().await);
        failed(1, 1).await.unwrap();
        assert!(given_up().await);
        // Other rules start over.
        failed(2, 1).await.unwrap();
        failed(1, 1).await.unwrap();
        assert!(!given_up().await);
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
            .put_analysis(hex_key('b'), 1, "{\"fresh\":true}".into(), None)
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
    async fn failed_integrity_check_and_a_file_that_is_no_database_reset_with_side_files() {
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
            .put_analysis(hex_key('c'), 1, "{\"recovered\":1}".into(), None)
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
            .put_analysis(hex_key('d'), 1, "{\"seed\":1}".into(), None)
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

    #[cfg(unix)]
    #[tokio::test]
    async fn a_cache_that_cannot_be_read_is_left_untouched_and_read_again_later() {
        use crate::coach::sqlite_store::test_support::UnreadableFile;

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("coach").join(CACHE_FILE_NAME);
        let open = || {
            ReviewCache::for_test(
                AppDataDir::for_test(dir.path()),
                true,
                CacheBounds::default(),
            )
        };
        let cache = open();
        cache
            .put_analysis(hex_key('a'), 1, "{\"kept\":1}".into(), None)
            .await
            .unwrap();
        cache.shutdown().await;
        let before = fs::read(&path).unwrap();
        let Some(unreadable) = UnreadableFile::new(&path) else {
            return;
        };

        assert_eq!(
            open().get_analysis(hex_key('a'), 1).await,
            Err(ReviewCacheError::Unavailable)
        );

        drop(unreadable);
        assert_eq!(fs::read(&path).unwrap(), before);
        assert_eq!(
            open().get_analysis(hex_key('a'), 1).await.unwrap(),
            Some("{\"kept\":1}".into())
        );
    }

    #[tokio::test]
    async fn failed_removal_closes_cache_for_the_run() {
        let dir = tempfile::tempdir().unwrap();
        let coach_dir = dir.path().join("coach");
        fs::create_dir_all(&coach_dir).unwrap();
        fs::write(coach_dir.join(CACHE_FILE_NAME), b"not a database").unwrap();
        // The reset cannot remove a directory in the place of a side file.
        let blocker = coach_dir.join("reviews.db3-shm");
        fs::create_dir(&blocker).unwrap();

        let cache = ReviewCache::for_test(
            AppDataDir::for_test(dir.path()),
            true,
            CacheBounds::default(),
        );
        assert_eq!(
            cache.get_analysis(hex_key('a'), 1).await,
            Err(ReviewCacheError::Unavailable)
        );
        fs::remove_dir(&blocker).unwrap();
        assert_eq!(
            cache.get_analysis(hex_key('a'), 1).await,
            Err(ReviewCacheError::Unavailable)
        );
    }

    #[tokio::test]
    async fn a_file_that_cannot_be_opened_closes_cache_for_the_run() {
        let dir = tempfile::tempdir().unwrap();
        let coach_dir = dir.path().join("coach");
        // A directory named `reviews.db3` cannot be opened as a file.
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
            cache
                .put_analysis(hex_key('a'), 1, "x".repeat(32), None)
                .await,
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
        cache
            .put_analysis(k1.clone(), 1, "1".into(), None)
            .await
            .unwrap();
        cache
            .put_analysis(k2.clone(), 1, "2".into(), None)
            .await
            .unwrap();
        // Refresh k1 so k2 is now least recently written.
        cache
            .put_analysis(k1.clone(), 1, "1b".into(), None)
            .await
            .unwrap();
        cache
            .put_analysis(k3.clone(), 1, "3".into(), None)
            .await
            .unwrap();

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
                TEST_SHEET_VERSION,
                None,
                vec![
                    SeenGameInput {
                        content_id: s1.clone(),
                        row_number: 1,
                        user_side: ReviewUserSide::White,
                        date_key: None,
                        user_rating: None,
                        opponent_rating: None,
                        platform: ReviewPlatform::Other,
                    },
                    SeenGameInput {
                        content_id: s2.clone(),
                        row_number: 2,
                        user_side: ReviewUserSide::White,
                        date_key: None,
                        user_rating: None,
                        opponent_rating: None,
                        platform: ReviewPlatform::Other,
                    },
                    SeenGameInput {
                        content_id: s3.clone(),
                        row_number: 3,
                        user_side: ReviewUserSide::White,
                        date_key: None,
                        user_rating: None,
                        opponent_rating: None,
                        platform: ReviewPlatform::Other,
                    },
                ],
                ListingCoverage::Unknown,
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
            .put_analysis(key.clone(), 1, "{}".into(), None)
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
                TEST_SHEET_VERSION,
                None,
                vec![SeenGameInput {
                    content_id: cid.clone(),
                    row_number: 1,
                    user_side: ReviewUserSide::White,
                    date_key: None,
                    user_rating: None,
                    opponent_rating: None,
                    platform: ReviewPlatform::Other,
                }],
                ListingCoverage::Unknown,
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
                Some(ReviewUserSide::White),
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
                Some(ReviewUserSide::White),
                14,
                0,
            ))
            .await
            .unwrap();

        let rec = cache
            .reconcile_source(
                "s1".into(),
                2,
                TEST_SHEET_VERSION,
                None,
                vec![
                    SeenGameInput {
                        content_id: unknown.clone(),
                        row_number: 1,
                        user_side: ReviewUserSide::White,
                        date_key: None,
                        user_rating: None,
                        opponent_rating: None,
                        platform: ReviewPlatform::Other,
                    },
                    SeenGameInput {
                        content_id: failed_one.clone(),
                        row_number: 2,
                        user_side: ReviewUserSide::White,
                        date_key: None,
                        user_rating: None,
                        opponent_rating: None,
                        platform: ReviewPlatform::Other,
                    },
                    SeenGameInput {
                        content_id: failed_two.clone(),
                        row_number: 3,
                        user_side: ReviewUserSide::White,
                        date_key: None,
                        user_rating: None,
                        opponent_rating: None,
                        platform: ReviewPlatform::Other,
                    },
                    SeenGameInput {
                        content_id: skipped.clone(),
                        row_number: 4,
                        user_side: ReviewUserSide::White,
                        date_key: None,
                        user_rating: None,
                        opponent_rating: None,
                        platform: ReviewPlatform::Other,
                    },
                    SeenGameInput {
                        content_id: reviewed.clone(),
                        row_number: 99,
                        user_side: ReviewUserSide::White,
                        date_key: None,
                        user_rating: None,
                        opponent_rating: None,
                        platform: ReviewPlatform::Other,
                    },
                    SeenGameInput {
                        content_id: old_rules.clone(),
                        row_number: 6,
                        user_side: ReviewUserSide::White,
                        date_key: None,
                        user_rating: None,
                        opponent_rating: None,
                        platform: ReviewPlatform::Other,
                    },
                ],
                ListingCoverage::Unknown,
            )
            .await
            .unwrap();
        assert_eq!(
            rec.pending,
            vec![
                PendingGame {
                    content_id: unknown,
                    prior_failed_attempts: 0,
                    reason: PendingReason::Review,
                },
                PendingGame {
                    content_id: failed_one,
                    prior_failed_attempts: 1,
                    reason: PendingReason::Review,
                },
                PendingGame {
                    content_id: old_rules,
                    prior_failed_attempts: 0,
                    reason: PendingReason::Review,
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
            .reconcile_source(
                "s1".into(),
                2,
                TEST_SHEET_VERSION,
                None,
                vec![],
                ListingCoverage::Unknown,
            )
            .await
            .unwrap();
        cache
            .reconcile_source(
                "s1".into(),
                2,
                TEST_SHEET_VERSION,
                None,
                vec![],
                ListingCoverage::Unknown,
            )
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
            .reconcile_source(
                "s1".into(),
                2,
                TEST_SHEET_VERSION,
                None,
                vec![],
                ListingCoverage::Full,
            )
            .await
            .unwrap();
        // Seeing it again resets unseen to 0.
        cache
            .reconcile_source(
                "s1".into(),
                2,
                TEST_SHEET_VERSION,
                None,
                vec![SeenGameInput {
                    content_id: reviewed.clone(),
                    row_number: 100,
                    user_side: ReviewUserSide::White,
                    date_key: None,
                    user_rating: None,
                    opponent_rating: None,
                    platform: ReviewPlatform::Other,
                }],
                ListingCoverage::Full,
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
                TEST_SHEET_VERSION,
                None,
                vec![SeenGameInput {
                    content_id: reviewed.clone(),
                    row_number: 100,
                    user_side: ReviewUserSide::White,
                    date_key: None,
                    user_rating: None,
                    opponent_rating: None,
                    platform: ReviewPlatform::Other,
                }],
                ListingCoverage::Full,
            )
        };
        // Missing once -> unseen = 1: kept for reuse, but neither shown nor counted.
        let missed = cache
            .reconcile_source(
                "s1".into(),
                2,
                TEST_SHEET_VERSION,
                None,
                vec![],
                ListingCoverage::Full,
            )
            .await
            .unwrap();
        assert_eq!(missed.counts.reviewed, 0);
        assert!(window().await.unwrap().rows.is_empty());
        // Seen again, the kept summary returns without a new review.
        let returned = seen_again().await.unwrap();
        assert!(returned.pending.is_empty());
        assert_eq!(returned.counts.reviewed, 1);
        assert_eq!(window().await.unwrap().rows.len(), 1);

        // However many listings miss it, the review waits for the game.
        for _ in 0..=UNSEEN_PASSES_FOR_DELETION {
            cache
                .reconcile_source(
                    "s1".into(),
                    2,
                    TEST_SHEET_VERSION,
                    None,
                    vec![],
                    ListingCoverage::Full,
                )
                .await
                .unwrap();
        }
        let returned = seen_again().await.unwrap();
        assert!(returned.pending.is_empty());
        assert_eq!(returned.counts.reviewed, 1);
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
        let counts = cache
            .prune_sources(vec!["keep".into()], vec![], 1)
            .await
            .unwrap();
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
                TEST_SHEET_VERSION,
                None,
                vec![SeenGameInput {
                    content_id: with_clocks.clone(),
                    row_number: 1,
                    user_side: ReviewUserSide::White,
                    date_key: None,
                    user_rating: None,
                    opponent_rating: None,
                    platform: ReviewPlatform::Other,
                }],
                ListingCoverage::Full,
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
    async fn window_and_counts_take_a_game_in_two_sources_once() {
        let dir = tempfile::tempdir().unwrap();
        let cache = ReviewCache::for_test(
            AppDataDir::for_test(dir.path()),
            true,
            CacheBounds::default(),
        );
        let shared = hex_key_num(1);
        let older = hex_key_num(2);
        let failed_and_reviewed = hex_key_num(3);
        let only_failed = hex_key_num(4);
        let summaries = [
            ("lichess", &shared, GameSummaryState::Reviewed, "20261128"),
            ("mine", &shared, GameSummaryState::Reviewed, "20261128"),
            ("mine", &older, GameSummaryState::Reviewed, "20261001"),
            (
                "lichess",
                &failed_and_reviewed,
                GameSummaryState::Failed,
                "20260901",
            ),
            (
                "mine",
                &failed_and_reviewed,
                GameSummaryState::Reviewed,
                "20260901",
            ),
            (
                "lichess",
                &only_failed,
                GameSummaryState::Failed,
                "20260801",
            ),
            ("mine", &only_failed, GameSummaryState::Failed, "20260801"),
        ];
        for (row, (source, content, state, date)) in summaries.into_iter().enumerate() {
            let failed_attempts = u32::from(state == GameSummaryState::Failed);
            cache
                .put_game_summary(sample_summary(
                    source,
                    content.clone(),
                    state,
                    1,
                    Some(date),
                    None,
                    Some(ReviewTimeClass::Blitz),
                    Some(ReviewUserSide::White),
                    row as u32 + 1,
                    failed_attempts,
                ))
                .await
                .unwrap();
        }
        let window = |mode| ReviewedWindowQuery {
            rules_version: 1,
            mode,
            time_classes: Vec::new(),
            user_side: None,
        };
        let ids = |result: &ReviewedWindowResult| {
            result
                .rows
                .iter()
                .map(|r| (r.source_id.clone(), r.content_id.clone()))
                .collect::<Vec<_>>()
        };

        // Count { 1 } asks for 2 rows: two different games, not one game twice.
        let counted = cache
            .query_reviewed_window(window(ReviewedWindowMode::Count { count: 1 }))
            .await
            .unwrap();
        assert!(!counted.cut);
        assert_eq!(
            ids(&counted),
            vec![
                ("lichess".to_string(), shared.clone()),
                ("mine".to_string(), older.clone())
            ]
        );
        let dated = cache
            .query_reviewed_window(window(ReviewedWindowMode::DateRange {
                start_date_key: "20261101".into(),
                end_date_key: "20261231".into(),
            }))
            .await
            .unwrap();
        assert!(!dated.cut);
        assert_eq!(ids(&dated), vec![("lichess".to_string(), shared.clone())]);
        let all = cache
            .query_reviewed_window(window(ReviewedWindowMode::Count { count: 10 }))
            .await
            .unwrap();
        assert_eq!(
            ids(&all)
                .into_iter()
                .map(|(_, content)| content)
                .collect::<Vec<_>>(),
            vec![shared, older, failed_and_reviewed]
        );

        let counts = cache
            .prune_sources(vec!["lichess".into(), "mine".into()], vec![], 1)
            .await
            .unwrap();
        assert_eq!(
            counts.reviewed, 3,
            "one per game, a reviewed copy wins over a failed one"
        );
        assert_eq!(counts.failed, 1);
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
                .put_analysis(hex_key_num(i), 1, "{\"seed\":true}".into(), None)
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
            .put_analysis(hex_key('a'), 1, "{}".into(), None)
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
                vec![],
                1,
            )
            .await
            .is_ok());
        assert_eq!(
            cache.prune_sources(vec![over_ascii], vec![], 1).await,
            Err(ReviewCacheError::InvalidInput)
        );
        assert!(cache
            .reconcile_source(
                exact_multibyte_db,
                1,
                TEST_SHEET_VERSION,
                None,
                vec![],
                ListingCoverage::Full
            )
            .await
            .is_ok());
    }

    // -----------------------------------------------------------------------------------------
    // Step 3c: schema version 2, the migration table, and the game facts.
    // -----------------------------------------------------------------------------------------

    /// The version-1 schema exactly as `create_fresh_cache` wrote it before step 3c.
    const V1_SCHEMA_FIXTURE: &str = "CREATE TABLE Analyses ( \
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
         PRAGMA user_version = 1;";

    /// Writes a version-1 cache with one analysis and three summaries (reviewed, skipped, failed)
    /// of source `src`, content ids `hex_key('1')`, `hex_key('2')`, `hex_key('3')`.
    fn write_v1_cache(app_data_root: &std::path::Path) -> std::path::PathBuf {
        let coach_dir = app_data_root.join("coach");
        fs::create_dir_all(&coach_dir).unwrap();
        let db_path = coach_dir.join("reviews.db3");
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(V1_SCHEMA_FIXTURE).unwrap();
        conn.execute(
            "INSERT INTO Analyses VALUES (?1, 1, '{\"accuracy\":12.3}', 7)",
            params![hex_key('a')],
        )
        .unwrap();
        for (n, (cid, state, attempts)) in [
            (hex_key('1'), "reviewed", 0),
            (hex_key('2'), "skipped", 0),
            (hex_key('3'), "failed", 2),
        ]
        .into_iter()
        .enumerate()
        {
            conn.execute(
                "INSERT INTO GameSummaries VALUES ('src', ?1, ?2, 1, '20261120', NULL, 'blitz', \
                 'white', ?3, ?4, 0, ?5, ?6)",
                params![
                    cid,
                    state,
                    n as u32 + 1,
                    attempts,
                    format!("{{\"doc\":{n}}}"),
                    n as i64 + 1
                ],
            )
            .unwrap();
        }
        db_path
    }

    fn user_version(db_path: &std::path::Path) -> i32 {
        Connection::open(db_path)
            .unwrap()
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap()
    }

    type StoredFacts = (Option<i64>, Option<i64>, Option<String>);

    fn stored_facts(db_path: &std::path::Path, content_id: &str) -> StoredFacts {
        Connection::open(db_path)
            .unwrap()
            .query_row(
                "SELECT UserRating, OpponentRating, Platform FROM GameSummaries WHERE ContentId = ?1",
                params![content_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap()
    }

    fn sheet_count(db_path: &std::path::Path) -> i64 {
        Connection::open(db_path)
            .unwrap()
            .query_row("SELECT COUNT(*) FROM GameSheets", [], |r| r.get(0))
            .unwrap()
    }

    fn summary_count(db_path: &std::path::Path) -> i64 {
        Connection::open(db_path)
            .unwrap()
            .query_row("SELECT COUNT(*) FROM GameSummaries", [], |r| r.get(0))
            .unwrap()
    }

    fn seen_with(
        content_id: String,
        row_number: u32,
        user_rating: Option<u32>,
        opponent_rating: Option<u32>,
        platform: ReviewPlatform,
    ) -> SeenGameInput {
        SeenGameInput {
            content_id,
            row_number,
            user_side: ReviewUserSide::White,
            date_key: None,
            user_rating,
            opponent_rating,
            platform,
        }
    }

    fn test_dir(root: &std::path::Path) -> AuthorizedDir {
        open_coach_dir(&AppDataDir::for_test(root)).unwrap()
    }

    #[test]
    fn migration_table_is_ordered_and_ends_at_the_schema_version() {
        let mut version = SCHEMA_VERSION_V1;
        for step in CACHE_MIGRATION_STEPS {
            assert_eq!(step.from_version, version);
            assert!(step.to_version > step.from_version);
            version = step.to_version;
        }
        assert_eq!(version, SCHEMA_VERSION);
    }

    #[tokio::test]
    async fn version_1_cache_migrates_in_place_keeping_every_row_without_a_rerun() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = write_v1_cache(dir.path());
        let cache = ReviewCache::for_test(
            AppDataDir::for_test(dir.path()),
            true,
            CacheBounds::default(),
        );
        // The analysis survives at rules version 1 (no engine re-run needed).
        assert_eq!(
            cache.get_analysis(hex_key('a'), 1).await.unwrap(),
            Some("{\"accuracy\":12.3}".into())
        );
        assert_eq!(user_version(&db_path), SCHEMA_VERSION);
        assert_eq!(summary_count(&db_path), 3);
        assert_eq!(
            sheet_count(&db_path),
            0,
            "the chain created GameSheets empty"
        );
        for cid in [hex_key('1'), hex_key('2'), hex_key('3')] {
            assert_eq!(stored_facts(&db_path, &cid), (None, None, None));
        }
        // The reviewed row is still in the window, with no facts yet.
        let window = cache
            .query_reviewed_window(ReviewedWindowQuery {
                rules_version: 1,
                mode: ReviewedWindowMode::Count { count: 10 },
                time_classes: vec![],
                user_side: None,
            })
            .await
            .unwrap();
        assert_eq!(window.rows.len(), 1);
        assert_eq!(window.rows[0].document, "{\"doc\":0}");
        assert_eq!(window.rows[0].user_rating, None);
        assert_eq!(window.rows[0].platform, None);
        // A reconcile at the current rules version right after the migration offers the reviewed
        // row once more, for its sheet only (its analysis is stored, so no engine runs), and the
        // failed row, whose used-up tries the last step reset; nothing for the skipped row.
        let rec = cache
            .reconcile_source(
                "src".into(),
                1,
                TEST_SHEET_VERSION,
                None,
                vec![
                    seen_with(
                        hex_key('1'),
                        1,
                        Some(1850),
                        Some(1900),
                        ReviewPlatform::Lichess,
                    ),
                    seen_with(hex_key('2'), 2, None, None, ReviewPlatform::Other),
                    seen_with(hex_key('3'), 3, None, None, ReviewPlatform::Other),
                ],
                ListingCoverage::Unknown,
            )
            .await
            .unwrap();
        assert_eq!(
            rec.pending,
            vec![
                PendingGame {
                    content_id: hex_key('1'),
                    prior_failed_attempts: 0,
                    reason: PendingReason::Sheet,
                },
                PendingGame {
                    content_id: hex_key('3'),
                    prior_failed_attempts: 0,
                    reason: PendingReason::Review,
                },
            ]
        );
        assert_eq!(rec.counts.reviewed, 1);
        // The next_seq continues after the stored rows.
        cache
            .put_analysis(hex_key('b'), 1, "{}".into(), None)
            .await
            .unwrap();
        let updated_at: i64 = Connection::open(&db_path)
            .unwrap()
            .query_row(
                "SELECT UpdatedAt FROM Analyses WHERE AnalysisKey = ?1",
                params![hex_key('b')],
                |r| r.get(0),
            )
            .unwrap();
        assert!(updated_at > 7);
        cache.shutdown().await;
        drop(cache);

        // A second open is a plain open of a current-version file: no step runs (the open at the
        // current version succeeds directly), nothing is reset.
        let dir_handle = test_dir(dir.path());
        assert!(matches!(
            open_existing_cache(&dir_handle, &CancellationToken::new()),
            ExistingCacheOpen::Opened(_)
        ));
        assert!(open_existing_and_validate(
            &dir_handle,
            CACHE_FILE_NAME,
            SCHEMA_VERSION,
            CACHE_REQUIRED_TABLES
        )
        .is_ok());
        assert_eq!(
            stored_facts(&db_path, &hex_key('1')),
            (Some(1850), Some(1900), Some("lichess".into()))
        );
    }

    #[test]
    fn the_migration_keeps_its_connection_and_runs_a_chain_on_it() {
        const V3_TEST_SQL: &str = "CREATE TABLE GameSheets (Id INTEGER PRIMARY KEY); \
             CREATE TABLE FormerGameIds (Id INTEGER PRIMARY KEY); \
             CREATE TABLE SwitchedOffSources (Id INTEGER PRIMARY KEY);";
        let steps = [
            CacheMigrationStep {
                from_version: 1,
                to_version: 2,
                from_required_tables: CACHE_V1_REQUIRED_TABLES,
                additions_sql: V2_ADDITIONS_SQL,
                repair: None,
            },
            CacheMigrationStep {
                from_version: 2,
                to_version: 3,
                from_required_tables: CACHE_REQUIRED_TABLES,
                additions_sql: V3_TEST_SQL,
                repair: None,
            },
        ];
        let dir = tempfile::tempdir().unwrap();
        let db_path = write_v1_cache(dir.path());
        let ExistingCacheOpen::Opened(open) = migrate_cache_from(
            &test_dir(dir.path()),
            1,
            &steps,
            &CancellationToken::new(),
            None,
        ) else {
            panic!("chain migration did not open");
        };
        // Asserted on the returned, kept connection.
        let version: i32 = open
            .connection
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(version, 3);
        let sheets: i64 = open
            .connection
            .query_row("SELECT COUNT(*) FROM GameSheets", [], |r| r.get(0))
            .unwrap();
        assert_eq!(sheets, 0);
        let rating: Option<i64> = open
            .connection
            .query_row(
                "SELECT UserRating FROM GameSummaries WHERE ContentId = ?1",
                params![hex_key('1')],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(rating, None);
        let journal: String = open
            .connection
            .query_row("PRAGMA journal_mode", [], |r| r.get(0))
            .unwrap();
        assert_eq!(journal, "delete");
        assert_eq!(open.next_seq, 8);
        drop(open);
        assert_eq!(user_version(&db_path), 3);
    }

    #[test]
    fn a_failed_check_or_seq_read_after_the_last_commit_resets_or_answers_cancelled() {
        // The step drops a required table, so the in-place check at version 2 fails.
        let check_fails = [CacheMigrationStep {
            from_version: 1,
            to_version: 2,
            from_required_tables: CACHE_V1_REQUIRED_TABLES,
            additions_sql: "DROP TABLE Analyses;",
            repair: None,
        }];
        // The step renames a column `read_next_seq` reads; the check passes, the read fails.
        let seq_fails = [CacheMigrationStep {
            from_version: 1,
            to_version: 2,
            from_required_tables: CACHE_V1_REQUIRED_TABLES,
            additions_sql: "ALTER TABLE Analyses RENAME COLUMN UpdatedAt TO Stamp;",
            repair: None,
        }];
        for steps in [&check_fails[..], &seq_fails[..]] {
            // Without the token: failed, so the caller resets.
            let dir = tempfile::tempdir().unwrap();
            write_v1_cache(dir.path());
            assert!(matches!(
                migrate_cache_from(
                    &test_dir(dir.path()),
                    1,
                    steps,
                    &CancellationToken::new(),
                    None
                ),
                ExistingCacheOpen::Reset(_)
            ));
            // With the token set after the last commit: cancelled, and the file is kept at the
            // reached version with its rows.
            let dir = tempfile::tempdir().unwrap();
            let db_path = write_v1_cache(dir.path());
            assert!(matches!(
                migrate_cache_from(
                    &test_dir(dir.path()),
                    1,
                    steps,
                    &CancellationToken::new(),
                    Some(CacheMigrationFault::CancelAfterLastCommit)
                ),
                ExistingCacheOpen::Cancelled
            ));
            assert_eq!(user_version(&db_path), 2);
            assert_eq!(summary_count(&db_path), 3);
        }
    }

    #[tokio::test]
    async fn a_cancellation_after_the_last_commit_leaves_a_file_the_next_operation_opens_plainly() {
        // The token set after the last commit with a passing check: the migrated connection is
        // still the open's result (the store keeps it).
        let dir = tempfile::tempdir().unwrap();
        write_v1_cache(dir.path());
        assert!(matches!(
            migrate_cache_from(
                &test_dir(dir.path()),
                1,
                CACHE_MIGRATION_STEPS,
                &CancellationToken::new(),
                Some(CacheMigrationFault::CancelAfterLastCommit)
            ),
            ExistingCacheOpen::Opened(_)
        ));

        // The token set after the last commit and the check failing: cancelled, the current-version
        // file stays, and the next operation opens it plainly with every row.
        let dir = tempfile::tempdir().unwrap();
        let db_path = write_v1_cache(dir.path());
        assert!(matches!(
            migrate_cache_from(
                &test_dir(dir.path()),
                1,
                CACHE_MIGRATION_STEPS,
                &CancellationToken::new(),
                Some(CacheMigrationFault::CancelAndFailCheckAfterLastCommit)
            ),
            ExistingCacheOpen::Cancelled
        ));
        assert_eq!(user_version(&db_path), SCHEMA_VERSION);
        let cache = ReviewCache::for_test(
            AppDataDir::for_test(dir.path()),
            true,
            CacheBounds::default(),
        );
        assert_eq!(
            cache.get_analysis(hex_key('a'), 1).await.unwrap(),
            Some("{\"accuracy\":12.3}".into())
        );
        assert_eq!(summary_count(&db_path), 3);
        assert_eq!(user_version(&db_path), SCHEMA_VERSION);
    }

    #[tokio::test]
    async fn a_failing_step_without_cancellation_resets_the_cache() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = write_v1_cache(dir.path());
        // A version-1 file that already has one of the new columns: the step's ALTER fails.
        Connection::open(&db_path)
            .unwrap()
            .execute_batch("ALTER TABLE GameSummaries ADD COLUMN Platform TEXT;")
            .unwrap();
        let cache = ReviewCache::for_test(
            AppDataDir::for_test(dir.path()),
            true,
            CacheBounds::default(),
        );
        // The reset removed the file (no handle kept it) and created a fresh current-version cache.
        assert_eq!(cache.get_analysis(hex_key('a'), 1).await.unwrap(), None);
        assert_eq!(user_version(&db_path), SCHEMA_VERSION);
        assert_eq!(summary_count(&db_path), 0);
        assert_eq!(cache.lock_inner().consecutive_failures, 0);
        assert!(!cache.lock_inner().closed);
    }

    #[tokio::test]
    async fn a_value_of_another_type_resets_the_cache() {
        let dir = tempfile::tempdir().unwrap();
        let (cache, db_path) = fresh_cache(&dir);
        cache
            .put_analysis(hex_key('a'), 1, "{}".into(), None)
            .await
            .unwrap();
        cache.shutdown().await;
        Connection::open(&db_path)
            .unwrap()
            .execute("UPDATE Analyses SET UpdatedAt = 'no number'", [])
            .unwrap();
        let (cache, _) = fresh_cache(&dir);
        assert_eq!(cache.get_analysis(hex_key('a'), 1).await.unwrap(), None);
    }

    #[test]
    fn a_step_that_another_program_blocks_keeps_the_version_1_file() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = write_v1_cache(dir.path());
        // An open read of another program: the checks pass, the step's commit gets no lock.
        let other = Connection::open(&db_path).unwrap();
        other.execute_batch("BEGIN").unwrap();
        let _: i64 = other
            .query_row("SELECT COUNT(*) FROM Analyses", [], |r| r.get(0))
            .unwrap();

        assert!(matches!(
            open_or_recreate_cache(&AppDataDir::for_test(dir.path()), &CancellationToken::new()),
            OpenOutcome::Unavailable(_)
        ));

        drop(other);
        assert_eq!(user_version(&db_path), 1);
        assert_eq!(summary_count(&db_path), 3);
    }

    #[tokio::test]
    async fn a_cancellation_before_or_during_a_step_keeps_the_version_1_file() {
        // Before the step: the token is already set.
        let dir = tempfile::tempdir().unwrap();
        let db_path = write_v1_cache(dir.path());
        let cancel = CancellationToken::new();
        cancel.cancel();
        assert!(matches!(
            migrate_cache_from(
                &test_dir(dir.path()),
                1,
                CACHE_MIGRATION_STEPS,
                &cancel,
                None
            ),
            ExistingCacheOpen::Cancelled
        ));
        assert_eq!(user_version(&db_path), 1);
        assert_eq!(summary_count(&db_path), 3);

        // During the step's transaction: SQLite's progress callback cancels mid-statement.
        let cancel = CancellationToken::new();
        let checkpoints = sqlite_cancellation::cancel_on_scoped_callback(cancel.clone(), 1);
        let outcome = migrate_cache_from(
            &test_dir(dir.path()),
            1,
            CACHE_MIGRATION_STEPS,
            &cancel,
            None,
        );
        assert!(checkpoints.load(std::sync::atomic::Ordering::SeqCst) >= 1);
        assert!(matches!(outcome, ExistingCacheOpen::Cancelled));
        sqlite_cancellation::set_callback_hook(|| {});
        assert_eq!(user_version(&db_path), 1);
        assert_eq!(summary_count(&db_path), 3);
        assert_eq!(
            stored_columns(&db_path),
            13,
            "the rolled-back step added no column"
        );

        // The next operation migrates it.
        let cache = ReviewCache::for_test(
            AppDataDir::for_test(dir.path()),
            true,
            CacheBounds::default(),
        );
        assert_eq!(
            cache.get_analysis(hex_key('a'), 1).await.unwrap(),
            Some("{\"accuracy\":12.3}".into())
        );
        assert_eq!(user_version(&db_path), SCHEMA_VERSION);
        assert_eq!(summary_count(&db_path), 3);
    }

    fn stored_columns(db_path: &std::path::Path) -> i64 {
        Connection::open(db_path)
            .unwrap()
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('GameSummaries')",
                [],
                |r| r.get(0),
            )
            .unwrap()
    }

    #[tokio::test]
    async fn a_cancelled_open_through_the_store_answers_cancelled_and_keeps_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = write_v1_cache(dir.path());
        let cache = ReviewCache::for_test(
            AppDataDir::for_test(dir.path()),
            true,
            CacheBounds::default(),
        );
        let outcome = cache
            .store
            .run::<(), std::convert::Infallible, _, _>(
                "cancelled_open",
                |app_data, _cancel| {
                    let cancel = CancellationToken::new();
                    cancel.cancel();
                    open_or_recreate_cache(app_data, &cancel)
                },
                |_, _| Ok(()),
            )
            .await;
        assert!(matches!(outcome, Err(StoreRunError::Cancelled)));
        assert_eq!(user_version(&db_path), 1);
        assert_eq!(summary_count(&db_path), 3);
        assert!(!cache.lock_inner().closed);
        // The store opens (and migrates) on the next operation.
        assert_eq!(
            cache.get_analysis(hex_key('a'), 1).await.unwrap(),
            Some("{\"accuracy\":12.3}".into())
        );
        assert_eq!(user_version(&db_path), SCHEMA_VERSION);
    }

    #[tokio::test]
    async fn a_version_0_cache_still_resets() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = write_v1_cache(dir.path());
        Connection::open(&db_path)
            .unwrap()
            .execute_batch("PRAGMA user_version = 0;")
            .unwrap();
        let cache = ReviewCache::for_test(
            AppDataDir::for_test(dir.path()),
            true,
            CacheBounds::default(),
        );
        assert_eq!(cache.get_analysis(hex_key('a'), 1).await.unwrap(), None);
        assert_eq!(user_version(&db_path), SCHEMA_VERSION);
        assert_eq!(summary_count(&db_path), 0);
    }

    #[tokio::test]
    async fn reconcile_writes_game_facts_for_seen_rows_only_when_needed() {
        let dir = tempfile::tempdir().unwrap();
        let cache = ReviewCache::for_test(
            AppDataDir::for_test(dir.path()),
            true,
            CacheBounds::default(),
        );
        let db_path = dir.path().join("coach").join("reviews.db3");
        for (n, ch) in ['1', '2', '3'].into_iter().enumerate() {
            cache
                .put_game_summary(sample_summary(
                    "src",
                    hex_key(ch),
                    GameSummaryState::Reviewed,
                    1,
                    Some("20261120"),
                    None,
                    None,
                    None,
                    n as u32 + 1,
                    0,
                ))
                .await
                .unwrap();
        }
        // Count every update of a summary row.
        Connection::open(&db_path)
            .unwrap()
            .execute_batch(
                "CREATE TABLE UpdateLog (ContentId TEXT); \
                 CREATE TRIGGER LogUpdates AFTER UPDATE ON GameSummaries \
                 BEGIN INSERT INTO UpdateLog VALUES (new.ContentId); END;",
            )
            .unwrap();
        let updates = |cid: &str| -> i64 {
            Connection::open(&db_path)
                .unwrap()
                .query_row(
                    "SELECT COUNT(*) FROM UpdateLog WHERE ContentId = ?1",
                    params![cid],
                    |r| r.get(0),
                )
                .unwrap()
        };

        // Incomplete listing, same hints: rows 1 and 2 get their facts; row 3 is not listed.
        cache
            .reconcile_source(
                "src".into(),
                1,
                TEST_SHEET_VERSION,
                None,
                vec![
                    seen_with(
                        hex_key('1'),
                        1,
                        Some(1850),
                        Some(2010),
                        ReviewPlatform::Lichess,
                    ),
                    seen_with(hex_key('2'), 2, None, Some(1500), ReviewPlatform::Chesscom),
                ],
                ListingCoverage::Unknown,
            )
            .await
            .unwrap();
        assert_eq!(
            stored_facts(&db_path, &hex_key('1')),
            (Some(1850), Some(2010), Some("lichess".into()))
        );
        assert_eq!(
            stored_facts(&db_path, &hex_key('2')),
            (None, Some(1500), Some("chesscom".into()))
        );
        // The unseen row keeps what put stored (no listing reached it).
        assert_eq!(
            stored_facts(&db_path, &hex_key('3')),
            (None, None, Some("other".into()))
        );
        assert_eq!(updates(&hex_key('1')), 1);

        // The same incomplete listing again: nothing is written for the unchanged rows.
        cache
            .reconcile_source(
                "src".into(),
                1,
                TEST_SHEET_VERSION,
                None,
                vec![
                    seen_with(
                        hex_key('1'),
                        1,
                        Some(1850),
                        Some(2010),
                        ReviewPlatform::Lichess,
                    ),
                    seen_with(hex_key('2'), 2, None, Some(1500), ReviewPlatform::Chesscom),
                ],
                ListingCoverage::Unknown,
            )
            .await
            .unwrap();
        assert_eq!(updates(&hex_key('1')), 1);
        assert_eq!(updates(&hex_key('2')), 1);

        // A corrected rating header is written, also on an incomplete listing.
        cache
            .reconcile_source(
                "src".into(),
                1,
                TEST_SHEET_VERSION,
                None,
                vec![seen_with(
                    hex_key('1'),
                    1,
                    Some(1870),
                    Some(2010),
                    ReviewPlatform::Lichess,
                )],
                ListingCoverage::Unknown,
            )
            .await
            .unwrap();
        assert_eq!(
            stored_facts(&db_path, &hex_key('1')),
            (Some(1870), Some(2010), Some("lichess".into()))
        );
        assert_eq!(updates(&hex_key('1')), 2);

        // Ratings outside 1..=MAX_GAME_RATING are refused at the boundary.
        for bad in [0, MAX_GAME_RATING + 1] {
            for (user, opponent) in [(Some(bad), None), (None, Some(bad))] {
                assert_eq!(
                    cache
                        .reconcile_source(
                            "src".into(),
                            1,
                            TEST_SHEET_VERSION,
                            None,
                            vec![seen_with(
                                hex_key('1'),
                                1,
                                user,
                                opponent,
                                ReviewPlatform::Other
                            )],
                            ListingCoverage::Unknown,
                        )
                        .await,
                    Err(ReviewCacheError::InvalidInput)
                );
            }
        }
        // The bounds themselves are accepted.
        cache
            .reconcile_source(
                "src".into(),
                1,
                TEST_SHEET_VERSION,
                None,
                vec![seen_with(
                    hex_key('1'),
                    1,
                    Some(1),
                    Some(MAX_GAME_RATING),
                    ReviewPlatform::Other,
                )],
                ListingCoverage::Unknown,
            )
            .await
            .unwrap();
        assert_eq!(
            stored_facts(&db_path, &hex_key('1')),
            (Some(1), Some(4000), Some("other".into()))
        );
    }

    #[tokio::test]
    async fn put_stores_game_facts_at_every_state_and_window_rows_return_them() {
        let dir = tempfile::tempdir().unwrap();
        let cache = ReviewCache::for_test(
            AppDataDir::for_test(dir.path()),
            true,
            CacheBounds::default(),
        );
        let db_path = dir.path().join("coach").join("reviews.db3");
        let with_facts = |mut input: PutGameSummaryInput,
                          user: Option<u32>,
                          opponent: Option<u32>,
                          platform: ReviewPlatform| {
            input.user_rating = user;
            input.opponent_rating = opponent;
            input.platform = platform;
            input
        };
        for (ch, state, attempts) in [
            ('1', GameSummaryState::Reviewed, 0),
            ('2', GameSummaryState::Skipped, 0),
            ('3', GameSummaryState::Failed, 1),
        ] {
            cache
                .put_game_summary(with_facts(
                    sample_summary(
                        "src",
                        hex_key(ch),
                        state,
                        1,
                        Some("20261120"),
                        None,
                        None,
                        None,
                        1,
                        attempts,
                    ),
                    Some(1700),
                    Some(1650),
                    ReviewPlatform::Chesscom,
                ))
                .await
                .unwrap();
            assert_eq!(
                stored_facts(&db_path, &hex_key(ch)),
                (Some(1700), Some(1650), Some("chesscom".into()))
            );
        }
        // A rewrite of the same row stores the current values.
        cache
            .put_game_summary(with_facts(
                sample_summary(
                    "src",
                    hex_key('1'),
                    GameSummaryState::Reviewed,
                    1,
                    Some("20261120"),
                    None,
                    None,
                    None,
                    1,
                    0,
                ),
                None,
                Some(1999),
                ReviewPlatform::Lichess,
            ))
            .await
            .unwrap();
        assert_eq!(
            stored_facts(&db_path, &hex_key('1')),
            (None, Some(1999), Some("lichess".into()))
        );
        // Put refuses out-of-range ratings.
        for bad in [0, MAX_GAME_RATING + 1] {
            assert_eq!(
                cache
                    .put_game_summary(with_facts(
                        sample_summary(
                            "src",
                            hex_key('1'),
                            GameSummaryState::Reviewed,
                            1,
                            None,
                            None,
                            None,
                            None,
                            1,
                            0,
                        ),
                        Some(bad),
                        None,
                        ReviewPlatform::Other,
                    ))
                    .await,
                Err(ReviewCacheError::InvalidInput)
            );
        }

        let query = ReviewedWindowQuery {
            rules_version: 1,
            mode: ReviewedWindowMode::Count { count: 10 },
            time_classes: vec![],
            user_side: None,
        };
        let window = cache.query_reviewed_window(query.clone()).await.unwrap();
        assert_eq!(window.rows.len(), 1);
        assert_eq!(window.rows[0].user_rating, None);
        assert_eq!(window.rows[0].opponent_rating, Some(1999));
        assert_eq!(window.rows[0].platform, Some(ReviewPlatform::Lichess));
        let wire = serde_json::to_value(&window.rows[0]).unwrap();
        assert_eq!(wire["opponentRating"], 1999);
        assert_eq!(wire["platform"], "lichess");
        assert!(
            wire.get("userRating").is_none(),
            "absent facts are absent keys"
        );

        // A hand-edited cache: out-of-range ratings, a text rating and an unknown platform read
        // as none, and the window read still succeeds.
        for (user, opponent, platform) in [
            ("-1", "0", "'Lichess'"),
            ("5000", "'abc'", "'chess.com'"),
            ("1850.5", "NULL", "42"),
        ] {
            Connection::open(&db_path)
                .unwrap()
                .execute_batch(&format!(
                    "UPDATE GameSummaries SET UserRating = {user}, OpponentRating = {opponent}, \
                     Platform = {platform} WHERE ContentId = '{}';",
                    hex_key('1')
                ))
                .unwrap();
            let window = cache.query_reviewed_window(query.clone()).await.unwrap();
            assert_eq!(window.rows.len(), 1);
            assert_eq!(window.rows[0].user_rating, None);
            assert_eq!(window.rows[0].opponent_rating, None);
            assert_eq!(window.rows[0].platform, None);
        }
        // Reconcile reads the same tolerant values and repairs the row.
        cache
            .reconcile_source(
                "src".into(),
                1,
                TEST_SHEET_VERSION,
                None,
                vec![seen_with(
                    hex_key('1'),
                    1,
                    Some(1850),
                    None,
                    ReviewPlatform::Lichess,
                )],
                ListingCoverage::Unknown,
            )
            .await
            .unwrap();
        let window = cache.query_reviewed_window(query).await.unwrap();
        assert_eq!(window.rows[0].user_rating, Some(1850));
        assert_eq!(window.rows[0].platform, Some(ReviewPlatform::Lichess));
    }

    #[test]
    fn platform_wire_spelling_is_lowercase() {
        assert_eq!(
            serde_json::to_value(ReviewPlatform::Chesscom).unwrap(),
            "chesscom"
        );
        assert_eq!(
            serde_json::to_value(ReviewPlatform::Lichess).unwrap(),
            "lichess"
        );
        assert_eq!(
            serde_json::to_value(ReviewPlatform::Other).unwrap(),
            "other"
        );
        for platform in [
            ReviewPlatform::Lichess,
            ReviewPlatform::Chesscom,
            ReviewPlatform::Other,
        ] {
            assert_eq!(
                ReviewPlatform::from_stored(platform.as_str()),
                Some(platform)
            );
        }
    }

    // ---------------------------------------------------------------------------------------
    // Step 4b: the game sheets (schema version 3).
    // ---------------------------------------------------------------------------------------

    /// The sheet row of `(src, content_id)`: version, attempts, whether a sheet is held, and the
    /// folded search fields.
    type SheetRow = (u32, u32, bool, Option<String>, Option<String>);

    fn sheet_row(db_path: &std::path::Path, content_id: &str) -> Option<SheetRow> {
        let conn = Connection::open(db_path).unwrap();
        let mut stmt = conn
            .prepare(
                "SELECT SheetVersion, SheetAttempts, Sheet IS NOT NULL, OpponentLower, OpeningLower \
                 FROM GameSheets WHERE ContentId = ?1",
            )
            .unwrap();
        let mut rows = stmt.query(params![content_id]).unwrap();
        rows.next().unwrap().map(|r| {
            (
                r.get(0).unwrap(),
                r.get(1).unwrap(),
                r.get(2).unwrap(),
                r.get(3).unwrap(),
                r.get(4).unwrap(),
            )
        })
    }

    fn fresh_cache(dir: &tempfile::TempDir) -> (Arc<ReviewCache>, std::path::PathBuf) {
        let cache = ReviewCache::for_test(
            AppDataDir::for_test(dir.path()),
            true,
            CacheBounds::default(),
        );
        (cache, dir.path().join("coach").join("reviews.db3"))
    }

    fn reviewed(content_id: String) -> PutGameSummaryInput {
        sample_summary(
            "src",
            content_id,
            GameSummaryState::Reviewed,
            1,
            Some("20261120"),
            None,
            Some(ReviewTimeClass::Blitz),
            Some(ReviewUserSide::White),
            1,
            0,
        )
    }

    fn with_mark(mut input: PutGameSummaryInput, sheet_version: u32) -> PutGameSummaryInput {
        input.sheet = Some(GameSheetWrite::Failed { sheet_version });
        input
    }

    /// Writes a version-2 cache (step 3c's schema): the version-1 fixture plus the three rating
    /// columns, with ratings and a platform on the reviewed row.
    fn write_v2_cache(app_data_root: &std::path::Path) -> std::path::PathBuf {
        let db_path = write_v1_cache(app_data_root);
        Connection::open(&db_path)
            .unwrap()
            .execute_batch(&format!(
                "{V2_ADDITIONS_SQL} \
                 UPDATE GameSummaries SET UserRating = 1850, OpponentRating = 1900, Platform = 'lichess' \
                 WHERE ContentId = '{}'; \
                 PRAGMA user_version = 2;",
                hex_key('1')
            ))
            .unwrap();
        db_path
    }

    #[test]
    fn the_first_step_ends_at_version_2_and_the_last_at_the_schema_version() {
        assert_eq!(CACHE_MIGRATION_STEPS[0].to_version, SCHEMA_VERSION_V2);
        assert_eq!(CACHE_MIGRATION_STEPS[1].from_version, SCHEMA_VERSION_V2);
        assert_eq!(
            CACHE_MIGRATION_STEPS[1].from_required_tables,
            CACHE_V2_REQUIRED_TABLES
        );
        assert_eq!(CACHE_MIGRATION_STEPS[2].from_version, SCHEMA_VERSION_V3);
        assert_eq!(CACHE_MIGRATION_STEPS[2].to_version, SCHEMA_VERSION_V4);
        assert_eq!(CACHE_MIGRATION_STEPS[3].from_version, SCHEMA_VERSION_V4);
        assert_eq!(CACHE_MIGRATION_STEPS[3].to_version, SCHEMA_VERSION_V5);
        assert_eq!(
            CACHE_MIGRATION_STEPS[3].from_required_tables,
            CACHE_V4_REQUIRED_TABLES
        );
        assert!(!CACHE_V4_REQUIRED_TABLES.contains(&"FormerGameIds"));
        assert_eq!(CACHE_MIGRATION_STEPS[4].from_version, SCHEMA_VERSION_V5);
        assert_eq!(CACHE_MIGRATION_STEPS[4].to_version, SCHEMA_VERSION_V6);
        assert_eq!(
            CACHE_MIGRATION_STEPS[4].from_required_tables,
            CACHE_V5_REQUIRED_TABLES
        );
        assert_eq!(CACHE_MIGRATION_STEPS[5].from_version, SCHEMA_VERSION_V6);
        assert_eq!(CACHE_MIGRATION_STEPS[5].to_version, SCHEMA_VERSION_V7);
        assert_eq!(
            CACHE_MIGRATION_STEPS[5].from_required_tables,
            CACHE_V6_REQUIRED_TABLES
        );
        assert!(!CACHE_V6_REQUIRED_TABLES.contains(&"SwitchedOffSources"));
        assert!(CACHE_REQUIRED_TABLES.contains(&"SwitchedOffSources"));
        assert_eq!(CACHE_MIGRATION_STEPS[6].from_version, SCHEMA_VERSION_V7);
        assert_eq!(CACHE_MIGRATION_STEPS[6].to_version, SCHEMA_VERSION_V8);
        assert_eq!(
            CACHE_MIGRATION_STEPS[6].from_required_tables,
            CACHE_V7_REQUIRED_TABLES
        );
        assert_eq!(CACHE_MIGRATION_STEPS[7].from_version, SCHEMA_VERSION_V8);
        assert_eq!(CACHE_MIGRATION_STEPS[7].to_version, SCHEMA_VERSION);
        assert_eq!(
            CACHE_MIGRATION_STEPS[7].from_required_tables,
            CACHE_V8_REQUIRED_TABLES
        );
        assert_eq!(CACHE_MIGRATION_STEPS.len(), 8);
        assert_eq!(
            CACHE_MIGRATION_STEPS[2].from_required_tables,
            CACHE_V3_REQUIRED_TABLES
        );
        assert!(!CACHE_V2_REQUIRED_TABLES.contains(&"GameSheets"));
        assert!(CACHE_REQUIRED_TABLES.contains(&"GameSheets"));
        assert_eq!(SCHEMA_VERSION, 9);
    }

    /// A version-3 cache holding reviewed games stored before f-20261215-06: daily controls of
    /// two days and more without a class, plus rows the repair must leave alone.
    fn write_v3_cache_with_daily_games(app_data_root: &std::path::Path) -> std::path::PathBuf {
        let db_path = write_v2_cache(app_data_root);
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(&format!("{V3_ADDITIONS_SQL} PRAGMA user_version = 3;"))
            .unwrap();
        let long_tag = format!("1/259200{}", ":1".repeat(60));
        // Fits 4 KiB with `null`, not with `"classical"`.
        let full_head = r#"{"timeControl":"1/259200","timeClass":null,"pad":""#;
        let full = format!(
            "{full_head}{}\"}}",
            "x".repeat(MAX_GAME_SUMMARY_BYTES - full_head.len() - 2)
        );
        assert_eq!(full.len(), MAX_GAME_SUMMARY_BYTES);
        for (key, state, time_class, document) in [
            (
                '4',
                "reviewed",
                None,
                r#"{"timeControl":"1/259200","timeClass":null}"#.to_string(),
            ),
            (
                '5',
                "reviewed",
                None,
                r#"{"timeControl":"1/1209600","timeClass":null}"#.to_string(),
            ),
            (
                '6',
                "reviewed",
                None,
                r#"{"timeControl":"?","timeClass":null}"#.to_string(),
            ),
            (
                '7',
                "skipped",
                None,
                r#"{"timeControl":"1/259200","timeClass":null}"#.to_string(),
            ),
            (
                '8',
                "reviewed",
                None,
                format!(r#"{{"timeControl":"{long_tag}","timeClass":null}}"#),
            ),
            (
                '9',
                "reviewed",
                None,
                r#"{"timeControl":42,"timeClass":null}"#.to_string(),
            ),
            (
                'b',
                "reviewed",
                Some("blitz"),
                r#"{"timeControl":"1/259200","timeClass":"blitz"}"#.to_string(),
            ),
            ('c', "reviewed", None, full),
            (
                'd',
                "reviewed",
                None,
                r#"{"timeControl":"1/259200","#.to_string(),
            ),
        ] {
            conn.execute(
                "INSERT INTO GameSummaries (SourceId, ContentId, State, RulesVersion, DateKey, \
                 GameTime, TimeClass, UserSide, RowNumberHint, FailedAttempts, UnseenPasses, \
                 Document, UpdatedAt) \
                 VALUES ('src', ?1, ?2, 1, '20261120', NULL, ?3, 'white', 9, 0, 0, ?4, 9)",
                params![hex_key(key), state, time_class, document],
            )
            .unwrap();
        }
        for key in ['4', 'b', 'c'] {
            conn.execute(
                "INSERT INTO GameSheets (SourceId, ContentId, SheetVersion, SheetAttempts) \
                 VALUES ('src', ?1, 1, 0)",
                params![hex_key(key)],
            )
            .unwrap();
        }
        db_path
    }

    fn stored_time_class(db_path: &std::path::Path, key: char) -> (Option<String>, Option<String>) {
        Connection::open(db_path)
            .unwrap()
            .query_row(
                "SELECT TimeClass, json_extract(Document, '$.timeClass') FROM GameSummaries \
                 WHERE ContentId = ?1",
                params![hex_key(key)],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap()
    }

    #[tokio::test]
    async fn version_3_cache_migrates_classifying_stored_daily_games() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = write_v3_cache_with_daily_games(dir.path());
        let (cache, _) = fresh_cache(&dir);
        assert_eq!(
            cache.get_analysis(hex_key('a'), 1).await.unwrap(),
            Some("{\"accuracy\":12.3}".into())
        );
        assert_eq!(user_version(&db_path), SCHEMA_VERSION);
        assert_eq!(summary_count(&db_path), 12);
        let classical = (Some("classical".to_string()), Some("classical".to_string()));
        assert_eq!(stored_time_class(&db_path, '4'), classical);
        assert_eq!(stored_time_class(&db_path, '5'), classical);
        // An unreadable tag, a game that was not reviewed, a possibly cut tag, a non-text tag
        // and a document that would outgrow 4 KiB stay without a class. Version 4 leaves a
        // classified game alone; version 6 then gives it the class its tag has.
        for key in ['6', '7', '8', '9', 'c'] {
            assert_eq!(stored_time_class(&db_path, key), (None, None), "{key}");
        }
        assert_eq!(stored_time_class(&db_path, 'b'), classical);
        let malformed: (Option<String>, String) = Connection::open(&db_path)
            .unwrap()
            .query_row(
                "SELECT TimeClass, Document FROM GameSummaries WHERE ContentId = ?1",
                params![hex_key('d')],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(
            malformed,
            (None, r#"{"timeControl":"1/259200","#.to_string())
        );
        // The reclassified games' sheets (their lines named the old class) are built again; the
        // other stays.
        let sheets: Vec<String> = Connection::open(&db_path)
            .unwrap()
            .prepare("SELECT ContentId FROM GameSheets ORDER BY ContentId")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(sheets, vec![hex_key('c')]);
        let window = cache
            .query_reviewed_window(ReviewedWindowQuery {
                rules_version: 1,
                mode: ReviewedWindowMode::Count { count: 10 },
                time_classes: vec![ReviewTimeClass::Classical],
                user_side: None,
            })
            .await
            .unwrap();
        let mut keys: Vec<_> = window
            .rows
            .iter()
            .map(|row| row.content_id.clone())
            .collect();
        keys.sort();
        assert_eq!(keys, vec![hex_key('4'), hex_key('5'), hex_key('b')]);
    }

    #[tokio::test]
    async fn version_2_cache_migrates_keeping_rows_ratings_and_platform() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = write_v2_cache(dir.path());
        let (cache, _) = fresh_cache(&dir);
        assert_eq!(
            cache.get_analysis(hex_key('a'), 1).await.unwrap(),
            Some("{\"accuracy\":12.3}".into())
        );
        assert_eq!(user_version(&db_path), SCHEMA_VERSION);
        assert_eq!(summary_count(&db_path), 3);
        assert_eq!(sheet_count(&db_path), 0);
        assert_eq!(
            stored_facts(&db_path, &hex_key('1')),
            (Some(1850), Some(1900), Some("lichess".into()))
        );
        let window = cache
            .query_reviewed_window(ReviewedWindowQuery {
                rules_version: 1,
                mode: ReviewedWindowMode::Count { count: 10 },
                time_classes: vec![],
                user_side: None,
            })
            .await
            .unwrap();
        assert_eq!(window.rows.len(), 1);
        assert_eq!(window.rows[0].document, "{\"doc\":0}");
        // The reviewed game is pending once for its sheet; its analysis is kept, so the pass
        // builds the sheet without the engine.
        let rec = cache
            .reconcile_source(
                "src".into(),
                1,
                TEST_SHEET_VERSION,
                None,
                vec![seen_with(
                    hex_key('1'),
                    1,
                    Some(1850),
                    Some(1900),
                    ReviewPlatform::Lichess,
                )],
                ListingCoverage::Unknown,
            )
            .await
            .unwrap();
        assert_eq!(rec.pending.len(), 1);
        assert_eq!(rec.pending[0].prior_failed_attempts, 0);
    }

    #[tokio::test]
    async fn a_failing_step_2_to_3_rolls_back_and_resets_with_side_files_gone() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = write_v2_cache(dir.path());
        // A version-2 file that already holds a GameSheets table: the step's CREATE fails.
        Connection::open(&db_path)
            .unwrap()
            .execute_batch("CREATE TABLE GameSheets (Id INTEGER PRIMARY KEY);")
            .unwrap();
        let coach_dir = dir.path().join("coach");
        fs::write(coach_dir.join("reviews.db3-journal"), b"stale-journal").unwrap();
        // The step alone rolls back: the file stays at version 2 with its rows.
        assert!(matches!(
            migrate_cache_from(
                &test_dir(dir.path()),
                2,
                CACHE_MIGRATION_STEPS,
                &CancellationToken::new(),
                None
            ),
            ExistingCacheOpen::Reset(_)
        ));
        assert_eq!(user_version(&db_path), 2);
        assert_eq!(summary_count(&db_path), 3);
        // Through the cache's open the failed migration is reset like any damaged cache.
        let (cache, _) = fresh_cache(&dir);
        assert_eq!(cache.get_analysis(hex_key('a'), 1).await.unwrap(), None);
        assert_eq!(user_version(&db_path), SCHEMA_VERSION);
        assert_eq!(summary_count(&db_path), 0);
        assert_eq!(sheet_count(&db_path), 0);
        assert!(!coach_dir.join("reviews.db3-journal").exists());
    }

    #[tokio::test]
    async fn a_sheet_is_written_with_its_summary_and_rolled_back_with_it() {
        let dir = tempfile::tempdir().unwrap();
        let (cache, db_path) = fresh_cache(&dir);
        cache
            .put_game_summary(reviewed(hex_key('1')))
            .await
            .unwrap();
        assert_eq!(
            sheet_row(&db_path, &hex_key('1')),
            Some((
                TEST_SHEET_VERSION,
                0,
                true,
                Some("müller".into()),
                Some("sicilian defense: najdorf variation".into())
            ))
        );
        // A failing sheet write rolls the summary back with it.
        Connection::open(&db_path)
            .unwrap()
            .execute_batch(
                "CREATE TRIGGER FailSheet BEFORE INSERT ON GameSheets BEGIN SELECT RAISE(ABORT, 'no'); END;",
            )
            .unwrap();
        let err = cache
            .put_game_summary(reviewed(hex_key('2')))
            .await
            .unwrap_err();
        assert_eq!(err, ReviewCacheError::Storage);
        assert_eq!(summary_count(&db_path), 1);
        assert_eq!(sheet_row(&db_path, &hex_key('2')), None);
    }

    #[tokio::test]
    async fn every_summary_delete_path_deletes_its_sheet_row() {
        // A pruned source.
        let dir = tempfile::tempdir().unwrap();
        let (cache, db_path) = fresh_cache(&dir);
        cache
            .put_game_summary(reviewed(hex_key('1')))
            .await
            .unwrap();
        cache
            .prune_sources(vec!["other".into()], vec![], 1)
            .await
            .unwrap();
        assert_eq!((summary_count(&db_path), sheet_count(&db_path)), (0, 0));

        // A review of older rules, gone for two complete listings.
        cache
            .put_game_summary(reviewed(hex_key('1')))
            .await
            .unwrap();
        for _ in 0..UNSEEN_PASSES_FOR_DELETION {
            cache
                .reconcile_source(
                    "src".into(),
                    2,
                    TEST_SHEET_VERSION,
                    None,
                    vec![],
                    ListingCoverage::Full,
                )
                .await
                .unwrap();
        }
        assert_eq!((summary_count(&db_path), sheet_count(&db_path)), (0, 0));

        // An invalid document reported by the renderer.
        cache
            .put_game_summary(reviewed(hex_key('1')))
            .await
            .unwrap();
        cache
            .report_invalid_document(
                InvalidDocumentKind::GameSummary,
                hex_key('1'),
                Some("src".into()),
            )
            .await
            .unwrap();
        assert_eq!((summary_count(&db_path), sheet_count(&db_path)), (0, 0));

        // Eviction at the bound.
        let dir = tempfile::tempdir().unwrap();
        let cache = ReviewCache::for_test(
            AppDataDir::for_test(dir.path()),
            true,
            CacheBounds {
                max_game_summaries: 2,
                ..CacheBounds::default()
            },
        );
        let db_path = dir.path().join("coach").join("reviews.db3");
        for ch in ['1', '2', '3'] {
            cache.put_game_summary(reviewed(hex_key(ch))).await.unwrap();
        }
        assert_eq!((summary_count(&db_path), sheet_count(&db_path)), (2, 2));
        assert_eq!(
            sheet_row(&db_path, &hex_key('1')),
            None,
            "the oldest went with its summary"
        );
    }

    #[tokio::test]
    async fn another_state_or_the_mark_leaves_no_sheet_behind() {
        let dir = tempfile::tempdir().unwrap();
        let (cache, db_path) = fresh_cache(&dir);
        let mut failed = reviewed(hex_key('1'));
        failed.state = GameSummaryState::Failed;
        failed.failed_attempts = 1;
        failed.sheet = None;
        failed.rules_version = 2;
        let mut skipped = reviewed(hex_key('1'));
        skipped.state = GameSummaryState::Skipped;
        skipped.sheet = None;
        for other in [failed, skipped] {
            cache
                .put_game_summary(reviewed(hex_key('1')))
                .await
                .unwrap();
            assert!(sheet_row(&db_path, &hex_key('1')).is_some_and(|row| row.2));
            cache.put_game_summary(other).await.unwrap();
            assert_eq!(sheet_row(&db_path, &hex_key('1')), None);
        }
        cache
            .put_game_summary(reviewed(hex_key('1')))
            .await
            .unwrap();
        cache
            .put_game_summary(with_mark(reviewed(hex_key('1')), TEST_SHEET_VERSION))
            .await
            .unwrap();
        assert_eq!(
            sheet_row(&db_path, &hex_key('1')),
            Some((TEST_SHEET_VERSION, 1, false, None, None))
        );
    }

    #[tokio::test]
    async fn a_failure_never_replaces_a_review_of_the_same_rules() {
        let dir = tempfile::tempdir().unwrap();
        let (cache, db_path) = fresh_cache(&dir);
        let game = hex_key('1');
        let mut failed = reviewed(game.clone());
        failed.state = GameSummaryState::Failed;
        failed.failed_attempts = 1;
        failed.sheet = None;
        // Shown, hidden, and with the mark instead of a sheet.
        for (review, hide) in [
            (reviewed(game.clone()), false),
            (reviewed(game.clone()), true),
            (with_mark(reviewed(game.clone()), TEST_SHEET_VERSION), false),
        ] {
            cache.put_game_summary(review).await.unwrap();
            if hide {
                reconcile(&cache, vec![], ListingCoverage::Full).await;
            }
            let stored = sheet_row(&db_path, &game);
            assert!(stored.is_some());
            let counts = cache.put_game_summary(failed.clone()).await.unwrap();
            assert_eq!((counts.reviewed, counts.failed), (u32::from(!hide), 0));
            assert_eq!(sheet_row(&db_path, &game), stored);
        }
    }

    #[tokio::test]
    async fn sheets_and_marks_out_of_bounds_or_out_of_place_are_refused_with_nothing_written() {
        let dir = tempfile::tempdir().unwrap();
        let (cache, db_path) = fresh_cache(&dir);
        let with_sheet = |edit: &dyn Fn(&mut GameSheetInput)| {
            let mut input = reviewed(hex_key('1'));
            let mut sheet = sample_sheet(hex_key('1'));
            edit(&mut sheet);
            input.sheet = Some(GameSheetWrite::Sheet {
                sheet_version: TEST_SHEET_VERSION,
                sheet,
            });
            input
        };
        let mut refused = vec![
            with_sheet(&|s| s.text = "x".repeat(MAX_GAME_SHEET_BYTES + 1)),
            with_sheet(&|s| s.text = String::new()),
            with_sheet(&|s| s.line = "x".repeat(MAX_SHEET_LINE_BYTES + 1)),
            with_sheet(&|s| s.line = " ".into()),
            with_sheet(&|s| s.players = "x".repeat(MAX_SHEET_PLAYERS_BYTES + 1)),
            with_sheet(&|s| s.opponent = "x".repeat(MAX_SHEET_OPPONENT_CHARS + 1)),
            with_sheet(&|s| s.opening = Some("x".repeat(MAX_SHEET_OPENING_CHARS + 1))),
            with_sheet(&|s| s.opening = Some(" ".into())),
            with_sheet(&|s| s.eco = Some("b90".into())),
            with_sheet(&|s| s.eco = Some("F00".into())),
            with_sheet(&|s| s.analysis_key = "abc".into()),
            with_sheet(&|s| s.text = "a\0b".into()),
            with_mark(reviewed(hex_key('1')), 0),
        ];
        // A reviewed summary with neither a sheet nor the mark.
        let mut neither = reviewed(hex_key('1'));
        neither.sheet = None;
        refused.push(neither);
        // A sheet or the mark with a summary that is not reviewed.
        let mut skipped_with_sheet = reviewed(hex_key('1'));
        skipped_with_sheet.state = GameSummaryState::Skipped;
        refused.push(skipped_with_sheet);
        let mut failed_with_mark = with_mark(reviewed(hex_key('1')), TEST_SHEET_VERSION);
        failed_with_mark.state = GameSummaryState::Failed;
        failed_with_mark.failed_attempts = 1;
        refused.push(failed_with_mark);
        for input in refused {
            assert_eq!(
                cache.put_game_summary(input).await.unwrap_err(),
                ReviewCacheError::InvalidInput
            );
        }
        // Every bound itself is accepted.
        cache
            .put_game_summary(with_sheet(&|s| {
                s.text = "x".repeat(MAX_GAME_SHEET_BYTES);
                s.line = "x".repeat(MAX_SHEET_LINE_BYTES);
                s.players = "x".repeat(MAX_SHEET_PLAYERS_BYTES);
                s.opponent = "ü".repeat(MAX_SHEET_OPPONENT_CHARS);
                s.opening = Some("ü".repeat(MAX_SHEET_OPENING_CHARS));
                s.eco = None;
            }))
            .await
            .unwrap();
        assert_eq!((summary_count(&db_path), sheet_count(&db_path)), (1, 1));
    }

    #[tokio::test]
    async fn the_mark_counts_attempts_per_sheet_version() {
        let dir = tempfile::tempdir().unwrap();
        let (cache, db_path) = fresh_cache(&dir);
        for expected in 1..=3 {
            cache
                .put_game_summary(with_mark(reviewed(hex_key('1')), 1))
                .await
                .unwrap();
            assert_eq!(
                sheet_row(&db_path, &hex_key('1')),
                Some((1, expected, false, None, None))
            );
        }
        cache
            .put_game_summary(with_mark(reviewed(hex_key('1')), 2))
            .await
            .unwrap();
        assert_eq!(
            sheet_row(&db_path, &hex_key('1')),
            Some((2, 1, false, None, None))
        );
        // A sheet in between starts the count again.
        cache
            .put_game_summary(reviewed(hex_key('1')))
            .await
            .unwrap();
        cache
            .put_game_summary(with_mark(reviewed(hex_key('1')), TEST_SHEET_VERSION))
            .await
            .unwrap();
        assert_eq!(sheet_row(&db_path, &hex_key('1')).map(|row| row.1), Some(1));
    }

    #[tokio::test]
    async fn reconcile_answers_reviewed_games_without_a_current_sheet_as_pending() {
        let dir = tempfile::tempdir().unwrap();
        let (cache, db_path) = fresh_cache(&dir);
        // '1' current sheet, '2' no sheet row, '3' a sheet of version 2, '4' a failed row below
        // the bound, '5' a failed row at the bound.
        for ch in ['1', '2', '3', '4', '5'] {
            cache.put_game_summary(reviewed(hex_key(ch))).await.unwrap();
        }
        let conn = Connection::open(&db_path).unwrap();
        conn.execute(
            "DELETE FROM GameSheets WHERE ContentId = ?1",
            params![hex_key('2')],
        )
        .unwrap();
        conn.execute(
            "UPDATE GameSheets SET SheetVersion = 2 WHERE ContentId = ?1",
            params![hex_key('3')],
        )
        .unwrap();
        drop(conn);
        cache
            .put_game_summary(with_mark(reviewed(hex_key('4')), TEST_SHEET_VERSION))
            .await
            .unwrap();
        for _ in 0..MAX_SHEET_ATTEMPTS {
            cache
                .put_game_summary(with_mark(reviewed(hex_key('5')), TEST_SHEET_VERSION))
                .await
                .unwrap();
        }
        let seen: Vec<SeenGameInput> = ['1', '2', '3', '4', '5']
            .into_iter()
            .map(|ch| seen_with(hex_key(ch), 1, None, None, ReviewPlatform::Other))
            .collect();
        let pending = |rec: ReconcileSourceResult| {
            let mut ids: Vec<String> = rec.pending.into_iter().map(|p| p.content_id).collect();
            ids.sort();
            ids
        };
        let rec = cache
            .reconcile_source(
                "src".into(),
                1,
                TEST_SHEET_VERSION,
                None,
                seen.clone(),
                ListingCoverage::Unknown,
            )
            .await
            .unwrap();
        assert!(rec.pending.iter().all(|p| p.prior_failed_attempts == 0));
        assert_eq!(pending(rec), vec![hex_key('2'), hex_key('3'), hex_key('4')]);
        // A new sheet version (2) makes every row of another version pending again, the one at
        // the bound included; '3' already holds a sheet of version 2.
        let rec = cache
            .reconcile_source(
                "src".into(),
                1,
                TEST_SHEET_VERSION + 1,
                None,
                seen,
                ListingCoverage::Unknown,
            )
            .await
            .unwrap();
        assert_eq!(
            pending(rec),
            ['1', '2', '4', '5']
                .into_iter()
                .map(hex_key)
                .collect::<Vec<_>>()
        );
        // A sheet version of 0 is refused.
        assert_eq!(
            cache
                .reconcile_source("src".into(), 1, 0, None, vec![], ListingCoverage::Unknown)
                .await
                .unwrap_err(),
            ReviewCacheError::InvalidInput
        );
    }

    #[allow(clippy::too_many_arguments)]
    fn summary_with_analysis_key(
        source_id: &str,
        content_id: String,
        analysis_key: String,
        players: &str,
        date_key: Option<&str>,
        row_number_hint: u32,
        rules_version: u32,
        state: GameSummaryState,
    ) -> PutGameSummaryInput {
        let mut input = sample_summary(
            source_id,
            content_id,
            state,
            rules_version,
            date_key,
            None,
            Some(ReviewTimeClass::Blitz),
            Some(ReviewUserSide::White),
            row_number_hint,
            u32::from(state == GameSummaryState::Failed),
        );
        if let Some(GameSheetWrite::Sheet { sheet, .. }) = &mut input.sheet {
            sheet.analysis_key = analysis_key;
            sheet.players = players.into();
        }
        input
    }

    #[tokio::test]
    async fn lookup_by_analysis_key_returns_visible_rows_and_cut() {
        let dir = tempfile::tempdir().unwrap();
        let cache = ReviewCache::for_test(
            AppDataDir::for_test(dir.path()),
            true,
            CacheBounds::default(),
        );
        let key = hex_key('a');
        let other = hex_key('b');
        cache
            .put_game_summary(summary_with_analysis_key(
                "database:mine.db3",
                hex_key_num(1),
                key.clone(),
                "Me – Opp",
                Some("20261201"),
                1,
                TEST_SHEET_VERSION,
                GameSummaryState::Reviewed,
            ))
            .await
            .unwrap();
        cache
            .put_game_summary(summary_with_analysis_key(
                "database:other.db3",
                hex_key_num(2),
                key.clone(),
                "Me – Twin",
                Some("20261202"),
                2,
                TEST_SHEET_VERSION,
                GameSummaryState::Reviewed,
            ))
            .await
            .unwrap();
        cache
            .put_game_summary(summary_with_analysis_key(
                "database:mine.db3",
                hex_key_num(3),
                other,
                "Other – Game",
                Some("20261203"),
                3,
                TEST_SHEET_VERSION,
                GameSummaryState::Reviewed,
            ))
            .await
            .unwrap();
        // Invisible: a failed summary has no sheet, and a reviewed sheet of another rules version.
        cache
            .put_game_summary(summary_with_analysis_key(
                "database:mine.db3",
                hex_key_num(4),
                key.clone(),
                "Hidden – Fail",
                Some("20261204"),
                4,
                TEST_SHEET_VERSION,
                GameSummaryState::Failed,
            ))
            .await
            .unwrap();
        cache
            .put_game_summary(summary_with_analysis_key(
                "database:mine.db3",
                hex_key_num(5),
                key.clone(),
                "Hidden – OldRules",
                Some("20261205"),
                5,
                TEST_SHEET_VERSION + 1,
                GameSummaryState::Reviewed,
            ))
            .await
            .unwrap();

        let none = cache
            .lookup_by_analysis_key(hex_key('c'), TEST_SHEET_VERSION)
            .await
            .unwrap();
        assert_eq!(none.rows, Vec::<PersonalGameLink>::new());
        assert!(!none.cut);

        let two = cache
            .lookup_by_analysis_key(key.clone(), TEST_SHEET_VERSION)
            .await
            .unwrap();
        assert!(!two.cut);
        assert_eq!(two.rows.len(), 2);
        assert!(two.rows.iter().all(|row| row.content_id != hex_key_num(3)));
        assert!(two.rows.iter().all(|row| row.content_id != hex_key_num(4)));
        assert!(two.rows.iter().all(|row| row.content_id != hex_key_num(5)));

        for i in 3..=9 {
            cache
                .put_game_summary(summary_with_analysis_key(
                    &format!("database:extra{i}.db3"),
                    hex_key_num(10 + i),
                    key.clone(),
                    "Me – Extra",
                    Some("20261210"),
                    i as u32,
                    TEST_SHEET_VERSION,
                    GameSummaryState::Reviewed,
                ))
                .await
                .unwrap();
        }
        let cut = cache
            .lookup_by_analysis_key(key, TEST_SHEET_VERSION)
            .await
            .unwrap();
        assert!(cut.cut);
        assert_eq!(cut.rows.len(), 8);

        assert_eq!(
            cache
                .lookup_by_analysis_key("not-hex".into(), TEST_SHEET_VERSION)
                .await
                .unwrap_err(),
            ReviewCacheError::InvalidInput
        );
        assert_eq!(
            cache
                .lookup_by_analysis_key(hex_key('a'), 0)
                .await
                .unwrap_err(),
            ReviewCacheError::InvalidInput
        );
    }

    #[tokio::test]
    async fn note_target_returns_content_id() {
        let dir = tempfile::tempdir().unwrap();
        let cache = ReviewCache::for_test(
            AppDataDir::for_test(dir.path()),
            true,
            CacheBounds::default(),
        );
        let content = hex_key('d');
        cache
            .put_game_summary(summary_with_analysis_key(
                "database:mine.db3",
                content.clone(),
                hex_key('a'),
                "Me – Opp",
                Some("20261201"),
                7,
                TEST_SHEET_VERSION,
                GameSummaryState::Reviewed,
            ))
            .await
            .unwrap();
        let target = cache
            .note_target(content[..12].to_string(), TEST_SHEET_VERSION)
            .await
            .unwrap()
            .found()
            .unwrap();
        assert_eq!(target.source_id, "database:mine.db3");
        assert_eq!(target.content_id, content);
        assert_eq!(target.row_number_hint, 7);
        assert_eq!(target.analysis_key, hex_key('a'));
        let link = PersonalGameLink {
            source_id: "database:mine.db3".into(),
            content_id: content,
            row_number_hint: 7,
            players: "Me – Opp".into(),
            date_key: Some("20261201".into()),
            analysis_key: Some(hex_key('a')),
        };
        assert_eq!(target.clone().into_link(), link);
        // Without a stored main line the game is named without one, and a hint that is no row by 0.
        let bare = GameNoteTarget {
            analysis_key: String::new(),
            row_number_hint: -1,
            ..target
        };
        assert_eq!(
            bare.into_link(),
            PersonalGameLink {
                analysis_key: None,
                row_number_hint: 0,
                ..link
            }
        );
    }

    fn seen(content_id: String, row_number: u32) -> SeenGameInput {
        SeenGameInput {
            content_id,
            row_number,
            user_side: ReviewUserSide::White,
            date_key: None,
            user_rating: None,
            opponent_rating: None,
            platform: ReviewPlatform::Other,
        }
    }

    /// One reviewed game of `source` with the moves `key`, dated 2026-12-01.
    fn reviewed_game(source: &str, content: String, key: char, row: u32) -> PutGameSummaryInput {
        summary_with_analysis_key(
            source,
            content,
            hex_key(key),
            "Me – Opp",
            Some("20261201"),
            row,
            TEST_SHEET_VERSION,
            GameSummaryState::Reviewed,
        )
    }

    async fn content_named_by(cache: &Arc<ReviewCache>, content: &str) -> Option<String> {
        let id = content[..GAME_ID_LENGTH].to_owned();
        let target = cache
            .note_target(id.clone(), TEST_SHEET_VERSION)
            .await
            .unwrap()
            .found()
            .map(|target| target.content_id);
        // Every reader of an identifier names the same game.
        let link = cache
            .resolve_game_links(vec![id.clone()], TEST_SHEET_VERSION)
            .await
            .unwrap()
            .remove(0)
            .map(|link| link.content_id);
        assert_eq!(target, link);
        let read = cache.read_game_sheet(id, TEST_SHEET_VERSION).await.unwrap();
        assert_eq!(
            target.as_deref().map(short_game_id),
            read.found().as_ref().map(|sheet| sheet.id.as_str())
        );
        target
    }

    #[tokio::test]
    async fn an_identifier_from_before_an_annotation_edit_names_the_game_as_it_is_now() {
        let dir = tempfile::tempdir().unwrap();
        let (cache, db_path) = fresh_cache(&dir);
        let versions = [hex_key('1'), hex_key('2'), hex_key('3')];
        cache
            .put_game_summary(reviewed_game("src", versions[0].clone(), 'a', 7))
            .await
            .unwrap();
        // The same moves on the same day by other players, and other moves by the same players.
        let mut other_players = reviewed_game("src", hex_key('4'), 'a', 8);
        if let Some(GameSheetWrite::Sheet { sheet, .. }) = &mut other_players.sheet {
            sheet.players = "Me – Somebody".into();
        }
        cache.put_game_summary(other_players).await.unwrap();
        cache
            .put_game_summary(reviewed_game("src", hex_key('5'), 'b', 9))
            .await
            .unwrap();
        // The same players and moves on a later day, and in another source: both come before the
        // edited game in the newest-first order, so only the date and the source tell them apart.
        let mut other_day = reviewed_game("src", hex_key('7'), 'a', 10);
        other_day.date_key = Some("20261202".into());
        cache.put_game_summary(other_day).await.unwrap();
        cache
            .put_game_summary(reviewed_game("another", hex_key('8'), 'a', 7))
            .await
            .unwrap();

        // Two edits, each followed by complete listings; the review of the new text replaces the
        // old one.
        for (pass, edited) in versions.iter().enumerate().skip(1) {
            for listing in 0..UNSEEN_PASSES_FOR_DELETION {
                cache
                    .reconcile_source(
                        "src".into(),
                        TEST_SHEET_VERSION,
                        TEST_SHEET_VERSION,
                        None,
                        vec![
                            seen(edited.clone(), 7),
                            seen(hex_key('4'), 8),
                            seen(hex_key('5'), 9),
                            seen(hex_key('7'), 10),
                        ],
                        ListingCoverage::Full,
                    )
                    .await
                    .unwrap();
                if listing == 0 {
                    cache
                        .put_game_summary(reviewed_game("src", edited.clone(), 'a', 7))
                        .await
                        .unwrap();
                }
                // From the record of the replaced row.
                for old in &versions[..=pass] {
                    assert_eq!(
                        content_named_by(&cache, old).await.as_ref(),
                        Some(edited),
                        "pass {pass}, listing {listing}"
                    );
                }
            }
        }
        assert_eq!(summary_count(&db_path), 5);

        // Another main line is another game: the old identifier names nothing then.
        for _ in 0..UNSEEN_PASSES_FOR_DELETION {
            cache
                .reconcile_source(
                    "src".into(),
                    TEST_SHEET_VERSION,
                    TEST_SHEET_VERSION,
                    None,
                    vec![
                        seen(hex_key('6'), 7),
                        seen(hex_key('5'), 9),
                        seen(hex_key('7'), 10),
                    ],
                    ListingCoverage::Full,
                )
                .await
                .unwrap();
        }
        cache
            .put_game_summary(reviewed_game("src", hex_key('6'), 'c', 7))
            .await
            .unwrap();
        for old in &versions {
            assert_eq!(content_named_by(&cache, old).await, None);
        }

        // A source that left takes its former identifiers with it.
        let former = |path: &std::path::Path| -> i64 {
            Connection::open(path)
                .unwrap()
                .query_row("SELECT COUNT(*) FROM FormerGameIds", [], |row| row.get(0))
                .unwrap()
        };
        // The reviews of the edited game's earlier texts; the last one waits hidden.
        assert_eq!(former(&db_path), 2);
        cache
            .prune_sources(vec!["other".into()], vec![], TEST_SHEET_VERSION)
            .await
            .unwrap();
        assert_eq!(former(&db_path), 0);

        // Also when it holds no game any more.
        cache
            .put_game_summary(reviewed_game("src", hex_key('1'), 'a', 7))
            .await
            .unwrap();
        cache
            .report_invalid_document(
                InvalidDocumentKind::GameSummary,
                hex_key('1'),
                Some("src".into()),
            )
            .await
            .unwrap();
        assert_eq!((summary_count(&db_path), former(&db_path)), (0, 1));
        cache
            .prune_sources(vec!["other".into()], vec![], TEST_SHEET_VERSION)
            .await
            .unwrap();
        assert_eq!(former(&db_path), 0);
    }

    #[tokio::test]
    async fn a_replaced_identifier_that_fits_two_games_names_neither() {
        let dir = tempfile::tempdir().unwrap();
        let (cache, _) = fresh_cache(&dir);
        cache
            .put_game_summary(reviewed_game("src", hex_key('1'), 'a', 7))
            .await
            .unwrap();
        for _ in 0..UNSEEN_PASSES_FOR_DELETION {
            cache
                .reconcile_source(
                    "src".into(),
                    TEST_SHEET_VERSION,
                    TEST_SHEET_VERSION,
                    None,
                    vec![],
                    ListingCoverage::Full,
                )
                .await
                .unwrap();
        }
        let id = short_game_id(&hex_key('1')).to_owned();
        let named = || async {
            cache
                .note_target(id.clone(), TEST_SHEET_VERSION)
                .await
                .unwrap()
        };
        assert_eq!(named().await, NamedGame::Missing);
        cache
            .put_game_summary(reviewed_game("src", hex_key('2'), 'a', 7))
            .await
            .unwrap();
        assert_eq!(
            named().await.found().map(|target| target.content_id),
            Some(hex_key('2'))
        );
        // A second game of the same players, day and moves, with other comments.
        cache
            .put_game_summary(reviewed_game("src", hex_key('3'), 'a', 8))
            .await
            .unwrap();
        assert_eq!(named().await, NamedGame::Ambiguous);
        // The same text in two sources is one game.
        let both = hex_key('4');
        for source in ["one", "two"] {
            cache
                .put_game_summary(reviewed_game(source, both.clone(), 'a', 7))
                .await
                .unwrap();
        }
        let former = |source: &str| FormerGameId {
            content_id: hex_key('5'),
            source_id: source.into(),
            analysis_key: hex_key('a'),
            players: "Me – Opp".into(),
            date_key: Some("20261201".into()),
        };
        let noted = cache
            .note_former_ids(vec![former("one"), former("two")])
            .await;
        assert_eq!(noted.unwrap(), 2);
        assert_eq!(content_named_by(&cache, &hex_key('5')).await, Some(both));
        assert_eq!(content_named_by(&cache, &hex_key('1')).await, None);
        // Each is still named by its own identifier.
        for own in ['2', '3'] {
            assert_eq!(
                content_named_by(&cache, &hex_key(own)).await,
                Some(hex_key(own))
            );
        }
    }

    #[tokio::test]
    async fn an_identifier_stored_elsewhere_is_noted_only_for_its_own_game() {
        let dir = tempfile::tempdir().unwrap();
        let (cache, db_path) = fresh_cache(&dir);
        cache
            .put_game_summary(reviewed_game("src", hex_key('1'), 'a', 7))
            .await
            .unwrap();
        let old = |content: char| FormerGameId {
            content_id: hex_key(content),
            source_id: "src".into(),
            analysis_key: hex_key('a'),
            players: "Me – Opp".into(),
            date_key: Some("20261201".into()),
        };
        let others = vec![
            FormerGameId {
                source_id: "another".into(),
                ..old('2')
            },
            FormerGameId {
                analysis_key: hex_key('b'),
                ..old('3')
            },
            FormerGameId {
                players: "Me – Somebody".into(),
                ..old('4')
            },
            FormerGameId {
                date_key: Some("20261202".into()),
                ..old('5')
            },
            FormerGameId {
                date_key: None,
                ..old('6')
            },
            // The game's own identifier is no former one.
            old('1'),
        ];
        assert_eq!(cache.note_former_ids(others).await.unwrap(), 0);
        for content in ['2', '3', '4', '5', '6'] {
            assert_eq!(content_named_by(&cache, &hex_key(content)).await, None);
        }

        // Noted once, and then answered after later edits too.
        assert_eq!(cache.note_former_ids(vec![old('7')]).await.unwrap(), 1);
        assert_eq!(cache.note_former_ids(vec![old('7')]).await.unwrap(), 0);
        assert_eq!(
            content_named_by(&cache, &hex_key('7')).await,
            Some(hex_key('1'))
        );
        let rows: i64 = Connection::open(&db_path)
            .unwrap()
            .query_row("SELECT COUNT(*) FROM FormerGameIds", [], |row| row.get(0))
            .unwrap();
        assert_eq!(rows, 1);
    }

    #[tokio::test]
    async fn only_the_newest_former_identifiers_are_kept() {
        let dir = tempfile::tempdir().unwrap();
        let (cache, db_path) = fresh_cache(&dir);
        cache
            .put_game_summary(reviewed_game("src", hex_key('a'), 'a', 1))
            .await
            .unwrap();
        drop(cache);
        let mut conn = Connection::open(&db_path).unwrap();
        let tx = conn.transaction().unwrap();
        for n in 0..max_former_game_ids!() {
            tx.execute(
                "INSERT INTO FormerGameIds (ContentId, SourceId, AnalysisKey, Players) \
                 VALUES (?1, 'src', 'key', 'A – B')",
                params![hex_key_num(n)],
            )
            .unwrap();
        }
        tx.execute("DELETE FROM GameSummaries", []).unwrap();
        tx.commit().unwrap();
        let kept = |content: String| -> i64 {
            conn.query_row(
                "SELECT COUNT(*) FROM FormerGameIds WHERE ContentId = ?1",
                params![content],
                |row| row.get(0),
            )
            .unwrap()
        };
        assert_eq!(
            (
                kept(hex_key_num(0)),
                kept(hex_key_num(1)),
                kept(hex_key('a'))
            ),
            (0, 1, 1)
        );
    }

    #[tokio::test]
    async fn version_4_cache_migrates_keeping_its_games_and_then_notes_former_identifiers() {
        let dir = tempfile::tempdir().unwrap();
        let (cache, db_path) = fresh_cache(&dir);
        cache
            .put_game_summary(reviewed_game("src", hex_key('1'), 'a', 7))
            .await
            .unwrap();
        drop(cache);
        Connection::open(&db_path)
            .unwrap()
            .execute_batch(
                "DROP TRIGGER GameSummariesKeepFormerId; DROP TABLE FormerGameIds; \
                 DROP TABLE SwitchedOffSources; \
                 ALTER TABLE GameSummaries DROP COLUMN RepertoireKey; \
                 PRAGMA user_version = 4;",
            )
            .unwrap();

        let (cache, _) = fresh_cache(&dir);
        assert_eq!(
            content_named_by(&cache, &hex_key('1')).await,
            Some(hex_key('1'))
        );
        assert_eq!(user_version(&db_path), SCHEMA_VERSION);
        for _ in 0..UNSEEN_PASSES_FOR_DELETION {
            cache
                .reconcile_source(
                    "src".into(),
                    TEST_SHEET_VERSION,
                    TEST_SHEET_VERSION,
                    None,
                    vec![seen(hex_key('2'), 7)],
                    ListingCoverage::Full,
                )
                .await
                .unwrap();
        }
        cache
            .put_game_summary(reviewed_game("src", hex_key('2'), 'a', 7))
            .await
            .unwrap();
        assert_eq!(
            content_named_by(&cache, &hex_key('1')).await,
            Some(hex_key('2'))
        );
    }

    #[tokio::test]
    async fn version_5_cache_migrates_reading_time_controls_in_minutes_and_words() {
        let dir = tempfile::tempdir().unwrap();
        let (cache, db_path) = fresh_cache(&dir);
        // The cache creates its file on first use.
        assert_eq!(cache.get_analysis(hex_key('a'), 1).await.unwrap(), None);
        drop(cache);
        let conn = Connection::open(&db_path).unwrap();
        // Stored by the old rule: "90+30" as 1,290 s (rapid), "Rapid" without a class; "180+2"
        // and an unreadable tag keep what they have.
        for (key, time_class, time_control) in [
            ('1', Some("rapid"), "90+30"),
            ('2', None, "Rapid"),
            ('3', Some("blitz"), "180+2"),
            ('4', None, "?"),
        ] {
            let document = format!(r#"{{"timeControl":"{time_control}","timeClass":null}}"#);
            conn.execute(
                "INSERT INTO GameSummaries (SourceId, ContentId, State, RulesVersion, DateKey, \
                 GameTime, TimeClass, UserSide, RowNumberHint, FailedAttempts, UnseenPasses, \
                 Document, UpdatedAt) \
                 VALUES ('src', ?1, 'reviewed', 1, '20261120', NULL, ?2, 'white', 9, 0, 0, \
                 json_set(?3, '$.timeClass', ?2), 9)",
                params![hex_key(key), time_class, document],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO GameSheets (SourceId, ContentId, SheetVersion, SheetAttempts) \
                 VALUES ('src', ?1, 1, 0)",
                params![hex_key(key)],
            )
            .unwrap();
        }
        conn.execute_batch(
            "DROP TABLE SwitchedOffSources; \
             ALTER TABLE GameSummaries DROP COLUMN RepertoireKey; \
             PRAGMA user_version = 5;",
        )
        .unwrap();
        drop(conn);

        let (cache, _) = fresh_cache(&dir);
        assert_eq!(
            cache.get_analysis(hex_key('a'), 1).await.unwrap(),
            None,
            "the cache opens"
        );
        assert_eq!(user_version(&db_path), SCHEMA_VERSION);
        let class = |name: &str| (Some(name.to_string()), Some(name.to_string()));
        assert_eq!(stored_time_class(&db_path, '1'), class("classical"));
        assert_eq!(stored_time_class(&db_path, '2'), class("rapid"));
        assert_eq!(stored_time_class(&db_path, '3'), class("blitz"));
        assert_eq!(stored_time_class(&db_path, '4'), (None, None));
        let sheets: Vec<String> = Connection::open(&db_path)
            .unwrap()
            .prepare("SELECT ContentId FROM GameSheets ORDER BY ContentId")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(sheets, vec![hex_key('3'), hex_key('4')]);
    }

    #[tokio::test]
    async fn the_boards_game_finds_its_sheet_by_moves_then_date_and_players() {
        let dir = tempfile::tempdir().unwrap();
        let (cache, _) = fresh_cache(&dir);
        for (content, players, date) in [
            ('1', "Me – Opp", Some("20261201")),
            ('2', "Me – Opp", Some("20261108")),
            ('3', "Me – Twin", Some("20261201")),
            ('4', "Me – Undated", None),
        ] {
            cache
                .put_game_summary(summary_with_analysis_key(
                    "src",
                    hex_key(content),
                    hex_key('a'),
                    players,
                    date,
                    1,
                    TEST_SHEET_VERSION,
                    GameSummaryState::Reviewed,
                ))
                .await
                .unwrap();
        }
        let find = |key: char, players: &str, date: Option<&str>| {
            let game = BoardGameIdentity {
                players: players.into(),
                date_key: date.map(str::to_owned),
            };
            let cache = Arc::clone(&cache);
            async move {
                cache
                    .board_game_sheet(hex_key(key), game, TEST_SHEET_VERSION)
                    .await
                    .unwrap()
                    .map(|sheet| sheet.id.chars().next().unwrap())
            }
        };
        assert_eq!(find('a', "Me – Opp", Some("20261108")).await, Some('2'));
        assert_eq!(find('a', "ME – twin", Some("20261201")).await, Some('3'));
        // An unknown day fits; names written differently are confirmed by the date.
        assert_eq!(find('a', "Me – Opp", Some("20261100")).await, Some('2'));
        assert_eq!(find('a', "M. E. – O.", Some("20261108")).await, Some('2'));
        // Without a date on the board the newest game of these players counts.
        assert_eq!(find('a', "Me – Opp", None).await, Some('1'));
        assert_eq!(find('a', "Me – Undated", Some("20200101")).await, Some('4'));
        // Other days, strangers without a date, and other moves are other games.
        assert_eq!(find('a', "Me – Opp", Some("20200101")).await, None);
        assert_eq!(find('a', "A – B", None).await, None);
        assert_eq!(find('b', "Me – Opp", Some("20261201")).await, None);
    }

    /// A listed game with the side White, at `row` of the day `date_key`.
    fn seen_on(content_id: String, row_number: u32, date_key: &str) -> SeenGameInput {
        SeenGameInput {
            date_key: Some(date_key.into()),
            ..seen(content_id, row_number)
        }
    }

    async fn reconcile(
        cache: &Arc<ReviewCache>,
        listed: Vec<SeenGameInput>,
        coverage: ListingCoverage,
    ) -> Vec<(String, PendingReason)> {
        pending_of(cache, "src", None, listed, coverage).await
    }

    async fn pending_of(
        cache: &Arc<ReviewCache>,
        source: &str,
        repertoire_key: Option<String>,
        listed: Vec<SeenGameInput>,
        coverage: ListingCoverage,
    ) -> Vec<(String, PendingReason)> {
        cache
            .reconcile_source(
                source.into(),
                1,
                TEST_SHEET_VERSION,
                repertoire_key,
                listed,
                coverage,
            )
            .await
            .unwrap()
            .pending
            .into_iter()
            .map(|game| (game.content_id, game.reason))
            .collect()
    }

    /// The games Insights and Reviewed games show, in the order of their identifiers.
    async fn shown(cache: &Arc<ReviewCache>) -> Vec<String> {
        let mut shown: Vec<String> = cache
            .query_reviewed_window(ReviewedWindowQuery {
                rules_version: 1,
                mode: ReviewedWindowMode::Count { count: 100 },
                time_classes: Vec::new(),
                user_side: None,
            })
            .await
            .unwrap()
            .rows
            .into_iter()
            .map(|row| row.content_id)
            .collect();
        shown.sort();
        shown
    }

    #[tokio::test]
    async fn the_review_of_an_edited_game_waits_hidden_for_its_successor() {
        let dir = tempfile::tempdir().unwrap();
        let (cache, db_path) = fresh_cache(&dir);
        let (before, after) = (hex_key('1'), hex_key('2'));
        cache
            .put_game_summary(reviewed_game("src", before.clone(), 'a', 7))
            .await
            .unwrap();
        // The edited game at its row, one of the same day, one that has nothing to do with it.
        let listed = vec![
            seen(after.clone(), 7),
            seen_on(hex_key('3'), 8, "20261201"),
            seen_on(hex_key('4'), 9, "20261202"),
        ];
        for _ in 0..=UNSEEN_PASSES_FOR_DELETION {
            assert_eq!(
                reconcile(&cache, listed.clone(), ListingCoverage::Full).await,
                vec![
                    (after.clone(), PendingReason::Moved),
                    (hex_key('3'), PendingReason::Moved),
                    (hex_key('4'), PendingReason::Review),
                ]
            );
            assert!(shown(&cache).await.is_empty());
            assert_eq!(summary_count(&db_path), 1, "the review was deleted");
        }
        // Another game with these moves replaces nothing: neither its row nor its day fits.
        let mut other = reviewed_game("src", hex_key('4'), 'a', 9);
        other.date_key = Some("20261202".into());
        cache.put_game_summary(other).await.unwrap();
        assert_eq!(summary_count(&db_path), 2);
        // Nor does other content at its row.
        cache
            .put_game_summary(reviewed_game("src", hex_key('5'), 'b', 7))
            .await
            .unwrap();
        assert_eq!(summary_count(&db_path), 3);
        // A failed try of the edited game leaves it due as before.
        let mut failed = reviewed_game("src", after.clone(), 'a', 7);
        failed.state = GameSummaryState::Failed;
        failed.failed_attempts = 1;
        failed.sheet = None;
        cache.put_game_summary(failed).await.unwrap();
        assert_eq!(
            reconcile(&cache, listed.clone(), ListingCoverage::Full).await[0],
            (after.clone(), PendingReason::Moved)
        );
        // The successor does.
        cache
            .put_game_summary(reviewed_game("src", after.clone(), 'a', 7))
            .await
            .unwrap();
        assert_eq!(
            reconcile(&cache, listed, ListingCoverage::Full).await,
            vec![(hex_key('3'), PendingReason::Moved)],
            "the hidden review of other moves still waits"
        );
        assert_eq!(shown(&cache).await, vec![after.clone(), hex_key('4')]);
        assert_eq!(content_named_by(&cache, &before).await, Some(after));
    }

    #[tokio::test]
    async fn each_edited_game_replaces_only_one_hidden_review_with_its_moves() {
        let dir = tempfile::tempdir().unwrap();
        let (cache, db_path) = fresh_cache(&dir);
        for (id, row) in [('1', 7), ('2', 8)] {
            cache
                .put_game_summary(reviewed_game("src", hex_key(id), 'a', row))
                .await
                .unwrap();
        }
        let listed = vec![seen(hex_key('3'), 7), seen(hex_key('4'), 8)];
        reconcile(&cache, listed.clone(), ListingCoverage::Full).await;
        cache
            .put_game_summary(reviewed_game("src", hex_key('4'), 'a', 8))
            .await
            .unwrap();
        // Writing it again, as a rebuild does, takes no second one.
        cache
            .put_game_summary(reviewed_game("src", hex_key('4'), 'a', 8))
            .await
            .unwrap();
        assert_eq!(summary_count(&db_path), 2);
        assert_eq!(
            reconcile(&cache, listed, ListingCoverage::Full).await,
            vec![(hex_key('3'), PendingReason::Moved)]
        );
    }

    #[tokio::test]
    async fn a_hidden_review_is_replaced_by_its_row_or_its_day_and_only_in_its_source() {
        // The successor's row and day, and which of the reviews '1' (row 7, 2026-12-01) and '2'
        // (row 8, the same day, written later) it replaces.
        for (row, date_key, replaced) in [
            (7, "20261201", Some('1')),
            (7, "20261205", Some('1')),
            (9, "20261201", Some('2')),
            (9, "20261205", None),
        ] {
            let dir = tempfile::tempdir().unwrap();
            let (cache, db_path) = fresh_cache(&dir);
            for (source, id, row) in [("src", '1', 7), ("src", '2', 8), ("other", '3', 7)] {
                cache
                    .put_game_summary(reviewed_game(source, hex_key(id), 'a', row))
                    .await
                    .unwrap();
            }
            for source in ["src", "other"] {
                cache
                    .reconcile_source(
                        source.into(),
                        1,
                        TEST_SHEET_VERSION,
                        None,
                        vec![],
                        ListingCoverage::Full,
                    )
                    .await
                    .unwrap();
            }
            // A shown game with the same moves, row and day is not replaced either.
            cache
                .put_game_summary(reviewed_game("src", hex_key('4'), 'b', 7))
                .await
                .unwrap();
            Connection::open(&db_path)
                .unwrap()
                .execute(
                    "UPDATE GameSheets SET AnalysisKey = ?1 WHERE ContentId = ?2",
                    params![hex_key('a'), hex_key('4')],
                )
                .unwrap();
            let mut successor = reviewed_game("src", hex_key('5'), 'a', row);
            successor.date_key = Some(date_key.into());
            cache.put_game_summary(successor).await.unwrap();
            let left: Vec<char> = ['1', '2', '3', '4']
                .into_iter()
                .filter(|id| sheet_row(&db_path, &hex_key(*id)).is_some())
                .collect();
            let expected: Vec<char> = ['1', '2', '3', '4']
                .into_iter()
                .filter(|id| Some(*id) != replaced)
                .collect();
            assert_eq!(left, expected, "row {row}, day {date_key}");
        }
    }

    #[tokio::test]
    async fn a_review_of_the_other_side_is_hidden_until_it_is_written_again() {
        let dir = tempfile::tempdir().unwrap();
        let (cache, db_path) = fresh_cache(&dir);
        let game = hex_key('1');
        let mut black = reviewed_game("src", game.clone(), 'a', 7);
        black.user_side = Some(ReviewUserSide::Black);
        cache.put_game_summary(black).await.unwrap();
        for coverage in [ListingCoverage::Unknown, ListingCoverage::Full] {
            assert_eq!(
                reconcile(&cache, vec![seen(game.clone(), 7)], coverage).await,
                vec![(game.clone(), PendingReason::Side)]
            );
            assert!(shown(&cache).await.is_empty());
        }
        // Not listed any more, it stays hidden, and listed again it is due for its side again.
        reconcile(&cache, vec![], ListingCoverage::Full).await;
        assert!(shown(&cache).await.is_empty());
        assert_eq!(
            reconcile(&cache, vec![seen(game.clone(), 7)], ListingCoverage::Full).await,
            vec![(game.clone(), PendingReason::Side)]
        );
        // It is still listed, so another game with its moves and day does not replace it.
        cache
            .put_game_summary(reviewed_game("src", hex_key('2'), 'a', 9))
            .await
            .unwrap();
        assert_eq!(summary_count(&db_path), 2);
        let mut white = reviewed_game("src", game.clone(), 'a', 7);
        white.user_side = Some(ReviewUserSide::White);
        cache.put_game_summary(white).await.unwrap();
        assert!(
            reconcile(&cache, vec![seen(game.clone(), 7)], ListingCoverage::Full)
                .await
                .is_empty()
        );
        assert_eq!(shown(&cache).await, vec![game.clone()]);

        // A game that failed has no side to correct.
        let mut failed = reviewed_game("src", hex_key('3'), 'b', 8);
        failed.state = GameSummaryState::Failed;
        failed.failed_attempts = MAX_FAILED_ATTEMPTS;
        failed.sheet = None;
        failed.user_side = Some(ReviewUserSide::Black);
        cache.put_game_summary(failed).await.unwrap();
        let listed = vec![seen(game, 7), seen(hex_key('3'), 8)];
        assert!(reconcile(&cache, listed, ListingCoverage::Full)
            .await
            .is_empty());
        let settled = cache
            .settled_games("src".into(), 1, vec![hex_key('3')])
            .await
            .unwrap();
        assert_eq!(settled[0].state, SettledGameState::Failed);
    }

    #[tokio::test]
    async fn a_listing_that_stopped_hides_only_what_is_newer_than_its_last_date() {
        let dir = tempfile::tempdir().unwrap();
        let (cache, _) = fresh_cache(&dir);
        cache
            .put_analysis(hex_key('a'), 1, "{}".into(), None)
            .await
            .unwrap();
        for (id, date_key) in [
            ('1', Some("20261203")),
            ('2', Some("20261202")),
            ('3', Some("20261201")),
            ('4', Some("20261130")),
            ('5', None),
        ] {
            let mut game = reviewed_game("src", hex_key(id), id, 1);
            game.date_key = date_key.map(Into::into);
            cache.put_game_summary(game).await.unwrap();
        }
        let all: Vec<String> = ['1', '2', '3', '4', '5'].into_iter().map(hex_key).collect();
        let listed = || vec![seen_on(hex_key('1'), 1, "20261203")];
        reconcile(&cache, listed(), ListingCoverage::Unknown).await;
        assert_eq!(shown(&cache).await, all, "a listing with gaps hid a game");
        let reached = ListingCoverage::NewerThan {
            date_key: "20261201".into(),
        };
        reconcile(&cache, listed(), reached.clone()).await;
        // '2' is gone; the reached day, an older day and no date say nothing.
        assert_eq!(shown(&cache).await, [&all[..1], &all[2..]].concat());
        // Listed again, it is shown again, also by a listing that does not reach the end.
        let mut again = listed();
        again.push(seen_on(hex_key('2'), 1, "20261202"));
        assert!(reconcile(&cache, again, reached).await.is_empty());
        assert_eq!(shown(&cache).await, all);
        assert!(cache.get_analysis(hex_key('a'), 1).await.unwrap().is_some());

        for bad in ["2026", "20261301"] {
            assert_eq!(
                cache
                    .reconcile_source(
                        "src".into(),
                        1,
                        1,
                        None,
                        vec![],
                        ListingCoverage::NewerThan {
                            date_key: bad.into()
                        },
                    )
                    .await,
                Err(ReviewCacheError::InvalidInput)
            );
            assert_eq!(
                cache
                    .reconcile_source(
                        "src".into(),
                        1,
                        1,
                        None,
                        vec![seen_on(hex_key('1'), 1, bad)],
                        ListingCoverage::Full,
                    )
                    .await,
                Err(ReviewCacheError::InvalidInput)
            );
        }
    }

    #[tokio::test]
    async fn a_switched_off_source_is_shown_nowhere_and_returns_complete() {
        let dir = tempfile::tempdir().unwrap();
        let (cache, db_path) = fresh_cache(&dir);
        let (on, off) = (hex_key('1'), hex_key('2'));
        cache
            .put_game_summary(reviewed_game("mine", on.clone(), 'a', 1))
            .await
            .unwrap();
        cache
            .put_game_summary(reviewed_game("src", off.clone(), 'b', 1))
            .await
            .unwrap();
        let settled = || cache.settled_games("src".into(), 1, vec![off.clone()]);

        let switched_off = cache
            .prune_sources(vec!["mine".into()], vec!["src".into(), "never".into()], 1)
            .await
            .unwrap();
        assert_eq!(switched_off.reviewed, 1);
        assert_eq!(shown(&cache).await, vec![on.clone()]);
        assert_eq!(content_named_by(&cache, &off).await, None);
        assert!(settled().await.unwrap().is_empty());
        assert_eq!(summary_count(&db_path), 2);

        let switched_on = cache
            .prune_sources(vec!["mine".into(), "src".into()], vec![], 1)
            .await
            .unwrap();
        assert_eq!(switched_on.reviewed, 2);
        assert_eq!(shown(&cache).await, vec![on.clone(), off.clone()]);
        assert_eq!(content_named_by(&cache, &off).await, Some(off.clone()));
        assert_eq!(settled().await.unwrap().len(), 1);

        // Studio does not list the source any more: its reviews go.
        cache
            .prune_sources(vec!["mine".into()], vec![], 1)
            .await
            .unwrap();
        assert_eq!(summary_count(&db_path), 1);
        assert_eq!(
            cache
                .prune_sources(vec![], vec!["src".into(); MAX_SWITCHED_OFF_SOURCES + 1], 1)
                .await,
            Err(ReviewCacheError::TooLarge)
        );
    }

    #[tokio::test]
    async fn the_bound_takes_what_is_not_listed_first() {
        let dir = tempfile::tempdir().unwrap();
        let cache = ReviewCache::for_test(
            AppDataDir::for_test(dir.path()),
            true,
            CacheBounds {
                max_game_summaries: 2,
                ..CacheBounds::default()
            },
        );
        for (id, row) in [('1', 1), ('2', 2)] {
            cache
                .put_game_summary(reviewed_game("src", hex_key(id), id, row))
                .await
                .unwrap();
        }
        // '2' is the younger one, and hidden.
        reconcile(&cache, vec![seen(hex_key('1'), 1)], ListingCoverage::Full).await;
        cache
            .put_game_summary(reviewed_game("src", hex_key('3'), '3', 3))
            .await
            .unwrap();
        assert_eq!(shown(&cache).await, vec![hex_key('1'), hex_key('3')]);

        // A switched-off source comes back complete: its younger review outlives an older shown one.
        cache
            .prune_sources(vec!["other".into()], vec!["src".into()], 1)
            .await
            .unwrap();
        for (id, row) in [('4', 4), ('5', 5), ('6', 6)] {
            if id == '6' {
                cache
                    .put_game_summary(reviewed_game("src", hex_key('7'), '7', 7))
                    .await
                    .unwrap();
            }
            cache
                .put_game_summary(reviewed_game("other", hex_key(id), id, row))
                .await
                .unwrap();
        }
        // Stored in the order 4, 5, 7, 6 with room for two.
        assert_eq!(shown(&cache).await, vec![hex_key('6')]);
        cache
            .prune_sources(vec!["other".into(), "src".into()], vec![], 1)
            .await
            .unwrap();
        assert_eq!(shown(&cache).await, vec![hex_key('6'), hex_key('7')]);
    }

    #[tokio::test]
    async fn version_6_cache_migrates_keeping_its_games() {
        let dir = tempfile::tempdir().unwrap();
        let (cache, db_path) = fresh_cache(&dir);
        cache
            .put_game_summary(reviewed_game("src", hex_key('1'), 'a', 7))
            .await
            .unwrap();
        drop(cache);
        Connection::open(&db_path)
            .unwrap()
            .execute_batch(
                "DROP TABLE SwitchedOffSources; \
                 ALTER TABLE GameSummaries DROP COLUMN RepertoireKey; \
                 PRAGMA user_version = 6;",
            )
            .unwrap();
        let (cache, _) = fresh_cache(&dir);
        assert_eq!(shown(&cache).await, vec![hex_key('1')]);
        assert_eq!(user_version(&db_path), SCHEMA_VERSION);
    }

    #[tokio::test]
    async fn version_7_cache_migrates_offering_given_up_games_again() {
        let dir = tempfile::tempdir().unwrap();
        let (cache, db_path) = fresh_cache(&dir);
        let mut given_up = reviewed_game("src", hex_key('2'), 'b', 8);
        given_up.state = GameSummaryState::Failed;
        given_up.failed_attempts = MAX_FAILED_ATTEMPTS;
        given_up.sheet = None;
        cache.put_game_summary(given_up).await.unwrap();
        cache
            .put_game_summary(reviewed_game("src", hex_key('1'), 'a', 7))
            .await
            .unwrap();
        drop(cache);
        Connection::open(&db_path)
            .unwrap()
            .execute_batch(
                "ALTER TABLE GameSummaries DROP COLUMN RepertoireKey; PRAGMA user_version = 7;",
            )
            .unwrap();

        let (cache, _) = fresh_cache(&dir);
        let pending = cache
            .reconcile_source(
                "src".into(),
                TEST_SHEET_VERSION,
                TEST_SHEET_VERSION,
                None,
                vec![seen(hex_key('1'), 7), seen(hex_key('2'), 8)],
                ListingCoverage::Full,
            )
            .await
            .unwrap()
            .pending;
        assert_eq!(
            pending
                .iter()
                .map(|game| (game.content_id.clone(), game.prior_failed_attempts))
                .collect::<Vec<_>>(),
            vec![(hex_key('2'), 0)]
        );
        assert_eq!(user_version(&db_path), SCHEMA_VERSION);
    }

    /// Reviews `content_id` in `source` with the main line `key`, compared with `repertoire`.
    fn compared_with(
        source: &str,
        content_id: char,
        key: char,
        repertoire: Option<char>,
    ) -> PutGameSummaryInput {
        PutGameSummaryInput {
            repertoire_key: repertoire.map(hex_key),
            document: format!(r#"{{"analysisKey":"{}"}}"#, hex_key(key)),
            ..reviewed_game(source, hex_key(content_id), key, 1)
        }
    }

    async fn due(
        cache: &Arc<ReviewCache>,
        source: &str,
        ids: &[char],
        repertoire: Option<char>,
    ) -> Vec<(String, PendingReason)> {
        let listed = (1..)
            .zip(ids)
            .map(|(row, id)| seen(hex_key(*id), row))
            .collect();
        let repertoire_key = repertoire.map(hex_key);
        pending_of(cache, source, repertoire_key, listed, ListingCoverage::Full).await
    }

    #[tokio::test]
    async fn an_analysis_the_player_ran_makes_the_reviews_of_its_game_due() {
        let dir = tempfile::tempdir().unwrap();
        let (cache, _) = fresh_cache(&dir);
        cache
            .put_game_summary(compared_with("src", '1', 'a', None))
            .await
            .unwrap();
        cache
            .put_game_summary(compared_with("src", '2', 'b', None))
            .await
            .unwrap();
        // Given up without a sheet: its summary still counts in Insights.
        for _ in 0..MAX_SHEET_ATTEMPTS {
            cache
                .put_game_summary(with_mark(
                    compared_with("src", '3', 'a', None),
                    TEST_SHEET_VERSION,
                ))
                .await
                .unwrap();
        }
        cache
            .put_game_summary(compared_with("other", '1', 'a', None))
            .await
            .unwrap();
        let ids = ['1', '2', '3'];
        assert_eq!(due(&cache, "src", &ids, None).await, []);

        // The reviewer's own analysis marks nothing.
        cache
            .put_analysis(hex_key('a'), 1, "{}".into(), None)
            .await
            .unwrap();
        assert_eq!(due(&cache, "src", &ids, None).await, []);

        // Moves added after the game's end: the analysis has another key than the game.
        cache
            .put_analysis(hex_key('c'), 1, "{}".into(), Some(hex_key('a')))
            .await
            .unwrap();
        let sheet = |id| (hex_key(id), PendingReason::Sheet);
        assert_eq!(
            due(&cache, "src", &ids, None).await,
            [sheet('1'), sheet('3')]
        );
        assert_eq!(due(&cache, "other", &['1'], None).await, [sheet('1')]);
        // The old review stays readable until it is written again.
        assert_eq!(
            content_named_by(&cache, &hex_key('1')).await,
            Some(hex_key('1'))
        );

        cache
            .put_game_summary(compared_with("src", '1', 'a', None))
            .await
            .unwrap();
        assert_eq!(due(&cache, "src", &ids, None).await, [sheet('3')]);
        // The board had moves after the end that the stored game lacks.
        cache
            .put_analysis(hex_key('b'), 1, "{}".into(), Some(hex_key('d')))
            .await
            .unwrap();
        assert_eq!(
            due(&cache, "src", &ids, None).await,
            [sheet('2'), sheet('3')]
        );
        assert_eq!(
            cache
                .put_analysis(hex_key('a'), 1, "{}".into(), Some("no key".into()))
                .await,
            Err(ReviewCacheError::InvalidInput)
        );
    }

    #[tokio::test]
    async fn a_review_compared_with_another_repertoire_is_due() {
        let dir = tempfile::tempdir().unwrap();
        let (cache, _) = fresh_cache(&dir);
        for (id, repertoire) in [('1', Some('a')), ('2', Some('b')), ('3', None)] {
            cache
                .put_game_summary(compared_with("src", id, id, repertoire))
                .await
                .unwrap();
        }
        cache
            .put_game_summary(with_mark(compared_with("src", '4', '4', Some('a')), 7))
            .await
            .unwrap();
        let ids = ['1', '2', '3', '4'];
        let repertoire = |id| (hex_key(id), PendingReason::Repertoire);
        let sheet = |id| (hex_key(id), PendingReason::Sheet);
        assert_eq!(
            due(&cache, "src", &ids, Some('b')).await,
            [repertoire('1'), repertoire('3'), sheet('4')]
        );
        // A repertoire that could not be read makes none due.
        assert_eq!(due(&cache, "src", &ids, None).await, [sheet('4')]);

        cache
            .put_game_summary(compared_with("src", '1', '1', Some('b')))
            .await
            .unwrap();
        assert_eq!(
            due(&cache, "src", &ids, Some('b')).await,
            [repertoire('3'), sheet('4')]
        );

        let mut failed = compared_with("src", '5', '5', Some('a'));
        failed.state = GameSummaryState::Failed;
        failed.failed_attempts = 1;
        failed.sheet = None;
        assert_eq!(
            cache.put_game_summary(failed).await,
            Err(ReviewCacheError::InvalidInput)
        );
        assert_eq!(
            cache
                .reconcile_source(
                    "src".into(),
                    1,
                    TEST_SHEET_VERSION,
                    Some("no key".into()),
                    vec![],
                    ListingCoverage::Full,
                )
                .await,
            Err(ReviewCacheError::InvalidInput)
        );
        let mut malformed = compared_with("src", '5', '5', None);
        malformed.repertoire_key = Some("no key".into());
        assert_eq!(
            cache.put_game_summary(malformed).await,
            Err(ReviewCacheError::InvalidInput)
        );
    }

    #[tokio::test]
    async fn a_review_without_a_readable_repertoire_keeps_the_comparison_of_the_same_moves() {
        let dir = tempfile::tempdir().unwrap();
        let (cache, db_path) = fresh_cache(&dir);
        let with_status = |id, key, repertoire, status: &str| PutGameSummaryInput {
            document: format!(r#"{{"repertoire":{{"status":"{status}"}}}}"#),
            ..compared_with("src", id, key, repertoire)
        };
        let status = |id: char| -> String {
            Connection::open(&db_path)
                .unwrap()
                .query_row(
                    "SELECT json_extract(Document, '$.repertoire.status') FROM GameSummaries \
                     WHERE ContentId = ?1",
                    [hex_key(id)],
                    |row| row.get(0),
                )
                .unwrap()
        };
        let put = |input| cache.put_game_summary(input);
        put(with_status('1', 'a', Some('b'), "left")).await.unwrap();
        // Written again, also without a sheet, and under the identifier of an edited text.
        put(with_status('1', 'a', None, "unknown")).await.unwrap();
        assert_eq!(status('1'), "left");
        let sheetless = with_mark(with_status('1', 'a', None, "unknown"), TEST_SHEET_VERSION);
        put(sheetless).await.unwrap();
        assert_eq!(status('1'), "left");
        put(with_status('1', 'a', None, "unknown")).await.unwrap();
        put(with_status('2', 'a', None, "unknown")).await.unwrap();
        assert_eq!(status('2'), "left");
        // It names no repertoire, so a readable one makes it due, the earlier one included.
        assert_eq!(
            due(&cache, "src", &['1', '2'], Some('b')).await,
            [
                (hex_key('1'), PendingReason::Repertoire),
                (hex_key('2'), PendingReason::Repertoire)
            ]
        );
        // Other moves and the other side have no comparison to keep, and a readable one replaces it.
        put(with_status('3', 'c', None, "unknown")).await.unwrap();
        assert_eq!(status('3'), "unknown");
        let mut other_side = with_status('1', 'a', None, "unknown");
        other_side.user_side = Some(ReviewUserSide::Black);
        put(other_side).await.unwrap();
        assert_eq!(status('1'), "unknown");
        put(with_status('2', 'a', Some('c'), "followed"))
            .await
            .unwrap();
        assert_eq!(status('2'), "followed");
    }

    #[tokio::test]
    async fn version_8_cache_migrates_keeping_its_games_and_comparing_them_again() {
        let dir = tempfile::tempdir().unwrap();
        let (cache, db_path) = fresh_cache(&dir);
        cache
            .put_game_summary(reviewed_game("src", hex_key('1'), 'a', 1))
            .await
            .unwrap();
        drop(cache);
        Connection::open(&db_path)
            .unwrap()
            .execute_batch(
                "ALTER TABLE GameSummaries DROP COLUMN RepertoireKey; PRAGMA user_version = 8;",
            )
            .unwrap();
        let (cache, _) = fresh_cache(&dir);
        assert_eq!(shown(&cache).await, vec![hex_key('1')]);
        assert_eq!(user_version(&db_path), SCHEMA_VERSION);
        assert_eq!(
            due(&cache, "src", &['1'], Some('b')).await,
            [(hex_key('1'), PendingReason::Repertoire)]
        );
    }
}
