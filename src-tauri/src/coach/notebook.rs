//! Coach notebook store (`coach/notebook.db3`).
//!
//! Stores user- and Coach-authored principles, lessons, notes, Coach's notes (`coachNote` kind,
//! with a `Writer` column distinguishing `'user'` from `'coach'`; lessons and any entry the user
//! edits, archives, restores, or focuses are always `'user'`), the bounded `CoachChanges` log
//! (newest 500 Coach writes/changes/archives ordered monotonically by `Seq`, with undo), game notes
//! (with takeaways and principle marks), mistake categories, and Training records (one training
//! plan with areas and review questions, up to 500 materials, up to 20,000 session notes, and up
//! to 1,000 weekly/monthly review records, written or skipped) in a single descriptor-bound SQLite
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

pub(crate) mod calendar;
pub(crate) mod coach_training;
pub(crate) mod profile;
use calendar::V8_ADDITIONS_SQL;
pub(crate) use profile::PlayerProfile;

use crate::{
    coach::{
        game_comments::NativeCoachGames,
        game_note_proposal::{merge_conclusion, merge_takeaway_text},
        game_note_tools::ReviewSourceInput,
        lines::{self, resolve_line, LineError},
        material_file::{
            remove_after_material_delete, summaries_or_unavailable, MaterialFileInfo,
            MaterialFileStore, MaterialStoreError,
        },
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
        fs::{create_regular_at, entry_identity_at, AtomicFileOutcome},
        path_authority::{
            open_existing_app_owned_default_dir, AppDataDir, AppOwnedDefaultRoot, AuthorizedDir,
        },
    },
    workspace_commands, AppState,
};

const NOTEBOOK_FILE_NAME: &str = "notebook.db3";
const BACKUPS_DIR_NAME: &str = "backups";
const MAX_DAILY_BACKUPS: usize = 7;
const BACKUP_DATE_STEM_LEN: usize = 8;
const MAX_DAMAGED_NAME_COLLISIONS: u32 = 1_000;
const SQLITE_SIDE_SUFFIXES: &[&str] = &["-wal", "-shm", "-journal"];
const SCHEMA_VERSION_V1: i32 = 1;
const SCHEMA_VERSION_V2: i32 = 2;
const SCHEMA_VERSION_V3: i32 = 3;
const SCHEMA_VERSION_V4: i32 = 4;
const SCHEMA_VERSION_V5: i32 = 5;
const SCHEMA_VERSION_V6: i32 = 6;
const SCHEMA_VERSION_V7: i32 = 7;
const SCHEMA_VERSION_V8: i32 = 8;
const SCHEMA_VERSION_V9: i32 = 9;
const SCHEMA_VERSION_V10: i32 = 10;
const SCHEMA_VERSION_V11: i32 = 11;
const SCHEMA_VERSION_V12: i32 = 12;
const SCHEMA_VERSION_V13: i32 = 13;
const SCHEMA_VERSION_V14: i32 = 14;
const SCHEMA_VERSION_V15: i32 = 15;
const SCHEMA_VERSION_V16: i32 = 16;
const SCHEMA_VERSION_V17: i32 = 17;
const SCHEMA_VERSION: i32 = 18;
const NOTEBOOK_V1_REQUIRED_TABLES: &[&str] = &["Entries"];
const NOTEBOOK_V2_REQUIRED_TABLES: &[&str] = &[
    "Entries",
    "NotebookMeta",
    "MistakeCategories",
    "GameNotes",
    "GameNoteTakeaways",
    "GameNotePrincipleMarks",
];
const NOTEBOOK_V3_REQUIRED_TABLES: &[&str] = &[
    "Entries",
    "NotebookMeta",
    "MistakeCategories",
    "GameNotes",
    "GameNoteTakeaways",
    "GameNotePrincipleMarks",
    "TrainingPlan",
    "TrainingAreas",
    "TrainingReviewQuestions",
    "TrainingMaterials",
    "TrainingSessionNotes",
    "TrainingReviews",
];
const NOTEBOOK_V4_REQUIRED_TABLES: &[&str] = &[
    "Entries",
    "NotebookMeta",
    "MistakeCategories",
    "GameNotes",
    "GameNoteTakeaways",
    "GameNotePrincipleMarks",
    "TrainingPlan",
    "TrainingAreas",
    "TrainingReviewQuestions",
    "TrainingMaterials",
    "TrainingSessionNotes",
    "TrainingReviews",
    "CoachChanges",
];
/// Schema 6 adds a column only, so version 5 requires the same tables.
const NOTEBOOK_V5_REQUIRED_TABLES: &[&str] = NOTEBOOK_V7_REQUIRED_TABLES;
/// Schema 7 rebuilds a table under the same name, so version 6 requires the same tables.
const NOTEBOOK_V6_REQUIRED_TABLES: &[&str] = NOTEBOOK_V7_REQUIRED_TABLES;
const NOTEBOOK_V7_REQUIRED_TABLES: &[&str] = &[
    "Entries",
    "NotebookMeta",
    "MistakeCategories",
    "GameNotes",
    "GameNoteTakeaways",
    "GameNotePrincipleMarks",
    "TrainingPlan",
    "TrainingAreas",
    "TrainingReviewQuestions",
    "TrainingMaterials",
    "TrainingSessionNotes",
    "TrainingReviews",
    "CoachChanges",
    "PlayerProfile",
];
/// Schema 9 adds columns and rebuilds a table under the same name, so version 8 requires the
/// same tables.
const NOTEBOOK_V8_REQUIRED_TABLES: &[&str] = NOTEBOOK_V15_REQUIRED_TABLES;
/// Schema 10 adds columns and rebuilds a table under the same name, so version 9 requires the
/// same tables.
const NOTEBOOK_V9_REQUIRED_TABLES: &[&str] = NOTEBOOK_V15_REQUIRED_TABLES;
/// Schema 11 rebuilds a table under the same name, so version 10 requires the same tables.
const NOTEBOOK_V10_REQUIRED_TABLES: &[&str] = NOTEBOOK_V15_REQUIRED_TABLES;
/// Schema 12 adds columns and rebuilds a table under the same name, so version 11 requires the
/// same tables.
const NOTEBOOK_V11_REQUIRED_TABLES: &[&str] = NOTEBOOK_V15_REQUIRED_TABLES;
/// Schema 13 adds nullable origin columns on GameNotes, so version 12 requires the same tables.
const NOTEBOOK_V12_REQUIRED_TABLES: &[&str] = NOTEBOOK_V15_REQUIRED_TABLES;
/// Schema 14 rebuilds Entries and CoachChanges under the same names, so version 13 requires the
/// same tables.
const NOTEBOOK_V13_REQUIRED_TABLES: &[&str] = NOTEBOOK_V15_REQUIRED_TABLES;
/// Schema 15 rebuilds Entries and CoachChanges under the same names, so version 14 requires the
/// same tables.
const NOTEBOOK_V14_REQUIRED_TABLES: &[&str] = NOTEBOOK_V15_REQUIRED_TABLES;
/// Schema 16 adds `LessonReviews`, so version 15 requires the tables before it.
const NOTEBOOK_V15_REQUIRED_TABLES: &[&str] = &[
    "Entries",
    "NotebookMeta",
    "MistakeCategories",
    "GameNotes",
    "GameNoteTakeaways",
    "GameNotePrincipleMarks",
    "TrainingPlan",
    "TrainingAreas",
    "TrainingReviewQuestions",
    "TrainingMaterials",
    "TrainingSessionNotes",
    "TrainingReviews",
    "CoachChanges",
    "PlayerProfile",
    "TrainingTasks",
    "CalendarEvents",
];
/// Schema 17 changes `TrainingMaterials` only, so version 16 requires the same tables.
const NOTEBOOK_V16_REQUIRED_TABLES: &[&str] = NOTEBOOK_REQUIRED_TABLES;
const NOTEBOOK_REQUIRED_TABLES: &[&str] = &[
    "Entries",
    "NotebookMeta",
    "MistakeCategories",
    "GameNotes",
    "GameNoteTakeaways",
    "GameNotePrincipleMarks",
    "TrainingPlan",
    "TrainingAreas",
    "TrainingReviewQuestions",
    "TrainingMaterials",
    "TrainingSessionNotes",
    "TrainingReviews",
    "CoachChanges",
    "PlayerProfile",
    "TrainingTasks",
    "CalendarEvents",
    "LessonReviews",
];
const MIGRATION_V2_BACKUP_NAME: &str = "notebook-before-v2.db3";
const MIGRATION_V2_TMP_NAME: &str = "notebook-before-v2.tmp";
const MIGRATION_V3_BACKUP_NAME: &str = "notebook-before-v3.db3";
const MIGRATION_V3_TMP_NAME: &str = "notebook-before-v3.tmp";
const MIGRATION_V4_BACKUP_NAME: &str = "notebook-before-v4.db3";
const MIGRATION_V4_TMP_NAME: &str = "notebook-before-v4.tmp";
const MIGRATION_V5_BACKUP_NAME: &str = "notebook-before-v5.db3";
const MIGRATION_V5_TMP_NAME: &str = "notebook-before-v5.tmp";
const MIGRATION_V6_BACKUP_NAME: &str = "notebook-before-v6.db3";
const MIGRATION_V6_TMP_NAME: &str = "notebook-before-v6.tmp";
const MIGRATION_V7_BACKUP_NAME: &str = "notebook-before-v7.db3";
const MIGRATION_V7_TMP_NAME: &str = "notebook-before-v7.tmp";
const MIGRATION_V8_BACKUP_NAME: &str = "notebook-before-v8.db3";
const MIGRATION_V8_TMP_NAME: &str = "notebook-before-v8.tmp";
const MIGRATION_V9_BACKUP_NAME: &str = "notebook-before-v9.db3";
const MIGRATION_V9_TMP_NAME: &str = "notebook-before-v9.tmp";
const MIGRATION_V10_BACKUP_NAME: &str = "notebook-before-v10.db3";
const MIGRATION_V10_TMP_NAME: &str = "notebook-before-v10.tmp";
const MIGRATION_V11_BACKUP_NAME: &str = "notebook-before-v11.db3";
const MIGRATION_V11_TMP_NAME: &str = "notebook-before-v11.tmp";
const MIGRATION_V12_BACKUP_NAME: &str = "notebook-before-v12.db3";
const MIGRATION_V12_TMP_NAME: &str = "notebook-before-v12.tmp";
const MIGRATION_V13_BACKUP_NAME: &str = "notebook-before-v13.db3";
const MIGRATION_V13_TMP_NAME: &str = "notebook-before-v13.tmp";
const MIGRATION_V14_BACKUP_NAME: &str = "notebook-before-v14.db3";
const MIGRATION_V14_TMP_NAME: &str = "notebook-before-v14.tmp";
const MIGRATION_V15_BACKUP_NAME: &str = "notebook-before-v15.db3";
const MIGRATION_V15_TMP_NAME: &str = "notebook-before-v15.tmp";
const MIGRATION_V16_BACKUP_NAME: &str = "notebook-before-v16.db3";
const MIGRATION_V16_TMP_NAME: &str = "notebook-before-v16.tmp";
const MIGRATION_V17_BACKUP_NAME: &str = "notebook-before-v17.db3";
const MIGRATION_V17_TMP_NAME: &str = "notebook-before-v17.tmp";
const MIGRATION_V18_BACKUP_NAME: &str = "notebook-before-v18.db3";
const MIGRATION_V18_TMP_NAME: &str = "notebook-before-v18.tmp";
/// Maximum store changes of entries, profile fields and materials the Coach may make in a single
/// turn (C2); game notes and new lessons have their own caps.
pub(crate) const MAX_COACH_CHANGES_PER_TURN: usize = 20;
/// Maximum lessons the Coach may write in a single turn, apart from the other notebook changes: a
/// batch of 20 lessons per call fits the turn's rounds.
pub(crate) const MAX_COACH_LESSONS_PER_TURN: usize = 60;
/// Maximum game-note changes the Coach may make in a single turn (Coach write access, area 1): a
/// batch of 20 notes per call fits the turn's rounds.
pub(crate) const MAX_COACH_GAME_NOTE_CHANGES_PER_TURN: usize = 60;
/// Maximum game-comment changes the Coach may make in a single turn (Coach write access, area
/// 2): one change per game written.
pub(crate) const MAX_COACH_GAME_COMMENT_CHANGES_PER_TURN: usize = 20;
/// Maximum changes one undo by ids takes: every change a turn may make.
pub(crate) const MAX_COACH_UNDO_IDS: usize = MAX_COACH_CHANGES_PER_TURN
    + MAX_COACH_LESSONS_PER_TURN
    + MAX_COACH_GAME_NOTE_CHANGES_PER_TURN
    + MAX_COACH_GAME_COMMENT_CHANGES_PER_TURN
    + coach_training::MAX_COACH_TRAINING_CHANGES_PER_TURN
    + coach_training::MAX_COACH_SORTED_MATERIALS_PER_TURN;
/// The newest game-comment changes that keep the game content their undo restores; an older one
/// keeps its record but can no longer be undone (each content is at most 256 KiB).
pub(crate) const MAX_COACH_GAME_COMMENT_CONTENTS: usize = 100;
/// Maximum number of Coach change log records retained; older records are pruned (C2).
pub(crate) const MAX_COACH_CHANGES_LOG: usize = 500;
/// Maximum number of Coach change log records returned in a single list query (C2, C7).
pub(crate) const MAX_COACH_CHANGES_LIST_LIMIT: usize = 50;
/// Maximum identifiers accepted in a single `read_notebook` tool call (C4).
pub(crate) const MAX_COACH_READ_IDS: usize = 6;
/// Maximum character count of a snippet returned by `search_notebook` (C4).
pub(crate) const MAX_COACH_SEARCH_SNIPPET_CHARS: usize = 200;
const META_DEFAULT_CATEGORIES_SEEDED: &str = "default_categories_seeded";
const META_TRAINING_SETUP_DISMISSED: &str = "training_setup_dismissed";
const ENTRY_SELECT_COLUMNS: &str =
    "Id, Kind, Writer, Title, Body, GroupName, Source, InFocus, Archived, \
        PositionFen, Orientation, LineSan, CreatedAt, UpdatedAt, PictureId, \
        CoachChangeId, WhenToUse, OriginSourceId, OriginContentId, OriginRowNumberHint, \
        OriginLabel, OriginWhite";

/// Maximum number of stored entries (N1).
pub(crate) const MAX_ENTRIES: usize = 5_000;
/// Maximum number of stored game notes (G1).
pub(crate) const MAX_GAME_NOTES: usize = 5_000;
/// Maximum character count of an entry title (N1).
pub(crate) const MAX_TITLE_CHARS: usize = 200;
/// Maximum character count of a procedure's when-to-use line.
pub(crate) const MAX_WHEN_TO_USE_CHARS: usize = 200;
/// Maximum UTF-8 byte length of an entry body (16 KiB, N1).
pub(crate) const MAX_BODY_BYTES: usize = 16 * 1024;
/// Maximum character count of a group label (N1).
pub(crate) const MAX_GROUP_CHARS: usize = 64;
/// Maximum character count of a source label (N1).
pub(crate) const MAX_SOURCE_CHARS: usize = 200;
/// Maximum character count of a lesson's normalised FEN (N1).
pub(crate) const MAX_POSITION_FEN_CHARS: usize = 128;
/// Maximum number of SAN moves in a lesson's line (N1); the same bound as a Coach line.
pub(crate) const MAX_LINE_MOVES: usize = lines::MAX_LINE_PLIES;
/// Maximum character count of a single SAN move in a lesson's line (N1).
pub(crate) const MAX_LINE_MOVE_CHARS: usize = lines::MAX_MOVE_TOKEN_CHARS;
/// Maximum principles simultaneously in focus (N2, D5).
pub(crate) const MAX_FOCUS_PRINCIPLES: usize = 5;
/// Maximum entries returned in a single list page (N2).
pub(crate) const MAX_PAGE_LIMIT: u32 = 200;
/// Entries of the notebook the notes import's comparison reads at most (step 8, R1.5, D6).
pub(crate) const MAX_IMPORT_COMPARE_ENTRIES: u32 = 300;
/// Maximum game notes returned in a single list page (G1).
pub(crate) const MAX_GAME_NOTES_PAGE_LIMIT: u32 = 50;
/// Maximum analysis keys one query for existing game notes takes (Coach 5b, H1).
pub(crate) const MAX_GAME_NOTE_EXISTS_KEYS: usize = 200;
/// Maximum game notes one import's save stores (a run reads at most 200 games, Coach 5b, H3).
pub(crate) const MAX_GAME_NOTES_PER_SAVE: usize = 200;
/// Maximum per-game rows returned in a mistake tally (G5).
pub(crate) const MISTAKE_TALLY_MAX_ROWS: usize = 30;
/// Number of newest marking game notes counted for a principle in focus (G5).
pub(crate) const PRINCIPLE_COUNT_WINDOW: u32 = 10;
/// Maximum character count of a search query.
pub(crate) const MAX_SEARCH_CHARS: usize = 200;
/// Maximum UTF-8 byte length of a game note conclusion (4 KiB, G1).
pub(crate) const MAX_CONCLUSION_BYTES: usize = 4 * 1024;
/// Maximum takeaways per game note (G1).
pub(crate) const MAX_TAKEAWAYS_PER_NOTE: usize = 30;
/// Maximum UTF-8 byte length of a takeaway text (1 KiB, G1).
pub(crate) const MAX_TAKEAWAY_TEXT_BYTES: usize = 1024;
/// Maximum user-owned mistake categories (G1).
pub(crate) const MAX_MISTAKE_CATEGORIES: usize = 16;
/// Maximum character count of a mistake category name (G1).
pub(crate) const MAX_CATEGORY_NAME_CHARS: usize = 64;
/// Maximum principle marks per game note (G1).
pub(crate) const MAX_PRINCIPLE_MARKS_PER_NOTE: usize = 10;
/// Maximum character count of game metadata fields (names, event, result, date, G1).
pub(crate) const MAX_GAME_META_CHARS: usize = 200;
/// Maximum character count of a takeaway move label (G1).
pub(crate) const MAX_MOVE_LABEL_CHARS: usize = 16;
/// Maximum number of mainline moves before a takeaway (G1).
pub(crate) const MAX_TAKEAWAY_MOVES_BEFORE: u32 = 5_000;
/// Maximum number of SAN moves stored in a game note's main line (G1).
pub(crate) const MAX_GAME_MAINLINE_MOVES: usize = 600;
/// Maximum UTF-8 byte length of a training plan goal (2 KiB, T1).
pub(crate) const MAX_PLAN_GOAL_BYTES: usize = 2 * 1024;
/// Maximum UTF-8 byte length of a training plan note (4 KiB, T1).
pub(crate) const MAX_PLAN_NOTE_BYTES: usize = 4 * 1024;
/// Maximum number of training areas in a plan (T1).
pub(crate) const MAX_TRAINING_AREAS: usize = 12;
/// Maximum character count of a training area name (T1).
pub(crate) const MAX_TRAINING_AREA_NAME_CHARS: usize = 64;
/// Maximum weekly target in minutes for a training area (7 * 24 * 60, T1).
pub(crate) const MAX_WEEKLY_TARGET_MINUTES: u32 = 10_080;
/// Maximum review questions per period kind (week or month, T1).
pub(crate) const MAX_REVIEW_QUESTIONS_PER_PERIOD: usize = 8;
/// Maximum character count of a review question (T1).
pub(crate) const MAX_REVIEW_QUESTION_CHARS: usize = 200;
/// Maximum number of stored training materials (T1).
pub(crate) const MAX_TRAINING_MATERIALS: usize = 500;
/// Maximum character count of a training material title (T1).
pub(crate) const MAX_MATERIAL_TITLE_CHARS: usize = 200;
/// Maximum character count of a training material kind (T1).
pub(crate) const MAX_MATERIAL_KIND_CHARS: usize = 64;
/// Maximum character count of a training material's source or series (schema 17).
pub(crate) const MAX_MATERIAL_GROUP_CHARS: usize = 100;
/// Maximum character count of a training material location (T1).
pub(crate) const MAX_MATERIAL_LOCATION_CHARS: usize = 500;
/// Maximum UTF-8 byte length of a training material note (2 KiB, T1).
pub(crate) const MAX_MATERIAL_NOTE_BYTES: usize = 2 * 1024;
/// Maximum number of stored training session notes (T1).
pub(crate) const MAX_TRAINING_SESSION_NOTES: usize = 20_000;
/// Minimum duration in minutes for a training session note (T1).
pub(crate) const MIN_SESSION_MINUTES: u32 = 1;
/// Maximum duration in minutes for a training session note (24 hours, T1).
pub(crate) const MAX_SESSION_MINUTES: u32 = 1_440;
/// Maximum UTF-8 byte length of a training session note text (2 KiB, T1).
pub(crate) const MAX_SESSION_TEXT_BYTES: usize = 2 * 1024;
/// Maximum items returned in a single training list page (T1).
pub(crate) const MAX_TRAINING_PAGE_LIMIT: u32 = 100;
/// Maximum number of stored training review records, written or skipped (T1).
pub(crate) const MAX_TRAINING_REVIEWS: usize = 1_000;
/// Maximum UTF-8 byte length of each review answer (4 KiB, T1).
pub(crate) const MAX_REVIEW_ANSWER_BYTES: usize = 4 * 1024;
/// Maximum number of rating lines per monthly review (T1).
pub(crate) const MAX_REVIEW_RATING_LINES: usize = 6;
/// Maximum character count of a rating line label (T1).
pub(crate) const MAX_REVIEW_RATING_LABEL_CHARS: usize = 64;
/// Maximum numeric value of a rating line (0..=4,000, T1).
pub(crate) const MAX_REVIEW_RATING_VALUE: u32 = 4_000;
/// Maximum UTF-8 byte length of the stored versioned facts document (16 KiB, T1).
pub(crate) const MAX_REVIEW_FACTS_BYTES: usize = 16 * 1024;
/// Maximum number of earlier monthly reviews returned for rating history (T6).
pub(crate) const MAX_EARLIER_MONTHLY_RATINGS: u32 = 6;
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
    /// The referenced entry, game note, mistake category, training material, session note, or review id does not exist.
    NotFound,
    /// A notebook capacity limit was reached (5,000 entries, 5,000 game notes, 16 mistake categories, 500 materials, 20,000 session notes, or 1,000 reviews).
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

/// The spaced-repetition state of a lesson's schedule (ts-fsrs `State`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum LessonReviewState {
    New,
    Learning,
    Review,
    Relearning,
}

impl LessonReviewState {
    fn as_str(self) -> &'static str {
        match self {
            Self::New => "new",
            Self::Learning => "learning",
            Self::Review => "review",
            Self::Relearning => "relearning",
        }
    }

    fn parse(value: &str) -> Option<Self> {
        match value {
            "new" => Some(Self::New),
            "learning" => Some(Self::Learning),
            "review" => Some(Self::Review),
            "relearning" => Some(Self::Relearning),
            _ => None,
        }
    }
}

/// A lesson's schedule as lesson training rated it last (schema 16). Times are epoch
/// milliseconds, like every other notebook time.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LessonReview {
    pub(crate) due: f64,
    pub(crate) stability: f64,
    pub(crate) difficulty: f64,
    pub(crate) elapsed_days: u32,
    pub(crate) scheduled_days: u32,
    pub(crate) reps: u32,
    pub(crate) lapses: u32,
    pub(crate) state: LessonReviewState,
    pub(crate) last_review: Option<f64>,
    /// When this schedule was stored; the [`EditBase`] of the next rating.
    pub(crate) updated_at: f64,
}

/// A schedule the renderer computed for one lesson.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RecordLessonReviewInput {
    pub(crate) entry_id: String,
    pub(crate) due: f64,
    pub(crate) stability: f64,
    pub(crate) difficulty: f64,
    pub(crate) elapsed_days: u32,
    pub(crate) scheduled_days: u32,
    pub(crate) reps: u32,
    pub(crate) lapses: u32,
    pub(crate) state: LessonReviewState,
    pub(crate) last_review: Option<f64>,
}

/// One trainable lesson and its schedule (`None` until it was first rated).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LessonTrainingItem {
    pub(crate) entry: NotebookEntry,
    pub(crate) review: Option<LessonReview>,
}

/// Every lesson lesson training can show, with the groups they belong to.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LessonTrainingItems {
    pub(crate) items: Vec<LessonTrainingItem>,
    pub(crate) groups: Vec<String>,
}

/// The largest time a schedule may carry: year 9999 in epoch milliseconds.
const MAX_LESSON_REVIEW_TIME_MS: f64 = 253_402_300_799_999.0;
/// Upper bound for FSRS stability (days) and difficulty (1..10 in ts-fsrs, bounded loosely).
const MAX_LESSON_REVIEW_STABILITY: f64 = 1_000_000.0;
const MAX_LESSON_REVIEW_DIFFICULTY: f64 = 100.0;

/// What a player's editor loaded before it saves (f-20261211-05). A player's save replaces the
/// whole item, so without this a write the Coach, an import or another window made after the load
/// would be lost without notice.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum EditBase {
    /// The editor loaded the item as stored at this `updatedAt`.
    Loaded {
        #[serde(rename = "updatedAt")]
        updated_at: f64,
    },
    /// The editor found no stored item (a game without a note, no training plan yet).
    Nothing,
    /// The player was told the item changed meanwhile and saves their version anyway.
    Replace,
}

/// Refuses a player's save with [`NotebookError::Conflict`] when the stored item is no longer the
/// one the editor loaded. `stored_updated_at` is the item's current `updatedAt`, `None` when there
/// is none. Callers run it inside the same `run_db` operation as the write, so no other writer can
/// come between the check and the write.
pub(super) fn ensure_edit_base(
    base: EditBase,
    stored_updated_at: Option<f64>,
) -> Result<(), StoreOpError<NotebookError>> {
    let unchanged = match base {
        EditBase::Replace => true,
        EditBase::Nothing => stored_updated_at.is_none(),
        EditBase::Loaded { updated_at } => stored_updated_at == Some(updated_at),
    };
    if unchanged {
        Ok(())
    } else {
        Err(StoreOpError::Domain(NotebookError::Conflict))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum NotebookEntryKind {
    Principle,
    Lesson,
    Note,
    CoachNote,
    Procedure,
}

impl NotebookEntryKind {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Principle => "principle",
            Self::Lesson => "lesson",
            Self::Note => "note",
            Self::CoachNote => "coachNote",
            Self::Procedure => "procedure",
        }
    }

    fn from_db(value: &str) -> Result<Self, rusqlite::Error> {
        match value {
            "principle" => Ok(Self::Principle),
            "lesson" => Ok(Self::Lesson),
            "note" => Ok(Self::Note),
            "coachNote" => Ok(Self::CoachNote),
            "procedure" => Ok(Self::Procedure),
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

/// Who currently owns an entry: `User` (the default; after any user action) or `Coach` (written by
/// the Coach — including a Coach-written lesson — and not yet changed by the user) (C2).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum NotebookEntryWriter {
    #[default]
    User,
    Coach,
}

impl NotebookEntryWriter {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::User => "user",
            Self::Coach => "coach",
        }
    }

    fn from_db(value: &str) -> Result<Self, rusqlite::Error> {
        match value {
            "user" => Ok(Self::User),
            "coach" => Ok(Self::Coach),
            other => Err(rusqlite::Error::FromSqlConversionFailure(
                2,
                rusqlite::types::Type::Text,
                Box::new(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    format!("unexpected notebook entry writer: {other}"),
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
    pub(crate) writer: NotebookEntryWriter,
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
    /// A lesson's board picture: the id of a photo in the content-addressed photo store.
    pub(crate) picture_id: Option<String>,
    /// The Coach changed this entry the player wrote, and the player has not touched it since
    /// (step 21: `CoachChangeId` set on a `user` entry).
    pub(crate) coach_changed: bool,
    /// When to use a procedure (required on that kind; `None` on every other kind).
    pub(crate) when_to_use: Option<String>,
    /// Stored game origin of a lesson (the game-note triple plus a label snapshot and White).
    pub(crate) source_id: Option<String>,
    pub(crate) content_id: Option<String>,
    pub(crate) row_number_hint: Option<u32>,
    pub(crate) origin_label: Option<String>,
    pub(crate) origin_white: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NotebookKindCounts {
    pub(crate) principles: u32,
    pub(crate) lessons: u32,
    pub(crate) notes: u32,
    pub(crate) coach_notes: u32,
    pub(crate) game_notes: u32,
    pub(crate) procedures: u32,
}

/// Kind of store change recorded in `CoachChanges` (C2).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum CoachChangeAction {
    Written,
    Changed,
    Archived,
    /// A training item the Coach deleted (area 3); `PreviousRow` holds it for undo.
    Deleted,
}

impl CoachChangeAction {
    fn as_str(self) -> &'static str {
        match self {
            Self::Written => "written",
            Self::Changed => "changed",
            Self::Archived => "archived",
            Self::Deleted => "deleted",
        }
    }

    fn from_db(value: &str) -> Result<Self, rusqlite::Error> {
        match value {
            "written" => Ok(Self::Written),
            "changed" => Ok(Self::Changed),
            "archived" => Ok(Self::Archived),
            "deleted" => Ok(Self::Deleted),
            other => Err(rusqlite::Error::FromSqlConversionFailure(
                3,
                rusqlite::types::Type::Text,
                Box::new(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    format!("unexpected coach change action: {other}"),
                )),
            )),
        }
    }
}

/// What a Coach change log record changed (C2; step 18 adds the profile, whose `entry_id` is the
/// field's name).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum CoachChangeKind {
    Principle,
    Lesson,
    Note,
    CoachNote,
    Profile,
    /// A training material the Coach created (step 21); `entry_id` is the material's id.
    Material,
    /// A game note (Coach write access, area 1); `entry_id` is the note's analysis key.
    GameNote,
    /// The Coach's comments and variations in a stored game (area 2); `entry_id` names the game
    /// by its source and, in a plain database, its id.
    GameComment,
    /// The training plan (area 3); `entry_id` is `plan`.
    Plan,
    /// A calendar task (area 3); `entry_id` is the task's id.
    Task,
    /// A calendar date (area 3); `entry_id` is the date's id.
    Event,
    /// A logged training session (area 3); `entry_id` is the session note's id.
    SessionNote,
    /// A weekly or monthly review (area 3); `entry_id` is the review's id.
    Review,
    /// A procedure (title, when-to-use, body) under Profile Coach notes.
    Procedure,
}

impl CoachChangeKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::Principle => "principle",
            Self::Lesson => "lesson",
            Self::Note => "note",
            Self::CoachNote => "coachNote",
            Self::Profile => "profile",
            Self::Material => "material",
            Self::GameNote => "gameNote",
            Self::GameComment => "gameComment",
            Self::Plan => "plan",
            Self::Task => "task",
            Self::Event => "event",
            Self::SessionNote => "sessionNote",
            Self::Review => "review",
            Self::Procedure => "procedure",
        }
    }

    fn from_db(value: &str) -> Result<Self, rusqlite::Error> {
        match value {
            "principle" => Ok(Self::Principle),
            "lesson" => Ok(Self::Lesson),
            "note" => Ok(Self::Note),
            "coachNote" => Ok(Self::CoachNote),
            "profile" => Ok(Self::Profile),
            "material" => Ok(Self::Material),
            "gameNote" => Ok(Self::GameNote),
            "gameComment" => Ok(Self::GameComment),
            "plan" => Ok(Self::Plan),
            "task" => Ok(Self::Task),
            "event" => Ok(Self::Event),
            "sessionNote" => Ok(Self::SessionNote),
            "review" => Ok(Self::Review),
            "procedure" => Ok(Self::Procedure),
            other => Err(rusqlite::Error::FromSqlConversionFailure(
                5,
                rusqlite::types::Type::Text,
                Box::new(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    format!("unexpected coach change kind: {other}"),
                )),
            )),
        }
    }

    /// The change kind of a notebook entry the Coach changed (step 21: a lesson the player wrote
    /// may be changed, never written).
    fn of_entry(kind: NotebookEntryKind) -> Self {
        match kind {
            NotebookEntryKind::Principle => Self::Principle,
            NotebookEntryKind::Lesson => Self::Lesson,
            NotebookEntryKind::Note => Self::Note,
            NotebookEntryKind::CoachNote => Self::CoachNote,
            NotebookEntryKind::Procedure => Self::Procedure,
        }
    }
}

/// One record from the Coach's change log (C2, C7).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CoachChangeRecord {
    pub(crate) id: String,
    pub(crate) changed_at: f64,
    pub(crate) turn_id: String,
    pub(crate) action: CoachChangeAction,
    pub(crate) entry_id: String,
    pub(crate) entry_kind: CoachChangeKind,
    pub(crate) entry_title: String,
    /// The day a training item falls on (area 3): a task's or session's day, a date's first day,
    /// a review's first day; read from the item, or from the snapshot of a deleted one.
    pub(crate) entry_date: Option<String>,
    pub(crate) undone: bool,
    pub(crate) can_undo: bool,
}

/// Lesson fields [`NotebookStore::coach_write_entry`] already resolved (FEN, origin). A Coach
/// change applies the same fields through [`CoachChangeEntryInput`], not this struct.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct CoachLessonFields {
    pub(crate) source: Option<String>,
    pub(crate) position_fen: Option<String>,
    pub(crate) orientation: Option<BoardOrientation>,
    pub(crate) line_san: Vec<String>,
    pub(crate) source_id: Option<String>,
    pub(crate) content_id: Option<String>,
    pub(crate) row_number_hint: Option<u32>,
    pub(crate) origin_label: Option<String>,
    pub(crate) origin_white: Option<String>,
    /// The stored photo the lesson shows as its picture.
    pub(crate) picture_id: Option<String>,
}

/// An active lesson as the Coach's picture tools compare it with a board.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct LessonBoards {
    pub(crate) id: String,
    pub(crate) title: String,
    pub(crate) position_fen: Option<String>,
    /// [`lesson_line_positions`]: none for a lesson without a position.
    pub(crate) positions: Vec<String>,
    pub(crate) picture_id: Option<String>,
}

/// Input for [`NotebookStore::coach_write_entry`] (C2, C4).
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct CoachWriteEntryInput {
    pub(crate) turn_id: String,
    pub(crate) kind: NotebookEntryKind,
    pub(crate) title: String,
    pub(crate) body: String,
    pub(crate) group: Option<String>,
    pub(crate) when_to_use: Option<String>,
    pub(crate) lesson: CoachLessonFields,
}

impl Default for CoachWriteEntryInput {
    fn default() -> Self {
        Self {
            turn_id: String::new(),
            kind: NotebookEntryKind::CoachNote,
            title: String::new(),
            body: String::new(),
            group: None,
            when_to_use: None,
            lesson: CoachLessonFields::default(),
        }
    }
}

/// Input for [`NotebookStore::coach_change_entry`] (C2, C4).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct CoachChangeEntryInput {
    pub(crate) turn_id: String,
    pub(crate) id: String,
    pub(crate) title: String,
    pub(crate) body: String,
    /// `None` keeps the entry's group; an empty text removes it (step 21).
    pub(crate) group: Option<String>,
    /// Required on a procedure (same bounds as create); refused on every other kind when sent.
    pub(crate) when_to_use: Option<String>,
    /// `None` keeps the stored source; `Some("")` removes it; any other text replaces it.
    pub(crate) source: Option<String>,
    /// `None` keeps the stored position; `Some` replaces it (empty text clears it).
    pub(crate) position_fen: Option<String>,
    pub(crate) orientation: Option<BoardOrientation>,
    /// `None` keeps the stored line; `Some` replaces it.
    pub(crate) line_san: Option<Vec<String>>,
    /// Remove a stored origin (`change_note` `origin: "none"`).
    pub(crate) clear_origin: bool,
    /// Replace the stored origin when `Some`.
    pub(crate) origin: Option<CoachLessonOrigin>,
}

/// Origin triple plus snapshots a Coach write already resolved.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct CoachLessonOrigin {
    pub(crate) source_id: String,
    pub(crate) content_id: String,
    pub(crate) row_number_hint: u32,
    pub(crate) origin_label: Option<String>,
    pub(crate) origin_white: Option<String>,
}

/// Why the store refused a Coach change or archive of an entry (step 21, D), so the Coach can
/// name the reason.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum CoachEntryRefusal {
    /// The entry is archived.
    Archived,
    /// A principle in focus: the focus is the player's, so the Coach does not archive it.
    InFocus,
}

/// The answer to a Coach change or archive of an entry (step 21, D).
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum CoachEntryOutcome {
    Done(Box<NotebookEntry>),
    Refused(CoachEntryRefusal),
}

#[cfg(test)]
impl CoachEntryOutcome {
    /// The entry of a change the store did; panics on a refusal.
    pub(crate) fn done(self) -> NotebookEntry {
        match self {
            Self::Done(entry) => *entry,
            Self::Refused(refusal) => panic!("refused: {refusal:?}"),
        }
    }
}

/// Input for [`NotebookStore::coach_create_material`] (step 21, C): the area is already resolved to
/// its identifier.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct CoachCreateMaterialInput {
    pub(crate) turn_id: String,
    pub(crate) title: String,
    pub(crate) kind: Option<String>,
    pub(crate) area_id: Option<String>,
    pub(crate) note: String,
    pub(crate) source: Option<String>,
    pub(crate) series: Option<String>,
    pub(crate) status: Option<TrainingMaterialStatus>,
}

/// A training material the Coach created, with the change that records it (step 21, C).
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct CoachCreatedMaterial {
    pub(crate) material: TrainingMaterial,
    pub(crate) change_id: String,
}

/// One line of the notebook map (step 21, B): how many active entries of a kind carry a group, or
/// no group (`None`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct NotebookMapGroup {
    pub(crate) kind: NotebookEntryKind,
    pub(crate) group: Option<String>,
    pub(crate) count: u32,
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
    /// A lesson's board picture (a photo store id); `None` for every other kind. Required on the
    /// wire like the TypeScript type says (`deserialize_with` keeps serde from defaulting an absent
    /// `Option` to `None`).
    #[serde(deserialize_with = "Option::deserialize")]
    pub(crate) picture_id: Option<String>,
    /// When to use a procedure; required for that kind, `None` for every other kind.
    pub(crate) when_to_use: Option<String>,
    /// Lesson game origin (required on the wire; `None` for a new entry with no origin).
    #[serde(deserialize_with = "Option::deserialize")]
    pub(crate) source_id: Option<String>,
    #[serde(deserialize_with = "Option::deserialize")]
    pub(crate) content_id: Option<String>,
    #[serde(deserialize_with = "Option::deserialize")]
    pub(crate) row_number_hint: Option<u32>,
    #[serde(deserialize_with = "Option::deserialize")]
    pub(crate) origin_label: Option<String>,
    #[serde(deserialize_with = "Option::deserialize")]
    pub(crate) origin_white: Option<String>,
}

impl Default for CreateNotebookEntryInput {
    fn default() -> Self {
        Self {
            kind: NotebookEntryKind::Note,
            title: String::new(),
            body: String::new(),
            group: None,
            source: None,
            in_focus: false,
            position_fen: None,
            orientation: None,
            line_san: Vec::new(),
            picture_id: None,
            when_to_use: None,
            source_id: None,
            content_id: None,
            row_number_hint: None,
            origin_label: None,
            origin_white: None,
        }
    }
}

// ---------------------------------------------------------------------------
// Notes import (Coach 5a, I4 and I5): the query for entries already in the notebook and the
// one-transaction save
// ---------------------------------------------------------------------------

/// Proposals asked of [`NotebookStore::import_check`] in one call.
pub(crate) const MAX_IMPORT_CHECK_PAGE: usize = 50;
/// Entries one import may save at once (the import's own bound of 600 proposals).
pub(crate) const MAX_IMPORT_SAVE_ENTRIES: usize = 600;
/// A body is compared only when it holds at least this many characters after normalising.
pub(crate) const MIN_IMPORT_COMPARED_BODY_CHARS: usize = 20;

/// One proposal asked about: its title and body as the review holds them.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ImportCheckProposal {
    pub(crate) title: String,
    pub(crate) body: String,
}

/// Which proposals equal an entry that is not archived, and how many entries still fit.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ImportCheckResult {
    /// One flag per asked proposal, in order.
    pub(crate) in_notebook: Vec<bool>,
    /// How many entries the notebook can still take.
    pub(crate) free: u32,
}

/// One entry an import saves: what the player could have typed. A principle, a lesson or a note;
/// never a coach note or a procedure. A lesson may carry the position the player confirmed from a
/// picture of the document (plan 5c, V4), checked as every lesson's position is (`validate_lesson_fields`).
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ImportSaveEntry {
    pub(crate) kind: NotebookEntryKind,
    pub(crate) title: String,
    pub(crate) body: String,
    pub(crate) group: Option<String>,
    /// A lesson's position in the renderer's normalised form; only on a lesson.
    #[serde(default)]
    #[specta(optional)]
    pub(crate) position_fen: Option<String>,
    /// The side at the bottom of the board; only with a position.
    #[serde(default)]
    #[specta(optional)]
    pub(crate) orientation: Option<BoardOrientation>,
}

/// Lowercase with every run of white space made one space, trimmed: the import's comparison.
pub(crate) fn import_comparison_text(text: &str) -> String {
    text.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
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
    /// The lesson's board picture as it should be stored: `None` removes it. Required on the wire
    /// (`deserialize_with` keeps serde from defaulting an absent `Option` to `None`), so an absent
    /// field can never be read as "remove".
    #[serde(deserialize_with = "Option::deserialize")]
    pub(crate) picture_id: Option<String>,
    /// When to use a procedure as it should be stored: `None` on every other kind. Required on
    /// the wire (`deserialize_with` keeps serde from defaulting an absent `Option` to `None`).
    #[serde(deserialize_with = "Option::deserialize")]
    pub(crate) when_to_use: Option<String>,
    /// Lesson game origin as it should be stored. Required on the wire so a full-replace update
    /// cannot silently drop an origin.
    #[serde(deserialize_with = "Option::deserialize")]
    pub(crate) source_id: Option<String>,
    #[serde(deserialize_with = "Option::deserialize")]
    pub(crate) content_id: Option<String>,
    #[serde(deserialize_with = "Option::deserialize")]
    pub(crate) row_number_hint: Option<u32>,
    #[serde(deserialize_with = "Option::deserialize")]
    pub(crate) origin_label: Option<String>,
    #[serde(deserialize_with = "Option::deserialize")]
    pub(crate) origin_white: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MistakeCategory {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) sort_order: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GameNoteTakeaway {
    pub(crate) id: String,
    pub(crate) moves_before: Option<u32>,
    pub(crate) position_fen: Option<String>,
    pub(crate) move_san: Option<String>,
    pub(crate) move_label: Option<String>,
    pub(crate) category_id: Option<String>,
    pub(crate) text: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SaveGameNoteTakeawayInput {
    pub(crate) moves_before: Option<u32>,
    pub(crate) position_fen: Option<String>,
    pub(crate) move_san: Option<String>,
    pub(crate) move_label: Option<String>,
    pub(crate) category_id: Option<String>,
    pub(crate) text: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GameNotePrincipleMark {
    pub(crate) principle_id: String,
    pub(crate) principle_title: String,
    pub(crate) kept: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GameNote {
    pub(crate) analysis_key: String,
    pub(crate) white: String,
    pub(crate) black: String,
    pub(crate) date: String,
    pub(crate) date_key: Option<String>,
    pub(crate) result: String,
    pub(crate) event: String,
    pub(crate) mainline_plies: u32,
    pub(crate) start_fen: String,
    pub(crate) orientation: BoardOrientation,
    pub(crate) mainline_san: Vec<String>,
    pub(crate) conclusion: String,
    pub(crate) principle_marks: Vec<GameNotePrincipleMark>,
    pub(crate) takeaways: Vec<GameNoteTakeaway>,
    pub(crate) created_at: f64,
    pub(crate) updated_at: f64,
    /// Who wrote the note: the Coach until the player saves it (schema 10).
    pub(crate) writer: NotebookEntryWriter,
    /// The player's note carries a Coach change the player has not saved over (schema 10).
    pub(crate) coach_changed: bool,
    /// Optional origin of the stored Library or database game (schema 13). All three are set
    /// together, or all are absent. Older `PreviousGameNote` snapshots omit them.
    #[serde(default)]
    pub(crate) source_id: Option<String>,
    #[serde(default)]
    pub(crate) content_id: Option<String>,
    #[serde(default)]
    pub(crate) row_number_hint: Option<u32>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SaveGameNoteInput {
    pub(crate) analysis_key: String,
    pub(crate) white: String,
    pub(crate) black: String,
    pub(crate) date: String,
    pub(crate) date_key: Option<String>,
    pub(crate) result: String,
    pub(crate) event: String,
    pub(crate) mainline_plies: u32,
    pub(crate) start_fen: String,
    pub(crate) orientation: BoardOrientation,
    pub(crate) mainline_san: Vec<String>,
    pub(crate) conclusion: String,
    pub(crate) principle_marks: Vec<GameNotePrincipleMark>,
    pub(crate) takeaways: Vec<SaveGameNoteTakeawayInput>,
    /// Optional origin of the stored Library or database game. All three or none; a partial
    /// triple is `InvalidInput`. Omitted on IPC by serde default.
    #[serde(default)]
    pub(crate) source_id: Option<String>,
    #[serde(default)]
    pub(crate) content_id: Option<String>,
    #[serde(default)]
    pub(crate) row_number_hint: Option<u32>,
    /// The class of the game's time control; `None` when it states none, which keeps a stored one.
    #[serde(default)]
    #[specta(optional)]
    pub(crate) time_class: Option<ReviewTimeClass>,
}

/// What an import's save stored (Coach 5b, H3): the notes saved, and the notes left out because
/// their analysis key has a note by now or came twice in the save.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GameNotesSaveResult {
    pub(crate) saved: u32,
    pub(crate) left_out: u32,
}

/// What a tracking-sheet import's save did: notes created for games without one, notes merged
/// into, and notes the merge left as they were because they already held everything.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GameNotesImportResult {
    pub(crate) created: u32,
    pub(crate) merged: u32,
    pub(crate) unchanged: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GameNoteListQuery {
    pub(crate) include_archived: bool,
    pub(crate) search: Option<String>,
    /// Only notes with at least one takeaway of this kind of mistake (the filter in the tally summary).
    #[serde(default)]
    pub(crate) category_id: Option<String>,
    pub(crate) limit: u32,
    pub(crate) offset: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GameNoteListResult {
    pub(crate) notes: Vec<GameNote>,
    pub(crate) total: u32,
    pub(crate) counts: NotebookKindCounts,
    pub(crate) categories: Vec<MistakeCategory>,
    pub(crate) latest_backup_date: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum MistakeTallyWindow {
    Last10,
    Last30,
    All,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MistakeTallyRow {
    pub(crate) analysis_key: String,
    pub(crate) white: String,
    pub(crate) black: String,
    pub(crate) date: String,
    pub(crate) category_counts: Vec<u32>,
    pub(crate) uncategorized_count: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MistakeTally {
    pub(crate) window: MistakeTallyWindow,
    /// The time classes the player has game notes for, whatever the filter.
    pub(crate) time_classes: Vec<ReviewTimeClass>,
    pub(crate) total_notes_in_window: u32,
    pub(crate) categories: Vec<MistakeCategory>,
    pub(crate) category_totals: Vec<u32>,
    pub(crate) uncategorized_total: u32,
    pub(crate) rows: Vec<MistakeTallyRow>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PrincipleFocusCount {
    pub(crate) principle_id: String,
    pub(crate) kept: u32,
    pub(crate) rated: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrainingArea {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) weekly_target_minutes: Option<u32>,
    pub(crate) sort_order: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrainingReviewQuestion {
    pub(crate) id: String,
    pub(crate) text: String,
    pub(crate) sort_order: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrainingPlan {
    pub(crate) goal: String,
    pub(crate) note: String,
    pub(crate) first_weekday: u8,
    pub(crate) areas: Vec<TrainingArea>,
    pub(crate) weekly_questions: Vec<TrainingReviewQuestion>,
    pub(crate) monthly_questions: Vec<TrainingReviewQuestion>,
    pub(crate) created_at: f64,
    pub(crate) updated_at: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrainingPlanState {
    pub(crate) plan: Option<TrainingPlan>,
    pub(crate) setup_dismissed: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SaveTrainingAreaInput {
    pub(crate) id: Option<String>,
    pub(crate) name: String,
    pub(crate) weekly_target_minutes: Option<u32>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SaveTrainingPlanInput {
    pub(crate) goal: String,
    pub(crate) note: String,
    pub(crate) first_weekday: u8,
    pub(crate) areas: Vec<SaveTrainingAreaInput>,
    pub(crate) weekly_questions: Vec<String>,
    pub(crate) monthly_questions: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrainingMaterial {
    pub(crate) id: String,
    pub(crate) title: String,
    pub(crate) kind: Option<String>,
    pub(crate) area_id: Option<String>,
    pub(crate) location: Option<String>,
    pub(crate) note: String,
    /// Where the material comes from, such as a course platform, a publisher or an author.
    pub(crate) source: Option<String>,
    /// The series within the source (or on its own) the material belongs to.
    pub(crate) series: Option<String>,
    /// `None` until the player or the Coach gives one.
    pub(crate) status: Option<TrainingMaterialStatus>,
    pub(crate) created_at: f64,
    pub(crate) updated_at: f64,
}

/// What a training material is to the player right now (schema 17). Nothing changes it by itself:
/// the player or, for the player, the Coach sets it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum TrainingMaterialStatus {
    /// The player works through it now.
    Active,
    /// The player has it and is not working through it.
    Library,
    Completed,
}

impl TrainingMaterialStatus {
    pub(crate) fn as_db(self) -> &'static str {
        match self {
            Self::Active => "active",
            Self::Library => "library",
            Self::Completed => "completed",
        }
    }

    /// The status `raw` names; `None` for any other text.
    pub(crate) fn parse(raw: &str) -> Option<Self> {
        match raw {
            "active" => Some(Self::Active),
            "library" => Some(Self::Library),
            "completed" => Some(Self::Completed),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrainingMaterialListQuery {
    pub(crate) include_completed: bool,
    pub(crate) limit: u32,
    pub(crate) offset: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrainingMaterialListResult {
    pub(crate) materials: Vec<TrainingMaterial>,
    pub(crate) total: u32,
    pub(crate) kinds: Vec<String>,
    pub(crate) areas: Vec<TrainingArea>,
    /// The attached files of the returned materials (Coach step 6), filled by the command.
    pub(crate) files: Vec<MaterialFileInfo>,
    /// Whether the store for attached files could not be read; `files` is then empty.
    pub(crate) files_unavailable: bool,
}

/// Time logged with one material over all time (step 3c): only native code reads it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct MaterialTime {
    pub(crate) material_id: String,
    pub(crate) minutes: u64,
    pub(crate) sessions: u32,
    /// Date (`YYYY-MM-DD`) of the newest logged training with this material.
    pub(crate) last_date: String,
}

/// The time logged per material (step 3c).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct MaterialTotals {
    /// One entry per material with logged training: a session note or a ticked task with minutes
    /// (at most `MAX_TRAINING_MATERIALS`).
    pub(crate) by_material: Vec<MaterialTime>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CreateTrainingMaterialInput {
    pub(crate) title: String,
    pub(crate) kind: Option<String>,
    pub(crate) area_id: Option<String>,
    pub(crate) location: Option<String>,
    pub(crate) note: String,
    pub(crate) source: Option<String>,
    pub(crate) series: Option<String>,
    pub(crate) status: Option<TrainingMaterialStatus>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpdateTrainingMaterialInput {
    pub(crate) id: String,
    pub(crate) title: String,
    pub(crate) kind: Option<String>,
    pub(crate) area_id: Option<String>,
    pub(crate) location: Option<String>,
    pub(crate) note: String,
    pub(crate) source: Option<String>,
    pub(crate) series: Option<String>,
    pub(crate) status: Option<TrainingMaterialStatus>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrainingSessionNote {
    pub(crate) id: String,
    pub(crate) date: String,
    pub(crate) minutes: u32,
    pub(crate) area_id: Option<String>,
    pub(crate) area_name: Option<String>,
    pub(crate) material_id: Option<String>,
    pub(crate) material_title: Option<String>,
    pub(crate) text: String,
    /// The Coach logged this session and the player has not changed it since (area 3).
    pub(crate) coach_written: bool,
    pub(crate) created_at: f64,
    pub(crate) updated_at: f64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrainingSessionNoteListQuery {
    pub(crate) start_date: Option<String>,
    pub(crate) end_date: Option<String>,
    pub(crate) limit: u32,
    pub(crate) offset: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrainingSessionNoteListResult {
    pub(crate) notes: Vec<TrainingSessionNote>,
    pub(crate) total: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CreateTrainingSessionNoteInput {
    pub(crate) date: String,
    pub(crate) minutes: u32,
    pub(crate) area_id: Option<String>,
    pub(crate) material_id: Option<String>,
    pub(crate) text: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpdateTrainingSessionNoteInput {
    pub(crate) id: String,
    pub(crate) date: String,
    pub(crate) minutes: u32,
    pub(crate) area_id: Option<String>,
    pub(crate) material_id: Option<String>,
    pub(crate) text: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrainingMinutesSummaryQuery {
    pub(crate) start_date: String,
    pub(crate) end_date: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrainingAreaMinutes {
    pub(crate) area_id: String,
    pub(crate) minutes: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrainingMinutesSummary {
    pub(crate) by_area: Vec<TrainingAreaMinutes>,
    pub(crate) without_area_minutes: u32,
    pub(crate) total_minutes: u32,
    pub(crate) session_count: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum TrainingReviewPeriodKind {
    Week,
    Month,
}

impl TrainingReviewPeriodKind {
    pub(crate) fn as_db(self) -> &'static str {
        match self {
            Self::Week => "week",
            Self::Month => "month",
        }
    }

    fn from_db(raw: &str) -> rusqlite::Result<Self> {
        match raw {
            "week" => Ok(Self::Week),
            "month" => Ok(Self::Month),
            other => Err(rusqlite::Error::FromSqlConversionFailure(
                0,
                rusqlite::types::Type::Text,
                format!("unknown training review period kind: {other}").into(),
            )),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrainingReviewAnswer {
    pub(crate) question: String,
    pub(crate) answer: String,
    /// Who wrote the answer (area 3): the Coach's saved answer stays marked until the player
    /// edits it. Absent in every review stored before, which reads as the player's.
    #[serde(default)]
    pub(crate) writer: NotebookEntryWriter,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrainingReviewRatingLine {
    pub(crate) label: String,
    pub(crate) value: u32,
    /// Who entered the value (area 3); absent reads as the player's.
    #[serde(default)]
    pub(crate) writer: NotebookEntryWriter,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrainingReview {
    pub(crate) id: String,
    pub(crate) period_kind: TrainingReviewPeriodKind,
    pub(crate) start_date: String,
    pub(crate) end_date: String,
    pub(crate) answers: Vec<TrainingReviewAnswer>,
    pub(crate) ratings: Vec<TrainingReviewRatingLine>,
    pub(crate) facts_json: Option<String>,
    pub(crate) created_at: f64,
    pub(crate) updated_at: f64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrainingReviewOfferFactsQuery {
    pub(crate) week_start_date: String,
    pub(crate) week_end_date: String,
    pub(crate) month_start_date: String,
    pub(crate) month_end_date: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrainingReviewOfferFacts {
    pub(crate) plan_exists: bool,
    pub(crate) first_weekday: u8,
    pub(crate) newest_weekly_end_date: Option<String>,
    pub(crate) newest_monthly_end_date: Option<String>,
    pub(crate) has_week_session_note: bool,
    pub(crate) has_month_session_note: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CreateTrainingReviewInput {
    pub(crate) period_kind: TrainingReviewPeriodKind,
    pub(crate) start_date: String,
    pub(crate) end_date: String,
    pub(crate) answers: Vec<TrainingReviewAnswer>,
    pub(crate) ratings: Vec<TrainingReviewRatingLine>,
    pub(crate) facts_json: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SkipTrainingReviewInput {
    pub(crate) period_kind: TrainingReviewPeriodKind,
    pub(crate) start_date: String,
    pub(crate) end_date: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpdateTrainingReviewInput {
    pub(crate) id: String,
    pub(crate) answers: Vec<TrainingReviewAnswer>,
    pub(crate) ratings: Vec<TrainingReviewRatingLine>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrainingReviewListQuery {
    pub(crate) limit: u32,
    pub(crate) offset: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrainingReviewListResult {
    pub(crate) reviews: Vec<TrainingReview>,
    pub(crate) total: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EarlierMonthlyRatings {
    pub(crate) start_date: String,
    pub(crate) end_date: String,
    pub(crate) ratings: Vec<TrainingReviewRatingLine>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GameNoteFactsQuery {
    pub(crate) start_date_key: String,
    pub(crate) end_date_key: String,
    /// Only notes of games of these time classes; none is every note.
    pub(crate) time_classes: Vec<ReviewTimeClass>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GameNoteFactsCategoryCount {
    pub(crate) category_id: Option<String>,
    pub(crate) category_name: Option<String>,
    pub(crate) count: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GameNoteFactsSummary {
    pub(crate) note_count: u32,
    pub(crate) takeaways_by_category: Vec<GameNoteFactsCategoryCount>,
    pub(crate) principles_kept: u32,
    pub(crate) principles_broken: u32,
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

    pub(crate) async fn get_entry(
        self: &Arc<Self>,
        id: String,
    ) -> Result<Option<NotebookEntry>, NotebookError> {
        validate_id(&id)?;
        self.run_db("get_entry", move |open, _max_entries, _cancel| {
            Ok(fetch_entry_by_id(&open.connection, &id)?)
        })
        .await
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

            let counts = count_notebook_kinds(conn, query.include_archived, search_param, cancel)?;
            let total = match query.kind {
                NotebookEntryKind::Principle => counts.principles,
                NotebookEntryKind::Lesson => counts.lessons,
                NotebookEntryKind::Note => counts.notes,
                NotebookEntryKind::CoachNote => counts.coach_notes,
                NotebookEntryKind::Procedure => counts.procedures,
            };

            let focus_count: u32 = conn.query_row(
                "SELECT COUNT(*) FROM Entries \
                 WHERE Kind = 'principle' AND Archived = 0 AND InFocus = 1",
                [],
                |row| row.get(0),
            )?;

            let mut entries = Vec::new();
            {
                let sql = format!(
                    "SELECT {ENTRY_SELECT_COLUMNS} \
                     FROM Entries \
                     WHERE Kind = ?1 \
                       AND (?2 = 1 OR Archived = 0) \
                       AND (?3 IS NULL OR INSTR(SearchText, ?3) > 0) \
                     ORDER BY InFocus DESC, (GroupName IS NOT NULL) ASC, LOWER(COALESCE(GroupName, '')) ASC, GroupName ASC, UpdatedAt DESC, Id ASC \
                     LIMIT ?4 OFFSET ?5"
                );
                let mut stmt = conn.prepare(&sql)?;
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
                counts,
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
        let picture_id = validate_picture_id(input.kind, input.picture_id)?;
        let when_to_use = validate_when_to_use(input.kind, input.when_to_use)?;
        let origin = validate_lesson_origin(
            input.kind,
            input.source_id,
            input.content_id,
            input.row_number_hint,
            input.origin_label,
            input.origin_white,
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
        let search_text = build_search_text(
            &title,
            &input.body,
            group.as_deref(),
            source.as_deref(),
            when_to_use.as_deref(),
        );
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
                    PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt, PictureId, \
                    WhenToUse, OriginSourceId, OriginContentId, OriginRowNumberHint, OriginLabel, \
                    OriginWhite \
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, \
                    ?16, ?17, ?18, ?19, ?20)",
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
                    picture_id.as_deref(),
                    when_to_use.as_deref(),
                    origin.source_id.as_deref(),
                    origin.content_id.as_deref(),
                    origin.row_number_hint,
                    origin.origin_label.as_deref(),
                    origin.origin_white.as_deref(),
                ],
            )?;
            let entry = fetch_entry_by_id(&tx, &id)?
                .ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
            tx.commit()?;
            Ok(entry)
        })
        .await
    }

    /// Which of `proposals` equal an entry that is not archived, by title or by a body of at least
    /// [`MIN_IMPORT_COMPARED_BODY_CHARS`] characters, compared without regard to case and to runs
    /// of white space; and how many entries the notebook can still take (Coach 5a, I4).
    pub(crate) async fn import_check(
        self: &Arc<Self>,
        proposals: Vec<ImportCheckProposal>,
    ) -> Result<ImportCheckResult, NotebookError> {
        if proposals.len() > MAX_IMPORT_CHECK_PAGE {
            return Err(NotebookError::InvalidInput);
        }
        for proposal in &proposals {
            if proposal.title.chars().count() > MAX_TITLE_CHARS {
                return Err(NotebookError::InvalidInput);
            }
            validate_body(&proposal.body)?;
        }
        self.run_db("import_check", move |open, max_entries, cancel| {
            let conn = &open.connection;
            let total: i64 =
                conn.query_row("SELECT COUNT(*) FROM Entries", [], |row| row.get(0))?;
            let mut titles = std::collections::HashSet::new();
            let mut bodies = std::collections::HashSet::new();
            {
                let mut stmt =
                    conn.prepare("SELECT Title, Body FROM Entries WHERE Archived = 0")?;
                let rows = stmt.query_map([], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })?;
                for row in rows {
                    if cancel.is_cancelled() {
                        return Err(StoreOpError::Cancelled);
                    }
                    let (title, body) = row?;
                    titles.insert(import_comparison_text(&title));
                    let body = import_comparison_text(&body);
                    if body.chars().count() >= MIN_IMPORT_COMPARED_BODY_CHARS {
                        bodies.insert(body);
                    }
                }
            }
            let in_notebook = proposals
                .iter()
                .map(|proposal| {
                    let title = import_comparison_text(&proposal.title);
                    let body = import_comparison_text(&proposal.body);
                    (!title.is_empty() && titles.contains(&title))
                        || (body.chars().count() >= MIN_IMPORT_COMPARED_BODY_CHARS
                            && bodies.contains(&body))
                })
                .collect();
            let free = (max_entries as i64 - total).max(0);
            Ok(ImportCheckResult {
                in_notebook,
                free: u32::try_from(free).unwrap_or(u32::MAX),
            })
        })
        .await
    }

    /// Stores every entry of an import in one transaction, as entries the user wrote, each with
    /// `source` (Coach 5a, I5). Every entry is checked against the notebook's bounds first; when one
    /// is refused or the notebook would pass its capacity (`Full`), nothing is stored.
    pub(crate) async fn import_save(
        self: &Arc<Self>,
        entries: Vec<ImportSaveEntry>,
        source: String,
    ) -> Result<u32, NotebookError> {
        if entries.is_empty() || entries.len() > MAX_IMPORT_SAVE_ENTRIES {
            return Err(NotebookError::InvalidInput);
        }
        let source = validate_optional_short(&Some(source), MAX_SOURCE_CHARS)?
            .ok_or(NotebookError::InvalidInput)?;
        let mut rows = Vec::with_capacity(entries.len());
        for entry in entries {
            if entry.kind == NotebookEntryKind::CoachNote
                || entry.kind == NotebookEntryKind::Procedure
            {
                return Err(NotebookError::InvalidInput);
            }
            let title = validate_title(&entry.title)?;
            validate_body(&entry.body)?;
            let group = validate_optional_short(&entry.group, MAX_GROUP_CHARS)?;
            let lesson =
                validate_lesson_fields(entry.kind, &entry.position_fen, entry.orientation, &[])?;
            let search_text =
                build_search_text(&title, &entry.body, group.as_deref(), Some(&source), None);
            rows.push((entry.kind, title, entry.body, group, lesson, search_text));
        }
        let now = self.now_ms();
        let today = self.local_now().date();
        self.run_db("import_save", move |open, max_entries, cancel| {
            let count: i64 =
                open.connection
                    .query_row("SELECT COUNT(*) FROM Entries", [], |row| row.get(0))?;
            if count + rows.len() as i64 > max_entries as i64 {
                return Err(StoreOpError::Domain(NotebookError::Full));
            }
            maybe_run_daily_backup(open, today, cancel);
            let tx = open.connection.unchecked_transaction()?;
            for (kind, title, body, group, lesson, search_text) in &rows {
                if cancel.is_cancelled() {
                    return Err(StoreOpError::Cancelled);
                }
                tx.execute(
                    "INSERT INTO Entries ( \
                        Id, Kind, Title, Body, GroupName, Source, InFocus, Archived, \
                        PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt \
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, 0, ?7, ?8, NULL, ?9, ?10, ?11)",
                    params![
                        Uuid::new_v4().to_string(),
                        kind.as_str(),
                        title,
                        body,
                        group.as_deref(),
                        &source,
                        lesson.position_fen.as_deref(),
                        lesson.orientation.map(BoardOrientation::as_pgn),
                        search_text,
                        now,
                        now,
                    ],
                )?;
            }
            tx.commit()?;
            Ok(u32::try_from(rows.len()).unwrap_or(u32::MAX))
        })
        .await
    }

    /// `base` is the entry as the player's dialog loaded it ([`ensure_edit_base`]).
    pub(crate) async fn update_entry(
        self: &Arc<Self>,
        input: UpdateNotebookEntryInput,
        base: EditBase,
    ) -> Result<NotebookEntry, NotebookError> {
        validate_id(&input.id)?;
        let title = validate_title(&input.title)?;
        validate_body(&input.body)?;
        let group = validate_optional_short(&input.group, MAX_GROUP_CHARS)?;
        let source = validate_optional_short(&input.source, MAX_SOURCE_CHARS)?;

        let now = self.now_ms();
        let today = self.local_now().date();
        let id = input.id;
        let body = input.body;
        let in_focus = input.in_focus;
        let raw_position_fen = input.position_fen;
        let raw_orientation = input.orientation;
        let raw_line_san = input.line_san;
        let raw_picture_id = input.picture_id;
        let raw_when_to_use = input.when_to_use;
        let raw_source_id = input.source_id;
        let raw_content_id = input.content_id;
        let raw_row_number_hint = input.row_number_hint;
        let raw_origin_label = input.origin_label;
        let raw_origin_white = input.origin_white;

        self.run_db("update_entry", move |open, _max_entries, cancel| {
            let existing = fetch_entry_by_id(&open.connection, &id)?
                .ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
            ensure_edit_base(base, Some(existing.updated_at))?;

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
            let picture_id =
                validate_picture_id(existing.kind, raw_picture_id).map_err(StoreOpError::Domain)?;
            let when_to_use = validate_when_to_use(existing.kind, raw_when_to_use)
                .map_err(StoreOpError::Domain)?;
            let origin = validate_lesson_origin(
                existing.kind,
                raw_source_id,
                raw_content_id,
                raw_row_number_hint,
                raw_origin_label,
                raw_origin_white,
            )
            .map_err(StoreOpError::Domain)?;
            let search_text = build_search_text(
                &title,
                &body,
                group.as_deref(),
                source.as_deref(),
                when_to_use.as_deref(),
            );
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
                 SET Writer = 'user', CoachChangeId = NULL, Title = ?1, Body = ?2, GroupName = ?3, \
                     Source = ?4, InFocus = ?5, \
                     PositionFen = ?6, Orientation = ?7, LineSan = ?8, SearchText = ?9, UpdatedAt = ?10, \
                     PictureId = ?11, WhenToUse = ?12, OriginSourceId = ?13, OriginContentId = ?14, \
                     OriginRowNumberHint = ?15, OriginLabel = ?16, OriginWhite = ?17 \
                 WHERE Id = ?18",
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
                    picture_id.as_deref(),
                    when_to_use.as_deref(),
                    origin.source_id.as_deref(),
                    origin.content_id.as_deref(),
                    origin.row_number_hint,
                    origin.origin_label.as_deref(),
                    origin.origin_white.as_deref(),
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
                "UPDATE Entries SET Writer = 'user', CoachChangeId = NULL, Archived = ?1, InFocus = ?2, \
                 UpdatedAt = ?3 WHERE Id = ?4",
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
                "UPDATE Entries SET Writer = 'user', CoachChangeId = NULL, InFocus = ?1, UpdatedAt = ?2 \
                 WHERE Id = ?3",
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

            let tx = open.connection.unchecked_transaction()?;
            if !delete_entry_row(&tx, &id)? {
                return Err(StoreOpError::Domain(NotebookError::NotFound));
            }
            tx.commit()?;
            Ok(())
        })
        .await
    }

    /// Every non-archived lesson with a position, with its schedule, and their groups (lesson
    /// training). Bounded by [`MAX_ENTRIES`].
    pub(crate) async fn lesson_training_items(
        self: &Arc<Self>,
    ) -> Result<LessonTrainingItems, NotebookError> {
        self.run_db(
            "lesson_training_items",
            move |open, _max_entries, cancel| {
                let conn = &open.connection;
                let mut items = Vec::new();
                let sql = format!(
                    "SELECT {ENTRY_SELECT_COLUMNS} FROM Entries \
                 WHERE Kind = 'lesson' AND Archived = 0 AND PositionFen IS NOT NULL \
                 ORDER BY CreatedAt ASC, Id ASC"
                );
                let mut stmt = conn.prepare(&sql)?;
                let rows = stmt.query_map([], row_to_entry)?;
                for row in rows {
                    if cancel.is_cancelled() {
                        return Err(StoreOpError::Cancelled);
                    }
                    let entry = row?;
                    let review = fetch_lesson_review(conn, &entry.id)?;
                    items.push(LessonTrainingItem { entry, review });
                }
                let mut groups: Vec<String> = items
                    .iter()
                    .filter_map(|item| item.entry.group.clone())
                    .collect();
                groups.sort_by(|a, b| a.to_lowercase().cmp(&b.to_lowercase()).then(a.cmp(b)));
                groups.dedup();
                Ok(LessonTrainingItems { items, groups })
            },
        )
        .await
    }

    /// Stores the schedule lesson training computed for a lesson. `base` is the schedule it was
    /// computed from ([`EditBase::Nothing`] for a lesson never rated), so two windows rating the
    /// same lesson cannot overwrite each other silently.
    pub(crate) async fn record_lesson_review(
        self: &Arc<Self>,
        input: RecordLessonReviewInput,
        base: EditBase,
    ) -> Result<LessonReview, NotebookError> {
        validate_id(&input.entry_id)?;
        validate_lesson_review(&input)?;
        let now = self.now_ms();
        let today = self.local_now().date();

        self.run_db("record_lesson_review", move |open, _max_entries, cancel| {
            let entry = fetch_entry_by_id(&open.connection, &input.entry_id)?
                .ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
            if entry.kind != NotebookEntryKind::Lesson {
                return Err(StoreOpError::Domain(NotebookError::NotFound));
            }
            let stored = fetch_lesson_review(&open.connection, &input.entry_id)?;
            ensure_edit_base(base, stored.as_ref().map(|review| review.updated_at))?;

            maybe_run_daily_backup(open, today, cancel);

            // A rating in the same millisecond as the stored one still moves `UpdatedAt`, so
            // the next rating's base names exactly this write.
            let updated_at = match stored {
                Some(ref review) if review.updated_at >= now as f64 => review.updated_at + 1.0,
                _ => now as f64,
            };
            let tx = open.connection.unchecked_transaction()?;
            tx.execute(
                "INSERT INTO LessonReviews ( \
                    EntryId, Due, Stability, Difficulty, ElapsedDays, ScheduledDays, Reps, \
                    Lapses, State, LastReview, UpdatedAt \
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11) \
                 ON CONFLICT(EntryId) DO UPDATE SET \
                    Due = excluded.Due, Stability = excluded.Stability, \
                    Difficulty = excluded.Difficulty, ElapsedDays = excluded.ElapsedDays, \
                    ScheduledDays = excluded.ScheduledDays, Reps = excluded.Reps, \
                    Lapses = excluded.Lapses, State = excluded.State, \
                    LastReview = excluded.LastReview, UpdatedAt = excluded.UpdatedAt",
                params![
                    &input.entry_id,
                    input.due,
                    input.stability,
                    input.difficulty,
                    input.elapsed_days,
                    input.scheduled_days,
                    input.reps,
                    input.lapses,
                    input.state.as_str(),
                    input.last_review,
                    updated_at,
                ],
            )?;
            let saved = fetch_lesson_review(&tx, &input.entry_id)?
                .ok_or(StoreOpError::Domain(NotebookError::Storage))?;
            tx.commit()?;
            Ok(saved)
        })
        .await
    }

    /// Reads every entry and game note from the notebook and builds the Markdown export document (N5, G5).
    #[cfg(test)]
    pub(crate) async fn export_markdown(self: &Arc<Self>) -> Result<String, NotebookError> {
        self.export_markdown_with_files(None).await
    }

    /// The export with one "File:" line per material that has an attached file (Coach step 6, F7):
    /// `files` holds the file summaries, `None` when the file store could not be read (the line is
    /// then left out). The file's text is never part of the export (D9).
    pub(crate) async fn export_markdown_with_files(
        self: &Arc<Self>,
        files: Option<HashMap<String, MaterialFileInfo>>,
    ) -> Result<String, NotebookError> {
        let local_day = self.local_day();
        self.run_db("export_markdown", move |open, _max_entries, cancel| {
            let mut entries = Vec::new();
            {
                let sql = format!(
                    "SELECT {ENTRY_SELECT_COLUMNS} \
                     FROM Entries \
                     ORDER BY Archived ASC, InFocus DESC, (GroupName IS NOT NULL) ASC, \
                              LOWER(COALESCE(GroupName, '')) ASC, GroupName ASC, UpdatedAt DESC, Id ASC"
                );
                let mut stmt = open.connection.prepare(&sql)?;
                let rows = stmt.query_map([], row_to_entry)?;
                for row in rows {
                    if cancel.is_cancelled() {
                        return Err(StoreOpError::Cancelled);
                    }
                    entries.push(row?);
                }
            }

            let categories = fetch_all_mistake_categories(&open.connection, cancel)?;
            let mut game_note_keys = Vec::new();
            {
                let mut stmt = open.connection.prepare(
                    "SELECT AnalysisKey FROM GameNotes \
                     ORDER BY (DateKey IS NULL) ASC, DateKey DESC, UpdatedAt DESC, AnalysisKey ASC",
                )?;
                let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
                for row in rows {
                    if cancel.is_cancelled() {
                        return Err(StoreOpError::Cancelled);
                    }
                    game_note_keys.push(row?);
                }
            }

            let mut game_notes = Vec::with_capacity(game_note_keys.len());
            for key in &game_note_keys {
                if cancel.is_cancelled() {
                    return Err(StoreOpError::Cancelled);
                }
                if let Some(note) = fetch_game_note_by_key(&open.connection, key, cancel)? {
                    game_notes.push(note);
                }
            }

            let training_plan = fetch_training_plan(&open.connection, cancel)?;

            let mut materials = Vec::new();
            {
                let mut stmt = open.connection.prepare(&format!(
                    "SELECT {MATERIAL_COLUMNS} FROM TrainingMaterials ORDER BY {MATERIAL_ORDER}"
                ))?;
                let rows = stmt.query_map([], row_to_material)?;
                for row in rows {
                    if cancel.is_cancelled() {
                        return Err(StoreOpError::Cancelled);
                    }
                    materials.push(row?);
                }
            }

            let mut session_notes = Vec::new();
            {
                let mut stmt = open.connection.prepare(
                    "SELECT s.Id, s.Date, s.Minutes, s.AreaId, a.Name, s.MaterialId, m.Title, s.Text, s.CreatedAt, s.UpdatedAt, s.Writer \
                     FROM TrainingSessionNotes s \
                     LEFT JOIN TrainingAreas a ON a.Id = s.AreaId \
                     LEFT JOIN TrainingMaterials m ON m.Id = s.MaterialId \
                     ORDER BY s.Date DESC, s.CreatedAt DESC, s.Id ASC",
                )?;
                let rows = stmt.query_map([], row_to_session_note)?;
                for row in rows {
                    if cancel.is_cancelled() {
                        return Err(StoreOpError::Cancelled);
                    }
                    session_notes.push(row?);
                }
            }

            let mut reviews = Vec::new();
            {
                let mut stmt = open.connection.prepare(
                    "SELECT PeriodKind, StartDate, EndDate, AnswersJson, RatingsJson, FactsJson \
                     FROM TrainingReviews \
                     WHERE Skipped = 0 \
                     ORDER BY EndDate DESC, StartDate DESC, CreatedAt DESC, Id ASC",
                )?;
                let rows = stmt.query_map([], row_to_export_training_review)?;
                for row in rows {
                    if cancel.is_cancelled() {
                        return Err(StoreOpError::Cancelled);
                    }
                    reviews.push(row?);
                }
            }

            let (events, tasks) = calendar::read_all_for_export(&open.connection, cancel)?;
            let mut markdown = build_notebook_markdown(
                &entries,
                &game_notes,
                &categories,
                training_plan.as_ref(),
                &materials,
                files.as_ref(),
                &session_notes,
                &reviews,
                local_day.as_ref(),
            );
            calendar::append_markdown_calendar(&mut markdown, &events, &tasks);
            Ok(markdown)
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
        write_markdown(markdown).map_err(|error| map_native_export_error("markdown", error))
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
            ) -> Result<Option<BoundConnection<Connection>>, RecoveryInstallError>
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
                    Ok(maybe_connection) => {
                        inner.open = maybe_connection.map(|connection| OpenNotebook {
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
                    .map(Some)
                    .map_err(RecoveryInstallError::Storage)
            },
        )
        .await
    }

    // -----------------------------------------------------------------------
    // Mistake categories (G3)
    // -----------------------------------------------------------------------

    pub(crate) async fn list_mistake_categories(
        self: &Arc<Self>,
        default_names: Vec<String>,
    ) -> Result<Vec<MistakeCategory>, NotebookError> {
        let validated_defaults = validate_default_category_names(&default_names)?;
        let today = self.local_now().date();

        self.run_db(
            "list_mistake_categories",
            move |open, _max_entries, cancel| {
                let seeded: bool = open
                    .connection
                    .query_row(
                        "SELECT Value FROM NotebookMeta WHERE Key = ?1",
                        params![META_DEFAULT_CATEGORIES_SEEDED],
                        |row| row.get::<_, String>(0),
                    )
                    .optional()?
                    .is_some();

                if !seeded {
                    if validated_defaults.is_empty() {
                        return Err(StoreOpError::Domain(NotebookError::InvalidInput));
                    }
                    maybe_run_daily_backup(open, today, cancel);
                    let tx = open.connection.unchecked_transaction()?;
                    let existing_count: i64 =
                        tx.query_row("SELECT COUNT(*) FROM MistakeCategories", [], |row| {
                            row.get(0)
                        })?;
                    if existing_count == 0 {
                        for (index, (name, name_lower)) in validated_defaults.iter().enumerate() {
                            let id = Uuid::new_v4().to_string();
                            tx.execute(
                                "INSERT INTO MistakeCategories (Id, Name, NameLower, SortOrder) \
                                 VALUES (?1, ?2, ?3, ?4)",
                                params![&id, name, name_lower, index as i64],
                            )?;
                        }
                    }
                    tx.execute(
                        "INSERT OR REPLACE INTO NotebookMeta (Key, Value) VALUES (?1, '1')",
                        params![META_DEFAULT_CATEGORIES_SEEDED],
                    )?;
                    tx.commit()?;
                }

                fetch_all_mistake_categories(&open.connection, cancel)
            },
        )
        .await
    }

    pub(crate) async fn create_mistake_category(
        self: &Arc<Self>,
        name: String,
    ) -> Result<MistakeCategory, NotebookError> {
        let validated = validate_category_name(&name)?;
        let name_lower = validated.to_lowercase();
        let id = Uuid::new_v4().to_string();
        let today = self.local_now().date();

        self.run_db(
            "create_mistake_category",
            move |open, _max_entries, cancel| {
                let count: i64 = open.connection.query_row(
                    "SELECT COUNT(*) FROM MistakeCategories",
                    [],
                    |row| row.get(0),
                )?;
                if count >= MAX_MISTAKE_CATEGORIES as i64 {
                    return Err(StoreOpError::Domain(NotebookError::Full));
                }
                let duplicate: bool = open
                    .connection
                    .query_row(
                        "SELECT 1 FROM MistakeCategories WHERE NameLower = ?1",
                        params![&name_lower],
                        |_| Ok(true),
                    )
                    .optional()?
                    .unwrap_or(false);
                if duplicate {
                    return Err(StoreOpError::Domain(NotebookError::InvalidInput));
                }

                maybe_run_daily_backup(open, today, cancel);

                let tx = open.connection.unchecked_transaction()?;
                let next_order: i64 = tx.query_row(
                    "SELECT COALESCE(MAX(SortOrder), -1) + 1 FROM MistakeCategories",
                    [],
                    |row| row.get(0),
                )?;
                tx.execute(
                    "INSERT INTO MistakeCategories (Id, Name, NameLower, SortOrder) \
                     VALUES (?1, ?2, ?3, ?4)",
                    params![&id, &validated, &name_lower, next_order],
                )?;
                tx.execute(
                    "INSERT OR IGNORE INTO NotebookMeta (Key, Value) VALUES (?1, '1')",
                    params![META_DEFAULT_CATEGORIES_SEEDED],
                )?;
                tx.commit()?;

                Ok(MistakeCategory {
                    id,
                    name: validated,
                    sort_order: next_order.max(0) as u32,
                })
            },
        )
        .await
    }

    pub(crate) async fn rename_mistake_category(
        self: &Arc<Self>,
        id: String,
        name: String,
    ) -> Result<MistakeCategory, NotebookError> {
        validate_id(&id)?;
        let validated = validate_category_name(&name)?;
        let name_lower = validated.to_lowercase();
        let today = self.local_now().date();

        self.run_db(
            "rename_mistake_category",
            move |open, _max_entries, cancel| {
                let existing_order: Option<i64> = open
                    .connection
                    .query_row(
                        "SELECT SortOrder FROM MistakeCategories WHERE Id = ?1",
                        params![&id],
                        |row| row.get(0),
                    )
                    .optional()?;
                let Some(sort_order) = existing_order else {
                    return Err(StoreOpError::Domain(NotebookError::NotFound));
                };

                let duplicate: bool = open
                    .connection
                    .query_row(
                        "SELECT 1 FROM MistakeCategories WHERE NameLower = ?1 AND Id != ?2",
                        params![&name_lower, &id],
                        |_| Ok(true),
                    )
                    .optional()?
                    .unwrap_or(false);
                if duplicate {
                    return Err(StoreOpError::Domain(NotebookError::InvalidInput));
                }

                maybe_run_daily_backup(open, today, cancel);

                let tx = open.connection.unchecked_transaction()?;
                tx.execute(
                    "UPDATE MistakeCategories SET Name = ?1, NameLower = ?2 WHERE Id = ?3",
                    params![&validated, &name_lower, &id],
                )?;
                tx.commit()?;

                Ok(MistakeCategory {
                    id,
                    name: validated,
                    sort_order: sort_order.max(0) as u32,
                })
            },
        )
        .await
    }

    pub(crate) async fn reorder_mistake_categories(
        self: &Arc<Self>,
        ids: Vec<String>,
    ) -> Result<Vec<MistakeCategory>, NotebookError> {
        if ids.is_empty() || ids.len() > MAX_MISTAKE_CATEGORIES {
            return Err(NotebookError::InvalidInput);
        }
        let mut seen = std::collections::HashSet::with_capacity(ids.len());
        for id in &ids {
            validate_id(id)?;
            if !seen.insert(id.as_str()) {
                return Err(NotebookError::InvalidInput);
            }
        }
        let today = self.local_now().date();

        self.run_db(
            "reorder_mistake_categories",
            move |open, _max_entries, cancel| {
                let existing = fetch_all_mistake_categories(&open.connection, cancel)?;
                let existing_ids: std::collections::HashSet<&str> =
                    existing.iter().map(|c| c.id.as_str()).collect();
                for id in &ids {
                    if !existing_ids.contains(id.as_str()) {
                        return Err(StoreOpError::Domain(NotebookError::NotFound));
                    }
                }
                if ids.len() != existing.len() {
                    return Err(StoreOpError::Domain(NotebookError::InvalidInput));
                }

                maybe_run_daily_backup(open, today, cancel);

                let tx = open.connection.unchecked_transaction()?;
                for (index, id) in ids.iter().enumerate() {
                    tx.execute(
                        "UPDATE MistakeCategories SET SortOrder = ?1 WHERE Id = ?2",
                        params![index as i64, id],
                    )?;
                }
                tx.commit()?;

                fetch_all_mistake_categories(&open.connection, cancel)
            },
        )
        .await
    }

    pub(crate) async fn delete_mistake_category(
        self: &Arc<Self>,
        id: String,
    ) -> Result<(), NotebookError> {
        validate_id(&id)?;
        let today = self.local_now().date();

        self.run_db(
            "delete_mistake_category",
            move |open, _max_entries, cancel| {
                let exists: bool = open
                    .connection
                    .query_row(
                        "SELECT 1 FROM MistakeCategories WHERE Id = ?1",
                        params![&id],
                        |_| Ok(true),
                    )
                    .optional()?
                    .unwrap_or(false);
                if !exists {
                    return Err(StoreOpError::Domain(NotebookError::NotFound));
                }

                maybe_run_daily_backup(open, today, cancel);

                let tx = open.connection.unchecked_transaction()?;
                tx.execute(
                    "UPDATE GameNoteTakeaways SET CategoryId = NULL WHERE CategoryId = ?1",
                    params![&id],
                )?;
                let affected =
                    tx.execute("DELETE FROM MistakeCategories WHERE Id = ?1", params![&id])?;
                if affected == 0 {
                    return Err(StoreOpError::Domain(NotebookError::NotFound));
                }
                tx.commit()?;
                Ok(())
            },
        )
        .await
    }

    // -----------------------------------------------------------------------
    // Game notes (G2, G4)
    // -----------------------------------------------------------------------

    pub(crate) async fn get_game_note(
        self: &Arc<Self>,
        analysis_key: String,
    ) -> Result<Option<GameNote>, NotebookError> {
        if !is_valid_sha256_hex(&analysis_key) {
            return Err(NotebookError::InvalidInput);
        }

        self.run_db("get_game_note", move |open, _max_entries, cancel| {
            fetch_game_note_by_key(&open.connection, &analysis_key, cancel)
        })
        .await
    }

    /// The analysis keys of every game note (at most [`MAX_GAME_NOTES`]), for a search of the
    /// games with or without a note (area 1).
    pub(crate) async fn game_note_keys(
        self: &Arc<Self>,
    ) -> Result<std::collections::HashSet<String>, NotebookError> {
        self.run_db("game_note_keys", move |open, _max_entries, cancel| {
            let mut stmt = open
                .connection
                .prepare("SELECT AnalysisKey FROM GameNotes LIMIT ?1")?;
            let rows = stmt.query_map(params![MAX_GAME_NOTES as i64], |row| row.get(0))?;
            let mut keys = std::collections::HashSet::new();
            for row in rows {
                if cancel.is_cancelled() {
                    return Err(StoreOpError::Cancelled);
                }
                keys.insert(row?);
            }
            Ok(keys)
        })
        .await
    }

    /// Which of `analysis_keys` have a game note, in their order (Coach 5b, H1): at most
    /// [`MAX_GAME_NOTE_EXISTS_KEYS`] keys, each a SHA-256 hex digest.
    pub(crate) async fn game_notes_exist(
        self: &Arc<Self>,
        analysis_keys: Vec<String>,
    ) -> Result<Vec<bool>, NotebookError> {
        if analysis_keys.len() > MAX_GAME_NOTE_EXISTS_KEYS
            || analysis_keys.iter().any(|key| !is_valid_sha256_hex(key))
        {
            return Err(NotebookError::InvalidInput);
        }
        self.run_db("game_notes_exist", move |open, _max_entries, cancel| {
            let mut stmt = open
                .connection
                .prepare("SELECT 1 FROM GameNotes WHERE AnalysisKey = ?1")?;
            let mut exists = Vec::with_capacity(analysis_keys.len());
            for key in &analysis_keys {
                if cancel.is_cancelled() {
                    return Err(StoreOpError::Cancelled);
                }
                exists.push(stmt.exists(params![key])?);
            }
            Ok(exists)
        })
        .await
    }

    /// Stores the notes of an import in one transaction (Coach 5b, H3), each as a note from the
    /// board is stored. A note whose analysis key has a note by now, or that repeats a key of
    /// this save, is left out and counted, so an existing note is never overwritten. Any other
    /// refusal (a note outside the bounds, an unknown kind of mistake, the notebook full) stores
    /// nothing.
    pub(crate) async fn save_game_notes(
        self: &Arc<Self>,
        inputs: Vec<SaveGameNoteInput>,
    ) -> Result<GameNotesSaveResult, NotebookError> {
        if inputs.is_empty() || inputs.len() > MAX_GAME_NOTES_PER_SAVE {
            return Err(NotebookError::InvalidInput);
        }
        let notes = inputs
            .into_iter()
            .map(validate_game_note_input)
            .collect::<Result<Vec<_>, _>>()?;
        let max_game_notes = self.max_game_notes;
        let now = self.now_ms();
        let today = self.local_now().date();

        self.run_db("save_game_notes", move |open, _max_entries, cancel| {
            let mut keys = std::collections::HashSet::with_capacity(notes.len());
            let mut fresh = Vec::with_capacity(notes.len());
            let mut left_out = 0u32;
            {
                let mut exists = open
                    .connection
                    .prepare("SELECT 1 FROM GameNotes WHERE AnalysisKey = ?1")?;
                for note in &notes {
                    if !keys.insert(note.analysis_key.as_str())
                        || exists.exists(params![&note.analysis_key])?
                    {
                        left_out = left_out.saturating_add(1);
                    } else {
                        fresh.push(note);
                    }
                }
            }
            let saved = u32::try_from(fresh.len()).unwrap_or(u32::MAX);
            if fresh.is_empty() {
                return Ok(GameNotesSaveResult { saved, left_out });
            }
            {
                let mut category = open
                    .connection
                    .prepare("SELECT 1 FROM MistakeCategories WHERE Id = ?1")?;
                for takeaway in fresh.iter().flat_map(|note| &note.takeaways) {
                    if let Some(id) = takeaway.category_id.as_deref() {
                        if !category.exists(params![id])? {
                            return Err(StoreOpError::Domain(NotebookError::InvalidInput));
                        }
                    }
                }
            }
            let count: i64 =
                open.connection
                    .query_row("SELECT COUNT(*) FROM GameNotes", [], |row| row.get(0))?;
            if count + fresh.len() as i64 > max_game_notes as i64 {
                return Err(StoreOpError::Domain(NotebookError::Full));
            }

            maybe_run_daily_backup(open, today, cancel);

            let tx = open.connection.unchecked_transaction()?;
            for note in fresh {
                if cancel.is_cancelled() {
                    return Err(StoreOpError::Cancelled);
                }
                write_game_note(&tx, note, now, now, GameNoteOwner::PLAYER)?;
            }
            tx.commit()?;
            Ok(GameNotesSaveResult { saved, left_out })
        })
        .await
    }

    /// Stores the notes of a tracking-sheet import in one transaction (O4). Each input carries the
    /// game and only the sheet's conclusion and takeaways: no principle marks and no kinds of
    /// mistake (`InvalidInput` otherwise, as for a key that comes twice). A game without a note
    /// gets the input as its note; a game with one gets the input merged into the note as stored
    /// at this moment ([`merge_into_note`]), its marks, kinds of mistake, game fields and
    /// creation time kept. A merge that changes nothing writes nothing. A refusal (bounds, the
    /// notebook full) stores nothing.
    pub(crate) async fn import_game_notes(
        self: &Arc<Self>,
        inputs: Vec<SaveGameNoteInput>,
    ) -> Result<GameNotesImportResult, NotebookError> {
        if inputs.is_empty() || inputs.len() > MAX_GAME_NOTES_PER_SAVE {
            return Err(NotebookError::InvalidInput);
        }
        let notes = inputs
            .into_iter()
            .map(validate_game_note_input)
            .collect::<Result<Vec<_>, _>>()?;
        let mut keys = std::collections::HashSet::with_capacity(notes.len());
        for note in &notes {
            if !note.principle_marks.is_empty()
                || note.takeaways.iter().any(|t| t.category_id.is_some())
                || !keys.insert(note.analysis_key.clone())
            {
                return Err(NotebookError::InvalidInput);
            }
        }
        let max_game_notes = self.max_game_notes;
        let now = self.now_ms();
        let today = self.local_now().date();

        self.run_db("import_game_notes", move |open, _max_entries, cancel| {
            maybe_run_daily_backup(open, today, cancel);
            let tx = open.connection.unchecked_transaction()?;
            let mut result = GameNotesImportResult {
                created: 0,
                merged: 0,
                unchanged: 0,
            };
            let mut writes: Vec<(ValidatedGameNote, i64)> = Vec::with_capacity(notes.len());
            for note in notes {
                if cancel.is_cancelled() {
                    return Err(StoreOpError::Cancelled);
                }
                match fetch_game_note_by_key(&tx, &note.analysis_key, cancel)? {
                    None => {
                        result.created = result.created.saturating_add(1);
                        writes.push((note, now));
                    }
                    Some(stored) => match merge_into_note(stored, note) {
                        Some((merged, created_at)) => {
                            result.merged = result.merged.saturating_add(1);
                            writes.push((merged, created_at));
                        }
                        None => result.unchanged = result.unchanged.saturating_add(1),
                    },
                }
            }
            let count: i64 =
                tx.query_row("SELECT COUNT(*) FROM GameNotes", [], |row| row.get(0))?;
            if count + i64::from(result.created) > max_game_notes as i64 {
                return Err(StoreOpError::Domain(NotebookError::Full));
            }
            for (note, created_at) in &writes {
                if cancel.is_cancelled() {
                    return Err(StoreOpError::Cancelled);
                }
                write_game_note(&tx, note, *created_at, now, GameNoteOwner::PLAYER)?;
            }
            tx.commit()?;
            Ok(result)
        })
        .await
    }

    /// `base` is the note as the player's dialog loaded it, [`EditBase::Nothing`] for a game that
    /// had none ([`ensure_edit_base`]).
    pub(crate) async fn save_game_note(
        self: &Arc<Self>,
        input: SaveGameNoteInput,
        base: EditBase,
    ) -> Result<GameNote, NotebookError> {
        let mut validated = validate_game_note_input(input)?;
        let max_game_notes = self.max_game_notes;
        let now = self.now_ms();
        let today = self.local_now().date();

        self.run_db("save_game_note", move |open, _max_entries, cancel| {
            let existing: Option<ExistingGameNoteRow> = open
                .connection
                .query_row(
                    "SELECT CreatedAt, UpdatedAt, OriginSourceId, OriginContentId, OriginRowNumberHint \
                     FROM GameNotes WHERE AnalysisKey = ?1",
                    params![&validated.analysis_key],
                    |row| {
                        Ok(ExistingGameNoteRow {
                            created_at: row.get(0)?,
                            updated_at: row.get(1)?,
                            source_id: row.get(2)?,
                            content_id: row.get(3)?,
                            row_number_hint: row.get(4)?,
                        })
                    },
                )
                .optional()?;
            ensure_edit_base(base, existing.as_ref().map(|row| row.updated_at as f64))?;
            let existing_created_at = existing.as_ref().map(|row| row.created_at);
            if origin_omitted(&validated) {
                if let Some(row) = existing {
                    validated.source_id = row.source_id;
                    validated.content_id = row.content_id;
                    validated.row_number_hint =
                        row.row_number_hint.and_then(|n| u32::try_from(n).ok());
                }
            }

            if existing_created_at.is_none() {
                let count: i64 =
                    open.connection
                        .query_row("SELECT COUNT(*) FROM GameNotes", [], |row| row.get(0))?;
                if count >= max_game_notes as i64 {
                    return Err(StoreOpError::Domain(NotebookError::Full));
                }
            }

            // Validate every referenced category exists (G3).
            for takeaway in &validated.takeaways {
                if let Some(cat_id) = takeaway.category_id.as_deref() {
                    let exists: bool = open
                        .connection
                        .query_row(
                            "SELECT 1 FROM MistakeCategories WHERE Id = ?1",
                            params![cat_id],
                            |_| Ok(true),
                        )
                        .optional()?
                        .unwrap_or(false);
                    if !exists {
                        return Err(StoreOpError::Domain(NotebookError::InvalidInput));
                    }
                }
            }

            maybe_run_daily_backup(open, today, cancel);

            let created_at = existing_created_at.unwrap_or(now);
            let tx = open.connection.unchecked_transaction()?;
            write_game_note(&tx, &validated, created_at, now, GameNoteOwner::PLAYER)?;
            let saved = fetch_game_note_by_key(&tx, &validated.analysis_key, cancel)?
                .ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
            tx.commit()?;
            Ok(saved)
        })
        .await
    }

    /// `base` is the note as the deleting editor loaded it ([`ensure_edit_base`]): the game note
    /// dialog deletes a note the player emptied, which must not take a Coach write made since.
    pub(crate) async fn delete_game_note(
        self: &Arc<Self>,
        analysis_key: String,
        base: EditBase,
    ) -> Result<(), NotebookError> {
        if !is_valid_sha256_hex(&analysis_key) {
            return Err(NotebookError::InvalidInput);
        }
        let today = self.local_now().date();

        self.run_db("delete_game_note", move |open, _max_entries, cancel| {
            let stored_updated_at: Option<i64> = open
                .connection
                .query_row(
                    "SELECT UpdatedAt FROM GameNotes WHERE AnalysisKey = ?1",
                    params![&analysis_key],
                    |row| row.get(0),
                )
                .optional()?;
            let Some(stored_updated_at) = stored_updated_at else {
                return Err(StoreOpError::Domain(NotebookError::NotFound));
            };
            ensure_edit_base(base, Some(stored_updated_at as f64))?;

            maybe_run_daily_backup(open, today, cancel);

            let tx = open.connection.unchecked_transaction()?;
            let affected = delete_game_note_rows(&tx, &analysis_key)?;
            if affected == 0 {
                return Err(StoreOpError::Domain(NotebookError::NotFound));
            }
            tx.commit()?;
            Ok(())
        })
        .await
    }

    pub(crate) async fn list_game_notes(
        self: &Arc<Self>,
        query: GameNoteListQuery,
    ) -> Result<GameNoteListResult, NotebookError> {
        if query.limit == 0 || query.limit > MAX_GAME_NOTES_PAGE_LIMIT {
            return Err(NotebookError::InvalidInput);
        }
        let search_lower = normalize_search(query.search.as_deref())?;
        let category_id = query.category_id;
        if let Some(id) = category_id.as_deref() {
            validate_id(id)?;
        }

        self.run_db("list_game_notes", move |open, _max_entries, cancel| {
            let conn = &open.connection;
            let search_param = search_lower.as_deref();
            let category_param = category_id.as_deref();

            let counts = count_notebook_kinds(conn, query.include_archived, search_param, cancel)?;
            // The tab keeps the search's count; the list's own total also follows the kind filter.
            let total = match category_param {
                None => counts.game_notes,
                Some(_) => conn.query_row(
                    "SELECT COUNT(*) FROM GameNotes \
                     WHERE (?1 IS NULL OR INSTR(SearchText, ?1) > 0) \
                     AND (?2 IS NULL OR EXISTS (SELECT 1 FROM GameNoteTakeaways t \
                       WHERE t.AnalysisKey = GameNotes.AnalysisKey AND t.CategoryId = ?2))",
                    params![search_param, category_param],
                    |row| row.get(0),
                )?,
            };
            let categories = fetch_all_mistake_categories(conn, cancel)?;

            let mut keys = Vec::new();
            {
                let mut stmt = conn.prepare(
                    "SELECT AnalysisKey FROM GameNotes \
                     WHERE (?1 IS NULL OR INSTR(SearchText, ?1) > 0) \
                     AND (?4 IS NULL OR EXISTS (SELECT 1 FROM GameNoteTakeaways t \
                       WHERE t.AnalysisKey = GameNotes.AnalysisKey AND t.CategoryId = ?4)) \
                     ORDER BY (DateKey IS NULL) ASC, DateKey DESC, UpdatedAt DESC, AnalysisKey ASC \
                     LIMIT ?2 OFFSET ?3",
                )?;
                let rows = stmt.query_map(
                    params![search_param, query.limit, query.offset, category_param],
                    |row| row.get::<_, String>(0),
                )?;
                for row in rows {
                    if cancel.is_cancelled() {
                        return Err(StoreOpError::Cancelled);
                    }
                    keys.push(row?);
                }
            }

            let mut notes = Vec::with_capacity(keys.len());
            for key in &keys {
                if cancel.is_cancelled() {
                    return Err(StoreOpError::Cancelled);
                }
                if let Some(note) = fetch_game_note_by_key(conn, key, cancel)? {
                    notes.push(note);
                }
            }

            let latest_backup_date =
                latest_backup_date_in(&open.coach_dir, &mut open.backups_inspect_error_logged);

            Ok(GameNoteListResult {
                notes,
                total,
                counts,
                categories,
                latest_backup_date,
            })
        })
        .await
    }

    /// Stores the time class of every note that has none and whose game's review knows it: notes
    /// from before schema 18, and games saved without a time control. Best effort: without it the
    /// statistics count such a note by its event's name.
    pub(crate) async fn fill_note_time_classes(
        self: &Arc<Self>,
        reviews: &Arc<ReviewCache>,
    ) -> Result<(), NotebookError> {
        let keys = self
            .run_db("note_time_classes_missing", |open, _max_entries, cancel| {
                let mut stmt = open
                    .connection
                    .prepare("SELECT AnalysisKey FROM GameNotes WHERE TimeClass IS NULL")?;
                let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
                let mut keys = Vec::new();
                for row in rows {
                    if cancel.is_cancelled() {
                        return Err(StoreOpError::Cancelled);
                    }
                    keys.push(row?);
                }
                Ok(keys)
            })
            .await?;
        if keys.is_empty() {
            return Ok(());
        }
        let found = match reviews.time_classes_of(keys).await {
            Ok(found) => found,
            Err(error) => {
                log::warn!("notebook: the reviews' time classes could not be read: {error:?}");
                return Ok(());
            }
        };
        if found.is_empty() {
            return Ok(());
        }
        self.run_db(
            "fill_note_time_classes",
            move |open, _max_entries, cancel| {
                let tx = open.connection.unchecked_transaction()?;
                {
                    let mut update = tx.prepare(
                        "UPDATE GameNotes SET TimeClass = ?2 \
                     WHERE AnalysisKey = ?1 AND TimeClass IS NULL",
                    )?;
                    for (key, class) in &found {
                        if cancel.is_cancelled() {
                            return Err(StoreOpError::Cancelled);
                        }
                        update.execute(params![key, class.as_str()])?;
                    }
                }
                tx.commit()?;
                Ok(())
            },
        )
        .await
    }

    pub(crate) async fn mistake_tally(
        self: &Arc<Self>,
        window: MistakeTallyWindow,
        time_classes: Vec<ReviewTimeClass>,
    ) -> Result<MistakeTally, NotebookError> {
        self.run_db("mistake_tally", move |open, _max_entries, cancel| {
            let conn = &open.connection;
            let NoteClasses {
                present,
                chosen_keys,
            } = note_classes(conn, &time_classes, cancel)?;
            let categories = fetch_all_mistake_categories(conn, cancel)?;
            let cat_count = categories.len();
            let cat_index: std::collections::HashMap<String, usize> = categories
                .iter()
                .enumerate()
                .map(|(idx, c)| (c.id.clone(), idx))
                .collect();

            // The notes counted below, for a window or a filter that leaves some out.
            let mut window_keys = std::collections::HashSet::new();
            let counts_all = window == MistakeTallyWindow::All && chosen_keys.is_none();
            let mut rows = Vec::new();
            let mut row_index = std::collections::HashMap::new();
            let mut total_notes_in_window: u32 = 0;

            let sql_limit: i64 = match window {
                MistakeTallyWindow::Last10 => 10,
                MistakeTallyWindow::Last30 => 30,
                MistakeTallyWindow::All => -1,
            };
            {
                let mut stmt = conn.prepare(
                    "SELECT AnalysisKey, White, Black, Date \
                     FROM GameNotes \
                     WHERE (?2 IS NULL OR AnalysisKey IN (SELECT value FROM json_each(?2))) \
                     ORDER BY (DateKey IS NULL) ASC, DateKey DESC, UpdatedAt DESC, AnalysisKey ASC \
                     LIMIT ?1",
                )?;
                let iter = stmt.query_map(params![sql_limit, chosen_keys], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                    ))
                })?;
                for item in iter {
                    if cancel.is_cancelled() {
                        return Err(StoreOpError::Cancelled);
                    }
                    let (analysis_key, white, black, date) = item?;
                    total_notes_in_window = total_notes_in_window.saturating_add(1);
                    if !counts_all {
                        window_keys.insert(analysis_key.clone());
                    }
                    if rows.len() < MISTAKE_TALLY_MAX_ROWS {
                        let idx = rows.len();
                        row_index.insert(analysis_key.clone(), idx);
                        rows.push(MistakeTallyRow {
                            analysis_key,
                            white,
                            black,
                            date,
                            category_counts: vec![0; cat_count],
                            uncategorized_count: 0,
                        });
                    }
                }
            }

            let mut category_totals = vec![0u32; cat_count];
            let mut uncategorized_total: u32 = 0;

            if total_notes_in_window > 0 {
                let mut stmt = conn.prepare(
                    "SELECT AnalysisKey, CategoryId, COUNT(*) \
                     FROM GameNoteTakeaways \
                     GROUP BY AnalysisKey, CategoryId",
                )?;
                let iter = stmt.query_map([], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, Option<String>>(1)?,
                        row.get::<_, u32>(2)?,
                    ))
                })?;
                for item in iter {
                    if cancel.is_cancelled() {
                        return Err(StoreOpError::Cancelled);
                    }
                    let (analysis_key, category_id, count) = item?;
                    if !counts_all && !window_keys.contains(&analysis_key) {
                        continue;
                    }
                    match category_id {
                        Some(ref cid) => {
                            if let Some(&c_idx) = cat_index.get(cid) {
                                category_totals[c_idx] =
                                    category_totals[c_idx].saturating_add(count);
                                if let Some(&r_idx) = row_index.get(&analysis_key) {
                                    rows[r_idx].category_counts[c_idx] =
                                        rows[r_idx].category_counts[c_idx].saturating_add(count);
                                }
                            }
                        }
                        None => {
                            uncategorized_total = uncategorized_total.saturating_add(count);
                            if let Some(&r_idx) = row_index.get(&analysis_key) {
                                rows[r_idx].uncategorized_count =
                                    rows[r_idx].uncategorized_count.saturating_add(count);
                            }
                        }
                    }
                }
            }

            Ok(MistakeTally {
                window,
                time_classes: present,
                total_notes_in_window,
                categories,
                category_totals,
                uncategorized_total,
                rows,
            })
        })
        .await
    }

    pub(crate) async fn principle_counts(
        self: &Arc<Self>,
        principle_ids: Vec<String>,
        time_classes: Vec<ReviewTimeClass>,
    ) -> Result<Vec<PrincipleFocusCount>, NotebookError> {
        if principle_ids.len() > MAX_PAGE_LIMIT as usize {
            return Err(NotebookError::InvalidInput);
        }
        let mut unique_ids = Vec::with_capacity(principle_ids.len());
        let mut seen = std::collections::HashSet::with_capacity(principle_ids.len());
        for id in principle_ids {
            validate_id(&id)?;
            if seen.insert(id.clone()) {
                unique_ids.push(id);
            }
        }

        if unique_ids.is_empty() {
            return Ok(Vec::new());
        }

        self.run_db("principle_counts", move |open, _max_entries, cancel| {
            let conn = &open.connection;
            let chosen_keys = note_classes(conn, &time_classes, cancel)?.chosen_keys;
            let mut stmt = conn.prepare(
                "SELECT m.Kept \
                 FROM GameNotePrincipleMarks m \
                 INNER JOIN GameNotes g ON g.AnalysisKey = m.AnalysisKey \
                 WHERE m.PrincipleId = ?1 \
                   AND (?3 IS NULL OR m.AnalysisKey IN (SELECT value FROM json_each(?3))) \
                 ORDER BY (g.DateKey IS NULL) ASC, g.DateKey DESC, g.UpdatedAt DESC, g.AnalysisKey ASC \
                 LIMIT ?2",
            )?;

            let mut out = Vec::new();
            for principle_id in unique_ids {
                if cancel.is_cancelled() {
                    return Err(StoreOpError::Cancelled);
                }
                let rows = stmt.query_map(
                    params![&principle_id, i64::from(PRINCIPLE_COUNT_WINDOW), &chosen_keys],
                    |row| row.get::<_, i32>(0),
                )?;
                let mut rated: u32 = 0;
                let mut kept: u32 = 0;
                for row in rows {
                    if cancel.is_cancelled() {
                        return Err(StoreOpError::Cancelled);
                    }
                    let flag = row?;
                    rated = rated.saturating_add(1);
                    if flag != 0 {
                        kept = kept.saturating_add(1);
                    }
                }
                if rated > 0 {
                    out.push(PrincipleFocusCount {
                        principle_id,
                        kept,
                        rated,
                    });
                }
            }
            Ok(out)
        })
        .await
    }

    // -----------------------------------------------------------------------
    // Training plan & materials (T2, T3)
    // -----------------------------------------------------------------------

    pub(crate) async fn get_training_plan(
        self: &Arc<Self>,
    ) -> Result<TrainingPlanState, NotebookError> {
        self.run_db("get_training_plan", move |open, _max_entries, cancel| {
            let conn = &open.connection;
            let plan = fetch_training_plan(conn, cancel)?;
            let setup_dismissed = conn
                .query_row(
                    "SELECT Value FROM NotebookMeta WHERE Key = ?1",
                    [META_TRAINING_SETUP_DISMISSED],
                    |row| row.get::<_, String>(0),
                )
                .optional()?
                .is_some_and(|v| v == "1");
            Ok(TrainingPlanState {
                plan,
                setup_dismissed,
            })
        })
        .await
    }

    pub(crate) async fn dismiss_training_setup(self: &Arc<Self>) -> Result<(), NotebookError> {
        let today = self.local_now().date();
        self.run_db(
            "dismiss_training_setup",
            move |open, _max_entries, cancel| {
                maybe_run_daily_backup(open, today, cancel);
                let tx = open.connection.unchecked_transaction()?;
                tx.execute(
                    "INSERT INTO NotebookMeta (Key, Value) VALUES (?1, '1') \
                 ON CONFLICT(Key) DO UPDATE SET Value = '1'",
                    [META_TRAINING_SETUP_DISMISSED],
                )?;
                tx.commit()?;
                Ok(())
            },
        )
        .await
    }

    /// `base` is the plan as the player's dialog loaded it, [`EditBase::Nothing`] when there was
    /// none ([`ensure_edit_base`]).
    pub(crate) async fn save_training_plan(
        self: &Arc<Self>,
        input: SaveTrainingPlanInput,
        base: EditBase,
    ) -> Result<TrainingPlan, NotebookError> {
        let validated = validate_training_plan_input(input)?;
        let now = self.now_ms();
        let today = self.local_now().date();

        self.run_db("save_training_plan", move |open, _max_entries, cancel| {
            let stored = fetch_training_plan(&open.connection, cancel)?;
            ensure_edit_base(base, stored.map(|plan| plan.updated_at))?;
            maybe_run_daily_backup(open, today, cancel);
            let tx = open.connection.unchecked_transaction()?;
            write_training_plan_tx(&tx, &validated, now, cancel)?;
            coach_training::mark_player_write(
                &tx,
                coach_training::OwnedTable::Plan,
                coach_training::PLAN_ENTRY_ID,
            )?;
            let plan = fetch_training_plan(&tx, cancel)?
                .ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
            tx.commit()?;
            Ok(plan)
        })
        .await
    }

    pub(crate) async fn list_materials(
        self: &Arc<Self>,
        query: TrainingMaterialListQuery,
    ) -> Result<TrainingMaterialListResult, NotebookError> {
        if query.limit == 0 || query.limit > MAX_TRAINING_PAGE_LIMIT {
            return Err(NotebookError::InvalidInput);
        }

        self.run_db("list_materials", move |open, _max_entries, cancel| {
            read_materials(
                &open.connection,
                query.include_completed,
                i64::from(query.limit),
                i64::from(query.offset),
                cancel,
            )
        })
        .await
    }

    /// Every training material (at most [`MAX_TRAINING_MATERIALS`]) in the list's order, for the
    /// Coach's briefing and its `materials` tool.
    pub(crate) async fn all_materials(
        self: &Arc<Self>,
    ) -> Result<TrainingMaterialListResult, NotebookError> {
        self.run_db("all_materials", move |open, _max_entries, cancel| {
            read_materials(
                &open.connection,
                true,
                MAX_TRAINING_MATERIALS as i64,
                0,
                cancel,
            )
        })
        .await
    }

    /// For every material with logged training (session notes and ticked tasks with minutes), the
    /// sum of minutes, the number of entries and the newest date over all
    /// time (step 3c; step 20).
    pub(crate) async fn material_totals(self: &Arc<Self>) -> Result<MaterialTotals, NotebookError> {
        self.run_db("material_totals", move |open, _max_entries, cancel| {
            let conn = &open.connection;
            let mut by_material = Vec::new();
            {
                let mut stmt = conn.prepare(
                    "SELECT MaterialId, SUM(Minutes), COUNT(*), MAX(Date) \
                     FROM TrainingLoggedMinutes \
                     WHERE MaterialId IS NOT NULL \
                     GROUP BY MaterialId \
                     ORDER BY MaterialId",
                )?;
                let rows = stmt.query_map([], |row| {
                    Ok(MaterialTime {
                        material_id: row.get(0)?,
                        minutes: row.get::<_, i64>(1)?.max(0) as u64,
                        sessions: row.get(2)?,
                        last_date: row.get(3)?,
                    })
                })?;
                for row in rows {
                    if cancel.is_cancelled() {
                        return Err(StoreOpError::Cancelled);
                    }
                    by_material.push(row?);
                }
            }
            Ok(MaterialTotals { by_material })
        })
        .await
    }

    pub(crate) async fn create_material(
        self: &Arc<Self>,
        input: CreateTrainingMaterialInput,
    ) -> Result<TrainingMaterial, NotebookError> {
        let validated = validate_material_fields(MaterialFields {
            title: input.title,
            kind: input.kind,
            area_id: input.area_id,
            location: input.location,
            note: input.note,
            source: input.source,
            series: input.series,
            status: input.status,
        })?;
        let id = Uuid::new_v4().to_string();
        let now = self.now_ms();
        let today = self.local_now().date();
        let max_materials = self.max_materials;

        self.run_db("create_material", move |open, _max_entries, cancel| {
            let count: i64 =
                open.connection
                    .query_row("SELECT COUNT(*) FROM TrainingMaterials", [], |row| {
                        row.get(0)
                    })?;
            if count >= max_materials as i64 {
                return Err(StoreOpError::Domain(NotebookError::Full));
            }
            if let Some(area_id) = &validated.0.area_id {
                ensure_training_row_exists(&open.connection, TrainingRefTable::Areas, area_id)?;
            }

            maybe_run_daily_backup(open, today, cancel);

            let tx = open.connection.unchecked_transaction()?;
            insert_material_tx(&tx, &id, &validated, now, None)?;
            let material = fetch_material_by_id(&tx, &id)?
                .ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
            tx.commit()?;
            Ok(material)
        })
        .await
    }

    /// `base` is the material as the player's dialog loaded it ([`ensure_edit_base`]).
    pub(crate) async fn update_material(
        self: &Arc<Self>,
        input: UpdateTrainingMaterialInput,
        base: EditBase,
    ) -> Result<TrainingMaterial, NotebookError> {
        validate_id(&input.id)?;
        let validated = validate_material_fields(MaterialFields {
            title: input.title,
            kind: input.kind,
            area_id: input.area_id,
            location: input.location,
            note: input.note,
            source: input.source,
            series: input.series,
            status: input.status,
        })?;
        let id = input.id;
        let now = self.now_ms();
        let today = self.local_now().date();

        self.run_db("update_material", move |open, _max_entries, cancel| {
            let stored = fetch_material_by_id(&open.connection, &id)?
                .ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
            ensure_edit_base(base, Some(stored.updated_at))?;

            maybe_run_daily_backup(open, today, cancel);

            let tx = open.connection.unchecked_transaction()?;
            update_material_tx(&tx, &id, &validated, now)?;
            coach_training::mark_player_write(&tx, coach_training::OwnedTable::Materials, &id)?;
            let material = fetch_material_by_id(&tx, &id)?
                .ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
            tx.commit()?;
            Ok(material)
        })
        .await
    }

    pub(crate) async fn set_material_status(
        self: &Arc<Self>,
        id: String,
        status: Option<TrainingMaterialStatus>,
    ) -> Result<TrainingMaterial, NotebookError> {
        validate_id(&id)?;
        let now = self.now_ms();
        let today = self.local_now().date();

        self.run_db("set_material_status", move |open, _max_entries, cancel| {
            if fetch_material_by_id(&open.connection, &id)?.is_none() {
                return Err(StoreOpError::Domain(NotebookError::NotFound));
            }

            maybe_run_daily_backup(open, today, cancel);

            let tx = open.connection.unchecked_transaction()?;
            tx.execute(
                "UPDATE TrainingMaterials SET Status = ?1, UpdatedAt = ?2 WHERE Id = ?3",
                params![status.map(TrainingMaterialStatus::as_db), now, &id],
            )?;
            coach_training::mark_player_write(&tx, coach_training::OwnedTable::Materials, &id)?;
            let material = fetch_material_by_id(&tx, &id)?
                .ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
            tx.commit()?;
            Ok(material)
        })
        .await
    }

    /// Every active lesson by either writer with its position, the positions on its line and its
    /// picture, for finding the lesson of a board the Coach read from a picture.
    pub(crate) async fn active_lesson_boards(
        self: &Arc<Self>,
    ) -> Result<Vec<LessonBoards>, NotebookError> {
        self.run_db("active_lesson_boards", move |open, _max_entries, cancel| {
            let mut stmt = open.connection.prepare(
                "SELECT Id, Title, PositionFen, LineSan, PictureId FROM Entries \
                 WHERE Kind = 'lesson' AND Archived = 0 ORDER BY CreatedAt, Id",
            )?;
            let mut rows = stmt.query([])?;
            let mut lessons = Vec::new();
            while let Some(row) = rows.next()? {
                if cancel.is_cancelled() {
                    return Err(StoreOpError::Cancelled);
                }
                let position_fen: Option<String> = row.get(2)?;
                let line: Option<String> = row.get(3)?;
                let line: Vec<String> = line
                    .iter()
                    .flat_map(|line| line.split_whitespace().map(str::to_owned))
                    .collect();
                lessons.push(LessonBoards {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    positions: position_fen
                        .as_deref()
                        .map(|fen| lesson_line_positions(fen, &line))
                        .unwrap_or_default(),
                    position_fen,
                    picture_id: row.get(4)?,
                });
            }
            Ok(lessons)
        })
        .await
    }

    /// Every training material's identifier and title (at most [`MAX_TRAINING_MATERIALS`]): for
    /// the material files' sweep and the Coach's file tools.
    pub(crate) async fn material_titles(
        self: &Arc<Self>,
    ) -> Result<HashMap<String, String>, NotebookError> {
        self.run_db("material_titles", move |open, _max_entries, cancel| {
            let mut stmt = open
                .connection
                .prepare("SELECT Id, Title FROM TrainingMaterials")?;
            let rows = stmt.query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?;
            let mut titles = HashMap::new();
            for row in rows {
                if cancel.is_cancelled() {
                    return Err(StoreOpError::Cancelled);
                }
                let (id, title) = row?;
                titles.insert(id, title);
            }
            Ok(titles)
        })
        .await
    }

    pub(crate) async fn delete_material(self: &Arc<Self>, id: String) -> Result<(), NotebookError> {
        validate_id(&id)?;
        let today = self.local_now().date();

        self.run_db("delete_material", move |open, _max_entries, cancel| {
            if fetch_material_by_id(&open.connection, &id)?.is_none() {
                return Err(StoreOpError::Domain(NotebookError::NotFound));
            }

            maybe_run_daily_backup(open, today, cancel);

            let tx = open.connection.unchecked_transaction()?;
            tx.execute(
                "UPDATE TrainingSessionNotes SET MaterialId = NULL WHERE MaterialId = ?1",
                [&id],
            )?;
            tx.execute(
                "UPDATE TrainingTasks SET MaterialId = NULL WHERE MaterialId = ?1",
                [&id],
            )?;
            tx.execute("DELETE FROM TrainingMaterials WHERE Id = ?1", [&id])?;
            tx.commit()?;
            Ok(())
        })
        .await
    }

    pub(crate) async fn list_session_notes(
        self: &Arc<Self>,
        query: TrainingSessionNoteListQuery,
    ) -> Result<TrainingSessionNoteListResult, NotebookError> {
        if query.limit == 0 || query.limit > MAX_TRAINING_PAGE_LIMIT {
            return Err(NotebookError::InvalidInput);
        }
        let start_date = match query.start_date.as_deref() {
            None => None,
            Some(raw) => Some(validate_calendar_date(raw)?),
        };
        let end_date = match query.end_date.as_deref() {
            None => None,
            Some(raw) => Some(validate_calendar_date(raw)?),
        };
        if let (Some(start), Some(end)) = (&start_date, &end_date) {
            if start > end {
                return Err(NotebookError::InvalidInput);
            }
        }
        let limit = query.limit;
        let offset = query.offset;

        self.run_db("list_session_notes", move |open, _max_entries, cancel| {
            let conn = &open.connection;
            let total: u32 = conn
                .query_row(
                    "SELECT COUNT(*) FROM TrainingSessionNotes \
                     WHERE (?1 IS NULL OR Date >= ?1) \
                       AND (?2 IS NULL OR Date <= ?2)",
                    params![start_date.as_deref(), end_date.as_deref()],
                    |row| row.get::<_, i64>(0),
                )?
                .max(0) as u32;

            let mut stmt = conn.prepare(
                "SELECT s.Id, s.Date, s.Minutes, s.AreaId, a.Name, \
                        s.MaterialId, m.Title, s.Text, s.CreatedAt, s.UpdatedAt, s.Writer \
                 FROM TrainingSessionNotes s \
                 LEFT JOIN TrainingAreas a ON a.Id = s.AreaId \
                 LEFT JOIN TrainingMaterials m ON m.Id = s.MaterialId \
                 WHERE (?1 IS NULL OR s.Date >= ?1) \
                   AND (?2 IS NULL OR s.Date <= ?2) \
                 ORDER BY s.Date DESC, s.CreatedAt DESC, s.Id ASC \
                 LIMIT ?3 OFFSET ?4",
            )?;
            let rows = stmt.query_map(
                params![
                    start_date.as_deref(),
                    end_date.as_deref(),
                    i64::from(limit),
                    i64::from(offset),
                ],
                row_to_session_note,
            )?;
            let mut notes = Vec::new();
            for row in rows {
                if cancel.is_cancelled() {
                    return Err(StoreOpError::Cancelled);
                }
                notes.push(row?);
            }

            Ok(TrainingSessionNoteListResult { notes, total })
        })
        .await
    }

    /// The date of the newest logged training (a session note or a ticked task with minutes) before
    /// `start_date` and of the oldest after `end_date`, for the Coach's `training_log` when a period
    /// holds none (step 8, R3.5; step 20).
    pub(crate) async fn session_dates_around(
        self: &Arc<Self>,
        start_date: &str,
        end_date: &str,
    ) -> Result<(Option<String>, Option<String>), NotebookError> {
        let (start_date, end_date) = validate_calendar_date_range(start_date, end_date)?;
        self.run_db(
            "session_dates_around",
            move |open, _max_entries, _cancel| {
                let conn = &open.connection;
                let before: Option<String> = conn.query_row(
                    "SELECT MAX(Date) FROM TrainingLoggedMinutes WHERE Date < ?1",
                    params![start_date],
                    |row| row.get(0),
                )?;
                let after: Option<String> = conn.query_row(
                    "SELECT MIN(Date) FROM TrainingLoggedMinutes WHERE Date > ?1",
                    params![end_date],
                    |row| row.get(0),
                )?;
                Ok((before, after))
            },
        )
        .await
    }

    pub(crate) async fn create_session_note(
        self: &Arc<Self>,
        input: CreateTrainingSessionNoteInput,
    ) -> Result<TrainingSessionNote, NotebookError> {
        let validated = validate_session_note_fields(
            &input.date,
            input.minutes,
            &input.area_id,
            &input.material_id,
            &input.text,
        )?;
        let id = Uuid::new_v4().to_string();
        let now = self.now_ms();
        let today = self.local_now().date();
        let max_session_notes = self.max_session_notes;

        self.run_db("create_session_note", move |open, _max_entries, cancel| {
            maybe_run_daily_backup(open, today, cancel);

            let tx = open.connection.unchecked_transaction()?;
            let note = insert_session_note_tx(&tx, &id, &validated, now, max_session_notes)?;
            tx.commit()?;
            Ok(note)
        })
        .await
    }

    /// `base` is the session note as the player's dialog loaded it ([`ensure_edit_base`]).
    pub(crate) async fn update_session_note(
        self: &Arc<Self>,
        input: UpdateTrainingSessionNoteInput,
        base: EditBase,
    ) -> Result<TrainingSessionNote, NotebookError> {
        validate_id(&input.id)?;
        let validated = validate_session_note_fields(
            &input.date,
            input.minutes,
            &input.area_id,
            &input.material_id,
            &input.text,
        )?;
        let id = input.id;
        let now = self.now_ms();
        let today = self.local_now().date();

        self.run_db("update_session_note", move |open, _max_entries, cancel| {
            let stored = fetch_session_note_by_id(&open.connection, &id)?
                .ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
            ensure_edit_base(base, Some(stored.updated_at))?;

            maybe_run_daily_backup(open, today, cancel);

            let tx = open.connection.unchecked_transaction()?;
            let note = update_session_note_tx(&tx, &id, &validated, now)?;
            coach_training::mark_player_write(&tx, coach_training::OwnedTable::SessionNotes, &id)?;
            let note = fetch_session_note_by_id(&tx, &note.id)?
                .ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
            tx.commit()?;
            Ok(note)
        })
        .await
    }

    pub(crate) async fn delete_session_note(
        self: &Arc<Self>,
        id: String,
    ) -> Result<(), NotebookError> {
        validate_id(&id)?;
        let today = self.local_now().date();

        self.run_db("delete_session_note", move |open, _max_entries, cancel| {
            if fetch_session_note_by_id(&open.connection, &id)?.is_none() {
                return Err(StoreOpError::Domain(NotebookError::NotFound));
            }

            maybe_run_daily_backup(open, today, cancel);

            let tx = open.connection.unchecked_transaction()?;
            tx.execute("DELETE FROM TrainingSessionNotes WHERE Id = ?1", [&id])?;
            tx.commit()?;
            Ok(())
        })
        .await
    }

    pub(crate) async fn training_minutes_summary(
        self: &Arc<Self>,
        query: TrainingMinutesSummaryQuery,
    ) -> Result<TrainingMinutesSummary, NotebookError> {
        let (start_date, end_date) =
            validate_calendar_date_range(&query.start_date, &query.end_date)?;

        self.run_db(
            "training_minutes_summary",
            move |open, _max_entries, cancel| {
                let conn = &open.connection;
                let (total_minutes, session_count): (i64, i64) = conn.query_row(
                    "SELECT COALESCE(SUM(Minutes), 0), COUNT(*) \
                     FROM TrainingLoggedMinutes \
                     WHERE Date >= ?1 AND Date <= ?2",
                    params![&start_date, &end_date],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )?;

                let without_area_minutes: i64 = conn.query_row(
                    "SELECT COALESCE(SUM(Minutes), 0) \
                     FROM TrainingLoggedMinutes \
                     WHERE Date >= ?1 AND Date <= ?2 AND AreaId IS NULL",
                    params![&start_date, &end_date],
                    |row| row.get(0),
                )?;

                let mut stmt = conn.prepare(
                    "SELECT AreaId, COALESCE(SUM(Minutes), 0) \
                     FROM TrainingLoggedMinutes \
                     WHERE Date >= ?1 AND Date <= ?2 AND AreaId IS NOT NULL \
                     GROUP BY AreaId \
                     ORDER BY AreaId ASC",
                )?;
                let rows = stmt.query_map(params![&start_date, &end_date], |row| {
                    let minutes: i64 = row.get(1)?;
                    Ok(TrainingAreaMinutes {
                        area_id: row.get(0)?,
                        minutes: u32::try_from(minutes.max(0)).unwrap_or(u32::MAX),
                    })
                })?;
                let mut by_area = Vec::new();
                for row in rows {
                    if cancel.is_cancelled() {
                        return Err(StoreOpError::Cancelled);
                    }
                    by_area.push(row?);
                }

                Ok(TrainingMinutesSummary {
                    by_area,
                    without_area_minutes: u32::try_from(without_area_minutes.max(0))
                        .unwrap_or(u32::MAX),
                    total_minutes: u32::try_from(total_minutes.max(0)).unwrap_or(u32::MAX),
                    session_count: u32::try_from(session_count.max(0)).unwrap_or(u32::MAX),
                })
            },
        )
        .await
    }

    pub(crate) async fn training_review_offer_facts(
        self: &Arc<Self>,
        query: TrainingReviewOfferFactsQuery,
    ) -> Result<TrainingReviewOfferFacts, NotebookError> {
        let (week_start, week_end) =
            validate_calendar_date_range(&query.week_start_date, &query.week_end_date)?;
        let (month_start, month_end) =
            validate_calendar_date_range(&query.month_start_date, &query.month_end_date)?;

        self.run_db(
            "training_review_offer_facts",
            move |open, _max_entries, _cancel| {
                let conn = &open.connection;
                let plan_row: Option<i64> = conn
                    .query_row(
                        "SELECT FirstWeekday FROM TrainingPlan WHERE Id = 1",
                        [],
                        |row| row.get(0),
                    )
                    .optional()?;
                let (plan_exists, first_weekday) = match plan_row {
                    Some(day) if (1..=7).contains(&day) => (true, day as u8),
                    Some(_) => (true, 1),
                    None => (false, 1),
                };

                let newest_weekly_end_date: Option<String> = conn.query_row(
                    "SELECT MAX(EndDate) FROM TrainingReviews WHERE PeriodKind = 'week'",
                    [],
                    |row| row.get(0),
                )?;
                let newest_monthly_end_date: Option<String> = conn.query_row(
                    "SELECT MAX(EndDate) FROM TrainingReviews WHERE PeriodKind = 'month'",
                    [],
                    |row| row.get(0),
                )?;

                let has_week_session_note: i64 = conn.query_row(
                    "SELECT EXISTS(SELECT 1 FROM TrainingLoggedMinutes WHERE Date >= ?1 AND Date <= ?2)",
                    params![&week_start, &week_end],
                    |row| row.get(0),
                )?;
                let has_month_session_note: i64 = conn.query_row(
                    "SELECT EXISTS(SELECT 1 FROM TrainingLoggedMinutes WHERE Date >= ?1 AND Date <= ?2)",
                    params![&month_start, &month_end],
                    |row| row.get(0),
                )?;

                Ok(TrainingReviewOfferFacts {
                    plan_exists,
                    first_weekday,
                    newest_weekly_end_date,
                    newest_monthly_end_date,
                    has_week_session_note: has_week_session_note != 0,
                    has_month_session_note: has_month_session_note != 0,
                })
            },
        )
        .await
    }

    pub(crate) async fn create_training_review(
        self: &Arc<Self>,
        input: CreateTrainingReviewInput,
    ) -> Result<TrainingReview, NotebookError> {
        let (start_date, end_date) =
            validate_calendar_date_range(&input.start_date, &input.end_date)?;
        let answers = validate_review_answers(&input.answers)?;
        let ratings = validate_review_ratings(&input.ratings)?;
        let facts_json = validate_review_facts_json(input.facts_json)?;
        let answers_json =
            serde_json::to_string(&answers).map_err(|_| NotebookError::InvalidInput)?;
        let ratings_json =
            serde_json::to_string(&ratings).map_err(|_| NotebookError::InvalidInput)?;

        let period_kind = input.period_kind;
        let id = uuid::Uuid::new_v4().to_string();
        let now = self.now_ms();
        let today = self.local_now().date();
        let max_reviews = self.max_reviews;

        self.run_db("create_training_review", move |open, _max_entries, cancel| {
            prepare_training_review_insert(
                open,
                period_kind,
                &start_date,
                max_reviews,
                today,
                cancel,
            )?;

            let tx = open.connection.unchecked_transaction()?;
            tx.execute(
                "INSERT INTO TrainingReviews \
                 (Id, PeriodKind, StartDate, EndDate, Skipped, AnswersJson, RatingsJson, FactsJson, CreatedAt, UpdatedAt) \
                 VALUES (?1, ?2, ?3, ?4, 0, ?5, ?6, ?7, ?8, ?9)",
                params![
                    &id,
                    period_kind.as_db(),
                    &start_date,
                    &end_date,
                    &answers_json,
                    &ratings_json,
                    facts_json.as_deref(),
                    now,
                    now,
                ],
            )?;
            let review = fetch_training_review_by_id(&tx, &id)?
                .ok_or(StoreOpError::Domain(NotebookError::Storage))?;
            tx.commit()?;
            Ok(review)
        })
        .await
    }

    pub(crate) async fn skip_training_review(
        self: &Arc<Self>,
        input: SkipTrainingReviewInput,
    ) -> Result<(), NotebookError> {
        let (start_date, end_date) =
            validate_calendar_date_range(&input.start_date, &input.end_date)?;

        let period_kind = input.period_kind;
        let id = uuid::Uuid::new_v4().to_string();
        let now = self.now_ms();
        let today = self.local_now().date();
        let max_reviews = self.max_reviews;

        self.run_db("skip_training_review", move |open, _max_entries, cancel| {
            prepare_training_review_insert(
                open,
                period_kind,
                &start_date,
                max_reviews,
                today,
                cancel,
            )?;

            let tx = open.connection.unchecked_transaction()?;
            tx.execute(
                "INSERT INTO TrainingReviews \
                 (Id, PeriodKind, StartDate, EndDate, Skipped, AnswersJson, RatingsJson, FactsJson, CreatedAt, UpdatedAt) \
                 VALUES (?1, ?2, ?3, ?4, 1, '[]', '[]', NULL, ?5, ?6)",
                params![&id, period_kind.as_db(), &start_date, &end_date, now, now],
            )?;
            tx.commit()?;
            Ok(())
        })
        .await
    }

    /// Stores the facts of a review that has none (a review the Coach created, area 3): the
    /// renderer computes them, as it does for the player's own reviews. Not a change of the review:
    /// its writer and mark stay. `false` when the review already had facts or is gone.
    pub(crate) async fn fill_training_review_facts(
        self: &Arc<Self>,
        id: String,
        facts_json: String,
    ) -> Result<bool, NotebookError> {
        validate_id(&id)?;
        let facts_json =
            validate_review_facts_json(Some(facts_json))?.ok_or(NotebookError::InvalidInput)?;
        self.run_db(
            "fill_training_review_facts",
            move |open, _max_entries, _cancel| {
                let stored = open.connection.execute(
                    "UPDATE TrainingReviews SET FactsJson = ?2 \
                     WHERE Id = ?1 AND FactsJson IS NULL AND Skipped = 0",
                    params![&id, &facts_json],
                )?;
                Ok(stored == 1)
            },
        )
        .await
    }

    /// `base` is the review as the player's dialog loaded it ([`ensure_edit_base`]).
    pub(crate) async fn update_training_review(
        self: &Arc<Self>,
        input: UpdateTrainingReviewInput,
        base: EditBase,
    ) -> Result<TrainingReview, NotebookError> {
        validate_id(&input.id)?;
        let answers = validate_review_answers(&input.answers)?;
        let ratings = validate_review_ratings(&input.ratings)?;
        let answers_json =
            serde_json::to_string(&answers).map_err(|_| NotebookError::InvalidInput)?;
        let ratings_json =
            serde_json::to_string(&ratings).map_err(|_| NotebookError::InvalidInput)?;

        let id = input.id;
        let now = self.now_ms();
        let today = self.local_now().date();

        self.run_db(
            "update_training_review",
            move |open, _max_entries, cancel| {
                let stored = fetch_training_review_by_id(&open.connection, &id)?
                    .ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
                ensure_edit_base(base, Some(stored.updated_at))?;

                maybe_run_daily_backup(open, today, cancel);

                let tx = open.connection.unchecked_transaction()?;
                tx.execute(
                    "UPDATE TrainingReviews \
                 SET AnswersJson = ?1, RatingsJson = ?2, UpdatedAt = ?3 \
                 WHERE Id = ?4 AND Skipped = 0",
                    params![&answers_json, &ratings_json, now, &id],
                )?;
                coach_training::mark_player_write(&tx, coach_training::OwnedTable::Reviews, &id)?;
                let review = fetch_training_review_by_id(&tx, &id)?
                    .ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
                tx.commit()?;
                Ok(review)
            },
        )
        .await
    }

    pub(crate) async fn delete_training_review(
        self: &Arc<Self>,
        id: String,
    ) -> Result<(), NotebookError> {
        validate_id(&id)?;
        let today = self.local_now().date();

        self.run_db(
            "delete_training_review",
            move |open, _max_entries, cancel| {
                let exists: i64 = open.connection.query_row(
                    "SELECT EXISTS(SELECT 1 FROM TrainingReviews WHERE Id = ?1 AND Skipped = 0)",
                    [&id],
                    |row| row.get(0),
                )?;
                if exists == 0 {
                    return Err(StoreOpError::Domain(NotebookError::NotFound));
                }

                maybe_run_daily_backup(open, today, cancel);

                let tx = open.connection.unchecked_transaction()?;
                tx.execute(
                    "DELETE FROM TrainingReviews WHERE Id = ?1 AND Skipped = 0",
                    [&id],
                )?;
                tx.commit()?;
                Ok(())
            },
        )
        .await
    }

    pub(crate) async fn list_training_reviews(
        self: &Arc<Self>,
        query: TrainingReviewListQuery,
    ) -> Result<TrainingReviewListResult, NotebookError> {
        if query.limit == 0 || query.limit > MAX_TRAINING_PAGE_LIMIT {
            return Err(NotebookError::InvalidInput);
        }

        self.run_db("list_training_reviews", move |open, _max_entries, cancel| {
            let conn = &open.connection;
            let total: i64 = conn.query_row(
                "SELECT COUNT(*) FROM TrainingReviews WHERE Skipped = 0",
                [],
                |row| row.get(0),
            )?;
            let mut stmt = conn.prepare(
                "SELECT Id, PeriodKind, StartDate, EndDate, AnswersJson, RatingsJson, FactsJson, CreatedAt, UpdatedAt \
                 FROM TrainingReviews \
                 WHERE Skipped = 0 \
                 ORDER BY EndDate DESC, StartDate DESC, CreatedAt DESC, Id ASC \
                 LIMIT ?1 OFFSET ?2",
            )?;
            let rows = stmt.query_map(
                params![i64::from(query.limit), i64::from(query.offset)],
                row_to_training_review,
            )?;
            let mut reviews = Vec::new();
            for row in rows {
                if cancel.is_cancelled() {
                    return Err(StoreOpError::Cancelled);
                }
                reviews.push(row?);
            }
            Ok(TrainingReviewListResult {
                reviews,
                total: u32::try_from(total.max(0)).unwrap_or(u32::MAX),
            })
        })
        .await
    }

    pub(crate) async fn get_training_review(
        self: &Arc<Self>,
        id: String,
    ) -> Result<TrainingReview, NotebookError> {
        validate_id(&id)?;
        self.run_db("get_training_review", move |open, _max_entries, _cancel| {
            fetch_training_review_by_id(&open.connection, &id)?
                .ok_or(StoreOpError::Domain(NotebookError::NotFound))
        })
        .await
    }

    pub(crate) async fn earlier_monthly_ratings(
        self: &Arc<Self>,
        before_start_date: String,
    ) -> Result<Vec<EarlierMonthlyRatings>, NotebookError> {
        let cutoff = validate_calendar_date(&before_start_date)?;
        self.run_db(
            "earlier_monthly_ratings",
            move |open, _max_entries, cancel| {
                let mut stmt = open.connection.prepare(
                    "SELECT StartDate, EndDate, RatingsJson \
                     FROM TrainingReviews \
                     WHERE PeriodKind = 'month' AND Skipped = 0 AND StartDate < ?1 \
                     ORDER BY StartDate DESC, EndDate DESC, Id ASC \
                     LIMIT ?2",
                )?;
                let rows = stmt.query_map(
                    params![&cutoff, i64::from(MAX_EARLIER_MONTHLY_RATINGS)],
                    |row| {
                        let start_date: String = row.get(0)?;
                        let end_date: String = row.get(1)?;
                        let ratings_raw: String = row.get(2)?;
                        let ratings: Vec<TrainingReviewRatingLine> =
                            serde_json::from_str(&ratings_raw).map_err(|err| {
                                rusqlite::Error::FromSqlConversionFailure(
                                    2,
                                    rusqlite::types::Type::Text,
                                    Box::new(err),
                                )
                            })?;
                        Ok(EarlierMonthlyRatings {
                            start_date,
                            end_date,
                            ratings,
                        })
                    },
                )?;
                let mut out = Vec::new();
                for row in rows {
                    if cancel.is_cancelled() {
                        return Err(StoreOpError::Cancelled);
                    }
                    out.push(row?);
                }
                Ok(out)
            },
        )
        .await
    }

    pub(crate) async fn game_note_facts_summary(
        self: &Arc<Self>,
        query: GameNoteFactsQuery,
    ) -> Result<GameNoteFactsSummary, NotebookError> {
        let start_key = validate_full_date_key(&query.start_date_key)?;
        let end_key = validate_full_date_key(&query.end_date_key)?;
        if start_key > end_key {
            return Err(NotebookError::InvalidInput);
        }

        self.run_db(
            "game_note_facts_summary",
            move |open, _max_entries, cancel| {
                let conn = &open.connection;
                let chosen_keys = note_classes(conn, &query.time_classes, cancel)?.chosen_keys;
                // Contract check difference 4: only count notes whose DateKey is a full date
                // (eight digits, month != '00', day != '00') inside [start_key, end_key].
                let note_count: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM GameNotes \
                     WHERE DateKey IS NOT NULL \
                       AND length(DateKey) = 8 \
                       AND substr(DateKey, 5, 2) != '00' \
                       AND substr(DateKey, 7, 2) != '00' \
                       AND DateKey >= ?1 AND DateKey <= ?2 \
                       AND (?3 IS NULL OR AnalysisKey IN (SELECT value FROM json_each(?3)))",
                    params![&start_key, &end_key, &chosen_keys],
                    |row| row.get(0),
                )?;

                let mut stmt = conn.prepare(
                    "SELECT t.CategoryId, c.Name, COUNT(*) \
                     FROM GameNoteTakeaways t \
                     INNER JOIN GameNotes g ON g.AnalysisKey = t.AnalysisKey \
                     LEFT JOIN MistakeCategories c ON c.Id = t.CategoryId \
                     WHERE g.DateKey IS NOT NULL \
                       AND length(g.DateKey) = 8 \
                       AND substr(g.DateKey, 5, 2) != '00' \
                       AND substr(g.DateKey, 7, 2) != '00' \
                       AND g.DateKey >= ?1 AND g.DateKey <= ?2 \
                       AND (?3 IS NULL OR g.AnalysisKey IN (SELECT value FROM json_each(?3))) \
                     GROUP BY t.CategoryId, c.Name, c.SortOrder, c.NameLower \
                     ORDER BY (t.CategoryId IS NULL) ASC, c.SortOrder ASC, c.NameLower ASC",
                )?;
                let rows = stmt.query_map(params![&start_key, &end_key, &chosen_keys], |row| {
                    let count: i64 = row.get(2)?;
                    Ok(GameNoteFactsCategoryCount {
                        category_id: row.get(0)?,
                        category_name: row.get(1)?,
                        count: u32::try_from(count.max(0)).unwrap_or(u32::MAX),
                    })
                })?;
                let mut takeaways_by_category = Vec::new();
                for row in rows {
                    if cancel.is_cancelled() {
                        return Err(StoreOpError::Cancelled);
                    }
                    takeaways_by_category.push(row?);
                }

                let (kept, broken): (i64, i64) = conn.query_row(
                    "SELECT \
                       COALESCE(SUM(CASE WHEN m.Kept = 1 THEN 1 ELSE 0 END), 0), \
                       COALESCE(SUM(CASE WHEN m.Kept = 0 THEN 1 ELSE 0 END), 0) \
                     FROM GameNotePrincipleMarks m \
                     INNER JOIN GameNotes g ON g.AnalysisKey = m.AnalysisKey \
                     WHERE g.DateKey IS NOT NULL \
                       AND length(g.DateKey) = 8 \
                       AND substr(g.DateKey, 5, 2) != '00' \
                       AND substr(g.DateKey, 7, 2) != '00' \
                       AND g.DateKey >= ?1 AND g.DateKey <= ?2 \
                       AND (?3 IS NULL OR g.AnalysisKey IN (SELECT value FROM json_each(?3)))",
                    params![&start_key, &end_key, &chosen_keys],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )?;

                Ok(GameNoteFactsSummary {
                    note_count: u32::try_from(note_count.max(0)).unwrap_or(u32::MAX),
                    takeaways_by_category,
                    principles_kept: u32::try_from(kept.max(0)).unwrap_or(u32::MAX),
                    principles_broken: u32::try_from(broken.max(0)).unwrap_or(u32::MAX),
                })
            },
        )
        .await
    }

    // -----------------------------------------------------------------------
    // Coach memory writes, change log, and undo (C2)
    // -----------------------------------------------------------------------

    /// Writes a new Coach-authored entry (`principle`, `note`, `coachNote`, `procedure`, or
    /// `lesson`) and records the change in `CoachChanges` in the same transaction (C2). Past the
    /// turn's cap ([`MAX_COACH_LESSONS_PER_TURN`] for a lesson, [`MAX_COACH_CHANGES_PER_TURN`] for
    /// the rest) it is `Full`.
    pub(crate) async fn coach_write_entry(
        self: &Arc<Self>,
        input: CoachWriteEntryInput,
    ) -> Result<NotebookEntry, NotebookError> {
        validate_id(&input.turn_id)?;
        let title = validate_title(&input.title)?;
        validate_body(&input.body)?;
        let group = validate_optional_short(&input.group, MAX_GROUP_CHARS)?;
        let when_to_use = validate_when_to_use(input.kind, input.when_to_use)?;
        let lesson = validate_lesson_fields(
            input.kind,
            &input.lesson.position_fen,
            input.lesson.orientation,
            &input.lesson.line_san,
        )?;
        let source = if input.kind == NotebookEntryKind::Lesson {
            validate_optional_short(&input.lesson.source, MAX_SOURCE_CHARS)?
        } else if input
            .lesson
            .source
            .as_deref()
            .is_some_and(|value| !value.trim().is_empty())
        {
            return Err(NotebookError::InvalidInput);
        } else {
            None
        };
        let origin = validate_lesson_origin(
            input.kind,
            input.lesson.source_id,
            input.lesson.content_id,
            input.lesson.row_number_hint,
            input.lesson.origin_label,
            input.lesson.origin_white,
        )?;
        let picture_id = validate_picture_id(input.kind, input.lesson.picture_id)?;
        let line_san_db = if lesson.line_san.is_empty() {
            None
        } else {
            Some(lesson.line_san.join(" "))
        };

        let id = Uuid::new_v4().to_string();
        let change_id = Uuid::new_v4().to_string();
        let now = self.now_ms();
        let today = self.local_now().date();
        let search_text = build_search_text(
            &title,
            &input.body,
            group.as_deref(),
            source.as_deref(),
            when_to_use.as_deref(),
        );
        let turn_id = input.turn_id;
        let kind = input.kind;
        let body = input.body;
        let position_fen = lesson.position_fen;
        let orientation = lesson.orientation;
        #[cfg(test)]
        let fail_log_insert = self.take_coach_change_log_fault();
        #[cfg(test)]
        let write_gate = self.take_coach_write_gate();

        self.run_db("coach_write_entry", move |open, max_entries, cancel| {
            let count: i64 =
                open.connection
                    .query_row("SELECT COUNT(*) FROM Entries", [], |row| row.get(0))?;
            if count >= max_entries as i64 {
                return Err(StoreOpError::Domain(NotebookError::Full));
            }
            if kind == NotebookEntryKind::Lesson {
                ensure_coach_turn_lesson_capacity(&open.connection, &turn_id)?;
            } else {
                ensure_coach_turn_change_capacity(&open.connection, &turn_id)?;
            }

            maybe_run_daily_backup(open, today, cancel);

            let tx = open.connection.unchecked_transaction()?;
            tx.execute(
                "INSERT INTO Entries ( \
                    Id, Kind, Writer, Title, Body, GroupName, Source, InFocus, Archived, \
                    PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt, WhenToUse, \
                    OriginSourceId, OriginContentId, OriginRowNumberHint, OriginLabel, OriginWhite, \
                    PictureId \
                 ) VALUES (?1, ?2, 'coach', ?3, ?4, ?5, ?6, 0, 0, ?7, ?8, ?9, ?10, ?11, ?12, ?13, \
                    ?14, ?15, ?16, ?17, ?18, ?19)",
                params![
                    &id,
                    kind.as_str(),
                    &title,
                    &body,
                    group.as_deref(),
                    source.as_deref(),
                    position_fen.as_deref(),
                    orientation.map(BoardOrientation::as_pgn),
                    line_san_db.as_deref(),
                    &search_text,
                    now,
                    now,
                    when_to_use.as_deref(),
                    origin.source_id.as_deref(),
                    origin.content_id.as_deref(),
                    origin.row_number_hint,
                    origin.origin_label.as_deref(),
                    origin.origin_white.as_deref(),
                    picture_id.as_deref(),
                ],
            )?;
            record_coach_change(
                &tx,
                NewCoachChange {
                    change_id: &change_id,
                    changed_at: now,
                    turn_id: &turn_id,
                    action: CoachChangeAction::Written,
                    entry_id: &id,
                    entry_kind: CoachChangeKind::of_entry(kind),
                    entry_title: &title,
                    previous_title: None,
                    previous_body: None,
                    previous_group: None,
                    previous_writer: None,
                    previous_coach_change_id: None,
                    previous_game_note: None,
                    previous_row: None,
                    previous_when_to_use: None,
                    previous_lesson: None,
                },
                #[cfg(test)]
                fail_log_insert,
            )?;

            let entry = fetch_entry_by_id(&tx, &id)?
                .ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
            tx.commit()?;
            #[cfg(test)]
            if let Some((entered, release)) = write_gate {
                let _ = entered.send(());
                let _ = release.recv();
            }
            Ok(entry)
        })
        .await
    }

    /// Changes title, body, group and, on a lesson, position, line, source and origin of an active
    /// entry by either writer, recording the previous values and mark in `CoachChanges` in the same
    /// transaction (C2; step 21, D). An entry the player wrote stays theirs and carries this change
    /// as its mark; a lesson's picture is untouched.
    pub(crate) async fn coach_change_entry(
        self: &Arc<Self>,
        input: CoachChangeEntryInput,
    ) -> Result<CoachEntryOutcome, NotebookError> {
        validate_id(&input.turn_id)?;
        validate_id(&input.id)?;
        let title = validate_title(&input.title)?;
        validate_body(&input.body)?;
        // No group keeps the entry's group (step 21: the player's grouping is not lost by a
        // change that does not name one); an empty group removes it.
        let new_group = match &input.group {
            None => None,
            Some(_) => Some(validate_optional_short(&input.group, MAX_GROUP_CHARS)?),
        };
        let requested_when_to_use = input.when_to_use;
        let requested_source = input.source;
        let requested_position = input.position_fen;
        let requested_orientation = input.orientation;
        let requested_line = input.line_san;
        let clear_origin = input.clear_origin;
        let requested_origin = input.origin;

        let change_id = Uuid::new_v4().to_string();
        let now = self.now_ms();
        let today = self.local_now().date();
        let turn_id = input.turn_id;
        let id = input.id;
        let body = input.body;
        #[cfg(test)]
        let fail_log_insert = self.take_coach_change_log_fault();

        self.run_db("coach_change_entry", move |open, _max_entries, cancel| {
            let (existing, mark) = match require_mutable_coach_entry(
                &open.connection,
                &turn_id,
                &id,
                CoachEntryMutation::Change,
            )? {
                Ok(found) => found,
                Err(refusal) => return Ok(CoachEntryOutcome::Refused(refusal)),
            };
            let group = new_group.unwrap_or_else(|| existing.group.clone());
            let when_to_use = validate_when_to_use(existing.kind, requested_when_to_use)
                .map_err(StoreOpError::Domain)?;
            let lesson_change = apply_coach_lesson_change(
                &existing,
                requested_source,
                requested_position,
                requested_orientation,
                requested_line,
                clear_origin,
                requested_origin,
            )
            .map_err(StoreOpError::Domain)?;
            let previous_lesson = if existing.kind == NotebookEntryKind::Lesson {
                Some(
                    serde_json::to_string(&LessonSnapshot::from_entry(&existing)).map_err(|_| {
                        StoreOpError::Domain(NotebookError::Storage)
                    })?,
                )
            } else {
                None
            };

            maybe_run_daily_backup(open, today, cancel);

            let tx = open.connection.unchecked_transaction()?;
            let search_text = build_search_text(
                &title,
                &body,
                group.as_deref(),
                lesson_change.source.as_deref(),
                when_to_use.as_deref(),
            );
            let line_san_db = if lesson_change.line_san.is_empty() {
                None
            } else {
                Some(lesson_change.line_san.join(" "))
            };
            tx.execute(
                "UPDATE Entries \
                 SET Title = ?1, Body = ?2, GroupName = ?3, SearchText = ?4, UpdatedAt = ?5, \
                     CoachChangeId = CASE WHEN Writer = 'user' THEN ?6 ELSE CoachChangeId END, \
                     WhenToUse = ?7, Source = ?8, PositionFen = ?9, Orientation = ?10, LineSan = ?11, \
                     OriginSourceId = ?12, OriginContentId = ?13, OriginRowNumberHint = ?14, \
                     OriginLabel = ?15, OriginWhite = ?16 \
                 WHERE Id = ?17",
                params![
                    &title,
                    &body,
                    group.as_deref(),
                    &search_text,
                    now,
                    &change_id,
                    when_to_use.as_deref(),
                    lesson_change.source.as_deref(),
                    lesson_change.position_fen.as_deref(),
                    lesson_change.orientation.map(BoardOrientation::as_pgn),
                    line_san_db.as_deref(),
                    lesson_change.origin.source_id.as_deref(),
                    lesson_change.origin.content_id.as_deref(),
                    lesson_change.origin.row_number_hint,
                    lesson_change.origin.origin_label.as_deref(),
                    lesson_change.origin.origin_white.as_deref(),
                    &id
                ],
            )?;
            record_coach_change(
                &tx,
                NewCoachChange {
                    change_id: &change_id,
                    changed_at: now,
                    turn_id: &turn_id,
                    action: CoachChangeAction::Changed,
                    entry_id: &id,
                    entry_kind: CoachChangeKind::of_entry(existing.kind),
                    entry_title: &title,
                    previous_title: Some(&existing.title),
                    previous_body: Some(&existing.body),
                    previous_group: existing.group.as_deref(),
                    previous_writer: None,
                    previous_coach_change_id: mark.as_deref(),
                    previous_game_note: None,
                    previous_row: None,
                    previous_when_to_use: existing.when_to_use.as_deref(),
                    previous_lesson: previous_lesson.as_deref(),
                },
                #[cfg(test)]
                fail_log_insert,
            )?;

            let updated = fetch_entry_by_id(&tx, &id)?
                .ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
            tx.commit()?;
            Ok(CoachEntryOutcome::Done(Box::new(updated)))
        })
        .await
    }

    /// Archives an active entry by either writer, recording the archive and the previous mark in
    /// `CoachChanges` in the same transaction (C2; step 21, D). A principle in focus is refused.
    pub(crate) async fn coach_archive_entry(
        self: &Arc<Self>,
        turn_id: String,
        id: String,
    ) -> Result<CoachEntryOutcome, NotebookError> {
        validate_id(&turn_id)?;
        validate_id(&id)?;

        let change_id = Uuid::new_v4().to_string();
        let now = self.now_ms();
        let today = self.local_now().date();
        #[cfg(test)]
        let fail_log_insert = self.take_coach_change_log_fault();

        self.run_db("coach_archive_entry", move |open, _max_entries, cancel| {
            let (existing, mark) = match require_mutable_coach_entry(
                &open.connection,
                &turn_id,
                &id,
                CoachEntryMutation::Archive,
            )? {
                Ok(found) => found,
                Err(refusal) => return Ok(CoachEntryOutcome::Refused(refusal)),
            };

            maybe_run_daily_backup(open, today, cancel);

            let tx = open.connection.unchecked_transaction()?;
            tx.execute(
                "UPDATE Entries SET Archived = 1, InFocus = 0, UpdatedAt = ?1, \
                     CoachChangeId = CASE WHEN Writer = 'user' THEN ?2 ELSE CoachChangeId END \
                 WHERE Id = ?3",
                params![now, &change_id, &id],
            )?;
            record_coach_change(
                &tx,
                NewCoachChange {
                    change_id: &change_id,
                    changed_at: now,
                    turn_id: &turn_id,
                    action: CoachChangeAction::Archived,
                    entry_id: &id,
                    entry_kind: CoachChangeKind::of_entry(existing.kind),
                    entry_title: &existing.title,
                    previous_title: None,
                    previous_body: None,
                    previous_group: None,
                    previous_writer: None,
                    previous_coach_change_id: mark.as_deref(),
                    previous_game_note: None,
                    previous_row: None,
                    previous_when_to_use: None,
                    previous_lesson: None,
                },
                #[cfg(test)]
                fail_log_insert,
            )?;

            let updated = fetch_entry_by_id(&tx, &id)?
                .ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
            tx.commit()?;
            Ok(CoachEntryOutcome::Done(Box::new(updated)))
        })
        .await
    }

    /// Creates a training material for the Coach and records it in `CoachChanges` (kind
    /// `material`, action `written`) in one transaction, marked with that change (step 21, C).
    /// Counts in the turn's changes.
    pub(crate) async fn coach_create_material(
        self: &Arc<Self>,
        input: CoachCreateMaterialInput,
    ) -> Result<CoachCreatedMaterial, NotebookError> {
        validate_id(&input.turn_id)?;
        let validated = validate_material_fields(MaterialFields {
            title: input.title,
            kind: input.kind,
            area_id: input.area_id,
            location: None,
            note: input.note,
            source: input.source,
            series: input.series,
            status: input.status,
        })?;
        let id = Uuid::new_v4().to_string();
        let change_id = Uuid::new_v4().to_string();
        let now = self.now_ms();
        let today = self.local_now().date();
        let max_materials = self.max_materials;
        let turn_id = input.turn_id;

        self.run_db(
            "coach_create_material",
            move |open, _max_entries, cancel| {
                let count: i64 = open.connection.query_row(
                    "SELECT COUNT(*) FROM TrainingMaterials",
                    [],
                    |row| row.get(0),
                )?;
                if count >= max_materials as i64 {
                    return Err(StoreOpError::Domain(NotebookError::Full));
                }
                if let Some(area_id) = &validated.0.area_id {
                    ensure_training_row_exists(&open.connection, TrainingRefTable::Areas, area_id)?;
                }
                ensure_coach_turn_change_capacity(&open.connection, &turn_id)?;

                maybe_run_daily_backup(open, today, cancel);

                let tx = open.connection.unchecked_transaction()?;
                insert_material_tx(&tx, &id, &validated, now, Some(&change_id))?;
                record_coach_change(
                    &tx,
                    NewCoachChange {
                        change_id: &change_id,
                        changed_at: now,
                        turn_id: &turn_id,
                        action: CoachChangeAction::Written,
                        entry_id: &id,
                        entry_kind: CoachChangeKind::Material,
                        entry_title: &validated.0.title,
                        previous_title: None,
                        previous_body: None,
                        previous_group: None,
                        previous_writer: None,
                        previous_coach_change_id: None,
                        previous_game_note: None,
                        previous_row: None,
                        previous_when_to_use: None,
                        previous_lesson: None,
                    },
                    #[cfg(test)]
                    false,
                )?;
                let material = fetch_material_by_id(&tx, &id)?
                    .ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
                tx.commit()?;
                Ok(CoachCreatedMaterial {
                    material,
                    change_id: change_id.clone(),
                })
            },
        )
        .await
    }

    /// Takes back a material the Coach just created when its text could not be stored (step 21,
    /// C): deletes the material and its change record in one transaction. Runs to its end even
    /// after the turn was cancelled; a material that is gone already is not an error.
    pub(crate) async fn coach_discard_material(
        self: &Arc<Self>,
        change_id: String,
        material_id: String,
    ) -> Result<(), NotebookError> {
        validate_id(&change_id)?;
        validate_id(&material_id)?;
        self.run_db(
            "coach_discard_material",
            move |open, _max_entries, _cancel| {
                let tx = open.connection.unchecked_transaction()?;
                tx.execute(
                    "DELETE FROM TrainingMaterials WHERE Id = ?1 AND CoachChangeId = ?2",
                    params![&material_id, &change_id],
                )?;
                tx.execute(
                    "DELETE FROM CoachChanges WHERE Id = ?1 AND EntryId = ?2",
                    params![&change_id, &material_id],
                )?;
                tx.commit()?;
                Ok(())
            },
        )
        .await
    }

    /// The player attaches or removes a material's file (step 21, C): the material is theirs from
    /// now on, so a Coach material loses its mark and can no longer be undone. A material that
    /// does not exist is not an error here; the file store checks that.
    pub(crate) async fn clear_material_coach_mark(
        self: &Arc<Self>,
        material_id: String,
    ) -> Result<(), NotebookError> {
        validate_id(&material_id)?;
        self.run_db(
            "clear_material_coach_mark",
            move |open, _max_entries, _cancel| {
                coach_training::mark_player_write(
                    &open.connection,
                    coach_training::OwnedTable::Materials,
                    &material_id,
                )?;
                Ok(())
            },
        )
        .await
    }

    /// The notebook map (step 21, B): for active principles, lessons and notes, how many carry
    /// each group and how many none.
    pub(crate) async fn notebook_map(
        self: &Arc<Self>,
    ) -> Result<Vec<NotebookMapGroup>, NotebookError> {
        self.run_db("notebook_map", move |open, _max_entries, cancel| {
            let mut stmt = open.connection.prepare(
                "SELECT Kind, GroupName, COUNT(*) FROM Entries \
                 WHERE Archived = 0 AND Kind IN ('principle', 'lesson', 'note') \
                 GROUP BY Kind, GroupName",
            )?;
            let rows = stmt.query_map([], |row| {
                let kind_raw: String = row.get(0)?;
                let count: i64 = row.get(2)?;
                Ok(NotebookMapGroup {
                    kind: NotebookEntryKind::from_db(&kind_raw)?,
                    group: row.get(1)?,
                    count: u32::try_from(count).unwrap_or(u32::MAX),
                })
            })?;
            let mut groups = Vec::new();
            for row in rows {
                if cancel.is_cancelled() {
                    return Err(StoreOpError::Cancelled);
                }
                groups.push(row?);
            }
            Ok(groups)
        })
        .await
    }

    /// Lists Coach change log records: either every record for `turn_id`, or the newest 50 across
    /// all turns when `turn_id` is `None` (C2, C7). Ordered monotonically by `Seq DESC` so wall
    /// clock jumps never invert order. Each item indicates whether undo is still possible.
    pub(crate) async fn list_coach_changes(
        self: &Arc<Self>,
        turn_id: Option<String>,
    ) -> Result<Vec<CoachChangeRecord>, NotebookError> {
        if let Some(ref id) = turn_id {
            validate_id(id)?;
        }

        self.run_db("list_coach_changes", move |open, _max_entries, cancel| {
            let mut stmt = open.connection.prepare(&format!(
                "SELECT \
                    c.Id, c.ChangedAt, c.TurnId, c.Action, c.EntryId, c.EntryKind, c.EntryTitle, \
                    c.Undone, \
                    CASE \
                        WHEN c.Undone = 0 \
                         AND ((e.Id IS NOT NULL \
                               AND (e.Writer = 'coach' OR e.CoachChangeId = c.Id)) \
                              OR (pp.Field IS NOT NULL AND pp.Writer = 'coach') \
                              OR (gn.AnalysisKey IS NOT NULL AND gn.CoachChangeId = c.Id) \
                              OR (c.EntryKind = 'gameComment' AND c.PreviousGame IS NOT NULL) \
                              OR ({training_can_undo}) \
                              OR (c.Action = 'written' AND m.Id IS NOT NULL \
                                  AND m.CoachChangeId = c.Id \
                                  AND NOT EXISTS ( \
                                      SELECT 1 FROM TrainingSessionNotes s \
                                      WHERE s.MaterialId = m.Id) \
                                  AND NOT EXISTS ( \
                                      SELECT 1 FROM TrainingTasks t \
                                      WHERE t.MaterialId = m.Id))) \
                         AND (c.EntryKind = 'gameComment' OR NOT EXISTS ( \
                             SELECT 1 FROM CoachChanges later \
                             WHERE later.EntryId = c.EntryId \
                               AND later.Seq > c.Seq \
                               AND later.Undone = 0 \
                         )) \
                        THEN 1 \
                        ELSE 0 \
                    END AS CanUndo, \
                    {training_entry_date} AS EntryDate \
                 FROM CoachChanges c \
                 LEFT JOIN Entries e \
                     ON c.EntryKind IN ('principle', 'lesson', 'note', 'coachNote', 'procedure') \
                    AND e.Id = c.EntryId \
                 LEFT JOIN PlayerProfile pp ON c.EntryKind = 'profile' AND pp.Field = c.EntryId \
                 LEFT JOIN TrainingMaterials m ON c.EntryKind = 'material' AND m.Id = c.EntryId \
                 LEFT JOIN GameNotes gn \
                     ON c.EntryKind = 'gameNote' AND gn.AnalysisKey = c.EntryId \
                 WHERE (?1 IS NULL OR c.TurnId = ?1) \
                 ORDER BY c.Seq DESC \
                 LIMIT ?2",
                training_can_undo = coach_training::TRAINING_CAN_UNDO_SQL,
                training_entry_date = coach_training::TRAINING_ENTRY_DATE_SQL,
            ))?;
            // One turn's list holds every change of the turn (bounded by the per-turn caps);
            // the list across turns keeps its limit. A negative LIMIT is none in SQLite.
            let limit = if turn_id.is_some() {
                -1
            } else {
                MAX_COACH_CHANGES_LIST_LIMIT as i64
            };
            let rows = stmt.query_map(params![turn_id.as_deref(), limit], row_to_coach_change)?;
            let mut changes = Vec::new();
            for row in rows {
                if cancel.is_cancelled() {
                    return Err(StoreOpError::Cancelled);
                }
                changes.push(row?);
            }
            Ok(changes)
        })
        .await
    }

    /// Reverts a single Coach change log record (C2; step 21; area 1):
    /// - `written` -> deletes the entry, the game note, or the Coach-created material (its id is
    ///   returned so the caller removes the material's file);
    /// - `changed` -> restores the recorded previous title, body, and group, or the complete
    ///   previous game note;
    /// - `archived` -> restores the entry (`Archived = 0`).
    ///
    /// A change or archive restores the mark the change replaced. Already undone -> succeeds as a
    /// no-op. Missing log record or missing entry -> `NotFound`. Entry or material the player
    /// changed since, or a later change -> `InvalidInput`.
    pub(crate) async fn undo_coach_change(
        self: &Arc<Self>,
        change_id: String,
    ) -> Result<Option<String>, NotebookError> {
        validate_id(&change_id)?;
        let now = self.now_ms();
        let today = self.local_now().date();

        self.run_db("undo_coach_change", move |open, _max_entries, cancel| {
            maybe_run_daily_backup(open, today, cancel);
            let tx = open.connection.unchecked_transaction()?;
            let outcome = undo_one_coach_change(&tx, &change_id, now)?;
            tx.commit()?;
            Ok(match outcome {
                UndoOne::AlreadyUndone => None,
                UndoOne::Undone { material_id } => material_id,
            })
        })
        .await
    }

    /// Reverts a set of Coach changes in one transaction (area 1): the changes of one turn, the
    /// changes the Coach names by id, or the changes of the most recent earlier turn that still
    /// has one to undo. The set is deduplicated and undone newest first, so a change and a later
    /// change of the same item both revert. A change that can no longer be undone (the player
    /// changed the item since, the item or the record is gone) is skipped; a corrupt record
    /// rolls the whole undo back (`Storage`). The returned material ids are for the caller to
    /// remove the materials' files after the commit.
    pub(crate) async fn undo_coach_changes(
        self: &Arc<Self>,
        selection: CoachUndoSelection,
    ) -> Result<CoachUndoOutcome, NotebookError> {
        validate_undo_selection(&selection)?;
        let now = self.now_ms();
        let today = self.local_now().date();

        self.run_db("undo_coach_changes", move |open, _max_entries, cancel| {
            maybe_run_daily_backup(open, today, cancel);
            let tx = open.connection.unchecked_transaction()?;
            let mut outcome = CoachUndoOutcome::default();
            match selection {
                CoachUndoSelection::Turn(turn_id) => {
                    let ids = coach_change_ids_of_turn(&tx, &turn_id)?;
                    undo_coach_change_set(&tx, &ids, now, cancel, &mut outcome)?;
                }
                CoachUndoSelection::Ids(ids) => {
                    let ordered = order_coach_change_ids(&tx, &ids, &mut outcome)?;
                    undo_coach_change_set(&tx, &ordered, now, cancel, &mut outcome)?;
                }
                CoachUndoSelection::LastAnswer { current_turn_id } => {
                    let turns = recent_turns_with_live_changes(&tx, &current_turn_id)?;
                    for turn_id in turns {
                        let ids = coach_change_ids_of_turn(&tx, &turn_id)?;
                        let mut attempt = CoachUndoOutcome::default();
                        undo_coach_change_set(&tx, &ids, now, cancel, &mut attempt)?;
                        if attempt.undone() > 0 {
                            outcome = attempt;
                            outcome.turn_id = Some(turn_id);
                            break;
                        }
                    }
                }
            }
            tx.commit()?;
            Ok(outcome)
        })
        .await
    }

    /// Records a Coach change of a stored game's comments before the game is written (area 2):
    /// the change's `PreviousGame` holds the content its undo restores. Refused (`Full`) past
    /// [`MAX_COACH_GAME_COMMENT_CHANGES_PER_TURN`] changes in the turn. Only the newest
    /// [`MAX_COACH_GAME_COMMENT_CONTENTS`] game-comment changes keep their content.
    pub(crate) async fn record_coach_game_comment(
        self: &Arc<Self>,
        record: CoachGameCommentRecord,
    ) -> Result<String, NotebookError> {
        validate_id(&record.turn_id)?;
        let now = self.now_ms();
        self.run_db(
            "record_coach_game_comment",
            move |open, _max_entries, _cancel| {
                let tx = open.connection.unchecked_transaction()?;
                let count: i64 = tx.query_row(
                "SELECT COUNT(*) FROM CoachChanges WHERE TurnId = ?1 AND EntryKind = 'gameComment'",
                params![record.turn_id],
                |row| row.get(0),
            )?;
                if count >= MAX_COACH_GAME_COMMENT_CHANGES_PER_TURN as i64 {
                    return Err(StoreOpError::Domain(NotebookError::Full));
                }
                let change_id = Uuid::new_v4().to_string();
                tx.execute(
                    "INSERT INTO CoachChanges ( \
                    Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, PreviousGame, \
                    Undone \
                 ) VALUES (?1, ?2, ?3, 'changed', ?4, 'gameComment', ?5, ?6, 0)",
                    params![
                        change_id,
                        now,
                        record.turn_id,
                        record.entry_id,
                        record.title,
                        record.previous_game,
                    ],
                )?;
                prune_coach_changes_log(&tx)?;
                tx.execute(
                    "UPDATE CoachChanges SET PreviousGame = NULL \
                 WHERE EntryKind = 'gameComment' AND PreviousGame IS NOT NULL AND Seq NOT IN ( \
                     SELECT Seq FROM CoachChanges WHERE EntryKind = 'gameComment' \
                     ORDER BY Seq DESC LIMIT ?1)",
                    params![MAX_COACH_GAME_COMMENT_CONTENTS as i64],
                )?;
                tx.commit()?;
                Ok(change_id)
            },
        )
        .await
    }

    /// Replaces a game-comment change's `PreviousGame` (the written stamp read back after the
    /// write).
    pub(crate) async fn update_coach_game_comment(
        self: &Arc<Self>,
        change_id: String,
        previous_game: String,
    ) -> Result<(), NotebookError> {
        validate_id(&change_id)?;
        self.run_db(
            "update_coach_game_comment",
            move |open, _max_entries, _cancel| {
                open.connection.execute(
                    "UPDATE CoachChanges SET PreviousGame = ?2 \
                 WHERE Id = ?1 AND EntryKind = 'gameComment' AND Undone = 0",
                    params![change_id, previous_game],
                )?;
                Ok(())
            },
        )
        .await
    }

    /// Removes the record of a game-comment change whose write never happened.
    pub(crate) async fn void_coach_game_comment(
        self: &Arc<Self>,
        change_id: String,
    ) -> Result<(), NotebookError> {
        validate_id(&change_id)?;
        self.run_db("void_coach_game_comment", move |open, _max_entries, _cancel| {
            open.connection.execute(
                "DELETE FROM CoachChanges WHERE Id = ?1 AND EntryKind = 'gameComment' AND Undone = 0",
                params![change_id],
            )?;
            Ok(())
        })
        .await
    }

    /// Marks a game-comment change undone after its game was restored (or found restored).
    pub(crate) async fn mark_coach_game_comment_undone(
        self: &Arc<Self>,
        change_id: String,
    ) -> Result<(), NotebookError> {
        validate_id(&change_id)?;
        self.run_db(
            "mark_coach_game_comment_undone",
            move |open, _max_entries, _cancel| {
                open.connection.execute(
                "UPDATE CoachChanges SET Undone = 1 WHERE Id = ?1 AND EntryKind = 'gameComment'",
                params![change_id],
            )?;
                Ok(())
            },
        )
        .await
    }

    /// The changes an undo of several takes, in the groups it tries (one group, or for
    /// [`CoachUndoSelection::LastAnswer`] each earlier turn with a live change, newest first),
    /// every group newest first. Nothing is undone.
    pub(crate) async fn coach_undo_plan(
        self: &Arc<Self>,
        selection: CoachUndoSelection,
    ) -> Result<Vec<CoachUndoGroup>, NotebookError> {
        validate_undo_selection(&selection)?;
        self.run_db("coach_undo_plan", move |open, _max_entries, _cancel| {
            let conn = &open.connection;
            let groups = match selection {
                CoachUndoSelection::Turn(turn_id) => vec![CoachUndoGroup {
                    turn_id: None,
                    changes: planned_changes(conn, &coach_change_ids_of_turn(conn, &turn_id)?)?,
                }],
                CoachUndoSelection::Ids(ids) => {
                    let mut seen = std::collections::HashSet::new();
                    let unique: Vec<String> = ids
                        .into_iter()
                        .filter(|id| seen.insert(id.clone()))
                        .collect();
                    let mut changes = planned_changes(conn, &unique)?;
                    changes.sort_by_key(|change| std::cmp::Reverse(change.seq));
                    vec![CoachUndoGroup {
                        turn_id: None,
                        changes,
                    }]
                }
                CoachUndoSelection::LastAnswer { current_turn_id } => {
                    let mut groups = Vec::new();
                    for turn_id in recent_turns_with_live_changes(conn, &current_turn_id)? {
                        let changes =
                            planned_changes(conn, &coach_change_ids_of_turn(conn, &turn_id)?)?;
                        groups.push(CoachUndoGroup {
                            turn_id: Some(turn_id),
                            changes,
                        });
                    }
                    groups
                }
            };
            Ok(groups)
        })
        .await
    }

    /// One change's kind and, for a game-comment change, its state and kept content.
    pub(crate) async fn planned_coach_change(
        self: &Arc<Self>,
        change_id: String,
    ) -> Result<Option<PlannedCoachChange>, NotebookError> {
        validate_id(&change_id)?;
        self.run_db(
            "planned_coach_change",
            move |open, _max_entries, _cancel| {
                Ok(planned_changes(&open.connection, &[change_id])?
                    .into_iter()
                    .find(|change| change.kind.is_some()))
            },
        )
        .await
    }

    /// Whether a Coach training change can still be undone, changing nothing (area 3): checked
    /// before a material's kept text is swapped back, so a refused undo never touches the file.
    pub(crate) async fn coach_change_undoable(
        self: &Arc<Self>,
        change_id: String,
    ) -> Result<bool, NotebookError> {
        validate_id(&change_id)?;
        self.run_db(
            "coach_change_undoable",
            move |open, _max_entries, _cancel| {
                let Some(record) = read_coach_change_row(&open.connection, &change_id)? else {
                    return Ok(false);
                };
                if record.undone {
                    return Ok(false);
                }
                match coach_training::check_undoable(&open.connection, &record, &change_id) {
                    Ok(_) => Ok(true),
                    Err(StoreOpError::Domain(
                        NotebookError::InvalidInput | NotebookError::NotFound,
                    )) => Ok(false),
                    Err(other) => Err(other),
                }
            },
        )
        .await
    }

    /// Writes a game note for the Coach (Coach write access, area 1) in one transaction: a game
    /// without a note gets one (the Coach's); a game with one gets the incoming content added
    /// ([`GameNoteWriteMode::Add`], through [`merge_into_note`]) or replaces the note's content
    /// ([`GameNoteWriteMode::Replace`]), which a note of the player's takes only with
    /// `player_agreed`. Every write records a `gameNote` change with the complete previous note
    /// and marks the note with that change; a write that changes nothing records nothing. Kinds of
    /// mistake and principle marks are checked on the incoming items only. A refusal stores
    /// nothing and is an outcome; only store-wide failures are errors.
    pub(crate) async fn coach_write_game_note(
        self: &Arc<Self>,
        input: CoachGameNoteWrite,
    ) -> Result<CoachGameNoteOutcome, NotebookError> {
        validate_id(&input.turn_id)?;
        let max_game_notes = self.max_game_notes;
        let now = self.now_ms();
        let today = self.local_now().date();

        self.run_db("coach_write_game_note", move |open, _max_entries, cancel| {
            use CoachGameNoteRefusal as Refusal;
            let refused = |refusal: Refusal| -> Result<CoachGameNoteOutcome, StoreOpError<NotebookError>> {
                Ok(CoachGameNoteOutcome::Refused(refusal))
            };
            if !coach_turn_has_game_note_capacity(&open.connection, &input.turn_id)? {
                return refused(Refusal::TurnLimit);
            }
            let mut takeaways = Vec::with_capacity(input.takeaways.len());
            for takeaway in input.takeaways {
                let category_id = match takeaway.category.as_deref().map(str::trim) {
                    None | Some("") => None,
                    Some(name) => {
                        let id: Option<String> = open
                            .connection
                            .query_row(
                                "SELECT Id FROM MistakeCategories WHERE NameLower = ?1",
                                params![name.to_lowercase()],
                                |row| row.get(0),
                            )
                            .optional()?;
                        match id {
                            Some(id) => Some(id),
                            None => return refused(Refusal::UnknownCategory),
                        }
                    }
                };
                takeaways.push(SaveGameNoteTakeawayInput {
                    moves_before: takeaway.moves_before,
                    position_fen: takeaway.position_fen,
                    move_san: takeaway.move_san,
                    move_label: takeaway.move_label,
                    category_id,
                    text: takeaway.text,
                });
            }
            let mut principle_marks = Vec::with_capacity(input.principle_marks.len());
            for mark in input.principle_marks {
                let title: Option<String> = open
                    .connection
                    .query_row(
                        "SELECT Title FROM Entries \
                         WHERE Id = ?1 AND Kind = 'principle' AND Archived = 0 AND InFocus = 1",
                        params![&mark.principle_id],
                        |row| row.get(0),
                    )
                    .optional()?;
                let Some(principle_title) = title else {
                    return refused(Refusal::PrincipleNotInFocus);
                };
                principle_marks.push(GameNotePrincipleMark {
                    principle_id: mark.principle_id,
                    principle_title,
                    kept: mark.kept,
                });
            }
            let header = input.header;
            let mut incoming = match validate_game_note_input(SaveGameNoteInput {
                analysis_key: header.analysis_key,
                white: header.white,
                black: header.black,
                date: header.date,
                date_key: header.date_key,
                result: header.result,
                event: header.event,
                mainline_plies: header.mainline_plies,
                start_fen: header.start_fen,
                orientation: header.orientation,
                mainline_san: header.mainline_san,
                conclusion: input.conclusion,
                principle_marks,
                takeaways,
                source_id: input.source_id,
                content_id: input.content_id,
                row_number_hint: input.row_number_hint,
                time_class: header.time_class,
            }) {
                Ok(note) => note,
                Err(NotebookError::InvalidInput) => return refused(Refusal::Invalid),
                Err(other) => return Err(StoreOpError::Domain(other)),
            };
            // Whole-game takeaways after the move takeaways, as a note is ordered when read.
            incoming
                .takeaways
                .sort_by_key(|takeaway| (takeaway.moves_before.is_none(), takeaway.moves_before));

            let stored = fetch_game_note_by_key(&open.connection, &incoming.analysis_key, cancel)?;
            let change_id = Uuid::new_v4().to_string();
            let (write, created_at, writer, previous) = match stored {
                None => {
                    let count: i64 = open.connection.query_row(
                        "SELECT COUNT(*) FROM GameNotes",
                        [],
                        |row| row.get(0),
                    )?;
                    if count >= max_game_notes as i64 {
                        return refused(Refusal::Full);
                    }
                    (incoming, now, NotebookEntryWriter::Coach, None)
                }
                Some(stored) => {
                    let (write, created_at) = match input.mode {
                        GameNoteWriteMode::Add => match merge_into_note(stored.clone(), incoming) {
                            Some(merged) => merged,
                            None => return Ok(CoachGameNoteOutcome::Unchanged { note: stored }),
                        },
                        GameNoteWriteMode::Replace => {
                            if stored.writer == NotebookEntryWriter::User && !input.player_agreed {
                                return refused(Refusal::PlayersNote);
                            }
                            if origin_omitted(&incoming) {
                                copy_origin_from_stored(&mut incoming, &stored);
                            }
                            if game_note_content_equals(&stored, &incoming) {
                                return Ok(CoachGameNoteOutcome::Unchanged { note: stored });
                            }
                            (incoming, stored.created_at as i64)
                        }
                    };
                    let mark = game_note_coach_mark(&open.connection, &stored.analysis_key)?.flatten();
                    let writer = stored.writer;
                    let snapshot = serde_json::to_string(&GameNoteSnapshot {
                        note: stored,
                        coach_change_id: mark,
                    })
                    .map_err(|err| {
                        log::warn!("notebook: game note snapshot did not serialize: {err}");
                        StoreOpError::Domain(NotebookError::Storage)
                    })?;
                    (write, created_at, writer, Some(snapshot))
                }
            };

            let entry_title = game_note_change_title(&write.white, &write.black, &write.date);
            maybe_run_daily_backup(open, today, cancel);
            let tx = open.connection.unchecked_transaction()?;
            write_game_note(
                &tx,
                &write,
                created_at,
                now,
                GameNoteOwner {
                    writer,
                    coach_change_id: Some(&change_id),
                },
            )?;
            record_coach_change(
                &tx,
                NewCoachChange {
                    change_id: &change_id,
                    changed_at: now,
                    turn_id: &input.turn_id,
                    action: if previous.is_some() {
                        CoachChangeAction::Changed
                    } else {
                        CoachChangeAction::Written
                    },
                    entry_id: &write.analysis_key,
                    entry_kind: CoachChangeKind::GameNote,
                    entry_title: &entry_title,
                    previous_title: None,
                    previous_body: None,
                    previous_group: None,
                    previous_writer: None,
                    previous_coach_change_id: None,
                    previous_game_note: previous.as_deref(),
                    previous_row: None,
                    previous_when_to_use: None,
                    previous_lesson: None,
                },
                #[cfg(test)]
                false,
            )?;
            let note = fetch_game_note_by_key(&tx, &write.analysis_key, cancel)?
                .ok_or(StoreOpError::Domain(NotebookError::Storage))?;
            tx.commit()?;
            Ok(if previous.is_some() {
                CoachGameNoteOutcome::Updated { note, change_id }
            } else {
                CoachGameNoteOutcome::Created { note, change_id }
            })
        })
        .await
    }

    /// The titles and bodies the notes import's comparison sends of the notebook (step 8, R1.5):
    /// entries of the kinds principle, lesson and note that are not archived, by either writer,
    /// newest updated first, at most [`MAX_IMPORT_COMPARE_ENTRIES`]. The Coach's notes about the player (`coachNote`) and
    /// archived entries are never read here.
    pub(crate) async fn import_compare_entries(
        self: &Arc<Self>,
    ) -> Result<Vec<(String, String)>, NotebookError> {
        self.run_db(
            "import_compare_entries",
            move |open, _max_entries, cancel| {
                let mut stmt = open.connection.prepare(
                    "SELECT Title, Body FROM Entries \
                 WHERE Kind IN ('principle', 'lesson', 'note') AND Archived = 0 \
                 ORDER BY UpdatedAt DESC, Id ASC \
                 LIMIT ?1",
                )?;
                let rows = stmt.query_map(params![MAX_IMPORT_COMPARE_ENTRIES], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })?;
                let mut entries = Vec::new();
                for row in rows {
                    if cancel.is_cancelled() {
                        return Err(StoreOpError::Cancelled);
                    }
                    entries.push(row?);
                }
                Ok(entries)
            },
        )
        .await
    }

    /// Lists non-archived Coach's notes ordered by most recently updated first (C3 part 2).
    pub(crate) async fn list_coach_notes_by_recency(
        self: &Arc<Self>,
        limit: u32,
    ) -> Result<Vec<NotebookEntry>, NotebookError> {
        self.list_kind_by_recency(NotebookEntryKind::CoachNote, limit)
            .await
    }

    /// Lists non-archived procedures ordered by most recently updated first (the procedures index).
    pub(crate) async fn list_procedures_by_recency(
        self: &Arc<Self>,
        limit: u32,
    ) -> Result<Vec<NotebookEntry>, NotebookError> {
        self.list_kind_by_recency(NotebookEntryKind::Procedure, limit)
            .await
    }

    async fn list_kind_by_recency(
        self: &Arc<Self>,
        kind: NotebookEntryKind,
        limit: u32,
    ) -> Result<Vec<NotebookEntry>, NotebookError> {
        if limit == 0 || limit > MAX_PAGE_LIMIT {
            return Err(NotebookError::InvalidInput);
        }
        self.run_db("list_kind_by_recency", move |open, _max_entries, cancel| {
            let sql = format!(
                "SELECT {ENTRY_SELECT_COLUMNS} \
                     FROM Entries \
                     WHERE Kind = ?1 AND Archived = 0 \
                     ORDER BY UpdatedAt DESC, Id ASC \
                     LIMIT ?2"
            );
            let mut stmt = open.connection.prepare(&sql)?;
            let rows = stmt.query_map(params![kind.as_str(), limit], row_to_entry)?;
            let mut entries = Vec::new();
            for row in rows {
                if cancel.is_cancelled() {
                    return Err(StoreOpError::Cancelled);
                }
                entries.push(row?);
            }
            Ok(entries)
        })
        .await
    }

    /// Lists non-archived principles currently in focus, newest updated first (C3 part 4).
    pub(crate) async fn list_focus_principles(
        self: &Arc<Self>,
    ) -> Result<Vec<NotebookEntry>, NotebookError> {
        self.run_db(
            "list_focus_principles",
            move |open, _max_entries, cancel| {
                let sql = format!(
                    "SELECT {ENTRY_SELECT_COLUMNS} \
                 FROM Entries \
                 WHERE Kind = 'principle' AND Archived = 0 AND InFocus = 1 \
                 ORDER BY UpdatedAt DESC, Id ASC \
                 LIMIT ?1"
                );
                let mut stmt = open.connection.prepare(&sql)?;
                let rows = stmt.query_map(params![MAX_FOCUS_PRINCIPLES as u32], row_to_entry)?;
                let mut entries = Vec::new();
                for row in rows {
                    if cancel.is_cancelled() {
                        return Err(StoreOpError::Cancelled);
                    }
                    entries.push(row?);
                }
                Ok(entries)
            },
        )
        .await
    }

    /// Counts active entries of each kind and all game notes (C3 part 7).
    pub(crate) async fn count_all_kinds(
        self: &Arc<Self>,
    ) -> Result<NotebookKindCounts, NotebookError> {
        self.run_db("count_all_kinds", move |open, _max_entries, cancel| {
            count_notebook_kinds(&open.connection, false, None, cancel)
        })
        .await
    }

    /// Lists non-skipped training reviews of one period kind, newest first (C3 part 6, C4 `reviews`).
    pub(crate) async fn list_training_reviews_by_kind(
        self: &Arc<Self>,
        period_kind: TrainingReviewPeriodKind,
        limit: u32,
    ) -> Result<Vec<TrainingReview>, NotebookError> {
        if limit == 0 || limit > MAX_TRAINING_PAGE_LIMIT {
            return Err(NotebookError::InvalidInput);
        }
        let kind_str = period_kind.as_db().to_owned();
        self.run_db(
            "list_training_reviews_by_kind",
            move |open, _max_entries, cancel| {
                let mut stmt = open.connection.prepare(
                    "SELECT Id, PeriodKind, StartDate, EndDate, AnswersJson, RatingsJson, FactsJson, CreatedAt, UpdatedAt \
                     FROM TrainingReviews \
                     WHERE PeriodKind = ?1 AND Skipped = 0 \
                     ORDER BY EndDate DESC, StartDate DESC, CreatedAt DESC, Id ASC \
                     LIMIT ?2",
                )?;
                let rows = stmt.query_map(
                    params![&kind_str, i64::from(limit)],
                    row_to_training_review,
                )?;
                let mut reviews = Vec::new();
                for row in rows {
                    if cancel.is_cancelled() {
                        return Err(StoreOpError::Cancelled);
                    }
                    reviews.push(row?);
                }
                Ok(reviews)
            },
        )
        .await
    }

    /// Searches notebook entries and/or game notes for the personal Coach's `search_notebook` tool
    /// (C4). Without a search text (`None`, empty or blank) it lists the newest items, in the same
    /// order and with the same kind filter and limit (step 8, R3.4).
    pub(crate) async fn search_notebook_for_coach(
        self: &Arc<Self>,
        search: Option<String>,
        kind: Option<PersonalSearchKind>,
        limit: u32,
    ) -> Result<Vec<PersonalSearchHit>, NotebookError> {
        if limit == 0 || limit > MAX_PAGE_LIMIT {
            return Err(NotebookError::InvalidInput);
        }
        let search_lower = normalize_search(search.as_deref())?;
        self.run_db(
            "search_notebook_for_coach",
            move |open, _max_entries, cancel| {
                let conn = &open.connection;
                let mut hits = Vec::new();

                let search_entries = !matches!(kind, Some(PersonalSearchKind::GameNote));
                let search_game_notes = matches!(kind, None | Some(PersonalSearchKind::GameNote));

                if search_entries {
                    let kind_filter: Option<&str> = match kind {
                        Some(PersonalSearchKind::Principle) => Some("principle"),
                        Some(PersonalSearchKind::Lesson) => Some("lesson"),
                        Some(PersonalSearchKind::Note) => Some("note"),
                        Some(PersonalSearchKind::CoachNote) => Some("coachNote"),
                        Some(PersonalSearchKind::Procedure) => Some("procedure"),
                        Some(PersonalSearchKind::GameNote) | None => None,
                    };
                    let mut stmt = conn.prepare(
                        "SELECT Id, Kind, Title, GroupName, Body, Archived, UpdatedAt \
                         FROM Entries \
                         WHERE (?1 IS NULL OR Kind = ?1) \
                           AND (?2 IS NULL OR INSTR(SearchText, ?2) > 0) \
                         ORDER BY Archived ASC, UpdatedAt DESC, Id ASC \
                         LIMIT ?3",
                    )?;
                    let rows =
                        stmt.query_map(params![kind_filter, &search_lower, limit], |row| {
                            let id: String = row.get(0)?;
                            let kind_raw: String = row.get(1)?;
                            let title: String = row.get(2)?;
                            let group: Option<String> = row.get(3)?;
                            let body: String = row.get(4)?;
                            let archived: i32 = row.get(5)?;
                            let updated_at: i64 = row.get(6)?;
                            let parsed_kind = match kind_raw.as_str() {
                                "principle" => PersonalSearchKind::Principle,
                                "lesson" => PersonalSearchKind::Lesson,
                                "note" => PersonalSearchKind::Note,
                                "coachNote" => PersonalSearchKind::CoachNote,
                                "procedure" => PersonalSearchKind::Procedure,
                                other => {
                                    return Err(rusqlite::Error::FromSqlConversionFailure(
                                        1,
                                        rusqlite::types::Type::Text,
                                        Box::new(std::io::Error::new(
                                            std::io::ErrorKind::InvalidData,
                                            format!("unknown notebook entry kind: {other}"),
                                        )),
                                    ));
                                }
                            };
                            Ok(PersonalSearchHit {
                                id,
                                kind: parsed_kind,
                                title,
                                group,
                                snippet: truncate_chars(&body, MAX_COACH_SEARCH_SNIPPET_CHARS),
                                archived: archived != 0,
                                updated_at,
                            })
                        })?;
                    for row in rows {
                        if cancel.is_cancelled() {
                            return Err(StoreOpError::Cancelled);
                        }
                        hits.push(row?);
                    }
                }

                if search_game_notes {
                    let mut stmt = conn.prepare(
                        "SELECT AnalysisKey, White, Black, Date, Result, Conclusion, UpdatedAt \
                         FROM GameNotes \
                         WHERE (?1 IS NULL OR INSTR(SearchText, ?1) > 0) \
                         ORDER BY UpdatedAt DESC, AnalysisKey ASC \
                         LIMIT ?2",
                    )?;
                    let rows = stmt.query_map(params![&search_lower, limit], |row| {
                        let id: String = row.get(0)?;
                        let white: String = row.get(1)?;
                        let black: String = row.get(2)?;
                        let date: String = row.get(3)?;
                        let result: String = row.get(4)?;
                        let conclusion: String = row.get(5)?;
                        let updated_at: i64 = row.get(6)?;
                        let title = if date.is_empty() {
                            format!("{white} - {black} ({result})")
                        } else {
                            format!("{white} - {black} ({result}, {date})")
                        };
                        Ok(PersonalSearchHit {
                            id,
                            kind: PersonalSearchKind::GameNote,
                            title,
                            group: None,
                            snippet: truncate_chars(&conclusion, MAX_COACH_SEARCH_SNIPPET_CHARS),
                            archived: false,
                            updated_at,
                        })
                    })?;
                    for row in rows {
                        if cancel.is_cancelled() {
                            return Err(StoreOpError::Cancelled);
                        }
                        hits.push(row?);
                    }
                }

                if search_entries && search_game_notes {
                    hits.sort_by(|a, b| {
                        a.archived
                            .cmp(&b.archived)
                            .then_with(|| b.updated_at.cmp(&a.updated_at))
                            .then_with(|| a.id.cmp(&b.id))
                    });
                    hits.truncate(limit as usize);
                }

                Ok(hits)
            },
        )
        .await
    }

    /// The player's kinds of mistake by name, in their order, for the board part of a personal
    /// Coach turn (step 4, K1). Reads only: unlike [`Self::list_mistake_categories`] it never seeds
    /// the default set, so a player who has not opened the categories yet has none.
    pub(crate) async fn mistake_category_names_for_coach(
        self: &Arc<Self>,
    ) -> Result<Vec<String>, NotebookError> {
        self.run_db(
            "mistake_category_names_for_coach",
            move |open, _max_entries, cancel| {
                Ok(fetch_all_mistake_categories(&open.connection, cancel)?
                    .into_iter()
                    .map(|category| category.name)
                    .collect())
            },
        )
        .await
    }

    /// The identifier each game had when its note was written, for the notes that know it: an edit
    /// of the game's comments may have replaced it since ([`ReviewCache::note_former_ids`]).
    ///
    /// [`ReviewCache::note_former_ids`]: super::review_cache::ReviewCache::note_former_ids
    pub(crate) async fn game_note_origin_ids(
        self: &Arc<Self>,
    ) -> Result<Vec<super::review_cache::FormerGameId>, NotebookError> {
        self.run_db("game_note_origin_ids", move |open, _max_entries, cancel| {
            let mut statement = open.connection.prepare(
                "SELECT OriginContentId, OriginSourceId, AnalysisKey, White, Black, DateKey \
                     FROM GameNotes \
                     WHERE OriginContentId IS NOT NULL AND OriginSourceId IS NOT NULL",
            )?;
            let mut rows = statement.query([])?;
            let mut origins = Vec::new();
            while let Some(row) = rows.next()? {
                if cancel.is_cancelled() {
                    return Err(StoreOpError::Cancelled);
                }
                origins.push(super::review_cache::FormerGameId {
                    content_id: row.get(0)?,
                    source_id: row.get(1)?,
                    analysis_key: row.get(2)?,
                    players: super::personal_databases::lookup_game_players(
                        &row.get::<_, String>(3)?,
                        &row.get::<_, String>(4)?,
                    ),
                    date_key: row.get(5)?,
                });
            }
            Ok(origins)
        })
        .await
    }

    /// Reads up to [`MAX_COACH_READ_IDS`] entries or game notes by identifier for `read_notebook` (C4).
    pub(crate) async fn read_notebook_items_for_coach(
        self: &Arc<Self>,
        ids: Vec<String>,
    ) -> Result<Vec<PersonalReadItem>, NotebookError> {
        if ids.is_empty() || ids.len() > MAX_COACH_READ_IDS {
            return Err(NotebookError::InvalidInput);
        }
        for id in &ids {
            if !is_valid_sha256_hex(id) {
                validate_id(id)?;
            }
        }
        self.run_db(
            "read_notebook_items_for_coach",
            move |open, _max_entries, cancel| {
                let conn = &open.connection;
                let needs_categories = ids.iter().any(|id| is_valid_sha256_hex(id));
                let category_names: std::collections::HashMap<String, String> = if needs_categories
                {
                    fetch_all_mistake_categories(conn, cancel)?
                        .into_iter()
                        .map(|cat| (cat.id, cat.name))
                        .collect()
                } else {
                    std::collections::HashMap::new()
                };
                let mut items = Vec::with_capacity(ids.len());
                for id in ids {
                    if cancel.is_cancelled() {
                        return Err(StoreOpError::Cancelled);
                    }
                    if is_valid_sha256_hex(&id) {
                        match fetch_game_note_by_key(conn, &id, cancel)? {
                            Some(note) => items.push(PersonalReadItem::GameNote {
                                note,
                                category_names: category_names.clone(),
                            }),
                            None => items.push(PersonalReadItem::NotFound(id)),
                        }
                    } else {
                        match fetch_entry_by_id(conn, &id)? {
                            Some(entry) => items.push(PersonalReadItem::Entry(entry)),
                            None => items.push(PersonalReadItem::NotFound(id)),
                        }
                    }
                }
                Ok(items)
            },
        )
        .await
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
    pub updated_at: i64,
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

const V2_ADDITIONS_SQL: &str = "\
    CREATE TABLE NotebookMeta ( \
        Key TEXT PRIMARY KEY NOT NULL, \
        Value TEXT NOT NULL \
    ); \
    CREATE TABLE MistakeCategories ( \
        Id TEXT PRIMARY KEY NOT NULL, \
        Name TEXT NOT NULL, \
        NameLower TEXT NOT NULL UNIQUE, \
        SortOrder INTEGER NOT NULL \
    ); \
    CREATE TABLE GameNotes ( \
        AnalysisKey TEXT PRIMARY KEY NOT NULL, \
        White TEXT NOT NULL, \
        Black TEXT NOT NULL, \
        Date TEXT NOT NULL, \
        DateKey TEXT, \
        Result TEXT NOT NULL, \
        Event TEXT NOT NULL, \
        MainlinePlies INTEGER NOT NULL, \
        StartFen TEXT NOT NULL, \
        Orientation TEXT NOT NULL CHECK (Orientation IN ('white', 'black')), \
        MainlineSan TEXT, \
        Conclusion TEXT NOT NULL, \
        SearchText TEXT NOT NULL, \
        CreatedAt INTEGER NOT NULL, \
        UpdatedAt INTEGER NOT NULL \
    ); \
    CREATE INDEX GameNotesOrder \
        ON GameNotes((DateKey IS NULL) ASC, DateKey DESC, UpdatedAt DESC, AnalysisKey ASC); \
    CREATE TABLE GameNoteTakeaways ( \
        Id TEXT PRIMARY KEY NOT NULL, \
        AnalysisKey TEXT NOT NULL REFERENCES GameNotes(AnalysisKey) ON DELETE CASCADE, \
        MovesBefore INTEGER, \
        PositionFen TEXT, \
        MoveSan TEXT, \
        MoveLabel TEXT, \
        CategoryId TEXT REFERENCES MistakeCategories(Id) ON DELETE SET NULL, \
        Text TEXT NOT NULL, \
        SortIndex INTEGER NOT NULL \
    ); \
    CREATE INDEX GameNoteTakeawaysByNote \
        ON GameNoteTakeaways(AnalysisKey, (MovesBefore IS NULL) ASC, MovesBefore ASC, SortIndex ASC); \
    CREATE TABLE GameNotePrincipleMarks ( \
        AnalysisKey TEXT NOT NULL REFERENCES GameNotes(AnalysisKey) ON DELETE CASCADE, \
        PrincipleId TEXT NOT NULL, \
        PrincipleTitle TEXT NOT NULL, \
        Kept INTEGER NOT NULL CHECK (Kept IN (0, 1)), \
        SortIndex INTEGER NOT NULL, \
        PRIMARY KEY (AnalysisKey, PrincipleId) \
    ); \
    CREATE INDEX GameNotePrincipleMarksByPrinciple \
        ON GameNotePrincipleMarks(PrincipleId, AnalysisKey);";

const V1_ENTRIES_SCHEMA_SQL: &str = "\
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
        ON Entries(Kind, Archived, InFocus DESC, GroupName, UpdatedAt DESC, Id ASC);";

const V3_ADDITIONS_SQL: &str = "\
    CREATE TABLE TrainingPlan ( \
        Id INTEGER PRIMARY KEY NOT NULL CHECK (Id = 1), \
        Goal TEXT NOT NULL, \
        Note TEXT NOT NULL, \
        FirstWeekday INTEGER NOT NULL CHECK (FirstWeekday BETWEEN 1 AND 7), \
        CreatedAt INTEGER NOT NULL, \
        UpdatedAt INTEGER NOT NULL \
    ); \
    CREATE TABLE TrainingAreas ( \
        Id TEXT PRIMARY KEY NOT NULL, \
        Name TEXT NOT NULL, \
        NameLower TEXT NOT NULL UNIQUE, \
        WeeklyTargetMinutes INTEGER CHECK (WeeklyTargetMinutes IS NULL OR WeeklyTargetMinutes BETWEEN 0 AND 10080), \
        SortOrder INTEGER NOT NULL \
    ); \
    CREATE TABLE TrainingReviewQuestions ( \
        Id TEXT PRIMARY KEY NOT NULL, \
        PeriodKind TEXT NOT NULL CHECK (PeriodKind IN ('week', 'month')), \
        Text TEXT NOT NULL, \
        SortOrder INTEGER NOT NULL \
    ); \
    CREATE INDEX TrainingReviewQuestionsByPeriod \
        ON TrainingReviewQuestions(PeriodKind, SortOrder ASC, Id ASC); \
    CREATE TABLE TrainingMaterials ( \
        Id TEXT PRIMARY KEY NOT NULL, \
        Title TEXT NOT NULL, \
        Kind TEXT, \
        AreaId TEXT REFERENCES TrainingAreas(Id) ON DELETE SET NULL, \
        Location TEXT, \
        Note TEXT NOT NULL, \
        Finished INTEGER NOT NULL DEFAULT 0 CHECK (Finished IN (0, 1)), \
        CreatedAt INTEGER NOT NULL, \
        UpdatedAt INTEGER NOT NULL \
    ); \
    CREATE INDEX TrainingMaterialsOrder \
        ON TrainingMaterials(Finished ASC, UpdatedAt DESC, Id ASC); \
    CREATE INDEX TrainingMaterialsByArea \
        ON TrainingMaterials(AreaId); \
    CREATE TABLE TrainingSessionNotes ( \
        Id TEXT PRIMARY KEY NOT NULL, \
        Date TEXT NOT NULL, \
        Minutes INTEGER NOT NULL CHECK (Minutes BETWEEN 1 AND 1440), \
        AreaId TEXT REFERENCES TrainingAreas(Id) ON DELETE SET NULL, \
        MaterialId TEXT REFERENCES TrainingMaterials(Id) ON DELETE SET NULL, \
        Text TEXT NOT NULL, \
        CreatedAt INTEGER NOT NULL, \
        UpdatedAt INTEGER NOT NULL \
    ); \
    CREATE INDEX TrainingSessionNotesByDate \
        ON TrainingSessionNotes(Date DESC, CreatedAt DESC, Id ASC); \
    CREATE INDEX TrainingSessionNotesByArea \
        ON TrainingSessionNotes(AreaId); \
    CREATE INDEX TrainingSessionNotesByMaterial \
        ON TrainingSessionNotes(MaterialId); \
    CREATE TABLE TrainingReviews ( \
        Id TEXT PRIMARY KEY NOT NULL, \
        PeriodKind TEXT NOT NULL CHECK (PeriodKind IN ('week', 'month')), \
        StartDate TEXT NOT NULL, \
        EndDate TEXT NOT NULL, \
        Skipped INTEGER NOT NULL DEFAULT 0 CHECK (Skipped IN (0, 1)), \
        AnswersJson TEXT NOT NULL, \
        RatingsJson TEXT NOT NULL, \
        FactsJson TEXT, \
        CreatedAt INTEGER NOT NULL, \
        UpdatedAt INTEGER NOT NULL, \
        UNIQUE (PeriodKind, StartDate) \
    ); \
    CREATE INDEX TrainingReviewsByKindDate \
        ON TrainingReviews(PeriodKind, StartDate DESC, EndDate DESC, Id ASC);";

const V4_ADDITIONS_SQL: &str = "\
    CREATE TABLE Entries_v4 ( \
        Id TEXT PRIMARY KEY NOT NULL, \
        Kind TEXT NOT NULL CHECK (Kind IN ('principle', 'lesson', 'note', 'coachNote')), \
        Writer TEXT NOT NULL DEFAULT 'user' CHECK (Writer IN ('user', 'coach')), \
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
        UpdatedAt INTEGER NOT NULL, \
        CHECK (Kind != 'lesson' OR Writer = 'user') \
    ); \
    INSERT INTO Entries_v4 ( \
        Id, Kind, Writer, Title, Body, GroupName, Source, InFocus, Archived, \
        PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt \
    ) \
    SELECT \
        Id, Kind, 'user', Title, Body, GroupName, Source, InFocus, Archived, \
        PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt \
    FROM Entries; \
    DROP TABLE Entries; \
    ALTER TABLE Entries_v4 RENAME TO Entries; \
    CREATE INDEX EntriesListOrder \
        ON Entries(Kind, Archived, InFocus DESC, GroupName, UpdatedAt DESC, Id ASC); \
    CREATE TABLE CoachChanges ( \
        Seq INTEGER PRIMARY KEY AUTOINCREMENT, \
        Id TEXT NOT NULL UNIQUE, \
        ChangedAt INTEGER NOT NULL, \
        TurnId TEXT NOT NULL, \
        Action TEXT NOT NULL CHECK (Action IN ('written', 'changed', 'archived')), \
        EntryId TEXT NOT NULL, \
        EntryKind TEXT NOT NULL CHECK (EntryKind IN ('principle', 'note', 'coachNote')), \
        EntryTitle TEXT NOT NULL, \
        PreviousTitle TEXT, \
        PreviousBody TEXT, \
        PreviousGroup TEXT, \
        Undone INTEGER NOT NULL DEFAULT 0 CHECK (Undone IN (0, 1)) \
    ); \
    CREATE INDEX CoachChangesByTurn \
        ON CoachChanges(TurnId, Seq DESC); \
    CREATE INDEX CoachChangesByEntry \
        ON CoachChanges(EntryId, Seq DESC);";

/// Schema 5 (step 18, A): the player's profile in their own words, and `CoachChanges` rebuilt so
/// that a Coach change of a profile field is recorded and undoable (kind `profile`, the entry id is
/// the field's name, the previous writer is kept). SQLite cannot widen a CHECK in place.
const V5_ADDITIONS_SQL: &str = "\
    CREATE TABLE PlayerProfile ( \
        Field TEXT PRIMARY KEY NOT NULL CHECK (Field IN ( \
            'style', 'mentalGame', 'timeManagement', 'strengths', 'weaknesses', 'other' \
        )), \
        Text TEXT NOT NULL, \
        Writer TEXT NOT NULL CHECK (Writer IN ('user', 'coach')), \
        UpdatedAt INTEGER NOT NULL \
    ); \
    CREATE TABLE CoachChanges_v5 ( \
        Seq INTEGER PRIMARY KEY AUTOINCREMENT, \
        Id TEXT NOT NULL UNIQUE, \
        ChangedAt INTEGER NOT NULL, \
        TurnId TEXT NOT NULL, \
        Action TEXT NOT NULL CHECK (Action IN ('written', 'changed', 'archived')), \
        EntryId TEXT NOT NULL, \
        EntryKind TEXT NOT NULL CHECK (EntryKind IN ('principle', 'note', 'coachNote', 'profile')), \
        EntryTitle TEXT NOT NULL, \
        PreviousTitle TEXT, \
        PreviousBody TEXT, \
        PreviousGroup TEXT, \
        PreviousWriter TEXT CHECK (PreviousWriter IS NULL OR PreviousWriter IN ('user', 'coach')), \
        Undone INTEGER NOT NULL DEFAULT 0 CHECK (Undone IN (0, 1)) \
    ); \
    INSERT INTO CoachChanges_v5 ( \
        Seq, Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, \
        PreviousTitle, PreviousBody, PreviousGroup, PreviousWriter, Undone \
    ) \
    SELECT \
        Seq, Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, \
        PreviousTitle, PreviousBody, PreviousGroup, NULL, Undone \
    FROM CoachChanges; \
    DROP TABLE CoachChanges; \
    ALTER TABLE CoachChanges_v5 RENAME TO CoachChanges; \
    CREATE INDEX CoachChangesByTurn \
        ON CoachChanges(TurnId, Seq DESC); \
    CREATE INDEX CoachChangesByEntry \
        ON CoachChanges(EntryId, Seq DESC);";

/// Schema 6: a lesson's board picture, as the id of a photo in the content-addressed photo store
/// (`scoresheet_photo_store`). The photo sweep reads this column as a mark source.
const V6_ADDITIONS_SQL: &str = "ALTER TABLE Entries ADD COLUMN PictureId TEXT;";

/// Schema 7 (step 19, E): the player's chess background, a seventh profile field. `PlayerProfile`
/// is rebuilt with the field's CHECK widened (SQLite cannot widen a CHECK in place); its rows are
/// kept as they are.
const V7_ADDITIONS_SQL: &str = "\
    CREATE TABLE PlayerProfile_v7 ( \
        Field TEXT PRIMARY KEY NOT NULL CHECK (Field IN ( \
            'style', 'mentalGame', 'timeManagement', 'strengths', 'weaknesses', 'other', \
            'background' \
        )), \
        Text TEXT NOT NULL, \
        Writer TEXT NOT NULL CHECK (Writer IN ('user', 'coach')), \
        UpdatedAt INTEGER NOT NULL \
    ); \
    INSERT INTO PlayerProfile_v7 (Field, Text, Writer, UpdatedAt) \
        SELECT Field, Text, Writer, UpdatedAt FROM PlayerProfile; \
    DROP TABLE PlayerProfile; \
    ALTER TABLE PlayerProfile_v7 RENAME TO PlayerProfile;";

/// Schema 9 (Coach step 21): the mark of the newest Coach change on an entry the player wrote and
/// on a material the Coach created (`CoachChangeId`, cleared by any write of the player), and
/// `CoachChanges` rebuilt so that a Coach change of a lesson and a Coach-created material are
/// recorded, with the mark the change replaced (`PreviousCoachChangeId`). SQLite cannot widen a
/// CHECK in place.
const V9_ADDITIONS_SQL: &str = "\
    ALTER TABLE Entries ADD COLUMN CoachChangeId TEXT; \
    ALTER TABLE TrainingMaterials ADD COLUMN CoachChangeId TEXT; \
    CREATE TABLE CoachChanges_v9 ( \
        Seq INTEGER PRIMARY KEY AUTOINCREMENT, \
        Id TEXT NOT NULL UNIQUE, \
        ChangedAt INTEGER NOT NULL, \
        TurnId TEXT NOT NULL, \
        Action TEXT NOT NULL CHECK (Action IN ('written', 'changed', 'archived')), \
        EntryId TEXT NOT NULL, \
        EntryKind TEXT NOT NULL CHECK (EntryKind IN ( \
            'principle', 'lesson', 'note', 'coachNote', 'profile', 'material' \
        )), \
        EntryTitle TEXT NOT NULL, \
        PreviousTitle TEXT, \
        PreviousBody TEXT, \
        PreviousGroup TEXT, \
        PreviousWriter TEXT CHECK (PreviousWriter IS NULL OR PreviousWriter IN ('user', 'coach')), \
        PreviousCoachChangeId TEXT, \
        Undone INTEGER NOT NULL DEFAULT 0 CHECK (Undone IN (0, 1)) \
    ); \
    INSERT INTO CoachChanges_v9 ( \
        Seq, Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, \
        PreviousTitle, PreviousBody, PreviousGroup, PreviousWriter, PreviousCoachChangeId, Undone \
    ) \
    SELECT \
        Seq, Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, \
        PreviousTitle, PreviousBody, PreviousGroup, PreviousWriter, NULL, Undone \
    FROM CoachChanges; \
    DROP TABLE CoachChanges; \
    ALTER TABLE CoachChanges_v9 RENAME TO CoachChanges; \
    CREATE INDEX CoachChangesByTurn \
        ON CoachChanges(TurnId, Seq DESC); \
    CREATE INDEX CoachChangesByEntry \
        ON CoachChanges(EntryId, Seq DESC);";

/// Schema 10 (Coach write access, area 1): who wrote a game note (`Writer`) and the mark of the
/// newest Coach change on it (`CoachChangeId`, cleared by any save of the player), and
/// `CoachChanges` rebuilt so that a Coach change of a game note is recorded with the complete note
/// it replaced (`PreviousGameNote`, JSON). SQLite cannot widen a CHECK in place.
const V10_ADDITIONS_SQL: &str = "\
    ALTER TABLE GameNotes ADD COLUMN Writer TEXT NOT NULL DEFAULT 'user' \
        CHECK (Writer IN ('user', 'coach')); \
    ALTER TABLE GameNotes ADD COLUMN CoachChangeId TEXT; \
    CREATE TABLE CoachChanges_v10 ( \
        Seq INTEGER PRIMARY KEY AUTOINCREMENT, \
        Id TEXT NOT NULL UNIQUE, \
        ChangedAt INTEGER NOT NULL, \
        TurnId TEXT NOT NULL, \
        Action TEXT NOT NULL CHECK (Action IN ('written', 'changed', 'archived')), \
        EntryId TEXT NOT NULL, \
        EntryKind TEXT NOT NULL CHECK (EntryKind IN ( \
            'principle', 'lesson', 'note', 'coachNote', 'profile', 'material', 'gameNote' \
        )), \
        EntryTitle TEXT NOT NULL, \
        PreviousTitle TEXT, \
        PreviousBody TEXT, \
        PreviousGroup TEXT, \
        PreviousWriter TEXT CHECK (PreviousWriter IS NULL OR PreviousWriter IN ('user', 'coach')), \
        PreviousCoachChangeId TEXT, \
        PreviousGameNote TEXT, \
        Undone INTEGER NOT NULL DEFAULT 0 CHECK (Undone IN (0, 1)) \
    ); \
    INSERT INTO CoachChanges_v10 ( \
        Seq, Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, \
        PreviousTitle, PreviousBody, PreviousGroup, PreviousWriter, PreviousCoachChangeId, \
        PreviousGameNote, Undone \
    ) \
    SELECT \
        Seq, Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, \
        PreviousTitle, PreviousBody, PreviousGroup, PreviousWriter, PreviousCoachChangeId, \
        NULL, Undone \
    FROM CoachChanges; \
    DROP TABLE CoachChanges; \
    ALTER TABLE CoachChanges_v10 RENAME TO CoachChanges; \
    CREATE INDEX CoachChangesByTurn \
        ON CoachChanges(TurnId, Seq DESC); \
    CREATE INDEX CoachChangesByEntry \
        ON CoachChanges(EntryId, Seq DESC);";

/// `CoachChanges` rebuilt so that a Coach change of a stored game's comments (area 2) is recorded
/// with the game content its undo restores (`PreviousGame`, JSON).
const V11_ADDITIONS_SQL: &str = "\
    CREATE TABLE CoachChanges_v11 ( \
        Seq INTEGER PRIMARY KEY AUTOINCREMENT, \
        Id TEXT NOT NULL UNIQUE, \
        ChangedAt INTEGER NOT NULL, \
        TurnId TEXT NOT NULL, \
        Action TEXT NOT NULL CHECK (Action IN ('written', 'changed', 'archived')), \
        EntryId TEXT NOT NULL, \
        EntryKind TEXT NOT NULL CHECK (EntryKind IN ( \
            'principle', 'lesson', 'note', 'coachNote', 'profile', 'material', 'gameNote', \
            'gameComment' \
        )), \
        EntryTitle TEXT NOT NULL, \
        PreviousTitle TEXT, \
        PreviousBody TEXT, \
        PreviousGroup TEXT, \
        PreviousWriter TEXT CHECK (PreviousWriter IS NULL OR PreviousWriter IN ('user', 'coach')), \
        PreviousCoachChangeId TEXT, \
        PreviousGameNote TEXT, \
        PreviousGame TEXT, \
        Undone INTEGER NOT NULL DEFAULT 0 CHECK (Undone IN (0, 1)) \
    ); \
    INSERT INTO CoachChanges_v11 ( \
        Seq, Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, \
        PreviousTitle, PreviousBody, PreviousGroup, PreviousWriter, PreviousCoachChangeId, \
        PreviousGameNote, PreviousGame, Undone \
    ) \
    SELECT \
        Seq, Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, \
        PreviousTitle, PreviousBody, PreviousGroup, PreviousWriter, PreviousCoachChangeId, \
        PreviousGameNote, NULL, Undone \
    FROM CoachChanges; \
    DROP TABLE CoachChanges; \
    ALTER TABLE CoachChanges_v11 RENAME TO CoachChanges; \
    CREATE INDEX CoachChangesByTurn \
        ON CoachChanges(TurnId, Seq DESC); \
    CREATE INDEX CoachChangesByEntry \
        ON CoachChanges(EntryId, Seq DESC);";

/// Coach write access, area 3 (the training side): `CoachChanges` rebuilt to admit the plan,
/// tasks, dates, session notes and reviews, the `deleted` action, and `PreviousRow` (the JSON
/// snapshot of the item before a change or delete); the training tables gain the Coach's mark
/// (`CoachChangeId`) and their writer (`Writer`: `user` for every existing row, except a material
/// the Coach created and the player has not touched since, which stays the Coach's).
const V12_ADDITIONS_SQL: &str = "\
    CREATE TABLE CoachChanges_v12 ( \
        Seq INTEGER PRIMARY KEY AUTOINCREMENT, \
        Id TEXT NOT NULL UNIQUE, \
        ChangedAt INTEGER NOT NULL, \
        TurnId TEXT NOT NULL, \
        Action TEXT NOT NULL CHECK (Action IN ('written', 'changed', 'archived', 'deleted')), \
        EntryId TEXT NOT NULL, \
        EntryKind TEXT NOT NULL CHECK (EntryKind IN ( \
            'principle', 'lesson', 'note', 'coachNote', 'profile', 'material', 'gameNote', \
            'gameComment', 'plan', 'task', 'event', 'sessionNote', 'review' \
        )), \
        EntryTitle TEXT NOT NULL, \
        PreviousTitle TEXT, \
        PreviousBody TEXT, \
        PreviousGroup TEXT, \
        PreviousWriter TEXT CHECK (PreviousWriter IS NULL OR PreviousWriter IN ('user', 'coach')), \
        PreviousCoachChangeId TEXT, \
        PreviousGameNote TEXT, \
        PreviousGame TEXT, \
        PreviousRow TEXT, \
        Undone INTEGER NOT NULL DEFAULT 0 CHECK (Undone IN (0, 1)) \
    ); \
    INSERT INTO CoachChanges_v12 ( \
        Seq, Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, \
        PreviousTitle, PreviousBody, PreviousGroup, PreviousWriter, PreviousCoachChangeId, \
        PreviousGameNote, PreviousGame, PreviousRow, Undone \
    ) \
    SELECT \
        Seq, Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, \
        PreviousTitle, PreviousBody, PreviousGroup, PreviousWriter, PreviousCoachChangeId, \
        PreviousGameNote, PreviousGame, NULL, Undone \
    FROM CoachChanges; \
    DROP TABLE CoachChanges; \
    ALTER TABLE CoachChanges_v12 RENAME TO CoachChanges; \
    CREATE INDEX CoachChangesByTurn \
        ON CoachChanges(TurnId, Seq DESC); \
    CREATE INDEX CoachChangesByEntry \
        ON CoachChanges(EntryId, Seq DESC); \
    ALTER TABLE TrainingPlan ADD COLUMN CoachChangeId TEXT; \
    ALTER TABLE TrainingPlan ADD COLUMN Writer TEXT NOT NULL DEFAULT 'user' \
        CHECK (Writer IN ('user', 'coach')); \
    ALTER TABLE TrainingTasks ADD COLUMN CoachChangeId TEXT; \
    ALTER TABLE TrainingTasks ADD COLUMN Writer TEXT NOT NULL DEFAULT 'user' \
        CHECK (Writer IN ('user', 'coach')); \
    ALTER TABLE CalendarEvents ADD COLUMN CoachChangeId TEXT; \
    ALTER TABLE CalendarEvents ADD COLUMN Writer TEXT NOT NULL DEFAULT 'user' \
        CHECK (Writer IN ('user', 'coach')); \
    ALTER TABLE TrainingSessionNotes ADD COLUMN CoachChangeId TEXT; \
    ALTER TABLE TrainingSessionNotes ADD COLUMN Writer TEXT NOT NULL DEFAULT 'user' \
        CHECK (Writer IN ('user', 'coach')); \
    ALTER TABLE TrainingReviews ADD COLUMN CoachChangeId TEXT; \
    ALTER TABLE TrainingReviews ADD COLUMN Writer TEXT NOT NULL DEFAULT 'user' \
        CHECK (Writer IN ('user', 'coach')); \
    ALTER TABLE TrainingMaterials ADD COLUMN Writer TEXT NOT NULL DEFAULT 'user' \
        CHECK (Writer IN ('user', 'coach')); \
    UPDATE TrainingMaterials SET Writer = 'coach' WHERE CoachChangeId IS NOT NULL;";

/// Optional origin of the stored Library or database game on each game note (schema 13).
const V13_ADDITIONS_SQL: &str = "\
    ALTER TABLE GameNotes ADD COLUMN OriginSourceId TEXT; \
    ALTER TABLE GameNotes ADD COLUMN OriginContentId TEXT; \
    ALTER TABLE GameNotes ADD COLUMN OriginRowNumberHint INTEGER;";

/// Schema 14: procedure kind, WhenToUse on Entries, PreviousWhenToUse on CoachChanges. SQLite
/// cannot widen a CHECK in place, so both tables are rebuilt.
const V14_ADDITIONS_SQL: &str = "\
    CREATE TABLE Entries_v14 ( \
        Id TEXT PRIMARY KEY NOT NULL, \
        Kind TEXT NOT NULL CHECK (Kind IN ('principle', 'lesson', 'note', 'coachNote', 'procedure')), \
        Writer TEXT NOT NULL DEFAULT 'user' CHECK (Writer IN ('user', 'coach')), \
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
        UpdatedAt INTEGER NOT NULL, \
        PictureId TEXT, \
        CoachChangeId TEXT, \
        WhenToUse TEXT, \
        CHECK (Kind != 'lesson' OR Writer = 'user'), \
        CHECK ((Kind = 'procedure' AND WhenToUse IS NOT NULL) \
            OR (Kind != 'procedure' AND WhenToUse IS NULL)) \
    ); \
    INSERT INTO Entries_v14 ( \
        Id, Kind, Writer, Title, Body, GroupName, Source, InFocus, Archived, \
        PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt, \
        PictureId, CoachChangeId, WhenToUse \
    ) \
    SELECT \
        Id, Kind, Writer, Title, Body, GroupName, Source, InFocus, Archived, \
        PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt, \
        PictureId, CoachChangeId, NULL \
    FROM Entries; \
    DROP TABLE Entries; \
    ALTER TABLE Entries_v14 RENAME TO Entries; \
    CREATE INDEX EntriesListOrder \
        ON Entries(Kind, Archived, InFocus DESC, GroupName, UpdatedAt DESC, Id ASC); \
    CREATE TABLE CoachChanges_v14 ( \
        Seq INTEGER PRIMARY KEY AUTOINCREMENT, \
        Id TEXT NOT NULL UNIQUE, \
        ChangedAt INTEGER NOT NULL, \
        TurnId TEXT NOT NULL, \
        Action TEXT NOT NULL CHECK (Action IN ('written', 'changed', 'archived', 'deleted')), \
        EntryId TEXT NOT NULL, \
        EntryKind TEXT NOT NULL CHECK (EntryKind IN ( \
            'principle', 'lesson', 'note', 'coachNote', 'profile', 'material', 'gameNote', \
            'gameComment', 'plan', 'task', 'event', 'sessionNote', 'review', 'procedure' \
        )), \
        EntryTitle TEXT NOT NULL, \
        PreviousTitle TEXT, \
        PreviousBody TEXT, \
        PreviousGroup TEXT, \
        PreviousWriter TEXT CHECK (PreviousWriter IS NULL OR PreviousWriter IN ('user', 'coach')), \
        PreviousCoachChangeId TEXT, \
        PreviousGameNote TEXT, \
        PreviousGame TEXT, \
        PreviousRow TEXT, \
        PreviousWhenToUse TEXT, \
        Undone INTEGER NOT NULL DEFAULT 0 CHECK (Undone IN (0, 1)) \
    ); \
    INSERT INTO CoachChanges_v14 ( \
        Seq, Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, \
        PreviousTitle, PreviousBody, PreviousGroup, PreviousWriter, PreviousCoachChangeId, \
        PreviousGameNote, PreviousGame, PreviousRow, PreviousWhenToUse, Undone \
    ) \
    SELECT \
        Seq, Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, \
        PreviousTitle, PreviousBody, PreviousGroup, PreviousWriter, PreviousCoachChangeId, \
        PreviousGameNote, PreviousGame, PreviousRow, NULL, Undone \
    FROM CoachChanges; \
    DROP TABLE CoachChanges; \
    ALTER TABLE CoachChanges_v14 RENAME TO CoachChanges; \
    CREATE INDEX CoachChangesByTurn \
        ON CoachChanges(TurnId, Seq DESC); \
    CREATE INDEX CoachChangesByEntry \
        ON CoachChanges(EntryId, Seq DESC);";

/// Schema 15: drop the lesson-writer CHECK, add lesson origin columns, PreviousLesson snapshot.
const V15_ADDITIONS_SQL: &str = "\
    CREATE TABLE Entries_v15 ( \
        Id TEXT PRIMARY KEY NOT NULL, \
        Kind TEXT NOT NULL CHECK (Kind IN ('principle', 'lesson', 'note', 'coachNote', 'procedure')), \
        Writer TEXT NOT NULL DEFAULT 'user' CHECK (Writer IN ('user', 'coach')), \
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
        UpdatedAt INTEGER NOT NULL, \
        PictureId TEXT, \
        CoachChangeId TEXT, \
        WhenToUse TEXT, \
        OriginSourceId TEXT, \
        OriginContentId TEXT, \
        OriginRowNumberHint INTEGER, \
        OriginLabel TEXT, \
        OriginWhite TEXT, \
        CHECK ((Kind = 'procedure' AND WhenToUse IS NOT NULL) \
            OR (Kind != 'procedure' AND WhenToUse IS NULL)) \
    ); \
    INSERT INTO Entries_v15 ( \
        Id, Kind, Writer, Title, Body, GroupName, Source, InFocus, Archived, \
        PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt, \
        PictureId, CoachChangeId, WhenToUse, OriginSourceId, OriginContentId, \
        OriginRowNumberHint, OriginLabel, OriginWhite \
    ) \
    SELECT \
        Id, Kind, Writer, Title, Body, GroupName, Source, InFocus, Archived, \
        PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt, \
        PictureId, CoachChangeId, WhenToUse, NULL, NULL, NULL, NULL, NULL \
    FROM Entries; \
    DROP TABLE Entries; \
    ALTER TABLE Entries_v15 RENAME TO Entries; \
    CREATE INDEX EntriesListOrder \
        ON Entries(Kind, Archived, InFocus DESC, GroupName, UpdatedAt DESC, Id ASC); \
    CREATE TABLE CoachChanges_v15 ( \
        Seq INTEGER PRIMARY KEY AUTOINCREMENT, \
        Id TEXT NOT NULL UNIQUE, \
        ChangedAt INTEGER NOT NULL, \
        TurnId TEXT NOT NULL, \
        Action TEXT NOT NULL CHECK (Action IN ('written', 'changed', 'archived', 'deleted')), \
        EntryId TEXT NOT NULL, \
        EntryKind TEXT NOT NULL CHECK (EntryKind IN ( \
            'principle', 'lesson', 'note', 'coachNote', 'profile', 'material', 'gameNote', \
            'gameComment', 'plan', 'task', 'event', 'sessionNote', 'review', 'procedure' \
        )), \
        EntryTitle TEXT NOT NULL, \
        PreviousTitle TEXT, \
        PreviousBody TEXT, \
        PreviousGroup TEXT, \
        PreviousWriter TEXT CHECK (PreviousWriter IS NULL OR PreviousWriter IN ('user', 'coach')), \
        PreviousCoachChangeId TEXT, \
        PreviousGameNote TEXT, \
        PreviousGame TEXT, \
        PreviousRow TEXT, \
        PreviousWhenToUse TEXT, \
        PreviousLesson TEXT, \
        Undone INTEGER NOT NULL DEFAULT 0 CHECK (Undone IN (0, 1)) \
    ); \
    INSERT INTO CoachChanges_v15 ( \
        Seq, Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, \
        PreviousTitle, PreviousBody, PreviousGroup, PreviousWriter, PreviousCoachChangeId, \
        PreviousGameNote, PreviousGame, PreviousRow, PreviousWhenToUse, PreviousLesson, Undone \
    ) \
    SELECT \
        Seq, Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, \
        PreviousTitle, PreviousBody, PreviousGroup, PreviousWriter, PreviousCoachChangeId, \
        PreviousGameNote, PreviousGame, PreviousRow, PreviousWhenToUse, NULL, Undone \
    FROM CoachChanges; \
    DROP TABLE CoachChanges; \
    ALTER TABLE CoachChanges_v15 RENAME TO CoachChanges; \
    CREATE INDEX CoachChangesByTurn \
        ON CoachChanges(TurnId, Seq DESC); \
    CREATE INDEX CoachChangesByEntry \
        ON CoachChanges(EntryId, Seq DESC);";

/// Schema 16: each lesson's spaced-repetition schedule for lesson training. No foreign key to
/// `Entries`, because migrations rebuild `Entries` under the same name; `delete_entry_row` removes
/// an entry's schedule together with the entry.
const V16_ADDITIONS_SQL: &str = "\
    CREATE TABLE LessonReviews ( \
        EntryId TEXT PRIMARY KEY NOT NULL, \
        Due REAL NOT NULL CHECK (Due >= 0), \
        Stability REAL NOT NULL CHECK (Stability >= 0), \
        Difficulty REAL NOT NULL CHECK (Difficulty >= 0), \
        ElapsedDays INTEGER NOT NULL CHECK (ElapsedDays >= 0), \
        ScheduledDays INTEGER NOT NULL CHECK (ScheduledDays >= 0), \
        Reps INTEGER NOT NULL CHECK (Reps >= 0), \
        Lapses INTEGER NOT NULL CHECK (Lapses >= 0), \
        State TEXT NOT NULL CHECK (State IN ('new', 'learning', 'review', 'relearning')), \
        LastReview REAL CHECK (LastReview IS NULL OR LastReview >= 0), \
        UpdatedAt REAL NOT NULL \
    );";

/// Schema 17: a training material's source, series and status. `Status` replaces `Finished` (a
/// finished material is completed, every other one starts without a status). The snapshots an undo
/// puts back name columns, so a material snapshot's `Finished` becomes `Status` too; a record whose
/// snapshot is unreadable or has no `Finished` stays as it is.
const V17_ADDITIONS_SQL: &str = "\
    ALTER TABLE TrainingMaterials ADD COLUMN Source TEXT; \
    ALTER TABLE TrainingMaterials ADD COLUMN Series TEXT; \
    ALTER TABLE TrainingMaterials ADD COLUMN Status TEXT \
        CHECK (Status IS NULL OR Status IN ('active', 'library', 'completed')); \
    UPDATE TrainingMaterials SET Status = 'completed' WHERE Finished = 1; \
    DROP INDEX TrainingMaterialsOrder; \
    ALTER TABLE TrainingMaterials DROP COLUMN Finished; \
    UPDATE CoachChanges \
        SET PreviousRow = json_set( \
            json_remove(PreviousRow, '$.Finished'), \
            '$.Status', \
            CASE json_extract(PreviousRow, '$.Finished') WHEN 1 THEN 'completed' END) \
        WHERE EntryKind = 'material' \
          AND CASE WHEN json_valid(PreviousRow) \
              THEN json_type(PreviousRow, '$.Finished') IS NOT NULL ELSE 0 END;";

/// Schema 18: the time class of a game note's game, from its time control. `NULL` while the note's
/// game states none the app has read: [`NotebookStore::fill_note_time_classes`] takes it from the
/// game's review, and until then the event's name decides ([`known_time_class_mask`]).
const V18_ADDITIONS_SQL: &str = "\
    ALTER TABLE GameNotes ADD COLUMN TimeClass TEXT \
        CHECK (TimeClass IS NULL OR TimeClass IN ('bullet', 'blitz', 'rapid', 'classical'));";

fn notebook_schema_sql() -> String {
    format!(
        "PRAGMA journal_mode=DELETE; \
         PRAGMA synchronous=NORMAL; \
         PRAGMA temp_store=FILE; \
         BEGIN IMMEDIATE; \
         {V1_ENTRIES_SCHEMA_SQL} \
         {V2_ADDITIONS_SQL} \
         {V3_ADDITIONS_SQL} \
         {V4_ADDITIONS_SQL} \
         {V5_ADDITIONS_SQL} \
         {V6_ADDITIONS_SQL} \
         {V7_ADDITIONS_SQL} \
         {V8_ADDITIONS_SQL} \
         {V9_ADDITIONS_SQL} \
         {V10_ADDITIONS_SQL} \
         {V11_ADDITIONS_SQL} \
         {V12_ADDITIONS_SQL} \
         {V13_ADDITIONS_SQL} \
         {V14_ADDITIONS_SQL} \
         {V15_ADDITIONS_SQL} \
         {V16_ADDITIONS_SQL} \
         {V17_ADDITIONS_SQL} \
         {V18_ADDITIONS_SQL} \
         PRAGMA user_version = {SCHEMA_VERSION}; \
         COMMIT;"
    )
}

#[cfg(test)]
fn notebook_v17_schema_sql() -> String {
    notebook_schema_sql()
        .replace(V18_ADDITIONS_SQL, "")
        .replace(
            &format!("user_version = {SCHEMA_VERSION}"),
            &format!("user_version = {SCHEMA_VERSION_V17}"),
        )
}

#[cfg(test)]
fn notebook_v16_schema_sql() -> String {
    notebook_v17_schema_sql()
        .replace(V17_ADDITIONS_SQL, "")
        .replace(
            &format!("user_version = {SCHEMA_VERSION_V17}"),
            &format!("user_version = {SCHEMA_VERSION_V16}"),
        )
}

#[cfg(test)]
fn notebook_v1_schema_sql() -> String {
    format!(
        "PRAGMA journal_mode=DELETE; \
         PRAGMA synchronous=NORMAL; \
         PRAGMA temp_store=FILE; \
         BEGIN IMMEDIATE; \
         {V1_ENTRIES_SCHEMA_SQL} \
         PRAGMA user_version = {SCHEMA_VERSION_V1}; \
         COMMIT;"
    )
}

#[cfg(test)]
fn notebook_v2_schema_sql() -> String {
    format!(
        "PRAGMA journal_mode=DELETE; \
         PRAGMA synchronous=NORMAL; \
         PRAGMA temp_store=FILE; \
         BEGIN IMMEDIATE; \
         {V1_ENTRIES_SCHEMA_SQL} \
         {V2_ADDITIONS_SQL} \
         PRAGMA user_version = {SCHEMA_VERSION_V2}; \
         COMMIT;"
    )
}

#[cfg(test)]
fn notebook_v4_schema_sql() -> String {
    format!(
        "PRAGMA journal_mode=DELETE; \
         PRAGMA synchronous=NORMAL; \
         PRAGMA temp_store=FILE; \
         BEGIN IMMEDIATE; \
         {V1_ENTRIES_SCHEMA_SQL} \
         {V2_ADDITIONS_SQL} \
         {V3_ADDITIONS_SQL} \
         {V4_ADDITIONS_SQL} \
         PRAGMA user_version = {SCHEMA_VERSION_V4}; \
         COMMIT;"
    )
}

#[cfg(test)]
fn notebook_v7_schema_sql() -> String {
    format!(
        "PRAGMA journal_mode=DELETE; \
         PRAGMA synchronous=NORMAL; \
         PRAGMA temp_store=FILE; \
         BEGIN IMMEDIATE; \
         {V1_ENTRIES_SCHEMA_SQL} \
         {V2_ADDITIONS_SQL} \
         {V3_ADDITIONS_SQL} \
         {V4_ADDITIONS_SQL} \
         {V5_ADDITIONS_SQL} \
         {V6_ADDITIONS_SQL} \
         {V7_ADDITIONS_SQL} \
         PRAGMA user_version = {SCHEMA_VERSION_V7}; \
         COMMIT;"
    )
}

#[cfg(test)]
fn notebook_v10_schema_sql() -> String {
    format!(
        "PRAGMA journal_mode=DELETE; \
         PRAGMA synchronous=NORMAL; \
         PRAGMA temp_store=FILE; \
         BEGIN IMMEDIATE; \
         {V1_ENTRIES_SCHEMA_SQL} \
         {V2_ADDITIONS_SQL} \
         {V3_ADDITIONS_SQL} \
         {V4_ADDITIONS_SQL} \
         {V5_ADDITIONS_SQL} \
         {V6_ADDITIONS_SQL} \
         {V7_ADDITIONS_SQL} \
         {V8_ADDITIONS_SQL} \
         {V9_ADDITIONS_SQL} \
         {V10_ADDITIONS_SQL} \
         PRAGMA user_version = {SCHEMA_VERSION_V10}; \
         COMMIT;"
    )
}

#[cfg(test)]
fn notebook_v11_schema_sql() -> String {
    format!(
        "PRAGMA journal_mode=DELETE; \
         PRAGMA synchronous=NORMAL; \
         PRAGMA temp_store=FILE; \
         BEGIN IMMEDIATE; \
         {V1_ENTRIES_SCHEMA_SQL} \
         {V2_ADDITIONS_SQL} \
         {V3_ADDITIONS_SQL} \
         {V4_ADDITIONS_SQL} \
         {V5_ADDITIONS_SQL} \
         {V6_ADDITIONS_SQL} \
         {V7_ADDITIONS_SQL} \
         {V8_ADDITIONS_SQL} \
         {V9_ADDITIONS_SQL} \
         {V10_ADDITIONS_SQL} \
         {V11_ADDITIONS_SQL} \
         PRAGMA user_version = {SCHEMA_VERSION_V11}; \
         COMMIT;"
    )
}

#[cfg(test)]
fn notebook_v12_schema_sql() -> String {
    format!(
        "PRAGMA journal_mode=DELETE; \
         PRAGMA synchronous=NORMAL; \
         PRAGMA temp_store=FILE; \
         BEGIN IMMEDIATE; \
         {V1_ENTRIES_SCHEMA_SQL} \
         {V2_ADDITIONS_SQL} \
         {V3_ADDITIONS_SQL} \
         {V4_ADDITIONS_SQL} \
         {V5_ADDITIONS_SQL} \
         {V6_ADDITIONS_SQL} \
         {V7_ADDITIONS_SQL} \
         {V8_ADDITIONS_SQL} \
         {V9_ADDITIONS_SQL} \
         {V10_ADDITIONS_SQL} \
         {V11_ADDITIONS_SQL} \
         {V12_ADDITIONS_SQL} \
         PRAGMA user_version = {SCHEMA_VERSION_V12}; \
         COMMIT;"
    )
}

#[cfg(test)]
fn notebook_v13_schema_sql() -> String {
    format!(
        "PRAGMA journal_mode=DELETE; \
         PRAGMA synchronous=NORMAL; \
         PRAGMA temp_store=FILE; \
         BEGIN IMMEDIATE; \
         {V1_ENTRIES_SCHEMA_SQL} \
         {V2_ADDITIONS_SQL} \
         {V3_ADDITIONS_SQL} \
         {V4_ADDITIONS_SQL} \
         {V5_ADDITIONS_SQL} \
         {V6_ADDITIONS_SQL} \
         {V7_ADDITIONS_SQL} \
         {V8_ADDITIONS_SQL} \
         {V9_ADDITIONS_SQL} \
         {V10_ADDITIONS_SQL} \
         {V11_ADDITIONS_SQL} \
         {V12_ADDITIONS_SQL} \
         {V13_ADDITIONS_SQL} \
         PRAGMA user_version = {SCHEMA_VERSION_V13}; \
         COMMIT;"
    )
}

#[cfg(test)]
fn notebook_v15_schema_sql() -> String {
    format!(
        "PRAGMA journal_mode=DELETE; \
         PRAGMA synchronous=NORMAL; \
         PRAGMA temp_store=FILE; \
         BEGIN IMMEDIATE; \
         {V1_ENTRIES_SCHEMA_SQL} \
         {V2_ADDITIONS_SQL} \
         {V3_ADDITIONS_SQL} \
         {V4_ADDITIONS_SQL} \
         {V5_ADDITIONS_SQL} \
         {V6_ADDITIONS_SQL} \
         {V7_ADDITIONS_SQL} \
         {V8_ADDITIONS_SQL} \
         {V9_ADDITIONS_SQL} \
         {V10_ADDITIONS_SQL} \
         {V11_ADDITIONS_SQL} \
         {V12_ADDITIONS_SQL} \
         {V13_ADDITIONS_SQL} \
         {V14_ADDITIONS_SQL} \
         {V15_ADDITIONS_SQL} \
         PRAGMA user_version = {SCHEMA_VERSION_V15}; \
         COMMIT;"
    )
}

#[cfg(test)]
fn notebook_v14_schema_sql() -> String {
    format!(
        "PRAGMA journal_mode=DELETE; \
         PRAGMA synchronous=NORMAL; \
         PRAGMA temp_store=FILE; \
         BEGIN IMMEDIATE; \
         {V1_ENTRIES_SCHEMA_SQL} \
         {V2_ADDITIONS_SQL} \
         {V3_ADDITIONS_SQL} \
         {V4_ADDITIONS_SQL} \
         {V5_ADDITIONS_SQL} \
         {V6_ADDITIONS_SQL} \
         {V7_ADDITIONS_SQL} \
         {V8_ADDITIONS_SQL} \
         {V9_ADDITIONS_SQL} \
         {V10_ADDITIONS_SQL} \
         {V11_ADDITIONS_SQL} \
         {V12_ADDITIONS_SQL} \
         {V13_ADDITIONS_SQL} \
         {V14_ADDITIONS_SQL} \
         PRAGMA user_version = {SCHEMA_VERSION_V14}; \
         COMMIT;"
    )
}

#[cfg(test)]
fn notebook_v9_schema_sql() -> String {
    format!(
        "PRAGMA journal_mode=DELETE; \
         PRAGMA synchronous=NORMAL; \
         PRAGMA temp_store=FILE; \
         BEGIN IMMEDIATE; \
         {V1_ENTRIES_SCHEMA_SQL} \
         {V2_ADDITIONS_SQL} \
         {V3_ADDITIONS_SQL} \
         {V4_ADDITIONS_SQL} \
         {V5_ADDITIONS_SQL} \
         {V6_ADDITIONS_SQL} \
         {V7_ADDITIONS_SQL} \
         {V8_ADDITIONS_SQL} \
         {V9_ADDITIONS_SQL} \
         PRAGMA user_version = {SCHEMA_VERSION_V9}; \
         COMMIT;"
    )
}

#[cfg(test)]
fn notebook_v8_schema_sql() -> String {
    format!(
        "PRAGMA journal_mode=DELETE; \
         PRAGMA synchronous=NORMAL; \
         PRAGMA temp_store=FILE; \
         BEGIN IMMEDIATE; \
         {V1_ENTRIES_SCHEMA_SQL} \
         {V2_ADDITIONS_SQL} \
         {V3_ADDITIONS_SQL} \
         {V4_ADDITIONS_SQL} \
         {V5_ADDITIONS_SQL} \
         {V6_ADDITIONS_SQL} \
         {V7_ADDITIONS_SQL} \
         {V8_ADDITIONS_SQL} \
         PRAGMA user_version = {SCHEMA_VERSION_V8}; \
         COMMIT;"
    )
}

#[cfg(test)]
fn notebook_v6_schema_sql() -> String {
    format!(
        "PRAGMA journal_mode=DELETE; \
         PRAGMA synchronous=NORMAL; \
         PRAGMA temp_store=FILE; \
         BEGIN IMMEDIATE; \
         {V1_ENTRIES_SCHEMA_SQL} \
         {V2_ADDITIONS_SQL} \
         {V3_ADDITIONS_SQL} \
         {V4_ADDITIONS_SQL} \
         {V5_ADDITIONS_SQL} \
         {V6_ADDITIONS_SQL} \
         PRAGMA user_version = {SCHEMA_VERSION_V6}; \
         COMMIT;"
    )
}

#[cfg(test)]
fn notebook_v5_schema_sql() -> String {
    format!(
        "PRAGMA journal_mode=DELETE; \
         PRAGMA synchronous=NORMAL; \
         PRAGMA temp_store=FILE; \
         BEGIN IMMEDIATE; \
         {V1_ENTRIES_SCHEMA_SQL} \
         {V2_ADDITIONS_SQL} \
         {V3_ADDITIONS_SQL} \
         {V4_ADDITIONS_SQL} \
         {V5_ADDITIONS_SQL} \
         PRAGMA user_version = {SCHEMA_VERSION_V5}; \
         COMMIT;"
    )
}

#[cfg(test)]
fn notebook_v3_schema_sql() -> String {
    format!(
        "PRAGMA journal_mode=DELETE; \
         PRAGMA synchronous=NORMAL; \
         PRAGMA temp_store=FILE; \
         BEGIN IMMEDIATE; \
         {V1_ENTRIES_SCHEMA_SQL} \
         {V2_ADDITIONS_SQL} \
         {V3_ADDITIONS_SQL} \
         PRAGMA user_version = {SCHEMA_VERSION_V3}; \
         COMMIT;"
    )
}

struct MigrationStep {
    from_version: i32,
    to_version: i32,
    from_required_tables: &'static [&'static str],
    additions_sql: &'static str,
    backup_name: &'static str,
    tmp_name: &'static str,
}

const MIGRATION_STEPS: &[MigrationStep] = &[
    MigrationStep {
        from_version: SCHEMA_VERSION_V1,
        to_version: SCHEMA_VERSION_V2,
        from_required_tables: NOTEBOOK_V1_REQUIRED_TABLES,
        additions_sql: V2_ADDITIONS_SQL,
        backup_name: MIGRATION_V2_BACKUP_NAME,
        tmp_name: MIGRATION_V2_TMP_NAME,
    },
    MigrationStep {
        from_version: SCHEMA_VERSION_V2,
        to_version: SCHEMA_VERSION_V3,
        from_required_tables: NOTEBOOK_V2_REQUIRED_TABLES,
        additions_sql: V3_ADDITIONS_SQL,
        backup_name: MIGRATION_V3_BACKUP_NAME,
        tmp_name: MIGRATION_V3_TMP_NAME,
    },
    MigrationStep {
        from_version: SCHEMA_VERSION_V3,
        to_version: SCHEMA_VERSION_V4,
        from_required_tables: NOTEBOOK_V3_REQUIRED_TABLES,
        additions_sql: V4_ADDITIONS_SQL,
        backup_name: MIGRATION_V4_BACKUP_NAME,
        tmp_name: MIGRATION_V4_TMP_NAME,
    },
    MigrationStep {
        from_version: SCHEMA_VERSION_V4,
        to_version: SCHEMA_VERSION_V5,
        from_required_tables: NOTEBOOK_V4_REQUIRED_TABLES,
        additions_sql: V5_ADDITIONS_SQL,
        backup_name: MIGRATION_V5_BACKUP_NAME,
        tmp_name: MIGRATION_V5_TMP_NAME,
    },
    MigrationStep {
        from_version: SCHEMA_VERSION_V5,
        to_version: SCHEMA_VERSION_V6,
        from_required_tables: NOTEBOOK_V5_REQUIRED_TABLES,
        additions_sql: V6_ADDITIONS_SQL,
        backup_name: MIGRATION_V6_BACKUP_NAME,
        tmp_name: MIGRATION_V6_TMP_NAME,
    },
    MigrationStep {
        from_version: SCHEMA_VERSION_V6,
        to_version: SCHEMA_VERSION_V7,
        from_required_tables: NOTEBOOK_V6_REQUIRED_TABLES,
        additions_sql: V7_ADDITIONS_SQL,
        backup_name: MIGRATION_V7_BACKUP_NAME,
        tmp_name: MIGRATION_V7_TMP_NAME,
    },
    MigrationStep {
        from_version: SCHEMA_VERSION_V7,
        to_version: SCHEMA_VERSION_V8,
        from_required_tables: NOTEBOOK_V7_REQUIRED_TABLES,
        additions_sql: V8_ADDITIONS_SQL,
        backup_name: MIGRATION_V8_BACKUP_NAME,
        tmp_name: MIGRATION_V8_TMP_NAME,
    },
    MigrationStep {
        from_version: SCHEMA_VERSION_V8,
        to_version: SCHEMA_VERSION_V9,
        from_required_tables: NOTEBOOK_V8_REQUIRED_TABLES,
        additions_sql: V9_ADDITIONS_SQL,
        backup_name: MIGRATION_V9_BACKUP_NAME,
        tmp_name: MIGRATION_V9_TMP_NAME,
    },
    MigrationStep {
        from_version: SCHEMA_VERSION_V9,
        to_version: SCHEMA_VERSION_V10,
        from_required_tables: NOTEBOOK_V9_REQUIRED_TABLES,
        additions_sql: V10_ADDITIONS_SQL,
        backup_name: MIGRATION_V10_BACKUP_NAME,
        tmp_name: MIGRATION_V10_TMP_NAME,
    },
    MigrationStep {
        from_version: SCHEMA_VERSION_V10,
        to_version: SCHEMA_VERSION_V11,
        from_required_tables: NOTEBOOK_V10_REQUIRED_TABLES,
        additions_sql: V11_ADDITIONS_SQL,
        backup_name: MIGRATION_V11_BACKUP_NAME,
        tmp_name: MIGRATION_V11_TMP_NAME,
    },
    MigrationStep {
        from_version: SCHEMA_VERSION_V11,
        to_version: SCHEMA_VERSION_V12,
        from_required_tables: NOTEBOOK_V11_REQUIRED_TABLES,
        additions_sql: V12_ADDITIONS_SQL,
        backup_name: MIGRATION_V12_BACKUP_NAME,
        tmp_name: MIGRATION_V12_TMP_NAME,
    },
    MigrationStep {
        from_version: SCHEMA_VERSION_V12,
        to_version: SCHEMA_VERSION_V13,
        from_required_tables: NOTEBOOK_V12_REQUIRED_TABLES,
        additions_sql: V13_ADDITIONS_SQL,
        backup_name: MIGRATION_V13_BACKUP_NAME,
        tmp_name: MIGRATION_V13_TMP_NAME,
    },
    MigrationStep {
        from_version: SCHEMA_VERSION_V13,
        to_version: SCHEMA_VERSION_V14,
        from_required_tables: NOTEBOOK_V13_REQUIRED_TABLES,
        additions_sql: V14_ADDITIONS_SQL,
        backup_name: MIGRATION_V14_BACKUP_NAME,
        tmp_name: MIGRATION_V14_TMP_NAME,
    },
    MigrationStep {
        from_version: SCHEMA_VERSION_V14,
        to_version: SCHEMA_VERSION_V15,
        from_required_tables: NOTEBOOK_V14_REQUIRED_TABLES,
        additions_sql: V15_ADDITIONS_SQL,
        backup_name: MIGRATION_V15_BACKUP_NAME,
        tmp_name: MIGRATION_V15_TMP_NAME,
    },
    MigrationStep {
        from_version: SCHEMA_VERSION_V15,
        to_version: SCHEMA_VERSION_V16,
        from_required_tables: NOTEBOOK_V15_REQUIRED_TABLES,
        additions_sql: V16_ADDITIONS_SQL,
        backup_name: MIGRATION_V16_BACKUP_NAME,
        tmp_name: MIGRATION_V16_TMP_NAME,
    },
    MigrationStep {
        from_version: SCHEMA_VERSION_V16,
        to_version: SCHEMA_VERSION_V17,
        from_required_tables: NOTEBOOK_V16_REQUIRED_TABLES,
        additions_sql: V17_ADDITIONS_SQL,
        backup_name: MIGRATION_V17_BACKUP_NAME,
        tmp_name: MIGRATION_V17_TMP_NAME,
    },
    MigrationStep {
        from_version: SCHEMA_VERSION_V17,
        to_version: SCHEMA_VERSION,
        from_required_tables: NOTEBOOK_REQUIRED_TABLES,
        additions_sql: V18_ADDITIONS_SQL,
        backup_name: MIGRATION_V18_BACKUP_NAME,
        tmp_name: MIGRATION_V18_TMP_NAME,
    },
];

enum MigrationStepOutcome {
    Migrated(BoundConnection<Connection>),
    Damaged(String),
    Unavailable(String),
    Cancelled,
}

fn run_migration_step(
    dir: &AuthorizedDir,
    step: &MigrationStep,
    cancel: &CancellationToken,
    #[cfg(test)] fault: Option<MigrationFault>,
) -> MigrationStepOutcome {
    if cancel.is_cancelled() {
        return MigrationStepOutcome::Cancelled;
    }

    // Validate the old version's integrity and required tables before copying or migrating;
    // a corrupt old file stays Damaged, untouched and not copied.
    if let Err(error) = validate_existing_readonly(
        dir,
        NOTEBOOK_FILE_NAME,
        step.from_version,
        step.from_required_tables,
    ) {
        return MigrationStepOutcome::Damaged(format!(
            "version {} notebook validation failed: {error}",
            step.from_version
        ));
    }

    #[cfg(test)]
    if matches!(fault, Some(MigrationFault::CancelBeforeBackup)) {
        cancel.cancel();
    }
    if cancel.is_cancelled() {
        return MigrationStepOutcome::Cancelled;
    }

    // Copy to backups/<tmp>, validate, then rename to backups/<backup> unless it already exists.
    let backups_dir = match dir.ensure_child(OsStr::new(BACKUPS_DIR_NAME)) {
        Ok(backups_dir) => backups_dir,
        Err(error) => {
            return MigrationStepOutcome::Unavailable(format!(
                "migration backup directory failed: {error}"
            ));
        }
    };

    let backup_exists = match entry_exists(&backups_dir, step.backup_name) {
        Ok(exists) => exists,
        Err(reason) => {
            return MigrationStepOutcome::Unavailable(format!(
                "migration backup check failed: {reason}"
            ));
        }
    };

    if !backup_exists {
        let tmp_os = OsStr::new(step.tmp_name);
        // Overwrite any leftover .tmp file.
        remove_file_if_present(&backups_dir, tmp_os);

        let created = create_and_sync_regular_file(&backups_dir, tmp_os);
        if let Err(error) = created {
            remove_file_if_present(&backups_dir, tmp_os);
            return MigrationStepOutcome::Unavailable(format!(
                "migration backup temp file creation failed: {error}"
            ));
        }

        let source_target = match dir.database_target(OsStr::new(NOTEBOOK_FILE_NAME)) {
            Ok(target) => target,
            Err(error) => {
                remove_file_if_present(&backups_dir, tmp_os);
                return MigrationStepOutcome::Unavailable(format!(
                    "migration backup source target failed: {error}"
                ));
            }
        };
        let dest_target = match backups_dir.database_target(tmp_os) {
            Ok(target) => target,
            Err(error) => {
                remove_file_if_present(&backups_dir, tmp_os);
                return MigrationStepOutcome::Unavailable(format!(
                    "migration backup dest target failed: {error}"
                ));
            }
        };

        let copy_result = {
            #[cfg(test)]
            if matches!(fault, Some(MigrationFault::FailBackupCopy)) {
                Err(Error::Conflict(
                    "injected migration backup copy failure".into(),
                ))
            } else {
                backup_bound_database(&source_target, &dest_target, cancel)
            }
            #[cfg(not(test))]
            backup_bound_database(&source_target, &dest_target, cancel)
        };
        if let Err(error) = copy_result {
            remove_file_if_present(&backups_dir, tmp_os);
            if matches!(error, Error::Cancellation) || cancel.is_cancelled() {
                return MigrationStepOutcome::Cancelled;
            }
            return MigrationStepOutcome::Unavailable(format!(
                "migration backup copy failed: {error}"
            ));
        }

        if cancel.is_cancelled() {
            remove_file_if_present(&backups_dir, tmp_os);
            return MigrationStepOutcome::Cancelled;
        }

        if let Err(error) = validate_existing_readonly(
            &backups_dir,
            step.tmp_name,
            step.from_version,
            step.from_required_tables,
        ) {
            remove_file_if_present(&backups_dir, tmp_os);
            return MigrationStepOutcome::Unavailable(format!(
                "migration backup integrity check failed: {error}"
            ));
        }

        let rename_result = {
            #[cfg(test)]
            if matches!(fault, Some(MigrationFault::FailBackupRename)) {
                Err(Error::Io(Box::new(std::io::Error::other(
                    "injected migration backup rename failure",
                ))))
            } else {
                rename_identified_regular_file(&backups_dir, tmp_os, OsStr::new(step.backup_name))
            }
            #[cfg(not(test))]
            rename_identified_regular_file(&backups_dir, tmp_os, OsStr::new(step.backup_name))
        };
        match rename_result {
            Ok(AtomicFileOutcome::DurableCommit) => {}
            Ok(AtomicFileOutcome::CommittedDurabilityUncertain(error)) => {
                log::warn!(
                    "notebook: migration backup durability uncertain (category=migration_backup_durability): {error}"
                );
            }
            Err(error) => {
                remove_file_if_present(&backups_dir, tmp_os);
                return MigrationStepOutcome::Unavailable(format!(
                    "migration backup rename failed: {error}"
                ));
            }
        }
    }

    #[cfg(test)]
    if matches!(fault, Some(MigrationFault::CancelBeforeMigration)) {
        cancel.cancel();
    }
    if cancel.is_cancelled() {
        return MigrationStepOutcome::Cancelled;
    }

    let connection = match open_existing_and_validate(
        dir,
        NOTEBOOK_FILE_NAME,
        step.from_version,
        step.from_required_tables,
    ) {
        Ok(connection) => connection,
        Err(error) => {
            return MigrationStepOutcome::Unavailable(format!(
                "migration open v{} notebook failed: {error}",
                step.from_version
            ));
        }
    };

    let migration_result: Result<(), Error> =
        sqlite_cancellation::with_sqlite_cancellation(cancel, || {
            let tx = connection
                .unchecked_transaction()
                .map_err(|error| Error::Conflict(format!("migration tx begin failed: {error}")))?;
            tx.execute_batch(step.additions_sql).map_err(|error| {
                Error::Conflict(format!("migration schema batch failed: {error}"))
            })?;
            #[cfg(test)]
            if matches!(fault, Some(MigrationFault::FailMigrationSql)) {
                return Err(Error::Conflict("injected migration SQL failure".into()));
            }
            tx.execute_batch(&format!("PRAGMA user_version = {};", step.to_version))
                .map_err(|error| {
                    Error::Conflict(format!("migration user_version update failed: {error}"))
                })?;
            tx.commit()
                .map_err(|error| Error::Conflict(format!("migration tx commit failed: {error}")))?;
            Ok::<(), Error>(())
        });

    match migration_result {
        Ok(()) => MigrationStepOutcome::Migrated(connection),
        Err(Error::Cancellation) => MigrationStepOutcome::Cancelled,
        Err(error) if cancel.is_cancelled() => {
            let _ = error;
            MigrationStepOutcome::Cancelled
        }
        Err(error) => MigrationStepOutcome::Unavailable(format!(
            "migration v{}->v{} failed: {error}",
            step.from_version, step.to_version
        )),
    }
}

fn migrate_notebook_from(
    dir: AuthorizedDir,
    start_version: i32,
    cancel: &CancellationToken,
    #[cfg(test)] mut fault: Option<TargetedMigrationFault>,
) -> OpenOutcome<OpenNotebook> {
    let steps: Vec<&MigrationStep> = MIGRATION_STEPS
        .iter()
        .filter(|step| step.from_version >= start_version)
        .collect();
    if steps.is_empty() {
        return OpenOutcome::Damaged(format!(
            "unsupported notebook schema version {start_version}"
        ));
    }

    let mut final_connection: Option<BoundConnection<Connection>> = None;
    for (idx, step) in steps.iter().enumerate() {
        #[cfg(test)]
        let step_fault = match fault {
            Some(targeted)
                if targeted.to_version.is_none()
                    || targeted.to_version == Some(step.to_version) =>
            {
                fault = None;
                Some(targeted.fault)
            }
            _ => None,
        };

        match run_migration_step(
            &dir,
            step,
            cancel,
            #[cfg(test)]
            step_fault,
        ) {
            MigrationStepOutcome::Migrated(conn) => {
                if idx + 1 == steps.len() {
                    final_connection = Some(conn);
                }
            }
            MigrationStepOutcome::Damaged(reason) => return OpenOutcome::Damaged(reason),
            MigrationStepOutcome::Unavailable(reason) => return OpenOutcome::Unavailable(reason),
            MigrationStepOutcome::Cancelled => return OpenOutcome::Cancelled,
        }
    }

    match final_connection {
        Some(connection) => OpenOutcome::Opened(OpenNotebook {
            connection,
            coach_dir: dir,
            last_backup_attempt_date: None,
            backups_inspect_error_logged: false,
        }),
        None => OpenOutcome::Unavailable("migration produced no open connection".into()),
    }
}

fn open_notebook_store(
    app_data: &AppDataDir,
    cancel: &CancellationToken,
    #[cfg(test)] fault: Option<TargetedMigrationFault>,
) -> OpenOutcome<OpenNotebook> {
    if cancel.is_cancelled() {
        return OpenOutcome::Cancelled;
    }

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
            Err(OpenExistingError::WrongVersion {
                found:
                    found @ (SCHEMA_VERSION_V1 | SCHEMA_VERSION_V2 | SCHEMA_VERSION_V3
                    | SCHEMA_VERSION_V4 | SCHEMA_VERSION_V5 | SCHEMA_VERSION_V6
                    | SCHEMA_VERSION_V7 | SCHEMA_VERSION_V8 | SCHEMA_VERSION_V9
                    | SCHEMA_VERSION_V10 | SCHEMA_VERSION_V11 | SCHEMA_VERSION_V12
                    | SCHEMA_VERSION_V13 | SCHEMA_VERSION_V14 | SCHEMA_VERSION_V15
                    | SCHEMA_VERSION_V16 | SCHEMA_VERSION_V17),
                ..
            }) => migrate_notebook_from(
                dir,
                found,
                cancel,
                #[cfg(test)]
                fault,
            ),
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

/// How long the photo sweep waits for the notebook store's own write before it gives up (and
/// aborts with zero deletions).
const SWEEP_READ_BUSY_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(2);

/// The lesson picture ids of the live notebook, read for the scoresheet photo sweep (schema 6's
/// `Entries.PictureId`). Opens nothing for writing and creates nothing: an absent `coach` root or
/// `notebook.db3` holds no references, and a valid older notebook (versions 1 to 5, before the
/// column existed) holds none either. Every other version (`0` for a zero-byte or truncated file,
/// a newer one) and every open or read failure is an error, so the sweep aborts without deleting.
/// Invalid stored ids are skipped: they cannot name a photo.
pub(crate) fn lesson_picture_ids_for_sweep(
    app_data: &AppDataDir,
    cancellation: &CancellationToken,
) -> Result<Vec<String>, ErrorCategory> {
    let Some(coach_dir) =
        open_existing_app_owned_default_dir(app_data, AppOwnedDefaultRoot::Coach, false)
            .map_err(|error| error.category())?
    else {
        return Ok(Vec::new());
    };
    if !entry_exists(&coach_dir, NOTEBOOK_FILE_NAME).map_err(|_| ErrorCategory::Io)? {
        return Ok(Vec::new());
    }
    let connection = open_bound_connection(&coach_dir, NOTEBOOK_FILE_NAME, SqliteMode::ReadOnly)
        .map_err(|_| ErrorCategory::Database)?;
    let db = |_: rusqlite::Error| ErrorCategory::Database;
    connection
        .busy_timeout(SWEEP_READ_BUSY_TIMEOUT)
        .map_err(db)?;
    let version: i32 = connection
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .map_err(db)?;
    match version {
        SCHEMA_VERSION_V1..=SCHEMA_VERSION_V5 => return Ok(Vec::new()),
        // Every version from 6 on has `Entries.PictureId`, so the range runs to the current
        // `SCHEMA_VERSION`; a migration that moves or drops the column must change this arm.
        SCHEMA_VERSION_V6..=SCHEMA_VERSION => {}
        _ => return Err(ErrorCategory::Database),
    }
    let mut statement = connection
        .prepare("SELECT PictureId FROM Entries WHERE PictureId IS NOT NULL")
        .map_err(db)?;
    let mut rows = statement.query([]).map_err(db)?;
    let mut ids = Vec::new();
    while let Some(row) = rows.next().map_err(db)? {
        if cancellation.is_cancelled() {
            return Err(ErrorCategory::Cancellation);
        }
        let id: String = row.get(0).map_err(db)?;
        if is_valid_photo_id(&id) {
            ids.push(id);
        }
    }
    Ok(ids)
}

fn validate_backup_version(dir: &AuthorizedDir, file_name: &str) -> Result<i32, OpenExistingError> {
    match validate_existing_readonly(dir, file_name, SCHEMA_VERSION, NOTEBOOK_REQUIRED_TABLES) {
        Ok(()) => Ok(SCHEMA_VERSION),
        Err(OpenExistingError::WrongVersion { found, .. }) => {
            let Some(step) = MIGRATION_STEPS
                .iter()
                .find(|step| step.from_version == found)
            else {
                return Err(OpenExistingError::WrongVersion {
                    found,
                    expected: SCHEMA_VERSION,
                });
            };
            validate_existing_readonly(dir, file_name, found, step.from_required_tables)?;
            Ok(found)
        }
        Err(error) => Err(error),
    }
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
        if validate_backup_version(&backups_dir, name_str).is_ok() {
            return Ok(Some((entry.date, entry.name)));
        }
    }
    Ok(None)
}

fn create_and_sync_regular_file(dir: &AuthorizedDir, name: &OsStr) -> Result<(), Error> {
    let (file, _) = create_regular_at(dir.descriptor(), name)?;
    file.sync_all().map_err(Error::from)?;
    drop(file);
    dir.descriptor().sync_all().map_err(Error::from)
}

fn rename_identified_regular_file(
    dir: &AuthorizedDir,
    src: &OsStr,
    dst: &OsStr,
) -> Result<AtomicFileOutcome, Error> {
    let identity = entry_identity_at(dir.descriptor(), src, false)?;
    dir.rename_entry_into_child(src, identity, false, dir, dst)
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
    if let Err(error) = create_and_sync_regular_file(&backups_dir, tmp_os) {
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
        rename_identified_regular_file(&backups_dir, tmp_os, OsStr::new(&target_name));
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
) -> Result<Option<BoundConnection<Connection>>, RecoveryInstallError> {
    if cancel.is_cancelled() {
        return Err(RecoveryInstallError::Cancelled);
    }
    create_and_sync_regular_file(coach_dir, OsStr::new(NOTEBOOK_FILE_NAME)).map_err(|error| {
        RecoveryInstallError::Storage(format!("could not create restored notebook file: {error}"))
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

    let restored_version =
        validate_backup_version(coach_dir, NOTEBOOK_FILE_NAME).map_err(|error| {
            RecoveryInstallError::Storage(format!("restored notebook failed validation: {error}"))
        })?;

    if restored_version < SCHEMA_VERSION {
        // Leave unopened so the next request migrates it through the schema migration path.
        return Ok(None);
    }

    open_existing_and_validate(
        coach_dir,
        NOTEBOOK_FILE_NAME,
        SCHEMA_VERSION,
        NOTEBOOK_REQUIRED_TABLES,
    )
    .map(Some)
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

/// The player's local calendar day of a store timestamp, as the export's "Created:" and
/// "Updated:" lines print it (f-20261211-06: the UTC day disagreed with every other local date).
fn format_local_date(local_day: &dyn Fn(f64) -> Option<NaiveDate>, timestamp_ms: f64) -> String {
    local_day(timestamp_ms)
        .map(|date| date.format("%Y-%m-%d").to_string())
        .unwrap_or_else(|| "1970-01-01".to_owned())
}

/// A free text placed after a list marker, with every line after the first indented by two
/// spaces so the whole text stays inside the list item: a blank line or a `## ` line in a note is
/// then content, not a new paragraph or section of the export (f-20261211-07). Blank lines stay
/// empty. A bare `\r` counts as a line break, as in CommonMark (the store keeps it).
fn indent_list_item_text(text: &str) -> String {
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    let mut out = String::with_capacity(normalized.len());
    for (index, line) in normalized.split('\n').enumerate() {
        if index == 0 {
            out.push_str(line);
        } else {
            out.push('\n');
            if !line.trim().is_empty() {
                out.push_str("  ");
                out.push_str(line);
            }
        }
    }
    out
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

fn append_markdown_entry(
    out: &mut String,
    entry: &NotebookEntry,
    include_group_line: bool,
    local_day: &dyn Fn(f64) -> Option<NaiveDate>,
) {
    out.push_str("#### ");
    out.push_str(&escape_markdown_inline(&entry.title));
    out.push('\n');
    out.push('\n');

    out.push_str("- Written by: ");
    out.push_str(match entry.writer {
        NotebookEntryWriter::User => "User",
        NotebookEntryWriter::Coach => "Coach",
    });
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
    if let Some(when_to_use) = entry.when_to_use.as_deref() {
        out.push_str("- When to use: ");
        out.push_str(&escape_markdown_inline(when_to_use));
        out.push('\n');
    }
    out.push_str("- Created: ");
    out.push_str(&format_local_date(local_day, entry.created_at));
    out.push('\n');
    out.push_str("- Updated: ");
    out.push_str(&format_local_date(local_day, entry.updated_at));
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

fn append_markdown_game_note(
    out: &mut String,
    note: &GameNote,
    category_names: &std::collections::HashMap<&str, &str>,
    local_day: &dyn Fn(f64) -> Option<NaiveDate>,
) {
    out.push_str("### ");
    let white = if note.white.is_empty() {
        "?"
    } else {
        note.white.as_str()
    };
    let black = if note.black.is_empty() {
        "?"
    } else {
        note.black.as_str()
    };
    out.push_str(&escape_markdown_inline(white));
    out.push_str(" – ");
    out.push_str(&escape_markdown_inline(black));
    out.push_str("\n\n");

    if !note.date.is_empty() {
        out.push_str("- Date: ");
        out.push_str(&escape_markdown_inline(&note.date));
        out.push('\n');
    }
    if !note.result.is_empty() {
        out.push_str("- Result: ");
        out.push_str(&escape_markdown_inline(&note.result));
        out.push('\n');
    }
    if !note.event.is_empty() {
        out.push_str("- Event: ");
        out.push_str(&escape_markdown_inline(&note.event));
        out.push('\n');
    }
    out.push_str("- Created: ");
    out.push_str(&format_local_date(local_day, note.created_at));
    out.push('\n');
    out.push_str("- Updated: ");
    out.push_str(&format_local_date(local_day, note.updated_at));
    out.push('\n');

    if !note.conclusion.trim().is_empty() {
        out.push('\n');
        out.push_str(note.conclusion.trim_end());
        out.push('\n');
    }

    if !note.principle_marks.is_empty() {
        out.push_str("\n#### Principles\n\n");
        for mark in &note.principle_marks {
            out.push_str("- ");
            out.push_str(&escape_markdown_inline(&mark.principle_title));
            out.push_str(": ");
            out.push_str(if mark.kept { "Kept" } else { "Broken" });
            out.push('\n');
        }
    }

    if !note.takeaways.is_empty() {
        out.push_str("\n#### Takeaways\n\n");
        for takeaway in &note.takeaways {
            out.push_str("- ");
            if let Some(label) = takeaway.move_label.as_deref() {
                out.push_str("**");
                out.push_str(&escape_markdown_inline(label));
                out.push_str("**");
                if let Some(cat_name) = takeaway
                    .category_id
                    .as_deref()
                    .and_then(|id| category_names.get(id).copied())
                {
                    out.push_str(" [");
                    out.push_str(&escape_markdown_inline(cat_name));
                    out.push(']');
                }
                out.push_str(": ");
            } else if let Some(cat_name) = takeaway
                .category_id
                .as_deref()
                .and_then(|id| category_names.get(id).copied())
            {
                out.push('[');
                out.push_str(&escape_markdown_inline(cat_name));
                out.push_str("]: ");
            }
            out.push_str(&escape_markdown_inline(&takeaway.text));
            out.push('\n');
            if let Some(fen) = takeaway.position_fen.as_deref() {
                out.push_str("  - Position (FEN): `");
                out.push_str(&fen.replace('`', ""));
                out.push_str("`\n");
            }
        }
    }

    out.push('\n');
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ExportReviewFactsDocument {
    version: u32,
    training: ExportTrainingFactsBlock,
    own_games: ExportOwnGamesFactsBlock,
    game_notes: ExportGameNotesFactsBlock,
}

#[derive(Deserialize)]
#[serde(tag = "status", rename_all = "camelCase", deny_unknown_fields)]
enum ExportTrainingFactsBlock {
    #[serde(rename_all = "camelCase")]
    Ok {
        areas: Vec<ExportTrainingAreaFact>,
        without_area_minutes: u32,
        total_minutes: u32,
        session_count: u32,
    },
    Unavailable,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ExportTrainingAreaFact {
    name: String,
    minutes: u32,
    target_minutes: Option<u32>,
}

#[derive(Deserialize)]
#[serde(tag = "status", rename_all = "camelCase", deny_unknown_fields)]
enum ExportOwnGamesFactsBlock {
    #[serde(rename_all = "camelCase")]
    Ok {
        game_count: u32,
        mistakes_by_kind: ExportMistakesByKind,
        cut: bool,
    },
    Unavailable,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ExportMistakesByKind {
    allows_mate: u32,
    misses_mate: u32,
    loses_material: u32,
    misses_material: u32,
    misses_win: u32,
    decisive: u32,
    other: u32,
}

#[derive(Deserialize)]
#[serde(tag = "status", rename_all = "camelCase", deny_unknown_fields)]
enum ExportGameNotesFactsBlock {
    #[serde(rename_all = "camelCase")]
    Ok {
        note_count: u32,
        takeaways_by_category: Vec<ExportTakeawayCategoryFact>,
        principles_kept: u32,
        principles_broken: u32,
        #[serde(default)]
        time_classes: Vec<ReviewTimeClass>,
    },
    Unavailable,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ExportTakeawayCategoryFact {
    category_name: Option<String>,
    count: u32,
}

const EXPORT_REVIEW_FACTS_VERSION: u32 = 1;

struct ExportTrainingReview {
    period_kind: TrainingReviewPeriodKind,
    start_date: String,
    end_date: String,
    answers: Option<Vec<TrainingReviewAnswer>>,
    ratings: Option<Vec<TrainingReviewRatingLine>>,
    facts_json: Option<String>,
}

fn row_to_export_training_review(
    row: &rusqlite::Row<'_>,
) -> rusqlite::Result<ExportTrainingReview> {
    let kind_raw: String = row.get(0)?;
    let period_kind = TrainingReviewPeriodKind::from_db(&kind_raw)?;
    let answers_raw: String = row.get(3)?;
    let ratings_raw: String = row.get(4)?;
    Ok(ExportTrainingReview {
        period_kind,
        start_date: row.get(1)?,
        end_date: row.get(2)?,
        answers: serde_json::from_str(&answers_raw).ok(),
        ratings: serde_json::from_str(&ratings_raw).ok(),
        facts_json: row.get(5)?,
    })
}

fn parse_export_review_facts(raw: Option<&str>) -> Option<ExportReviewFactsDocument> {
    let text = raw?;
    let doc: ExportReviewFactsDocument = serde_json::from_str(text).ok()?;
    if doc.version != EXPORT_REVIEW_FACTS_VERSION {
        return None;
    }
    Some(doc)
}

fn export_weekday_name(weekday: u8) -> &'static str {
    match weekday {
        1 => "Monday",
        2 => "Tuesday",
        3 => "Wednesday",
        4 => "Thursday",
        5 => "Friday",
        6 => "Saturday",
        7 => "Sunday",
        _ => "Monday",
    }
}

fn append_markdown_training_plan(out: &mut String, plan: &TrainingPlan) {
    out.push_str("## Training plan\n\n");
    out.push_str("- Week starts on: ");
    out.push_str(export_weekday_name(plan.first_weekday));
    out.push('\n');
    if !plan.goal.trim().is_empty() {
        out.push_str("\n### Goal\n\n");
        out.push_str(plan.goal.trim());
        out.push('\n');
    }
    if !plan.note.trim().is_empty() {
        out.push_str("\n### Note\n\n");
        out.push_str(plan.note.trim());
        out.push('\n');
    }
    if !plan.areas.is_empty() {
        out.push_str("\n### Areas\n\n");
        for area in &plan.areas {
            out.push_str("- ");
            out.push_str(&escape_markdown_inline(&area.name));
            if let Some(target) = area.weekly_target_minutes {
                out.push_str(&format!(" ({target} min/week)"));
            }
            out.push('\n');
        }
    }
    if !plan.weekly_questions.is_empty() {
        out.push_str("\n### Weekly review questions\n\n");
        for question in &plan.weekly_questions {
            out.push_str("- ");
            out.push_str(&escape_markdown_inline(&question.text));
            out.push('\n');
        }
    }
    if !plan.monthly_questions.is_empty() {
        out.push_str("\n### Monthly review questions\n\n");
        for question in &plan.monthly_questions {
            out.push_str("- ");
            out.push_str(&escape_markdown_inline(&question.text));
            out.push('\n');
        }
    }
    out.push('\n');
}

fn append_markdown_training_materials(
    out: &mut String,
    materials: &[TrainingMaterial],
    files: Option<&HashMap<String, MaterialFileInfo>>,
    area_names: &std::collections::HashMap<&str, &str>,
) {
    out.push_str("## Training materials\n\n");
    for material in materials {
        out.push_str("### ");
        out.push_str(&escape_markdown_inline(&material.title));
        match material.status {
            Some(TrainingMaterialStatus::Active) => out.push_str(" (Active)"),
            Some(TrainingMaterialStatus::Library) => out.push_str(" (Library)"),
            Some(TrainingMaterialStatus::Completed) => out.push_str(" (Completed)"),
            None => {}
        }
        out.push_str("\n\n");
        let mut meta = Vec::new();
        if let Some(kind) = material.kind.as_deref().filter(|s| !s.is_empty()) {
            meta.push(format!("Kind: {}", escape_markdown_inline(kind)));
        }
        if let Some(area_id) = material.area_id.as_deref() {
            if let Some(area) = area_names.get(area_id).copied().filter(|s| !s.is_empty()) {
                meta.push(format!("Area: {}", escape_markdown_inline(area)));
            }
        }
        if let Some(loc) = material.location.as_deref().filter(|s| !s.is_empty()) {
            meta.push(format!("Location: {}", escape_markdown_inline(loc)));
        }
        if let Some(source) = material.source.as_deref() {
            meta.push(format!("Source: {}", escape_markdown_inline(source)));
        }
        if let Some(series) = material.series.as_deref() {
            meta.push(format!("Series: {}", escape_markdown_inline(series)));
        }
        if !meta.is_empty() {
            out.push_str(&meta.join(" · "));
            out.push_str("\n\n");
        }
        if !material.note.trim().is_empty() {
            out.push_str(material.note.trim());
            out.push_str("\n\n");
        }
        if let Some(file) = files.and_then(|files| files.get(&material.id)) {
            out.push_str(&format!(
                "File: {} ({} parts)\n\n",
                escape_markdown_inline(&file.name),
                file.parts
            ));
        }
    }
}

fn append_markdown_session_notes(out: &mut String, session_notes: &[TrainingSessionNote]) {
    out.push_str("## Session notes\n\n");
    let mut current_month: Option<&str> = None;
    for note in session_notes {
        let month = note.date.get(0..7).unwrap_or(&note.date);
        if current_month != Some(month) {
            if current_month.is_some() {
                out.push('\n');
            }
            out.push_str("### ");
            out.push_str(&escape_markdown_inline(month));
            out.push_str("\n\n");
            current_month = Some(month);
        }
        out.push_str("- **");
        out.push_str(&escape_markdown_inline(&note.date));
        out.push_str("** — ");
        out.push_str(&format!("{} min", note.minutes));
        if let Some(area) = note.area_name.as_deref().filter(|s| !s.is_empty()) {
            out.push_str(" · ");
            out.push_str(&escape_markdown_inline(area));
        }
        if let Some(material) = note.material_title.as_deref().filter(|s| !s.is_empty()) {
            out.push_str(" · ");
            out.push_str(&escape_markdown_inline(material));
        }
        if !note.text.trim().is_empty() {
            out.push_str(": ");
            out.push_str(&indent_list_item_text(note.text.trim()));
        }
        out.push('\n');
    }
    out.push('\n');
}

fn append_markdown_training_review(out: &mut String, review: &ExportTrainingReview) {
    let kind_label = match review.period_kind {
        TrainingReviewPeriodKind::Week => "Weekly review",
        TrainingReviewPeriodKind::Month => "Monthly review",
    };
    out.push_str(&format!(
        "### {kind_label}: {} – {}\n\n",
        escape_markdown_inline(&review.start_date),
        escape_markdown_inline(&review.end_date)
    ));

    match parse_export_review_facts(review.facts_json.as_deref()) {
        Some(facts) => {
            out.push_str("#### Facts\n\n");
            match facts.training {
                ExportTrainingFactsBlock::Ok {
                    areas,
                    without_area_minutes,
                    total_minutes,
                    session_count,
                } => {
                    out.push_str(&format!(
                        "- Training: {total_minutes} min across {session_count} sessions\n"
                    ));
                    for area in areas {
                        if let Some(target) = area.target_minutes {
                            out.push_str(&format!(
                                "  - {}: {} / {} min\n",
                                escape_markdown_inline(&area.name),
                                area.minutes,
                                target
                            ));
                        } else {
                            out.push_str(&format!(
                                "  - {}: {} min\n",
                                escape_markdown_inline(&area.name),
                                area.minutes
                            ));
                        }
                    }
                    if without_area_minutes > 0 {
                        out.push_str(&format!(
                            "  - Without an area: {without_area_minutes} min\n"
                        ));
                    }
                }
                ExportTrainingFactsBlock::Unavailable => {
                    out.push_str("- Training: not available\n");
                }
            }

            match facts.own_games {
                ExportOwnGamesFactsBlock::Ok {
                    game_count,
                    mistakes_by_kind,
                    cut,
                } => {
                    if cut {
                        out.push_str(&format!(
                            "- Own games: {game_count} reviewed (counts the newest 5,000)\n"
                        ));
                    } else {
                        out.push_str(&format!("- Own games: {game_count} reviewed\n"));
                    }
                    let kinds = [
                        ("Allows mate", mistakes_by_kind.allows_mate),
                        ("Misses mate", mistakes_by_kind.misses_mate),
                        ("Loses material", mistakes_by_kind.loses_material),
                        ("Misses material", mistakes_by_kind.misses_material),
                        ("Misses win", mistakes_by_kind.misses_win),
                        ("Decisive", mistakes_by_kind.decisive),
                        ("Other", mistakes_by_kind.other),
                    ];
                    for (label, count) in kinds {
                        if count > 0 {
                            out.push_str(&format!("  - {label}: {count}\n"));
                        }
                    }
                }
                ExportOwnGamesFactsBlock::Unavailable => {
                    out.push_str("- Own games: not available\n");
                }
            }

            match facts.game_notes {
                ExportGameNotesFactsBlock::Ok {
                    note_count,
                    takeaways_by_category,
                    principles_kept,
                    principles_broken,
                    time_classes,
                } => {
                    let scope = if time_classes.is_empty() {
                        String::new()
                    } else {
                        let names: Vec<_> =
                            time_classes.iter().map(|class| class.as_str()).collect();
                        format!(" ({})", names.join(", "))
                    };
                    out.push_str(&format!(
                        "- Game notes{scope}: {note_count} notes; principles kept: {principles_kept}, broken: {principles_broken}\n"
                    ));
                    for cat in takeaways_by_category {
                        let name = cat.category_name.as_deref().unwrap_or("Uncategorised");
                        out.push_str(&format!(
                            "  - {}: {}\n",
                            escape_markdown_inline(name),
                            cat.count
                        ));
                    }
                }
                ExportGameNotesFactsBlock::Unavailable => {
                    out.push_str("- Game notes: not available\n");
                }
            }
            out.push('\n');
        }
        None => {
            out.push_str("_The stored facts for this review could not be read._\n\n");
        }
    }

    if let Some(ratings) = review.ratings.as_deref() {
        if !ratings.is_empty() {
            out.push_str("#### Ratings\n\n");
            for rating in ratings {
                out.push_str(&format!(
                    "- {}: {}\n",
                    escape_markdown_inline(&rating.label),
                    rating.value
                ));
            }
            out.push('\n');
        }
    }

    if let Some(answers) = review.answers.as_deref() {
        if !answers.is_empty() {
            out.push_str("#### Answers\n\n");
            for item in answers {
                let heading = if item.question.trim().is_empty() {
                    "Notes"
                } else {
                    item.question.trim()
                };
                out.push_str("**");
                out.push_str(&escape_markdown_inline(heading));
                out.push_str("**\n\n");
                if !item.answer.trim().is_empty() {
                    out.push_str(item.answer.trim());
                    out.push_str("\n\n");
                }
            }
        }
    }

    if review.answers.is_none() || review.ratings.is_none() {
        out.push_str("_The stored text for this review could not be read._\n\n");
    }
}

/// Builds a single Markdown document containing all active entries grouped by kind and group,
/// followed by an appendix for archived entries (N5), all game notes (G5), and the Training
/// plan, materials, session notes by month, and written reviews (T7).
#[allow(clippy::too_many_arguments)]
fn build_notebook_markdown(
    entries: &[NotebookEntry],
    game_notes: &[GameNote],
    categories: &[MistakeCategory],
    training_plan: Option<&TrainingPlan>,
    materials: &[TrainingMaterial],
    files: Option<&HashMap<String, MaterialFileInfo>>,
    session_notes: &[TrainingSessionNote],
    reviews: &[ExportTrainingReview],
    local_day: &dyn Fn(f64) -> Option<NaiveDate>,
) -> String {
    let mut out = String::from("# Coach Notebook\n\n");

    let kind_sections = [
        (NotebookEntryKind::Principle, "Principles"),
        (NotebookEntryKind::Lesson, "Lessons"),
        (NotebookEntryKind::Note, "Notes"),
        (NotebookEntryKind::CoachNote, "Coach's notes"),
        (NotebookEntryKind::Procedure, "Procedures"),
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
                append_markdown_entry(&mut out, entry, true, local_day);
            }
        }

        if !ungrouped.is_empty() {
            if !named_groups.is_empty() || kind == NotebookEntryKind::Principle {
                out.push_str("### Ungrouped\n\n");
            }
            for entry in ungrouped {
                append_markdown_entry(&mut out, entry, false, local_day);
            }
        }

        for (group_label, bucket) in named_groups {
            out.push_str("### ");
            out.push_str(&escape_markdown_inline(group_label));
            out.push_str("\n\n");
            for entry in bucket {
                append_markdown_entry(&mut out, entry, false, local_day);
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
                append_markdown_entry(&mut out, entry, true, local_day);
            }
        }
    }

    if !game_notes.is_empty() {
        let category_names: std::collections::HashMap<&str, &str> = categories
            .iter()
            .map(|c| (c.id.as_str(), c.name.as_str()))
            .collect();
        out.push_str("## Game notes\n\n");
        for note in game_notes {
            append_markdown_game_note(&mut out, note, &category_names, local_day);
        }
    }

    if let Some(plan) = training_plan {
        append_markdown_training_plan(&mut out, plan);
    }

    if !materials.is_empty() {
        let area_names: std::collections::HashMap<&str, &str> = training_plan
            .map(|p| {
                p.areas
                    .iter()
                    .map(|a| (a.id.as_str(), a.name.as_str()))
                    .collect()
            })
            .unwrap_or_default();
        append_markdown_training_materials(&mut out, materials, files, &area_names);
    }

    if !session_notes.is_empty() {
        append_markdown_session_notes(&mut out, session_notes);
    }

    if !reviews.is_empty() {
        out.push_str("## Training reviews\n\n");
        for review in reviews {
            append_markdown_training_review(&mut out, review);
        }
    }

    out
}

fn row_to_entry(row: &rusqlite::Row<'_>) -> rusqlite::Result<NotebookEntry> {
    let kind_raw: String = row.get(1)?;
    let kind = NotebookEntryKind::from_db(&kind_raw)?;
    let writer_raw: String = row.get(2)?;
    let writer = NotebookEntryWriter::from_db(&writer_raw)?;
    let in_focus: i32 = row.get(7)?;
    let archived: i32 = row.get(8)?;
    let position_fen: Option<String> = row.get(9)?;
    let orientation_raw: Option<String> = row.get(10)?;
    let orientation = orientation_raw
        .as_deref()
        .map(|raw| {
            BoardOrientation::from_pgn(raw).ok_or_else(|| {
                rusqlite::Error::FromSqlConversionFailure(
                    10,
                    rusqlite::types::Type::Text,
                    Box::new(std::io::Error::new(
                        std::io::ErrorKind::InvalidData,
                        format!("unexpected notebook orientation: {raw}"),
                    )),
                )
            })
        })
        .transpose()?;
    let line_san_raw: Option<String> = row.get(11)?;
    let line_san = line_san_raw
        .map(|s| s.split_ascii_whitespace().map(str::to_owned).collect())
        .unwrap_or_default();
    let created_at: i64 = row.get(12)?;
    let updated_at: i64 = row.get(13)?;
    let coach_change_id: Option<String> = row.get(15)?;
    Ok(NotebookEntry {
        id: row.get(0)?,
        kind,
        writer,
        title: row.get(3)?,
        body: row.get(4)?,
        group: row.get(5)?,
        source: row.get(6)?,
        in_focus: in_focus != 0,
        archived: archived != 0,
        position_fen,
        orientation,
        line_san,
        created_at: created_at as f64,
        updated_at: updated_at as f64,
        picture_id: row.get(14)?,
        coach_changed: writer == NotebookEntryWriter::User && coach_change_id.is_some(),
        when_to_use: row.get(16)?,
        source_id: row.get(17)?,
        content_id: row.get(18)?,
        row_number_hint: row
            .get::<_, Option<i64>>(19)?
            .and_then(|value| u32::try_from(value).ok()),
        origin_label: row.get(20)?,
        origin_white: row.get(21)?,
    })
}

struct StoredCoachChangeRow {
    seq: i64,
    action: CoachChangeAction,
    entry_id: String,
    previous_title: Option<String>,
    previous_body: Option<String>,
    previous_group: Option<String>,
    undone: bool,
    kind: CoachChangeKind,
    previous_writer: Option<NotebookEntryWriter>,
    previous_coach_change_id: Option<String>,
    previous_game_note: Option<String>,
    /// The training item a change or delete replaced (area 3, schema 12).
    previous_row: Option<String>,
    previous_when_to_use: Option<String>,
    previous_lesson: Option<String>,
    entry_title: String,
    turn_id: String,
}

fn row_to_coach_change(row: &rusqlite::Row<'_>) -> rusqlite::Result<CoachChangeRecord> {
    let changed_at: i64 = row.get(1)?;
    let action_raw: String = row.get(3)?;
    let action = CoachChangeAction::from_db(&action_raw)?;
    let entry_kind_raw: String = row.get(5)?;
    let entry_kind = CoachChangeKind::from_db(&entry_kind_raw)?;
    let undone_raw: i32 = row.get(7)?;
    let can_undo_raw: i32 = row.get(8)?;
    Ok(CoachChangeRecord {
        id: row.get(0)?,
        changed_at: changed_at as f64,
        turn_id: row.get(2)?,
        action,
        entry_id: row.get(4)?,
        entry_kind,
        entry_title: row.get(6)?,
        entry_date: row.get(9)?,
        undone: undone_raw != 0,
        can_undo: can_undo_raw != 0,
    })
}

struct NewCoachChange<'a> {
    change_id: &'a str,
    changed_at: i64,
    turn_id: &'a str,
    action: CoachChangeAction,
    entry_id: &'a str,
    entry_kind: CoachChangeKind,
    entry_title: &'a str,
    previous_title: Option<&'a str>,
    previous_body: Option<&'a str>,
    previous_group: Option<&'a str>,
    previous_writer: Option<NotebookEntryWriter>,
    /// The mark (`CoachChangeId`) this change replaced on an entry the player wrote (step 21).
    previous_coach_change_id: Option<&'a str>,
    /// The complete game note a Coach change of a game note replaced, as JSON (schema 10).
    previous_game_note: Option<&'a str>,
    /// The training item a Coach change or delete replaced, as JSON (schema 12).
    previous_row: Option<&'a str>,
    previous_when_to_use: Option<&'a str>,
    previous_lesson: Option<&'a str>,
}

/// What the Coach is about to do with an entry (step 21, D): only an archive is refused for a
/// principle in focus.
#[derive(Clone, Copy, PartialEq, Eq)]
enum CoachEntryMutation {
    Change,
    Archive,
}

/// An entry the Coach may change or archive with its mark, or why it may not (step 21, D).
type MutableCoachEntry = Result<(NotebookEntry, Option<String>), CoachEntryRefusal>;

/// An active entry the Coach may change or archive, by either writer (step 21, D), with its mark;
/// a refusal names why. A missing entry is `NotFound`, a full turn `Full`.
fn require_mutable_coach_entry(
    conn: &Connection,
    turn_id: &str,
    entry_id: &str,
    mutation: CoachEntryMutation,
) -> Result<MutableCoachEntry, StoreOpError<NotebookError>> {
    let existing =
        fetch_entry_by_id(conn, entry_id)?.ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
    if existing.archived {
        return Ok(Err(CoachEntryRefusal::Archived));
    }
    if mutation == CoachEntryMutation::Archive && existing.in_focus {
        return Ok(Err(CoachEntryRefusal::InFocus));
    }
    ensure_coach_turn_change_capacity(conn, turn_id)?;
    let mark = entry_coach_mark(conn, entry_id)?.flatten();
    Ok(Ok((existing, mark)))
}

/// The game fields of a Coach write of a game note (area 1), resolved from the game itself.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct GameNoteHeader {
    pub(crate) analysis_key: String,
    pub(crate) white: String,
    pub(crate) black: String,
    pub(crate) date: String,
    pub(crate) date_key: Option<String>,
    pub(crate) result: String,
    pub(crate) event: String,
    pub(crate) mainline_plies: u32,
    pub(crate) start_fen: String,
    pub(crate) orientation: BoardOrientation,
    pub(crate) mainline_san: Vec<String>,
    /// The class of the game's time control, if it states one.
    pub(crate) time_class: Option<ReviewTimeClass>,
}

/// A takeaway of a Coach write: its move already resolved on the game's main line, its kind of
/// mistake by the name the Coach gives.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct CoachGameNoteTakeaway {
    pub(crate) moves_before: Option<u32>,
    pub(crate) position_fen: Option<String>,
    pub(crate) move_san: Option<String>,
    pub(crate) move_label: Option<String>,
    pub(crate) category: Option<String>,
    pub(crate) text: String,
}

/// A principle mark of a Coach write, by the principle's id.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct CoachGameNoteMark {
    pub(crate) principle_id: String,
    pub(crate) kept: bool,
}

/// How a Coach write treats a game note that exists already (area 1).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum GameNoteWriteMode {
    /// Adds what the note does not hold yet; the stored content stays.
    Add,
    /// Replaces the note's content; a note of the player's only with the player's agreement.
    Replace,
}

/// Input for [`NotebookStore::coach_write_game_note`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct CoachGameNoteWrite {
    pub(crate) turn_id: String,
    pub(crate) header: GameNoteHeader,
    pub(crate) conclusion: String,
    pub(crate) takeaways: Vec<CoachGameNoteTakeaway>,
    pub(crate) principle_marks: Vec<CoachGameNoteMark>,
    pub(crate) mode: GameNoteWriteMode,
    pub(crate) player_agreed: bool,
    /// Origin of a reviewed game; omitted for `<alias>:<id>` and `board`.
    pub(crate) source_id: Option<String>,
    pub(crate) content_id: Option<String>,
    pub(crate) row_number_hint: Option<u32>,
}

/// Why the store refused a Coach write of a game note; nothing is stored.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum CoachGameNoteRefusal {
    /// A replace of a note the player wrote, without the player's agreement.
    PlayersNote,
    /// The turn has made its [`MAX_COACH_GAME_NOTE_CHANGES_PER_TURN`] game-note changes.
    TurnLimit,
    /// The notebook holds [`MAX_GAME_NOTES`] notes; a new one does not fit.
    Full,
    /// A kind of mistake the player does not have.
    UnknownCategory,
    /// A mark of a principle that is not in focus (or not a principle).
    PrincipleNotInFocus,
    /// Content outside the bounds of a game note, or no content at all.
    Invalid,
}

/// What a Coach write of a game note did.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum CoachGameNoteOutcome {
    Created {
        note: GameNote,
        change_id: String,
    },
    Updated {
        note: GameNote,
        change_id: String,
    },
    /// The note already held everything; nothing was written or recorded.
    Unchanged {
        note: GameNote,
    },
    Refused(CoachGameNoteRefusal),
}

/// Which Coach changes an undo of several takes (area 1).
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum CoachUndoSelection {
    /// Every change of one turn (the answer's "Undo all").
    Turn(String),
    /// The changes the Coach names by id.
    Ids(Vec<String>),
    /// The most recent turn other than the current one that still has a change to undo.
    LastAnswer { current_turn_id: String },
}

/// What a game-comment change records before its game is written (area 2).
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct CoachGameCommentRecord {
    pub(crate) turn_id: String,
    pub(crate) entry_id: String,
    pub(crate) title: String,
    /// The content the undo restores and how to find the game, as JSON (`game_comments`).
    pub(crate) previous_game: String,
}

/// The changes one attempt of an undo takes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct CoachUndoGroup {
    /// The turn a [`CoachUndoSelection::LastAnswer`] attempt undoes.
    pub(crate) turn_id: Option<String>,
    pub(crate) changes: Vec<PlannedCoachChange>,
}

/// One change of an undo's plan; `kind` is `None` for an id without a record.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct PlannedCoachChange {
    pub(crate) change_id: String,
    seq: i64,
    pub(crate) kind: Option<CoachChangeKind>,
    pub(crate) title: Option<String>,
    pub(crate) undone: bool,
    pub(crate) previous_game: Option<String>,
    /// A material change that replaced the text (area 3): the material and the key its replaced
    /// file is kept under.
    pub(crate) material_text: Option<(String, String)>,
}

fn planned_changes(
    conn: &Connection,
    ids: &[String],
) -> Result<Vec<PlannedCoachChange>, StoreOpError<NotebookError>> {
    let mut changes = Vec::with_capacity(ids.len());
    for id in ids {
        let row = conn
            .query_row(
                "SELECT Seq, EntryKind, EntryTitle, Undone, PreviousGame, EntryId, Action, \
                        PreviousRow \
                 FROM CoachChanges WHERE Id = ?1",
                params![id],
                |row| {
                    let kind: String = row.get(1)?;
                    let undone: i32 = row.get(3)?;
                    let entry_id: String = row.get(5)?;
                    let action: String = row.get(6)?;
                    let previous_row: Option<String> = row.get(7)?;
                    let material_text = (kind == "material" && action == "changed")
                        .then(|| coach_training::material_undo_key(previous_row.as_deref()))
                        .flatten()
                        .map(|key| (entry_id, key));
                    Ok(PlannedCoachChange {
                        change_id: id.clone(),
                        seq: row.get(0)?,
                        kind: Some(CoachChangeKind::from_db(&kind)?),
                        title: Some(row.get(2)?),
                        undone: undone != 0,
                        previous_game: row.get(4)?,
                        material_text,
                    })
                },
            )
            .optional()?;
        changes.push(row.unwrap_or(PlannedCoachChange {
            change_id: id.clone(),
            seq: i64::MIN,
            kind: None,
            title: None,
            undone: false,
            previous_game: None,
            material_text: None,
        }));
    }
    Ok(changes)
}

/// One change an undo of several looked at.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct CoachUndoItem {
    pub(crate) change_id: String,
    pub(crate) entry_kind: Option<CoachChangeKind>,
    pub(crate) entry_title: Option<String>,
    pub(crate) undone: bool,
    /// A game's restore failed (not skipped: nothing had changed it).
    pub(crate) failed: bool,
}

/// What an undo of several did: the changes undone and skipped, newest first, the materials whose
/// files the caller removes, and for [`CoachUndoSelection::LastAnswer`] the turn it undid.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct CoachUndoOutcome {
    pub(crate) items: Vec<CoachUndoItem>,
    pub(crate) material_ids: Vec<String>,
    pub(crate) turn_id: Option<String>,
}

impl CoachUndoOutcome {
    pub(crate) fn undone(&self) -> u32 {
        u32::try_from(self.items.iter().filter(|item| item.undone).count()).unwrap_or(u32::MAX)
    }

    pub(crate) fn skipped(&self) -> u32 {
        u32::try_from(
            self.items
                .iter()
                .filter(|item| !item.undone && !item.failed)
                .count(),
        )
        .unwrap_or(u32::MAX)
    }

    pub(crate) fn failed(&self) -> u32 {
        u32::try_from(self.items.iter().filter(|item| item.failed).count()).unwrap_or(u32::MAX)
    }
}

/// What the renderer's "Undo all" learns (area 1).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CoachTurnUndoResult {
    pub(crate) undone: u32,
    pub(crate) skipped: u32,
    /// Games whose restore failed.
    pub(crate) failed: u32,
}

/// The complete game note a Coach change replaced, as recorded in `PreviousGameNote`.
#[derive(Serialize, Deserialize)]
struct GameNoteSnapshot {
    note: GameNote,
    coach_change_id: Option<String>,
}

/// What undoing one change in an open transaction did.
enum UndoOne {
    AlreadyUndone,
    Undone { material_id: Option<String> },
}

/// The title a game-note change shows: the players and the date.
fn game_note_change_title(white: &str, black: &str, date: &str) -> String {
    format!("{white} – {black}, {date}")
}

/// Whether a stored note already holds exactly this content (conclusion, marks, takeaways).
fn game_note_content_equals(stored: &GameNote, note: &ValidatedGameNote) -> bool {
    stored.conclusion == note.conclusion
        && stored.principle_marks == note.principle_marks
        && stored.source_id == note.source_id
        && stored.content_id == note.content_id
        && stored.row_number_hint == note.row_number_hint
        && stored.takeaways.len() == note.takeaways.len()
        && stored.takeaways.iter().zip(&note.takeaways).all(|(a, b)| {
            a.moves_before == b.moves_before
                && a.position_fen == b.position_fen
                && a.move_san == b.move_san
                && a.move_label == b.move_label
                && a.category_id == b.category_id
                && a.text == b.text
        })
}

/// The `CoachChangeId` of a game note: `None` when the note is missing, `Some(None)` unmarked.
fn game_note_coach_mark(
    conn: &Connection,
    analysis_key: &str,
) -> rusqlite::Result<Option<Option<String>>> {
    conn.query_row(
        "SELECT CoachChangeId FROM GameNotes WHERE AnalysisKey = ?1",
        params![analysis_key],
        |row| row.get(0),
    )
    .optional()
}

fn read_coach_change_row(
    conn: &Connection,
    change_id: &str,
) -> rusqlite::Result<Option<StoredCoachChangeRow>> {
    conn.query_row(
        "SELECT Seq, Action, EntryId, PreviousTitle, PreviousBody, PreviousGroup, Undone, \
                EntryKind, PreviousWriter, PreviousCoachChangeId, PreviousGameNote, EntryTitle, \
                TurnId, PreviousRow, PreviousWhenToUse, PreviousLesson \
         FROM CoachChanges WHERE Id = ?1",
        params![change_id],
        |row| {
            let action_raw: String = row.get(1)?;
            let undone_raw: i32 = row.get(6)?;
            let kind_raw: String = row.get(7)?;
            let previous_writer: Option<String> = row.get(8)?;
            Ok(StoredCoachChangeRow {
                seq: row.get(0)?,
                action: CoachChangeAction::from_db(&action_raw)?,
                entry_id: row.get(2)?,
                previous_title: row.get(3)?,
                previous_body: row.get(4)?,
                previous_group: row.get(5)?,
                undone: undone_raw != 0,
                kind: CoachChangeKind::from_db(&kind_raw)?,
                previous_writer: previous_writer
                    .as_deref()
                    .map(NotebookEntryWriter::from_db)
                    .transpose()?,
                previous_coach_change_id: row.get(9)?,
                previous_game_note: row.get(10)?,
                entry_title: row.get(11)?,
                turn_id: row.get(12)?,
                previous_row: row.get(13)?,
                previous_when_to_use: row.get(14)?,
                previous_lesson: row.get(15)?,
            })
        },
    )
    .optional()
}

fn has_later_live_change(
    conn: &Connection,
    record: &StoredCoachChangeRow,
) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS( \
            SELECT 1 FROM CoachChanges \
            WHERE EntryId = ?1 AND Seq > ?2 AND Undone = 0 \
         )",
        params![&record.entry_id, record.seq],
        |row| row.get(0),
    )
}

/// Undoes one change inside the caller's open transaction (C2; step 21; area 1). `NotFound` and
/// `InvalidInput` mean the change can no longer be undone; `Storage` means a corrupt record.
fn undo_one_coach_change(
    conn: &Connection,
    change_id: &str,
    now: i64,
) -> Result<UndoOne, StoreOpError<NotebookError>> {
    let Some(record) = read_coach_change_row(conn, change_id)? else {
        return Err(StoreOpError::Domain(NotebookError::NotFound));
    };
    if record.undone {
        return Ok(UndoOne::AlreadyUndone);
    }
    let material_id = match record.kind {
        CoachChangeKind::Profile => {
            profile::undo_profile_change(conn, &record, change_id, now)?;
            None
        }
        CoachChangeKind::Material if record.action == CoachChangeAction::Changed => {
            coach_training::undo_training_change(conn, &record, change_id)?;
            None
        }
        CoachChangeKind::Material => Some(undo_coach_material(conn, &record, change_id)?),
        CoachChangeKind::Plan
        | CoachChangeKind::Task
        | CoachChangeKind::Event
        | CoachChangeKind::SessionNote
        | CoachChangeKind::Review => {
            coach_training::undo_training_change(conn, &record, change_id)?;
            None
        }
        CoachChangeKind::GameNote => {
            undo_coach_game_note(conn, &record, change_id)?;
            None
        }
        // A game's restore writes another store first (`game_comments::undo_everywhere`); it is
        // never undone inside a notebook transaction.
        CoachChangeKind::GameComment => {
            return Err(StoreOpError::Domain(NotebookError::InvalidInput))
        }
        CoachChangeKind::Principle
        | CoachChangeKind::Lesson
        | CoachChangeKind::Note
        | CoachChangeKind::CoachNote
        | CoachChangeKind::Procedure => {
            undo_coach_entry(conn, &record, change_id, now)?;
            None
        }
    };
    conn.execute(
        "UPDATE CoachChanges SET Undone = 1 WHERE Seq = ?1",
        params![record.seq],
    )?;
    Ok(UndoOne::Undone { material_id })
}

/// Reverts a Coach change of an entry (C2; step 21) inside the caller's transaction.
fn undo_coach_entry(
    conn: &Connection,
    record: &StoredCoachChangeRow,
    change_id: &str,
    now: i64,
) -> Result<(), StoreOpError<NotebookError>> {
    let existing = fetch_entry_by_id(conn, &record.entry_id)?
        .ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
    let mark = entry_coach_mark(conn, &record.entry_id)?.flatten();
    // A Coach-written entry is the Coach's until the player touches it; an entry the player
    // wrote carries the mark of the newest Coach change, which a player write clears (step 21).
    let still_as_changed = match existing.writer {
        NotebookEntryWriter::Coach => true,
        NotebookEntryWriter::User => mark.as_deref() == Some(change_id),
    };
    if !still_as_changed || has_later_live_change(conn, record)? {
        return Err(StoreOpError::Domain(NotebookError::InvalidInput));
    }
    match record.action {
        CoachChangeAction::Written => {
            delete_entry_row(conn, &record.entry_id)?;
        }
        CoachChangeAction::Changed => {
            let (Some(prev_title), Some(prev_body)) = (
                record.previous_title.as_deref(),
                record.previous_body.as_deref(),
            ) else {
                log::warn!(
                    "notebook: coach change record {} of turn {} for entry {} is missing previous title/body (category=coach_change_corrupt)",
                    change_id,
                    record.turn_id,
                    record.entry_id
                );
                return Err(StoreOpError::Domain(NotebookError::Storage));
            };
            if existing.kind == NotebookEntryKind::Procedure
                && record.previous_when_to_use.is_none()
            {
                log::warn!(
                    "notebook: coach change record {} of turn {} for entry {} is missing previous when-to-use (category=coach_change_corrupt)",
                    change_id,
                    record.turn_id,
                    record.entry_id
                );
                return Err(StoreOpError::Domain(NotebookError::Storage));
            };
            let restored_lesson = if existing.kind == NotebookEntryKind::Lesson {
                match record.previous_lesson.as_deref() {
                    None => None,
                    Some(raw) => {
                        let snapshot: LessonSnapshot = serde_json::from_str(raw).map_err(|_| {
                            log::warn!(
                                "notebook: coach change record {} of turn {} for entry {} has unreadable previous lesson (category=coach_change_corrupt)",
                                change_id,
                                record.turn_id,
                                record.entry_id
                            );
                            StoreOpError::Domain(NotebookError::Storage)
                        })?;
                        Some(snapshot.into_validated().map_err(|_| {
                            log::warn!(
                                "notebook: coach change record {} of turn {} for entry {} has invalid previous lesson (category=coach_change_corrupt)",
                                change_id,
                                record.turn_id,
                                record.entry_id
                            );
                            StoreOpError::Domain(NotebookError::Storage)
                        })?)
                    }
                }
            } else {
                None
            };
            let source = restored_lesson
                .as_ref()
                .map(|lesson| lesson.source.clone())
                .unwrap_or_else(|| existing.source.clone());
            let position_fen = restored_lesson
                .as_ref()
                .map(|lesson| lesson.position_fen.clone())
                .unwrap_or_else(|| existing.position_fen.clone());
            let orientation = restored_lesson
                .as_ref()
                .map(|lesson| lesson.orientation)
                .unwrap_or(existing.orientation);
            let line_san = restored_lesson
                .as_ref()
                .map(|lesson| lesson.line_san.clone())
                .unwrap_or_else(|| existing.line_san.clone());
            let origin = restored_lesson
                .as_ref()
                .map(|lesson| lesson.origin.clone())
                .unwrap_or_else(|| ValidatedLessonOrigin {
                    source_id: existing.source_id.clone(),
                    content_id: existing.content_id.clone(),
                    row_number_hint: existing.row_number_hint,
                    origin_label: existing.origin_label.clone(),
                    origin_white: existing.origin_white.clone(),
                });
            let line_san_db = if line_san.is_empty() {
                None
            } else {
                Some(line_san.join(" "))
            };
            let search_text = build_search_text(
                prev_title,
                prev_body,
                record.previous_group.as_deref(),
                source.as_deref(),
                record.previous_when_to_use.as_deref(),
            );
            conn.execute(
                "UPDATE Entries \
                 SET Title = ?1, Body = ?2, GroupName = ?3, SearchText = ?4, \
                     UpdatedAt = ?5, CoachChangeId = ?6, WhenToUse = ?7, Source = ?8, \
                     PositionFen = ?9, Orientation = ?10, LineSan = ?11, OriginSourceId = ?12, \
                     OriginContentId = ?13, OriginRowNumberHint = ?14, OriginLabel = ?15, \
                     OriginWhite = ?16 \
                 WHERE Id = ?17",
                params![
                    prev_title,
                    prev_body,
                    record.previous_group.as_deref(),
                    &search_text,
                    now,
                    record.previous_coach_change_id.as_deref(),
                    record.previous_when_to_use.as_deref(),
                    source.as_deref(),
                    position_fen.as_deref(),
                    orientation.map(BoardOrientation::as_pgn),
                    line_san_db.as_deref(),
                    origin.source_id.as_deref(),
                    origin.content_id.as_deref(),
                    origin.row_number_hint,
                    origin.origin_label.as_deref(),
                    origin.origin_white.as_deref(),
                    &record.entry_id,
                ],
            )?;
        }
        CoachChangeAction::Deleted => {
            log::warn!(
                "notebook: coach change record {} of turn {} deletes entry {} (category=coach_change_corrupt)",
                change_id,
                record.turn_id,
                record.entry_id
            );
            return Err(StoreOpError::Domain(NotebookError::Storage));
        }
        CoachChangeAction::Archived => {
            conn.execute(
                "UPDATE Entries SET Archived = 0, UpdatedAt = ?1, CoachChangeId = ?2 \
                 WHERE Id = ?3",
                params![
                    now,
                    record.previous_coach_change_id.as_deref(),
                    &record.entry_id
                ],
            )?;
        }
    }
    Ok(())
}

/// Reverts a Coach change of a game note (area 1) inside the caller's transaction: a written
/// note is deleted with its takeaways and marks; a changed note gets its complete previous
/// content, writer and mark back, a kind of mistake deleted since dropped from its takeaways.
fn undo_coach_game_note(
    conn: &Connection,
    record: &StoredCoachChangeRow,
    change_id: &str,
) -> Result<(), StoreOpError<NotebookError>> {
    let Some(mark) = game_note_coach_mark(conn, &record.entry_id)? else {
        return Err(StoreOpError::Domain(NotebookError::NotFound));
    };
    if mark.as_deref() != Some(change_id) || has_later_live_change(conn, record)? {
        return Err(StoreOpError::Domain(NotebookError::InvalidInput));
    }
    match record.action {
        CoachChangeAction::Written => {
            delete_game_note_rows(conn, &record.entry_id)?;
        }
        CoachChangeAction::Changed => {
            let corrupt = |reason: &str| {
                log::warn!(
                    "notebook: coach change record {change_id} of turn {} for game note {}: {reason} (category=coach_change_corrupt)",
                    record.turn_id,
                    record.entry_id
                );
                StoreOpError::Domain(NotebookError::Storage)
            };
            let Some(raw) = record.previous_game_note.as_deref() else {
                return Err(corrupt("no previous note recorded"));
            };
            let snapshot: GameNoteSnapshot = serde_json::from_str(raw)
                .map_err(|err| corrupt(&format!("previous note unreadable: {err}")))?;
            if snapshot.note.analysis_key != record.entry_id {
                return Err(corrupt("previous note is of another game"));
            }
            let GameNoteSnapshot {
                mut note,
                coach_change_id,
            } = snapshot;
            let stored_takeaways = std::mem::take(&mut note.takeaways);
            let mut category = conn.prepare("SELECT 1 FROM MistakeCategories WHERE Id = ?1")?;
            let mut takeaways = Vec::with_capacity(stored_takeaways.len());
            for takeaway in stored_takeaways {
                let category_id = match takeaway.category_id {
                    Some(id) if category.exists(params![&id])? => Some(id),
                    _ => None,
                };
                takeaways.push(ValidatedTakeaway {
                    moves_before: takeaway.moves_before,
                    position_fen: takeaway.position_fen,
                    move_san: takeaway.move_san,
                    move_label: takeaway.move_label,
                    category_id,
                    text: takeaway.text,
                });
            }
            let restored = ValidatedGameNote {
                analysis_key: note.analysis_key,
                white: note.white,
                black: note.black,
                date: note.date,
                date_key: note.date_key,
                result: note.result,
                event: note.event,
                mainline_plies: note.mainline_plies,
                start_fen: note.start_fen,
                orientation: note.orientation,
                mainline_san: note.mainline_san,
                conclusion: note.conclusion,
                principle_marks: note.principle_marks,
                takeaways,
                source_id: note.source_id,
                content_id: note.content_id,
                row_number_hint: note.row_number_hint,
                time_class: None,
            };
            write_game_note(
                conn,
                &restored,
                note.created_at as i64,
                note.updated_at as i64,
                GameNoteOwner {
                    writer: note.writer,
                    coach_change_id: coach_change_id.as_deref(),
                },
            )?;
        }
        CoachChangeAction::Archived | CoachChangeAction::Deleted => {
            log::warn!(
                "notebook: coach change record {change_id} of turn {} archives game note {} (category=coach_change_corrupt)",
                record.turn_id,
                record.entry_id
            );
            return Err(StoreOpError::Domain(NotebookError::Storage));
        }
    }
    Ok(())
}

/// The change ids of one turn, newest first.
fn coach_change_ids_of_turn(conn: &Connection, turn_id: &str) -> rusqlite::Result<Vec<String>> {
    let mut stmt =
        conn.prepare("SELECT Id FROM CoachChanges WHERE TurnId = ?1 ORDER BY Seq DESC")?;
    let rows = stmt.query_map(params![turn_id], |row| row.get(0))?;
    rows.collect()
}

/// The ids the Coach named, deduplicated and newest first; an id without a record is skipped.
fn order_coach_change_ids(
    conn: &Connection,
    ids: &[String],
    outcome: &mut CoachUndoOutcome,
) -> rusqlite::Result<Vec<String>> {
    let mut seen = std::collections::HashSet::with_capacity(ids.len());
    let mut found: Vec<(i64, String)> = Vec::with_capacity(ids.len());
    for id in ids {
        if !seen.insert(id.as_str()) {
            continue;
        }
        let seq: Option<i64> = conn
            .query_row(
                "SELECT Seq FROM CoachChanges WHERE Id = ?1",
                params![id],
                |row| row.get(0),
            )
            .optional()?;
        match seq {
            Some(seq) => found.push((seq, id.clone())),
            None => outcome.items.push(CoachUndoItem {
                change_id: id.clone(),
                entry_kind: None,
                entry_title: None,
                undone: false,
                failed: false,
            }),
        }
    }
    found.sort_by_key(|(seq, _)| std::cmp::Reverse(*seq));
    Ok(found.into_iter().map(|(_, id)| id).collect())
}

/// The turns other than `current_turn_id` with a change not undone, most recent first; bounded
/// by the log's retention.
fn recent_turns_with_live_changes(
    conn: &Connection,
    current_turn_id: &str,
) -> rusqlite::Result<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT TurnId FROM CoachChanges \
         WHERE Undone = 0 AND TurnId != ?1 \
         GROUP BY TurnId ORDER BY MAX(Seq) DESC",
    )?;
    let rows = stmt.query_map(params![current_turn_id], |row| row.get(0))?;
    rows.collect()
}

/// Undoes `ids` (already newest first) in the caller's transaction, recording each in `outcome`.
fn undo_coach_change_set(
    conn: &Connection,
    ids: &[String],
    now: i64,
    cancel: &CancellationToken,
    outcome: &mut CoachUndoOutcome,
) -> Result<(), StoreOpError<NotebookError>> {
    for id in ids {
        if cancel.is_cancelled() {
            return Err(StoreOpError::Cancelled);
        }
        let record = read_coach_change_row(conn, id)?;
        let (entry_kind, entry_title) = match &record {
            Some(record) => (Some(record.kind), Some(record.entry_title.clone())),
            None => (None, None),
        };
        let undone = match undo_one_coach_change(conn, id, now) {
            Ok(UndoOne::AlreadyUndone) => continue,
            Ok(UndoOne::Undone { material_id }) => {
                outcome.material_ids.extend(material_id);
                true
            }
            Err(StoreOpError::Domain(NotebookError::NotFound | NotebookError::InvalidInput)) => {
                false
            }
            Err(other) => return Err(other),
        };
        outcome.items.push(CoachUndoItem {
            change_id: id.clone(),
            entry_kind,
            entry_title,
            undone,
            failed: false,
        });
    }
    Ok(())
}

/// Undoes the Coach's creation of a material (step 21, C): allowed while the material still
/// carries this change's mark and no session note or task uses it; deletes the material inside the
/// caller's transaction and answers its id, whose file the caller removes.
fn undo_coach_material(
    conn: &Connection,
    record: &StoredCoachChangeRow,
    change_id: &str,
) -> Result<String, StoreOpError<NotebookError>> {
    if record.action != CoachChangeAction::Written {
        log::warn!(
            "notebook: coach change record {change_id} of turn {} for a material is not a creation (category=coach_change_corrupt)",
            record.turn_id
        );
        return Err(StoreOpError::Domain(NotebookError::Storage));
    }
    let mark: Option<Option<String>> = conn
        .query_row(
            "SELECT CoachChangeId FROM TrainingMaterials WHERE Id = ?1",
            params![&record.entry_id],
            |row| row.get(0),
        )
        .optional()?;
    let Some(mark) = mark else {
        return Err(StoreOpError::Domain(NotebookError::NotFound));
    };
    if mark.as_deref() != Some(change_id) {
        return Err(StoreOpError::Domain(NotebookError::InvalidInput));
    }
    let used: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM TrainingSessionNotes WHERE MaterialId = ?1) \
             OR EXISTS(SELECT 1 FROM TrainingTasks WHERE MaterialId = ?1)",
        params![&record.entry_id],
        |row| row.get(0),
    )?;
    if used {
        return Err(StoreOpError::Domain(NotebookError::InvalidInput));
    }
    conn.execute(
        "DELETE FROM TrainingMaterials WHERE Id = ?1",
        params![&record.entry_id],
    )?;
    Ok(record.entry_id.clone())
}

/// The `CoachChangeId` of an entry: `None` when the entry is missing, `Some(None)` when unmarked.
fn entry_coach_mark(conn: &Connection, entry_id: &str) -> rusqlite::Result<Option<Option<String>>> {
    conn.query_row(
        "SELECT CoachChangeId FROM Entries WHERE Id = ?1",
        params![entry_id],
        |row| row.get(0),
    )
    .optional()
}

fn record_coach_change(
    tx: &Connection,
    change: NewCoachChange<'_>,
    #[cfg(test)] fail_insert: bool,
) -> Result<(), StoreOpError<NotebookError>> {
    #[cfg(test)]
    if fail_insert {
        return Err(StoreOpError::Domain(NotebookError::Storage));
    }
    tx.execute(
        "INSERT INTO CoachChanges ( \
            Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, \
            PreviousTitle, PreviousBody, PreviousGroup, PreviousWriter, PreviousCoachChangeId, \
            PreviousGameNote, PreviousRow, PreviousWhenToUse, PreviousLesson, Undone \
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, 0)",
        params![
            change.change_id,
            change.changed_at,
            change.turn_id,
            change.action.as_str(),
            change.entry_id,
            change.entry_kind.as_str(),
            change.entry_title,
            change.previous_title,
            change.previous_body,
            change.previous_group,
            change.previous_writer.map(NotebookEntryWriter::as_str),
            change.previous_coach_change_id,
            change.previous_game_note,
            change.previous_row,
            change.previous_when_to_use,
            change.previous_lesson,
        ],
    )?;
    prune_coach_changes_log(tx)?;
    Ok(())
}

fn ensure_coach_turn_change_capacity(
    tx: &Connection,
    turn_id: &str,
) -> Result<(), StoreOpError<NotebookError>> {
    let count: i64 = tx.query_row(
        "SELECT COUNT(*) FROM CoachChanges \
         WHERE TurnId = ?1 AND EntryKind IN ('principle', 'lesson', 'note', 'coachNote', 'procedure', \
             'profile', 'material') \
           AND NOT (EntryKind = 'material' AND Action = 'changed') \
           AND NOT (EntryKind = 'lesson' AND Action = 'written')",
        params![turn_id],
        |row| row.get(0),
    )?;
    if count >= MAX_COACH_CHANGES_PER_TURN as i64 {
        return Err(StoreOpError::Domain(NotebookError::Full));
    }
    Ok(())
}

/// New lessons have their own per-turn cap ([`MAX_COACH_LESSONS_PER_TURN`]), apart from the other
/// kinds' cap; changing or archiving a lesson counts there.
fn ensure_coach_turn_lesson_capacity(
    tx: &Connection,
    turn_id: &str,
) -> Result<(), StoreOpError<NotebookError>> {
    let count: i64 = tx.query_row(
        "SELECT COUNT(*) FROM CoachChanges \
         WHERE TurnId = ?1 AND EntryKind = 'lesson' AND Action = 'written'",
        params![turn_id],
        |row| row.get(0),
    )?;
    if count >= MAX_COACH_LESSONS_PER_TURN as i64 {
        return Err(StoreOpError::Domain(NotebookError::Full));
    }
    Ok(())
}

/// Whether the turn may still change a game note: game-note changes have their own per-turn cap
/// ([`MAX_COACH_GAME_NOTE_CHANGES_PER_TURN`]), apart from the other kinds' cap.
fn coach_turn_has_game_note_capacity(tx: &Connection, turn_id: &str) -> rusqlite::Result<bool> {
    let count: i64 = tx.query_row(
        "SELECT COUNT(*) FROM CoachChanges WHERE TurnId = ?1 AND EntryKind = 'gameNote'",
        params![turn_id],
        |row| row.get(0),
    )?;
    Ok(count < MAX_COACH_GAME_NOTE_CHANGES_PER_TURN as i64)
}

fn prune_coach_changes_log(tx: &Connection) -> rusqlite::Result<()> {
    tx.execute(
        "DELETE FROM CoachChanges \
         WHERE Seq NOT IN ( \
             SELECT Seq FROM CoachChanges ORDER BY Seq DESC LIMIT ?1 \
         )",
        params![MAX_COACH_CHANGES_LOG as i64],
    )?;
    Ok(())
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

/// Deletes an entry together with its lesson schedule; every deletion of an `Entries` row goes
/// through here (schema 16 has no foreign key, see [`V16_ADDITIONS_SQL`]). Returns whether the
/// entry existed. Callers run it inside their transaction.
fn delete_entry_row(conn: &Connection, id: &str) -> rusqlite::Result<bool> {
    conn.execute("DELETE FROM LessonReviews WHERE EntryId = ?1", params![id])?;
    Ok(conn.execute("DELETE FROM Entries WHERE Id = ?1", params![id])? > 0)
}

fn fetch_lesson_review(
    conn: &Connection,
    entry_id: &str,
) -> rusqlite::Result<Option<LessonReview>> {
    conn.query_row(
        "SELECT Due, Stability, Difficulty, ElapsedDays, ScheduledDays, Reps, Lapses, State, \
                LastReview, UpdatedAt \
         FROM LessonReviews WHERE EntryId = ?1",
        params![entry_id],
        |row| {
            let state: String = row.get(7)?;
            let state = LessonReviewState::parse(&state).ok_or_else(|| {
                rusqlite::Error::FromSqlConversionFailure(
                    7,
                    rusqlite::types::Type::Text,
                    format!("unknown lesson review state {state:?}").into(),
                )
            })?;
            Ok(LessonReview {
                due: row.get(0)?,
                stability: row.get(1)?,
                difficulty: row.get(2)?,
                elapsed_days: row.get(3)?,
                scheduled_days: row.get(4)?,
                reps: row.get(5)?,
                lapses: row.get(6)?,
                state,
                last_review: row.get(8)?,
                updated_at: row.get(9)?,
            })
        },
    )
    .optional()
}

fn validate_lesson_review(input: &RecordLessonReviewInput) -> Result<(), NotebookError> {
    let time_ok =
        |value: f64| value.is_finite() && (0.0..=MAX_LESSON_REVIEW_TIME_MS).contains(&value);
    let valid = time_ok(input.due)
        && input.last_review.is_none_or(time_ok)
        && input.stability.is_finite()
        && (0.0..=MAX_LESSON_REVIEW_STABILITY).contains(&input.stability)
        && input.difficulty.is_finite()
        && (0.0..=MAX_LESSON_REVIEW_DIFFICULTY).contains(&input.difficulty);
    if valid {
        Ok(())
    } else {
        Err(NotebookError::InvalidInput)
    }
}

fn fetch_entry_by_id(conn: &Connection, id: &str) -> rusqlite::Result<Option<NotebookEntry>> {
    let sql = format!(
        "SELECT {ENTRY_SELECT_COLUMNS} \
         FROM Entries WHERE Id = ?1"
    );
    conn.query_row(&sql, params![id], row_to_entry).optional()
}

fn validate_id(id: &str) -> Result<(), NotebookError> {
    if id.is_empty() || id.chars().count() > MAX_ID_CHARS || id.chars().any(char::is_control) {
        return Err(NotebookError::InvalidInput);
    }
    Ok(())
}

fn validate_required_short(raw: &str, max_chars: usize) -> Result<String, NotebookError> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.chars().count() > max_chars
        || trimmed.chars().any(char::is_control)
    {
        return Err(NotebookError::InvalidInput);
    }
    Ok(trimmed.to_owned())
}

fn validate_title(title: &str) -> Result<String, NotebookError> {
    validate_required_short(title, MAX_TITLE_CHARS)
}

fn validate_when_to_use(
    kind: NotebookEntryKind,
    when_to_use: Option<String>,
) -> Result<Option<String>, NotebookError> {
    match kind {
        NotebookEntryKind::Procedure => {
            let Some(raw) = when_to_use else {
                return Err(NotebookError::InvalidInput);
            };
            Ok(Some(validate_required_short(&raw, MAX_WHEN_TO_USE_CHARS)?))
        }
        _ => {
            if when_to_use
                .as_deref()
                .is_some_and(|value| !value.trim().is_empty())
            {
                return Err(NotebookError::InvalidInput);
            }
            Ok(None)
        }
    }
}

fn validate_body(body: &str) -> Result<(), NotebookError> {
    validate_bounded_text(body, MAX_BODY_BYTES)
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

/// A lesson's picture reference: a content-addressed photo id (never a path), only on a lesson.
fn validate_picture_id(
    kind: NotebookEntryKind,
    picture_id: Option<String>,
) -> Result<Option<String>, NotebookError> {
    match picture_id {
        None => Ok(None),
        Some(id) if kind == NotebookEntryKind::Lesson && is_valid_photo_id(&id) => Ok(Some(id)),
        Some(_) => Err(NotebookError::InvalidInput),
    }
}

struct ValidatedLessonFields {
    position_fen: Option<String>,
    orientation: Option<BoardOrientation>,
    line_san: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct ValidatedLessonOrigin {
    source_id: Option<String>,
    content_id: Option<String>,
    row_number_hint: Option<u32>,
    origin_label: Option<String>,
    origin_white: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LessonSnapshot {
    position_fen: Option<String>,
    orientation: Option<BoardOrientation>,
    line_san: Vec<String>,
    source: Option<String>,
    source_id: Option<String>,
    content_id: Option<String>,
    row_number_hint: Option<u32>,
    origin_label: Option<String>,
    origin_white: Option<String>,
}

struct RestoredLesson {
    position_fen: Option<String>,
    orientation: Option<BoardOrientation>,
    line_san: Vec<String>,
    source: Option<String>,
    origin: ValidatedLessonOrigin,
}

impl LessonSnapshot {
    fn from_entry(entry: &NotebookEntry) -> Self {
        Self {
            position_fen: entry.position_fen.clone(),
            orientation: entry.orientation,
            line_san: entry.line_san.clone(),
            source: entry.source.clone(),
            source_id: entry.source_id.clone(),
            content_id: entry.content_id.clone(),
            row_number_hint: entry.row_number_hint,
            origin_label: entry.origin_label.clone(),
            origin_white: entry.origin_white.clone(),
        }
    }

    fn into_validated(self) -> Result<RestoredLesson, NotebookError> {
        let fields = validate_lesson_fields(
            NotebookEntryKind::Lesson,
            &self.position_fen,
            self.orientation,
            &self.line_san,
        )?;
        let origin = validate_lesson_origin(
            NotebookEntryKind::Lesson,
            self.source_id,
            self.content_id,
            self.row_number_hint,
            self.origin_label,
            self.origin_white,
        )?;
        let source = validate_optional_short(&self.source, MAX_SOURCE_CHARS)?;
        Ok(RestoredLesson {
            position_fen: fields.position_fen,
            orientation: fields.orientation,
            line_san: fields.line_san,
            source,
            origin,
        })
    }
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
            if raw.trim().is_empty() {
                None
            } else {
                Some(validate_lesson_position_fen(raw).map_err(|_| NotebookError::InvalidInput)?)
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
    let mut tokens = Vec::with_capacity(line_san.len());
    for raw_move in line_san {
        tokens.push(validate_san_move(raw_move)?);
    }
    let fen = normalized_fen.as_deref().unwrap_or("");
    let validated_line =
        replay_lesson_line(fen, &tokens).map_err(|_| NotebookError::InvalidInput)?;

    Ok(ValidatedLessonFields {
        position_fen: normalized_fen,
        orientation: resolved_orientation,
        line_san: validated_line,
    })
}

/// Accepts and repairs a lesson FEN the way `validateLessonPosition` does: Chess960 setup,
/// drop unusable castling, an impossible or uncapturable en-passant square, too much
/// material, and an impossible check; emit with `EnPassantMode::Legal` and chessops
/// `makeCastlingFen` remaining rights.
pub(crate) fn validate_lesson_position_fen(raw: &str) -> Result<String, String> {
    if raw.chars().any(char::is_control) {
        return Err("Invalid position: control characters.".into());
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Invalid position: empty.".into());
    }
    if trimmed.chars().count() > MAX_POSITION_FEN_CHARS {
        return Err("Invalid position: too long.".into());
    }
    if !trimmed.bytes().all(|b| (0x20..=0x7e).contains(&b)) {
        return Err("Invalid position: not ASCII.".into());
    }
    let fen: Fen = trimmed
        .parse()
        .map_err(|error| format!("Invalid position: {error}"))?;
    let chess = chess_from_lesson_setup(fen.into_setup())?;
    let stored = lesson_position_fen(&chess);
    if stored.chars().count() > MAX_POSITION_FEN_CHARS {
        return Err("Invalid position: too long.".into());
    }
    Ok(stored)
}

fn chess_from_lesson_setup(setup: Setup) -> Result<Chess, String> {
    Chess::from_setup(setup, CastlingMode::Chess960)
        .or_else(PositionError::ignore_invalid_castling_rights)
        .or_else(PositionError::ignore_invalid_ep_square)
        .or_else(PositionError::ignore_too_much_material)
        .or_else(PositionError::ignore_impossible_check)
        .map_err(|error| format!("Invalid position: {error}"))
}

fn lesson_position_fen(position: &Chess) -> String {
    let mut setup = position.clone().into_setup(EnPassantMode::Legal);
    // chessops `toSetup`: halfmoves cap 150, fullmoves cap 9999.
    if setup.halfmoves > 150 {
        setup.halfmoves = 150;
    }
    if setup.fullmoves.get() > 9999 {
        setup.fullmoves = NonZeroU32::new(9999).expect("9999 is non-zero");
    }
    let fen = Fen::from_setup(setup.clone()).to_string();
    replace_castling_fen(fen, &setup)
}

/// chessops `makeCastlingFen`: K/Q only for the outermost rook on that side of the king;
/// otherwise the rook's file letter (upper case for White).
fn replace_castling_fen(fen: String, setup: &Setup) -> String {
    let mut rights = String::new();
    for color in [Color::White, Color::Black] {
        let backrank = match color {
            Color::White => Rank::First,
            Color::Black => Rank::Eighth,
        };
        let backrank_bb = Bitboard::from_rank(backrank);
        let king = setup
            .board
            .king_of(color)
            .filter(|square| square.rank() == backrank);
        let candidates = setup.board.rooks() & setup.board.by_color(color) & backrank_bb;
        let first = candidates.first();
        let last = candidates.last();
        for rook in (setup.castling_rights & backrank_bb).into_iter().rev() {
            if Some(rook) == first && king.is_some_and(|king| rook < king) {
                rights.push(if color == Color::White { 'Q' } else { 'q' });
            } else if Some(rook) == last && king.is_some_and(|king| king < rook) {
                rights.push(if color == Color::White { 'K' } else { 'k' });
            } else if color == Color::White {
                rights.push(rook.file().upper_char());
            } else {
                rights.push(rook.file().char());
            }
        }
    }
    if rights.is_empty() {
        rights.push('-');
    }
    let mut fields = fen.split(' ');
    let placement = fields.next().unwrap_or("");
    let turn = fields.next().unwrap_or("w");
    let _old_castling = fields.next();
    let rest: Vec<&str> = fields.collect();
    format!("{placement} {turn} {rights} {}", rest.join(" "))
}

/// The FEN of a lesson's position and of every position on its line, as lessons store positions; a
/// move that does not replay ends the list.
pub(crate) fn lesson_line_positions(fen: &str, line: &[String]) -> Vec<String> {
    let Some(mut position) = fen
        .parse::<Fen>()
        .ok()
        .and_then(|fen| chess_from_lesson_setup(fen.into_setup()).ok())
    else {
        return Vec::new();
    };
    let mut positions = vec![lesson_position_fen(&position)];
    for token in line {
        if lines::resolve_move_token(&mut position, CastlingMode::Chess960, token).is_none() {
            break;
        }
        positions.push(lesson_position_fen(&position));
    }
    positions
}

/// Every position one legal move after `fen`, as lessons store positions.
pub(crate) fn lesson_positions_after_a_move(fen: &str) -> Result<Vec<String>, String> {
    let parsed: Fen = fen
        .parse()
        .map_err(|error| format!("Invalid position: {error}"))?;
    let position = chess_from_lesson_setup(parsed.into_setup())?;
    Ok(position
        .legal_moves()
        .iter()
        .filter_map(|played| position.clone().play(played).ok())
        .map(|after| lesson_position_fen(&after))
        .collect())
}

pub(crate) fn replay_lesson_line(fen: &str, moves: &[String]) -> Result<Vec<String>, String> {
    let parsed: Fen = fen
        .parse()
        .map_err(|error| format!("Invalid position: {error}"))?;
    let position = chess_from_lesson_setup(parsed.into_setup())?;
    match resolve_line(&position, CastlingMode::Chess960, moves) {
        Ok(resolved) => Ok(resolved.san),
        Err(LineError::Illegal { ply, token }) => {
            Err(format!("Illegal move {} in the line: {token}.", ply + 1))
        }
        Err(LineError::TooLong) => {
            Err(format!("A lesson line has at most {MAX_LINE_MOVES} moves."))
        }
    }
}

fn validate_lesson_origin(
    kind: NotebookEntryKind,
    source_id: Option<String>,
    content_id: Option<String>,
    row_number_hint: Option<u32>,
    origin_label: Option<String>,
    origin_white: Option<String>,
) -> Result<ValidatedLessonOrigin, NotebookError> {
    let has_label = origin_label
        .as_deref()
        .is_some_and(|value| !value.trim().is_empty());
    let has_white = origin_white
        .as_deref()
        .is_some_and(|value| !value.trim().is_empty());
    if kind != NotebookEntryKind::Lesson {
        if source_id.is_some()
            || content_id.is_some()
            || row_number_hint.is_some()
            || has_label
            || has_white
        {
            return Err(NotebookError::InvalidInput);
        }
        return Ok(ValidatedLessonOrigin {
            source_id: None,
            content_id: None,
            row_number_hint: None,
            origin_label: None,
            origin_white: None,
        });
    }
    let triple = validate_game_note_origin(source_id, content_id, row_number_hint)?;
    if triple.source_id.is_none() && (has_label || has_white) {
        return Err(NotebookError::InvalidInput);
    }
    let origin_label = validate_optional_short(&origin_label, MAX_SOURCE_CHARS)?;
    let origin_white = validate_optional_short(&origin_white, MAX_SOURCE_CHARS)?;
    Ok(ValidatedLessonOrigin {
        source_id: triple.source_id,
        content_id: triple.content_id,
        row_number_hint: triple.row_number_hint,
        origin_label,
        origin_white,
    })
}

struct AppliedLessonChange {
    source: Option<String>,
    position_fen: Option<String>,
    orientation: Option<BoardOrientation>,
    line_san: Vec<String>,
    origin: ValidatedLessonOrigin,
}

fn apply_coach_lesson_change(
    existing: &NotebookEntry,
    requested_source: Option<String>,
    requested_position: Option<String>,
    requested_orientation: Option<BoardOrientation>,
    requested_line: Option<Vec<String>>,
    clear_origin: bool,
    requested_origin: Option<CoachLessonOrigin>,
) -> Result<AppliedLessonChange, NotebookError> {
    let lesson_fields_sent = requested_source.is_some()
        || requested_position.is_some()
        || requested_orientation.is_some()
        || requested_line.is_some()
        || clear_origin
        || requested_origin.is_some();
    if existing.kind != NotebookEntryKind::Lesson {
        if lesson_fields_sent {
            return Err(NotebookError::InvalidInput);
        }
        return Ok(AppliedLessonChange {
            source: existing.source.clone(),
            position_fen: existing.position_fen.clone(),
            orientation: existing.orientation,
            line_san: existing.line_san.clone(),
            origin: ValidatedLessonOrigin {
                source_id: None,
                content_id: None,
                row_number_hint: None,
                origin_label: None,
                origin_white: None,
            },
        });
    }
    let source = match requested_source {
        None => existing.source.clone(),
        Some(raw) => validate_optional_short(&Some(raw), MAX_SOURCE_CHARS)?,
    };
    let position_fen = match requested_position {
        None => existing.position_fen.clone(),
        Some(raw) if raw.trim().is_empty() => None,
        Some(raw) => {
            Some(validate_lesson_position_fen(&raw).map_err(|_| NotebookError::InvalidInput)?)
        }
    };
    let orientation = match (requested_orientation, &position_fen) {
        (_, None) => None,
        (Some(side), Some(_)) => Some(side),
        (None, Some(_)) => existing.orientation.or(Some(BoardOrientation::White)),
    };
    let line_san = match requested_line {
        None => existing.line_san.clone(),
        Some(line) => line,
    };
    if position_fen.is_none() && (!line_san.is_empty() || orientation.is_some()) {
        return Err(NotebookError::InvalidInput);
    }
    let fields = validate_lesson_fields(
        NotebookEntryKind::Lesson,
        &position_fen,
        orientation,
        &line_san,
    )?;
    let origin = if clear_origin {
        ValidatedLessonOrigin {
            source_id: None,
            content_id: None,
            row_number_hint: None,
            origin_label: None,
            origin_white: None,
        }
    } else if let Some(origin) = requested_origin {
        validate_lesson_origin(
            NotebookEntryKind::Lesson,
            Some(origin.source_id),
            Some(origin.content_id),
            Some(origin.row_number_hint),
            origin.origin_label,
            origin.origin_white,
        )?
    } else {
        ValidatedLessonOrigin {
            source_id: existing.source_id.clone(),
            content_id: existing.content_id.clone(),
            row_number_hint: existing.row_number_hint,
            origin_label: existing.origin_label.clone(),
            origin_white: existing.origin_white.clone(),
        }
    };
    Ok(AppliedLessonChange {
        source,
        position_fen: fields.position_fen,
        orientation: fields.orientation,
        line_san: fields.line_san,
        origin,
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

fn build_search_text(
    title: &str,
    body: &str,
    group: Option<&str>,
    source: Option<&str>,
    when_to_use: Option<&str>,
) -> String {
    let mut combined = String::with_capacity(
        title.len()
            + body.len()
            + group.map_or(0, str::len)
            + source.map_or(0, str::len)
            + when_to_use.map_or(0, str::len)
            + 4,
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
    combined.push('\n');
    if let Some(when) = when_to_use {
        combined.push_str(when);
    }
    combined.to_lowercase()
}

// ---------------------------------------------------------------------------
// Game notes and mistake categories helpers (G1–G3)
// ---------------------------------------------------------------------------

fn validate_category_name(name: &str) -> Result<String, NotebookError> {
    validate_required_short(name, MAX_CATEGORY_NAME_CHARS)
}

fn validate_default_category_names(
    names: &[String],
) -> Result<Vec<(String, String)>, NotebookError> {
    if names.len() > MAX_MISTAKE_CATEGORIES {
        return Err(NotebookError::InvalidInput);
    }
    let mut out = Vec::with_capacity(names.len());
    let mut seen = std::collections::HashSet::with_capacity(names.len());
    for raw in names {
        let trimmed = validate_category_name(raw)?;
        let lower = trimmed.to_lowercase();
        if !seen.insert(lower.clone()) {
            return Err(NotebookError::InvalidInput);
        }
        out.push((trimmed, lower));
    }
    Ok(out)
}

fn validate_game_meta(value: &str) -> Result<String, NotebookError> {
    if value.chars().any(char::is_control) {
        return Err(NotebookError::InvalidInput);
    }
    let trimmed = value.trim();
    if trimmed.chars().count() > MAX_GAME_META_CHARS {
        return Err(NotebookError::InvalidInput);
    }
    Ok(trimmed.to_owned())
}

fn validate_principle_mark_title(raw: &str) -> Result<String, NotebookError> {
    if raw.chars().any(char::is_control) {
        return Err(NotebookError::InvalidInput);
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(NotebookError::InvalidInput);
    }
    let cut: String = trimmed.chars().take(MAX_TITLE_CHARS).collect();
    let cut_trimmed = cut.trim();
    if cut_trimmed.is_empty() {
        return Err(NotebookError::InvalidInput);
    }
    Ok(cut_trimmed.to_owned())
}

fn validate_position_fen_required(raw: &str) -> Result<String, NotebookError> {
    if raw.chars().any(char::is_control) {
        return Err(NotebookError::InvalidInput);
    }
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.chars().count() > MAX_POSITION_FEN_CHARS
        || !trimmed.bytes().all(|b| (0x20..=0x7e).contains(&b))
    {
        return Err(NotebookError::InvalidInput);
    }
    Ok(trimmed.to_owned())
}

fn validate_san_move(raw: &str) -> Result<String, NotebookError> {
    if raw.is_empty()
        || raw.chars().count() > MAX_LINE_MOVE_CHARS
        || !raw.bytes().all(|b| (0x21..=0x7e).contains(&b))
    {
        return Err(NotebookError::InvalidInput);
    }
    Ok(raw.to_owned())
}

fn validate_move_label(raw: &str) -> Result<String, NotebookError> {
    if raw.chars().any(char::is_control) {
        return Err(NotebookError::InvalidInput);
    }
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.chars().count() > MAX_MOVE_LABEL_CHARS
        || !trimmed.bytes().all(|b| (0x20..=0x7e).contains(&b))
    {
        return Err(NotebookError::InvalidInput);
    }
    Ok(trimmed.to_owned())
}

struct ValidatedTakeaway {
    moves_before: Option<u32>,
    position_fen: Option<String>,
    move_san: Option<String>,
    move_label: Option<String>,
    category_id: Option<String>,
    text: String,
}

struct ValidatedGameNote {
    analysis_key: String,
    white: String,
    black: String,
    date: String,
    date_key: Option<String>,
    result: String,
    event: String,
    mainline_plies: u32,
    start_fen: String,
    orientation: BoardOrientation,
    mainline_san: Vec<String>,
    conclusion: String,
    principle_marks: Vec<GameNotePrincipleMark>,
    takeaways: Vec<ValidatedTakeaway>,
    source_id: Option<String>,
    content_id: Option<String>,
    row_number_hint: Option<u32>,
    /// `None` keeps the stored class.
    time_class: Option<ReviewTimeClass>,
}

fn origin_omitted(note: &ValidatedGameNote) -> bool {
    note.source_id.is_none() && note.content_id.is_none() && note.row_number_hint.is_none()
}

struct ExistingGameNoteRow {
    created_at: i64,
    updated_at: i64,
    source_id: Option<String>,
    content_id: Option<String>,
    row_number_hint: Option<i64>,
}

struct ValidatedNoteOrigin {
    source_id: Option<String>,
    content_id: Option<String>,
    row_number_hint: Option<u32>,
}

fn copy_origin_from_stored(note: &mut ValidatedGameNote, stored: &GameNote) {
    note.source_id = stored.source_id.clone();
    note.content_id = stored.content_id.clone();
    note.row_number_hint = stored.row_number_hint;
}

fn validate_game_note_origin(
    source_id: Option<String>,
    content_id: Option<String>,
    row_number_hint: Option<u32>,
) -> Result<ValidatedNoteOrigin, NotebookError> {
    match (source_id, content_id, row_number_hint) {
        (None, None, None) => Ok(ValidatedNoteOrigin {
            source_id: None,
            content_id: None,
            row_number_hint: None,
        }),
        (Some(source_id), Some(content_id), Some(row)) => {
            if source_id.is_empty()
                || source_id.len() > MAX_SOURCE_ID_BYTES
                || !is_valid_sha256_hex(&content_id)
                || row == 0
            {
                return Err(NotebookError::InvalidInput);
            }
            Ok(ValidatedNoteOrigin {
                source_id: Some(source_id),
                content_id: Some(content_id),
                row_number_hint: Some(row),
            })
        }
        _ => Err(NotebookError::InvalidInput),
    }
}

/// Who a game-note write stores as the note's writer and Coach mark (schema 10).
#[derive(Clone, Copy, Debug)]
struct GameNoteOwner<'a> {
    writer: NotebookEntryWriter,
    coach_change_id: Option<&'a str>,
}

impl GameNoteOwner<'static> {
    /// Every save of the player: the note is the player's and carries no Coach mark.
    const PLAYER: Self = Self {
        writer: NotebookEntryWriter::User,
        coach_change_id: None,
    };
}

/// Writes one validated game note with its takeaways and marks inside `tx`, as a note from the
/// board is stored (G2): the note row (replacing the row of the same analysis key), then its
/// takeaways and its marks in their order. Shared by the board's save, an import's save, the
/// Coach's write and an undo's restore; `owner` says whose note it is afterwards.
fn write_game_note(
    tx: &Connection,
    note: &ValidatedGameNote,
    created_at: i64,
    now: i64,
    owner: GameNoteOwner<'_>,
) -> rusqlite::Result<()> {
    let mainline_san_db = if note.mainline_san.is_empty() {
        None
    } else {
        Some(note.mainline_san.join(" "))
    };
    let search_text =
        build_game_note_search_text(&note.white, &note.black, &note.conclusion, &note.takeaways);

    tx.execute(
        "INSERT INTO GameNotes ( \
            AnalysisKey, White, Black, Date, DateKey, Result, Event, MainlinePlies, \
            StartFen, Orientation, MainlineSan, Conclusion, SearchText, CreatedAt, UpdatedAt, \
            Writer, CoachChangeId, OriginSourceId, OriginContentId, OriginRowNumberHint, TimeClass \
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21) \
         ON CONFLICT(AnalysisKey) DO UPDATE SET \
            White = excluded.White, \
            Black = excluded.Black, \
            Date = excluded.Date, \
            DateKey = excluded.DateKey, \
            Result = excluded.Result, \
            Event = excluded.Event, \
            MainlinePlies = excluded.MainlinePlies, \
            StartFen = excluded.StartFen, \
            Orientation = excluded.Orientation, \
            MainlineSan = excluded.MainlineSan, \
            Conclusion = excluded.Conclusion, \
            SearchText = excluded.SearchText, \
            UpdatedAt = excluded.UpdatedAt, \
            Writer = excluded.Writer, \
            CoachChangeId = excluded.CoachChangeId, \
            OriginSourceId = excluded.OriginSourceId, \
            OriginContentId = excluded.OriginContentId, \
            OriginRowNumberHint = excluded.OriginRowNumberHint, \
            TimeClass = COALESCE(excluded.TimeClass, GameNotes.TimeClass)",
        params![
            &note.analysis_key,
            &note.white,
            &note.black,
            &note.date,
            note.date_key.as_deref(),
            &note.result,
            &note.event,
            note.mainline_plies as i64,
            &note.start_fen,
            note.orientation.as_pgn(),
            mainline_san_db.as_deref(),
            &note.conclusion,
            &search_text,
            created_at,
            now,
            owner.writer.as_str(),
            owner.coach_change_id,
            note.source_id.as_deref(),
            note.content_id.as_deref(),
            note.row_number_hint.map(i64::from),
            note.time_class.map(ReviewTimeClass::as_str),
        ],
    )?;

    tx.execute(
        "DELETE FROM GameNoteTakeaways WHERE AnalysisKey = ?1",
        params![&note.analysis_key],
    )?;
    for (index, takeaway) in note.takeaways.iter().enumerate() {
        let takeaway_id = Uuid::new_v4().to_string();
        tx.execute(
            "INSERT INTO GameNoteTakeaways ( \
                Id, AnalysisKey, MovesBefore, PositionFen, MoveSan, MoveLabel, \
                CategoryId, Text, SortIndex \
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                &takeaway_id,
                &note.analysis_key,
                takeaway.moves_before.map(i64::from),
                takeaway.position_fen.as_deref(),
                takeaway.move_san.as_deref(),
                takeaway.move_label.as_deref(),
                takeaway.category_id.as_deref(),
                &takeaway.text,
                index as i64,
            ],
        )?;
    }

    tx.execute(
        "DELETE FROM GameNotePrincipleMarks WHERE AnalysisKey = ?1",
        params![&note.analysis_key],
    )?;
    for (index, mark) in note.principle_marks.iter().enumerate() {
        tx.execute(
            "INSERT INTO GameNotePrincipleMarks ( \
                AnalysisKey, PrincipleId, PrincipleTitle, Kept, SortIndex \
             ) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                &note.analysis_key,
                &mark.principle_id,
                &mark.principle_title,
                i32::from(mark.kept),
                index as i64,
            ],
        )?;
    }
    Ok(())
}

/// Deletes a game note with its takeaways and marks; the notebook runs without foreign-key
/// enforcement, so the children are deleted explicitly. Returns the note rows deleted.
fn delete_game_note_rows(tx: &Connection, analysis_key: &str) -> rusqlite::Result<usize> {
    tx.execute(
        "DELETE FROM GameNoteTakeaways WHERE AnalysisKey = ?1",
        params![analysis_key],
    )?;
    tx.execute(
        "DELETE FROM GameNotePrincipleMarks WHERE AnalysisKey = ?1",
        params![analysis_key],
    )?;
    tx.execute(
        "DELETE FROM GameNotes WHERE AnalysisKey = ?1",
        params![analysis_key],
    )
}

/// The stored note `stored` with an import's `incoming` content merged into it (O4): the
/// conclusion by [`merge_conclusion`]; each takeaway into the stored takeaway of the same move by
/// [`merge_takeaway_text`] (a whole-game takeaway only when no whole-game takeaway already
/// contains it), any other appended while the note has room; the stored marks, kinds of mistake,
/// game fields and creation time stay, and an incoming mark of a principle the note does not mark
/// yet is added while the note has room. `None` when the merge changes nothing.
fn merge_into_note(
    stored: GameNote,
    incoming: ValidatedGameNote,
) -> Option<(ValidatedGameNote, i64)> {
    let conclusion = merge_conclusion(&stored.conclusion, &incoming.conclusion);
    let mut changed = conclusion != stored.conclusion;
    let (source_id, content_id, row_number_hint) = if origin_omitted(&incoming) {
        (
            stored.source_id.clone(),
            stored.content_id.clone(),
            stored.row_number_hint,
        )
    } else {
        if incoming.source_id != stored.source_id
            || incoming.content_id != stored.content_id
            || incoming.row_number_hint != stored.row_number_hint
        {
            changed = true;
        }
        (
            incoming.source_id.clone(),
            incoming.content_id.clone(),
            incoming.row_number_hint,
        )
    };
    let mut takeaways: Vec<ValidatedTakeaway> = stored
        .takeaways
        .into_iter()
        .map(|takeaway| ValidatedTakeaway {
            moves_before: takeaway.moves_before,
            position_fen: takeaway.position_fen,
            move_san: takeaway.move_san,
            move_label: takeaway.move_label,
            category_id: takeaway.category_id,
            text: takeaway.text,
        })
        .collect();
    for takeaway in incoming.takeaways {
        let same_move = takeaways
            .iter()
            .position(|existing| match takeaway.moves_before {
                Some(_) => existing.moves_before == takeaway.moves_before,
                None => existing.moves_before.is_none() && existing.text.contains(&takeaway.text),
            });
        if let Some(index) = same_move {
            let text = merge_takeaway_text(&takeaways[index].text, &takeaway.text);
            if text != takeaways[index].text {
                takeaways[index].text = text;
                changed = true;
            }
        } else if takeaways.len() < MAX_TAKEAWAYS_PER_NOTE {
            takeaways.push(takeaway);
            changed = true;
        }
    }
    let mut principle_marks = stored.principle_marks;
    for mark in incoming.principle_marks {
        if principle_marks.len() < MAX_PRINCIPLE_MARKS_PER_NOTE
            && !principle_marks
                .iter()
                .any(|existing| existing.principle_id == mark.principle_id)
        {
            principle_marks.push(mark);
            changed = true;
        }
    }
    if !changed {
        return None;
    }
    let created_at = stored.created_at as i64;
    Some((
        ValidatedGameNote {
            analysis_key: stored.analysis_key,
            white: stored.white,
            black: stored.black,
            date: stored.date,
            date_key: stored.date_key,
            result: stored.result,
            event: stored.event,
            mainline_plies: stored.mainline_plies,
            start_fen: stored.start_fen,
            orientation: stored.orientation,
            mainline_san: stored.mainline_san,
            conclusion,
            principle_marks,
            takeaways,
            source_id,
            content_id,
            row_number_hint,
            time_class: incoming.time_class,
        },
        created_at,
    ))
}

fn validate_game_note_input(input: SaveGameNoteInput) -> Result<ValidatedGameNote, NotebookError> {
    if !is_valid_sha256_hex(&input.analysis_key) {
        return Err(NotebookError::InvalidInput);
    }
    let white = validate_game_meta(&input.white)?;
    let black = validate_game_meta(&input.black)?;
    let date = validate_game_meta(&input.date)?;
    let date_key = match input.date_key {
        None => None,
        Some(raw) => {
            if !is_valid_date_key(&raw) {
                return Err(NotebookError::InvalidInput);
            }
            Some(raw)
        }
    };
    let result = validate_game_meta(&input.result)?;
    let event = validate_game_meta(&input.event)?;
    if input.mainline_plies == 0 {
        return Err(NotebookError::InvalidInput);
    }
    let start_fen = validate_position_fen_required(&input.start_fen)?;

    if input.mainline_san.len() > MAX_GAME_MAINLINE_MOVES {
        return Err(NotebookError::InvalidInput);
    }
    let mut mainline_san = Vec::with_capacity(input.mainline_san.len());
    for raw_move in &input.mainline_san {
        mainline_san.push(validate_san_move(raw_move)?);
    }

    if input.conclusion.len() > MAX_CONCLUSION_BYTES || input.conclusion.contains('\0') {
        return Err(NotebookError::InvalidInput);
    }

    if input.principle_marks.len() > MAX_PRINCIPLE_MARKS_PER_NOTE {
        return Err(NotebookError::InvalidInput);
    }
    let mut seen_principles = std::collections::HashSet::with_capacity(input.principle_marks.len());
    let mut principle_marks = Vec::with_capacity(input.principle_marks.len());
    for mark in input.principle_marks {
        validate_id(&mark.principle_id)?;
        if !seen_principles.insert(mark.principle_id.clone()) {
            return Err(NotebookError::InvalidInput);
        }
        let principle_title = validate_principle_mark_title(&mark.principle_title)?;
        principle_marks.push(GameNotePrincipleMark {
            principle_id: mark.principle_id,
            principle_title,
            kept: mark.kept,
        });
    }

    if input.takeaways.len() > MAX_TAKEAWAYS_PER_NOTE {
        return Err(NotebookError::InvalidInput);
    }
    let mut takeaways = Vec::with_capacity(input.takeaways.len());
    for item in input.takeaways {
        let (moves_before, position_fen, move_san, move_label) = match item.moves_before {
            Some(n) => {
                if n > MAX_TAKEAWAY_MOVES_BEFORE {
                    return Err(NotebookError::InvalidInput);
                }
                let Some(raw_fen) = item.position_fen.as_deref() else {
                    return Err(NotebookError::InvalidInput);
                };
                let Some(raw_san) = item.move_san.as_deref() else {
                    return Err(NotebookError::InvalidInput);
                };
                let Some(raw_label) = item.move_label.as_deref() else {
                    return Err(NotebookError::InvalidInput);
                };
                (
                    Some(n),
                    Some(validate_position_fen_required(raw_fen)?),
                    Some(validate_san_move(raw_san)?),
                    Some(validate_move_label(raw_label)?),
                )
            }
            None => {
                if item.position_fen.is_some()
                    || item.move_san.is_some()
                    || item.move_label.is_some()
                {
                    return Err(NotebookError::InvalidInput);
                }
                (None, None, None, None)
            }
        };

        let category_id = match item.category_id {
            Some(ref id) if !id.trim().is_empty() => {
                validate_id(id)?;
                Some(id.clone())
            }
            _ => None,
        };

        if item.text.contains('\0') || item.text.len() > MAX_TAKEAWAY_TEXT_BYTES {
            return Err(NotebookError::InvalidInput);
        }
        let text = item.text.trim();
        if text.is_empty() {
            return Err(NotebookError::InvalidInput);
        }

        takeaways.push(ValidatedTakeaway {
            moves_before,
            position_fen,
            move_san,
            move_label,
            category_id,
            text: text.to_owned(),
        });
    }

    // G2: A note with no conclusion, no mark and no takeaway is not stored.
    if input.conclusion.trim().is_empty() && principle_marks.is_empty() && takeaways.is_empty() {
        return Err(NotebookError::InvalidInput);
    }

    let origin =
        validate_game_note_origin(input.source_id, input.content_id, input.row_number_hint)?;

    Ok(ValidatedGameNote {
        analysis_key: input.analysis_key,
        white,
        black,
        date,
        date_key,
        result,
        event,
        mainline_plies: input.mainline_plies,
        start_fen,
        orientation: input.orientation,
        mainline_san,
        conclusion: input.conclusion,
        principle_marks,
        takeaways,
        source_id: origin.source_id,
        content_id: origin.content_id,
        row_number_hint: origin.row_number_hint,
        time_class: input.time_class,
    })
}

fn build_game_note_search_text(
    white: &str,
    black: &str,
    conclusion: &str,
    takeaways: &[ValidatedTakeaway],
) -> String {
    let mut combined = String::with_capacity(
        white.len()
            + black.len()
            + conclusion.len()
            + takeaways.iter().map(|t| t.text.len() + 1).sum::<usize>()
            + 3,
    );
    combined.push_str(white);
    combined.push('\n');
    combined.push_str(black);
    combined.push('\n');
    combined.push_str(conclusion);
    for takeaway in takeaways {
        combined.push('\n');
        combined.push_str(&takeaway.text);
    }
    combined.to_lowercase()
}

/// The time classes of the stored game notes, for a statistic over some of them.
struct NoteClasses {
    /// Every class the notes count as, in display order.
    present: Vec<ReviewTimeClass>,
    /// The notes that count as a chosen class, as a JSON array of analysis keys for `json_each`;
    /// `None` when the statistic counts every note.
    chosen_keys: Option<String>,
}

/// Reads [`NoteClasses`]; an empty `chosen` is no filter. A note without a stored class counts by
/// its event's name, else as classical, as a database game without a time control does.
fn note_classes(
    conn: &Connection,
    chosen: &[ReviewTimeClass],
    cancel: &CancellationToken,
) -> Result<NoteClasses, StoreOpError<NotebookError>> {
    let chosen = time_class_mask(chosen);
    let mut present = 0;
    let mut keys = Vec::new();
    let mut stmt = conn.prepare("SELECT AnalysisKey, TimeClass, Event FROM GameNotes")?;
    let rows = stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, Option<String>>(1)?,
            row.get::<_, String>(2)?,
        ))
    })?;
    for row in rows {
        if cancel.is_cancelled() {
            return Err(StoreOpError::Cancelled);
        }
        let (key, class, event) = row?;
        let class = class.as_deref().and_then(ReviewTimeClass::from_stored);
        let mask = known_time_class_mask(class, Some(&event));
        present |= mask;
        if mask & chosen != 0 {
            keys.push(key);
        }
    }
    let chosen_keys = if chosen == 0 {
        None
    } else {
        Some(
            serde_json::to_string(&keys)
                .map_err(|_| StoreOpError::Domain(NotebookError::Storage))?,
        )
    };
    Ok(NoteClasses {
        present: time_classes_in(present),
        chosen_keys,
    })
}

fn count_notebook_kinds(
    conn: &Connection,
    include_archived: bool,
    search_param: Option<&str>,
    cancel: &CancellationToken,
) -> Result<NotebookKindCounts, StoreOpError<NotebookError>> {
    let include_archived_flag = i32::from(include_archived);
    let mut principles: u32 = 0;
    let mut lessons: u32 = 0;
    let mut notes: u32 = 0;
    let mut coach_notes: u32 = 0;
    let mut procedures: u32 = 0;
    {
        let mut stmt = conn.prepare(
            "SELECT Kind, COUNT(*) FROM Entries \
             WHERE (?1 = 1 OR Archived = 0) \
               AND (?2 IS NULL OR INSTR(SearchText, ?2) > 0) \
             GROUP BY Kind",
        )?;
        let rows = stmt.query_map(params![include_archived_flag, search_param], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, u32>(1)?))
        })?;
        for row in rows {
            if cancel.is_cancelled() {
                return Err(StoreOpError::Cancelled);
            }
            let (row_kind, count) = row?;
            match row_kind.as_str() {
                "principle" => principles = count,
                "lesson" => lessons = count,
                "note" => notes = count,
                "coachNote" => coach_notes = count,
                "procedure" => procedures = count,
                _ => {}
            }
        }
    }
    let game_notes: u32 = conn.query_row(
        "SELECT COUNT(*) FROM GameNotes \
         WHERE (?1 IS NULL OR INSTR(SearchText, ?1) > 0)",
        params![search_param],
        |row| row.get(0),
    )?;
    Ok(NotebookKindCounts {
        principles,
        lessons,
        notes,
        coach_notes,
        game_notes,
        procedures,
    })
}

fn fetch_all_mistake_categories(
    conn: &Connection,
    cancel: &CancellationToken,
) -> Result<Vec<MistakeCategory>, StoreOpError<NotebookError>> {
    let mut stmt = conn.prepare(
        "SELECT Id, Name, SortOrder FROM MistakeCategories ORDER BY SortOrder ASC, Id ASC",
    )?;
    let rows = stmt.query_map([], |row| {
        let sort_order: i64 = row.get(2)?;
        Ok(MistakeCategory {
            id: row.get(0)?,
            name: row.get(1)?,
            sort_order: sort_order.max(0) as u32,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        if cancel.is_cancelled() {
            return Err(StoreOpError::Cancelled);
        }
        out.push(row?);
    }
    Ok(out)
}

fn fetch_game_note_by_key(
    conn: &Connection,
    analysis_key: &str,
    cancel: &CancellationToken,
) -> Result<Option<GameNote>, StoreOpError<NotebookError>> {
    let header_row = conn
        .query_row(
            "SELECT AnalysisKey, White, Black, Date, DateKey, Result, Event, MainlinePlies, \
                    StartFen, Orientation, MainlineSan, Conclusion, CreatedAt, UpdatedAt, \
                    Writer, CoachChangeId, OriginSourceId, OriginContentId, OriginRowNumberHint \
             FROM GameNotes WHERE AnalysisKey = ?1",
            params![analysis_key],
            |row| {
                let orientation_raw: String = row.get(9)?;
                let orientation =
                    BoardOrientation::from_pgn(&orientation_raw).ok_or_else(|| {
                        rusqlite::Error::FromSqlConversionFailure(
                            9,
                            rusqlite::types::Type::Text,
                            Box::new(std::io::Error::new(
                                std::io::ErrorKind::InvalidData,
                                format!("unexpected game note orientation: {orientation_raw}"),
                            )),
                        )
                    })?;
                let mainline_san_raw: Option<String> = row.get(10)?;
                let mainline_san = mainline_san_raw
                    .map(|s| s.split_ascii_whitespace().map(str::to_owned).collect())
                    .unwrap_or_default();
                let mainline_plies: i64 = row.get(7)?;
                let created_at: i64 = row.get(12)?;
                let updated_at: i64 = row.get(13)?;
                let writer_raw: String = row.get(14)?;
                let writer = NotebookEntryWriter::from_db(&writer_raw)?;
                let coach_change_id: Option<String> = row.get(15)?;
                let origin_row: Option<i64> = row.get(18)?;
                Ok(GameNote {
                    analysis_key: row.get(0)?,
                    white: row.get(1)?,
                    black: row.get(2)?,
                    date: row.get(3)?,
                    date_key: row.get(4)?,
                    result: row.get(5)?,
                    event: row.get(6)?,
                    mainline_plies: mainline_plies.max(0) as u32,
                    start_fen: row.get(8)?,
                    orientation,
                    mainline_san,
                    conclusion: row.get(11)?,
                    principle_marks: Vec::new(),
                    takeaways: Vec::new(),
                    created_at: created_at as f64,
                    updated_at: updated_at as f64,
                    writer,
                    coach_changed: writer == NotebookEntryWriter::User && coach_change_id.is_some(),
                    source_id: row.get(16)?,
                    content_id: row.get(17)?,
                    row_number_hint: origin_row.and_then(|n| u32::try_from(n).ok()),
                })
            },
        )
        .optional()?;

    let Some(mut note) = header_row else {
        return Ok(None);
    };

    {
        let mut stmt = conn.prepare(
            "SELECT PrincipleId, PrincipleTitle, Kept \
             FROM GameNotePrincipleMarks \
             WHERE AnalysisKey = ?1 \
             ORDER BY SortIndex ASC, PrincipleId ASC",
        )?;
        let rows = stmt.query_map(params![analysis_key], |row| {
            let kept: i32 = row.get(2)?;
            Ok(GameNotePrincipleMark {
                principle_id: row.get(0)?,
                principle_title: row.get(1)?,
                kept: kept != 0,
            })
        })?;
        for row in rows {
            if cancel.is_cancelled() {
                return Err(StoreOpError::Cancelled);
            }
            note.principle_marks.push(row?);
        }
    }

    {
        let mut stmt = conn.prepare(
            "SELECT Id, MovesBefore, PositionFen, MoveSan, MoveLabel, CategoryId, Text \
             FROM GameNoteTakeaways \
             WHERE AnalysisKey = ?1 \
             ORDER BY (MovesBefore IS NULL) ASC, MovesBefore ASC, SortIndex ASC, Id ASC",
        )?;
        let rows = stmt.query_map(params![analysis_key], |row| {
            let moves_before: Option<i64> = row.get(1)?;
            Ok(GameNoteTakeaway {
                id: row.get(0)?,
                moves_before: moves_before.map(|n| n.max(0) as u32),
                position_fen: row.get(2)?,
                move_san: row.get(3)?,
                move_label: row.get(4)?,
                category_id: row.get(5)?,
                text: row.get(6)?,
            })
        })?;
        for row in rows {
            if cancel.is_cancelled() {
                return Err(StoreOpError::Cancelled);
            }
            note.takeaways.push(row?);
        }
    }

    Ok(Some(note))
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
pub(crate) async fn notebook_import_check(
    proposals: Vec<ImportCheckProposal>,
    state: tauri::State<'_, AppState>,
) -> Result<ImportCheckResult, NotebookError> {
    state.notebook.import_check(proposals).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_import_save(
    entries: Vec<ImportSaveEntry>,
    source: String,
    state: tauri::State<'_, AppState>,
) -> Result<u32, NotebookError> {
    state.notebook.import_save(entries, source).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_update_entry(
    input: UpdateNotebookEntryInput,
    base: EditBase,
    state: tauri::State<'_, AppState>,
) -> Result<NotebookEntry, NotebookError> {
    state.notebook.update_entry(input, base).await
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
pub(crate) async fn notebook_lesson_training_items(
    state: tauri::State<'_, AppState>,
) -> Result<LessonTrainingItems, NotebookError> {
    state.notebook.lesson_training_items().await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_record_lesson_review(
    input: RecordLessonReviewInput,
    base: EditBase,
    state: tauri::State<'_, AppState>,
) -> Result<LessonReview, NotebookError> {
    state.notebook.record_lesson_review(input, base).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_export_markdown(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<(), NotebookError> {
    let files = summaries_or_unavailable(&state.material_files, &state.notebook, None).await?;
    let markdown = state.notebook.export_markdown_with_files(files).await?;
    workspace_commands::save_native_export(
        &app,
        &state.operations,
        "notebook_export_markdown",
        "notebook.md",
        "md",
        markdown.as_bytes(),
    )
    .await
    .map_err(|error| map_native_export_error("markdown", error))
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

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_list_mistake_categories(
    default_names: Vec<String>,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<MistakeCategory>, NotebookError> {
    state.notebook.list_mistake_categories(default_names).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_create_mistake_category(
    name: String,
    state: tauri::State<'_, AppState>,
) -> Result<MistakeCategory, NotebookError> {
    state.notebook.create_mistake_category(name).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_rename_mistake_category(
    id: String,
    name: String,
    state: tauri::State<'_, AppState>,
) -> Result<MistakeCategory, NotebookError> {
    state.notebook.rename_mistake_category(id, name).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_reorder_mistake_categories(
    ids: Vec<String>,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<MistakeCategory>, NotebookError> {
    state.notebook.reorder_mistake_categories(ids).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_delete_mistake_category(
    id: String,
    state: tauri::State<'_, AppState>,
) -> Result<(), NotebookError> {
    state.notebook.delete_mistake_category(id).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_get_game_note(
    analysis_key: String,
    state: tauri::State<'_, AppState>,
) -> Result<Option<GameNote>, NotebookError> {
    state.notebook.get_game_note(analysis_key).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_game_notes_exist(
    analysis_keys: Vec<String>,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<bool>, NotebookError> {
    state.notebook.game_notes_exist(analysis_keys).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_save_game_notes(
    notes: Vec<SaveGameNoteInput>,
    state: tauri::State<'_, AppState>,
) -> Result<GameNotesSaveResult, NotebookError> {
    state.notebook.save_game_notes(notes).await
}

/// Stores a tracking-sheet import: a note for a game without one, the sheet's content merged into
/// the note of a game that has one (O4).
#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_import_game_notes(
    notes: Vec<SaveGameNoteInput>,
    state: tauri::State<'_, AppState>,
) -> Result<GameNotesImportResult, NotebookError> {
    state.notebook.import_game_notes(notes).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_save_game_note(
    input: SaveGameNoteInput,
    base: EditBase,
    state: tauri::State<'_, AppState>,
) -> Result<GameNote, NotebookError> {
    state.notebook.save_game_note(input, base).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_delete_game_note(
    analysis_key: String,
    base: EditBase,
    state: tauri::State<'_, AppState>,
) -> Result<(), NotebookError> {
    state.notebook.delete_game_note(analysis_key, base).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_list_game_notes(
    query: GameNoteListQuery,
    state: tauri::State<'_, AppState>,
) -> Result<GameNoteListResult, NotebookError> {
    state.notebook.list_game_notes(query).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_mistake_tally(
    window: MistakeTallyWindow,
    time_classes: Vec<ReviewTimeClass>,
    state: tauri::State<'_, AppState>,
) -> Result<MistakeTally, NotebookError> {
    state
        .notebook
        .fill_note_time_classes(&state.review_cache)
        .await?;
    state.notebook.mistake_tally(window, time_classes).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_principle_counts(
    principle_ids: Vec<String>,
    time_classes: Vec<ReviewTimeClass>,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<PrincipleFocusCount>, NotebookError> {
    state
        .notebook
        .fill_note_time_classes(&state.review_cache)
        .await?;
    state
        .notebook
        .principle_counts(principle_ids, time_classes)
        .await
}

// ---------------------------------------------------------------------------
// Training plan, materials and session notes helpers and commands (T1–T4)
// ---------------------------------------------------------------------------

/// Parses a `YYYY-MM-DD` calendar date within `[MIN_CALENDAR_YEAR, MAX_CALENDAR_YEAR]`.
pub(crate) fn parse_calendar_date(raw: &str) -> Option<NaiveDate> {
    let bytes = raw.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return None;
    }
    if !bytes
        .iter()
        .enumerate()
        .all(|(i, b)| i == 4 || i == 7 || b.is_ascii_digit())
    {
        return None;
    }
    let year: i32 = raw[0..4].parse().ok()?;
    let month: u32 = raw[5..7].parse().ok()?;
    let day: u32 = raw[8..10].parse().ok()?;
    if !(MIN_CALENDAR_YEAR..=MAX_CALENDAR_YEAR).contains(&year) {
        return None;
    }
    NaiveDate::from_ymd_opt(year, month, day)
}

fn validate_calendar_date(raw: &str) -> Result<String, NotebookError> {
    parse_calendar_date(raw)
        .map(|_| raw.to_owned())
        .ok_or(NotebookError::InvalidInput)
}

fn validate_bounded_text(value: &str, max_bytes: usize) -> Result<(), NotebookError> {
    if value.len() > max_bytes || value.contains('\0') {
        return Err(NotebookError::InvalidInput);
    }
    Ok(())
}

struct ValidatedTrainingArea {
    id: Option<String>,
    name: String,
    weekly_target_minutes: Option<u32>,
}

struct ValidatedTrainingPlan {
    goal: String,
    note: String,
    first_weekday: u8,
    areas: Vec<ValidatedTrainingArea>,
    weekly_questions: Vec<String>,
    monthly_questions: Vec<String>,
}

/// Writes the whole plan inside the caller's transaction (the player's save and the Coach's
/// write share it): areas kept by id, removed areas cleared from session notes, materials and
/// tasks, questions replaced, the plan row created or updated.
fn write_training_plan_tx(
    tx: &Connection,
    validated: &ValidatedTrainingPlan,
    now: i64,
    cancel: &CancellationToken,
) -> Result<(), StoreOpError<NotebookError>> {
    let mut existing_ids = std::collections::HashSet::new();
    {
        let mut stmt = tx.prepare("SELECT Id FROM TrainingAreas")?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        for row in rows {
            if cancel.is_cancelled() {
                return Err(StoreOpError::Cancelled);
            }
            existing_ids.insert(row?);
        }
    }

    let mut kept_ids = std::collections::HashSet::new();
    for area in &validated.areas {
        if let Some(id) = &area.id {
            if !existing_ids.contains(id) {
                return Err(StoreOpError::Domain(NotebookError::InvalidInput));
            }
            kept_ids.insert(id.clone());
        }
    }

    // Remove missing areas and clear their references in session notes, materials and tasks
    // (foreign keys are not enforced in notebook.db3).
    for old_id in existing_ids {
        if !kept_ids.contains(&old_id) {
            tx.execute(
                "UPDATE TrainingSessionNotes SET AreaId = NULL WHERE AreaId = ?1",
                [&old_id],
            )?;
            tx.execute(
                "UPDATE TrainingMaterials SET AreaId = NULL WHERE AreaId = ?1",
                [&old_id],
            )?;
            tx.execute(
                "UPDATE TrainingTasks SET AreaId = NULL WHERE AreaId = ?1",
                [&old_id],
            )?;
            tx.execute("DELETE FROM TrainingAreas WHERE Id = ?1", [&old_id])?;
        }
    }

    // Two-phase NameLower update so renaming an area beside a new one of its old name
    // (or swapping two areas' names) never trips the UNIQUE constraint on NameLower.
    // Leading NUL lies outside the valid name domain (validate_required_short rejects
    // control characters), so temporary values can never collide with a real area name.
    for kept_id in &kept_ids {
        let tmp_lower = format!("\0tmp_{kept_id}");
        tx.execute(
            "UPDATE TrainingAreas SET NameLower = ?1 WHERE Id = ?2",
            params![&tmp_lower, kept_id],
        )?;
    }

    for (index, area) in validated.areas.iter().enumerate() {
        let sort_order = index as i64;
        let name_lower = area.name.to_lowercase();
        let target = area.weekly_target_minutes.map(i64::from);
        if let Some(id) = &area.id {
            tx.execute(
                "UPDATE TrainingAreas \
                 SET Name = ?1, NameLower = ?2, WeeklyTargetMinutes = ?3, SortOrder = ?4 \
                 WHERE Id = ?5",
                params![&area.name, &name_lower, target, sort_order, id],
            )?;
        } else {
            let new_id = Uuid::new_v4().to_string();
            tx.execute(
                "INSERT INTO TrainingAreas (Id, Name, NameLower, WeeklyTargetMinutes, SortOrder) \
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![&new_id, &area.name, &name_lower, target, sort_order],
            )?;
        }
    }

    tx.execute("DELETE FROM TrainingReviewQuestions", [])?;
    for (index, text) in validated.weekly_questions.iter().enumerate() {
        let id = Uuid::new_v4().to_string();
        tx.execute(
            "INSERT INTO TrainingReviewQuestions (Id, PeriodKind, Text, SortOrder) \
             VALUES (?1, 'week', ?2, ?3)",
            params![&id, text, index as i64],
        )?;
    }
    for (index, text) in validated.monthly_questions.iter().enumerate() {
        let id = Uuid::new_v4().to_string();
        tx.execute(
            "INSERT INTO TrainingReviewQuestions (Id, PeriodKind, Text, SortOrder) \
             VALUES (?1, 'month', ?2, ?3)",
            params![&id, text, index as i64],
        )?;
    }

    let existing_created: Option<i64> = tx
        .query_row(
            "SELECT CreatedAt FROM TrainingPlan WHERE Id = 1",
            [],
            |row| row.get(0),
        )
        .optional()?;
    let created_at = existing_created.unwrap_or(now);
    tx.execute(
        "INSERT INTO TrainingPlan (Id, Goal, Note, FirstWeekday, CreatedAt, UpdatedAt) \
         VALUES (1, ?1, ?2, ?3, ?4, ?5) \
         ON CONFLICT(Id) DO UPDATE SET \
             Goal = excluded.Goal, \
             Note = excluded.Note, \
             FirstWeekday = excluded.FirstWeekday, \
             UpdatedAt = excluded.UpdatedAt",
        params![
            &validated.goal,
            &validated.note,
            i64::from(validated.first_weekday),
            created_at,
            now,
        ],
    )?;
    Ok(())
}

fn validate_training_plan_input(
    input: SaveTrainingPlanInput,
) -> Result<ValidatedTrainingPlan, NotebookError> {
    validate_bounded_text(&input.goal, MAX_PLAN_GOAL_BYTES)?;
    validate_bounded_text(&input.note, MAX_PLAN_NOTE_BYTES)?;
    if !(1..=7).contains(&input.first_weekday) {
        return Err(NotebookError::InvalidInput);
    }
    if input.areas.len() > MAX_TRAINING_AREAS {
        return Err(NotebookError::InvalidInput);
    }

    let mut seen_ids = std::collections::HashSet::new();
    let mut seen_names = std::collections::HashSet::new();
    let mut areas = Vec::with_capacity(input.areas.len());
    for area in input.areas {
        if let Some(id) = &area.id {
            validate_id(id)?;
            if !seen_ids.insert(id.clone()) {
                return Err(NotebookError::InvalidInput);
            }
        }
        let name = validate_required_short(&area.name, MAX_TRAINING_AREA_NAME_CHARS)?;
        if !seen_names.insert(name.to_lowercase()) {
            return Err(NotebookError::InvalidInput);
        }
        if let Some(target) = area.weekly_target_minutes {
            if target > MAX_WEEKLY_TARGET_MINUTES {
                return Err(NotebookError::InvalidInput);
            }
        }
        areas.push(ValidatedTrainingArea {
            id: area.id,
            name,
            weekly_target_minutes: area.weekly_target_minutes,
        });
    }

    if input.weekly_questions.len() > MAX_REVIEW_QUESTIONS_PER_PERIOD
        || input.monthly_questions.len() > MAX_REVIEW_QUESTIONS_PER_PERIOD
    {
        return Err(NotebookError::InvalidInput);
    }
    let mut weekly_questions = Vec::with_capacity(input.weekly_questions.len());
    for q in &input.weekly_questions {
        weekly_questions.push(validate_required_short(q, MAX_REVIEW_QUESTION_CHARS)?);
    }
    let mut monthly_questions = Vec::with_capacity(input.monthly_questions.len());
    for q in &input.monthly_questions {
        monthly_questions.push(validate_required_short(q, MAX_REVIEW_QUESTION_CHARS)?);
    }

    Ok(ValidatedTrainingPlan {
        goal: input.goal,
        note: input.note,
        first_weekday: input.first_weekday,
        areas,
        weekly_questions,
        monthly_questions,
    })
}

/// A material's details as given, before [`validate_material_fields`].
struct MaterialFields {
    title: String,
    kind: Option<String>,
    area_id: Option<String>,
    location: Option<String>,
    note: String,
    source: Option<String>,
    series: Option<String>,
    status: Option<TrainingMaterialStatus>,
}

struct ValidatedMaterialFields(MaterialFields);

fn validate_optional_id(raw: &Option<String>) -> Result<Option<String>, NotebookError> {
    match raw.as_deref() {
        None | Some("") => Ok(None),
        Some(value) => {
            validate_id(value)?;
            Ok(Some(value.to_owned()))
        }
    }
}

fn validate_material_fields(raw: MaterialFields) -> Result<ValidatedMaterialFields, NotebookError> {
    validate_bounded_text(&raw.note, MAX_MATERIAL_NOTE_BYTES)?;
    Ok(ValidatedMaterialFields(MaterialFields {
        title: validate_required_short(&raw.title, MAX_MATERIAL_TITLE_CHARS)?,
        kind: validate_optional_short(&raw.kind, MAX_MATERIAL_KIND_CHARS)?,
        area_id: validate_optional_id(&raw.area_id)?,
        location: validate_optional_short(&raw.location, MAX_MATERIAL_LOCATION_CHARS)?,
        note: raw.note,
        source: validate_optional_short(&raw.source, MAX_MATERIAL_GROUP_CHARS)?,
        series: validate_optional_short(&raw.series, MAX_MATERIAL_GROUP_CHARS)?,
        status: raw.status,
    }))
}

fn fetch_all_training_areas(
    conn: &Connection,
    cancel: &CancellationToken,
) -> Result<Vec<TrainingArea>, StoreOpError<NotebookError>> {
    let mut stmt = conn.prepare(
        "SELECT Id, Name, WeeklyTargetMinutes, SortOrder \
         FROM TrainingAreas \
         ORDER BY SortOrder ASC, Id ASC",
    )?;
    let rows = stmt.query_map([], |row| {
        let target: Option<i64> = row.get(2)?;
        let sort_order: i64 = row.get(3)?;
        Ok(TrainingArea {
            id: row.get(0)?,
            name: row.get(1)?,
            weekly_target_minutes: target.map(|v| v.max(0) as u32),
            sort_order: sort_order.max(0) as u32,
        })
    })?;
    let mut areas = Vec::new();
    for row in rows {
        if cancel.is_cancelled() {
            return Err(StoreOpError::Cancelled);
        }
        areas.push(row?);
    }
    Ok(areas)
}

fn fetch_training_review_questions(
    conn: &Connection,
    period_kind: &str,
    cancel: &CancellationToken,
) -> Result<Vec<TrainingReviewQuestion>, StoreOpError<NotebookError>> {
    let mut stmt = conn.prepare(
        "SELECT Id, Text, SortOrder \
         FROM TrainingReviewQuestions \
         WHERE PeriodKind = ?1 \
         ORDER BY SortOrder ASC, Id ASC",
    )?;
    let rows = stmt.query_map([period_kind], |row| {
        let sort_order: i64 = row.get(2)?;
        Ok(TrainingReviewQuestion {
            id: row.get(0)?,
            text: row.get(1)?,
            sort_order: sort_order.max(0) as u32,
        })
    })?;
    let mut questions = Vec::new();
    for row in rows {
        if cancel.is_cancelled() {
            return Err(StoreOpError::Cancelled);
        }
        questions.push(row?);
    }
    Ok(questions)
}

fn fetch_training_plan(
    conn: &Connection,
    cancel: &CancellationToken,
) -> Result<Option<TrainingPlan>, StoreOpError<NotebookError>> {
    let plan_row: Option<(String, String, i64, i64, i64)> = conn
        .query_row(
            "SELECT Goal, Note, FirstWeekday, CreatedAt, UpdatedAt FROM TrainingPlan WHERE Id = 1",
            [],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            },
        )
        .optional()?;
    let Some((goal, note, first_weekday, created_at, updated_at)) = plan_row else {
        return Ok(None);
    };
    let areas = fetch_all_training_areas(conn, cancel)?;
    let weekly_questions = fetch_training_review_questions(conn, "week", cancel)?;
    let monthly_questions = fetch_training_review_questions(conn, "month", cancel)?;
    Ok(Some(TrainingPlan {
        goal,
        note,
        first_weekday: first_weekday.clamp(1, 7) as u8,
        areas,
        weekly_questions,
        monthly_questions,
        created_at: created_at as f64,
        updated_at: updated_at as f64,
    }))
}

#[derive(Clone, Copy)]
enum TrainingRefTable {
    Areas,
    Materials,
}

/// Whether the training area or material `id` exists.
fn training_row_exists(
    conn: &Connection,
    table: TrainingRefTable,
    id: &str,
) -> rusqlite::Result<bool> {
    let sql = match table {
        TrainingRefTable::Areas => "SELECT COUNT(*) FROM TrainingAreas WHERE Id = ?1",
        TrainingRefTable::Materials => "SELECT COUNT(*) FROM TrainingMaterials WHERE Id = ?1",
    };
    let count: i64 = conn.query_row(sql, [id], |row| row.get(0))?;
    Ok(count > 0)
}

fn ensure_training_row_exists(
    conn: &Connection,
    table: TrainingRefTable,
    id: &str,
) -> Result<(), StoreOpError<NotebookError>> {
    if !training_row_exists(conn, table, id)? {
        return Err(StoreOpError::Domain(NotebookError::InvalidInput));
    }
    Ok(())
}

/// The columns [`row_to_material`] reads, in its order.
const MATERIAL_COLUMNS: &str =
    "Id, Title, Kind, AreaId, Location, Note, Source, Series, Status, CreatedAt, UpdatedAt";
/// Active materials first, then those without a status, the library and the completed ones; inside
/// each the newest change first.
const MATERIAL_ORDER: &str = "CASE Status WHEN 'active' THEN 0 WHEN 'library' THEN 2 \
     WHEN 'completed' THEN 3 ELSE 1 END ASC, UpdatedAt DESC, Id ASC";

fn row_to_material(row: &rusqlite::Row<'_>) -> rusqlite::Result<TrainingMaterial> {
    let status: Option<String> = row.get(8)?;
    let status = status
        .map(|raw| {
            TrainingMaterialStatus::parse(&raw).ok_or_else(|| {
                rusqlite::Error::FromSqlConversionFailure(
                    8,
                    rusqlite::types::Type::Text,
                    format!("unknown training material status: {raw}").into(),
                )
            })
        })
        .transpose()?;
    let created_at: i64 = row.get(9)?;
    let updated_at: i64 = row.get(10)?;
    Ok(TrainingMaterial {
        id: row.get(0)?,
        title: row.get(1)?,
        kind: row.get(2)?,
        area_id: row.get(3)?,
        location: row.get(4)?,
        note: row.get(5)?,
        source: row.get(6)?,
        series: row.get(7)?,
        status,
        created_at: created_at as f64,
        updated_at: updated_at as f64,
    })
}

fn fetch_material_by_id(conn: &Connection, id: &str) -> rusqlite::Result<Option<TrainingMaterial>> {
    conn.query_row(
        &format!("SELECT {MATERIAL_COLUMNS} FROM TrainingMaterials WHERE Id = ?1"),
        [id],
        row_to_material,
    )
    .optional()
}

/// One page of the materials with the total, the kinds in use and the plan's areas; the attached
/// files are filled by the caller.
fn read_materials(
    conn: &Connection,
    include_completed: bool,
    limit: i64,
    offset: i64,
    cancel: &CancellationToken,
) -> Result<TrainingMaterialListResult, StoreOpError<NotebookError>> {
    const SHOWN: &str = "(?1 = 1 OR Status IS NULL OR Status != 'completed')";
    let include_completed = i32::from(include_completed);
    let total: u32 = conn.query_row(
        &format!("SELECT COUNT(*) FROM TrainingMaterials WHERE {SHOWN}"),
        [include_completed],
        |row| row.get(0),
    )?;

    let mut materials = Vec::new();
    {
        let mut stmt = conn.prepare(&format!(
            "SELECT {MATERIAL_COLUMNS} FROM TrainingMaterials WHERE {SHOWN} \
             ORDER BY {MATERIAL_ORDER} LIMIT ?2 OFFSET ?3"
        ))?;
        let rows = stmt.query_map(params![include_completed, limit, offset], row_to_material)?;
        for row in rows {
            if cancel.is_cancelled() {
                return Err(StoreOpError::Cancelled);
            }
            materials.push(row?);
        }
    }

    let mut kinds = Vec::new();
    {
        let mut stmt = conn.prepare(
            "SELECT DISTINCT Kind FROM TrainingMaterials \
             WHERE Kind IS NOT NULL \
             ORDER BY LOWER(Kind) ASC, Kind ASC",
        )?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        for row in rows {
            if cancel.is_cancelled() {
                return Err(StoreOpError::Cancelled);
            }
            kinds.push(row?);
        }
    }

    Ok(TrainingMaterialListResult {
        materials,
        total,
        kinds,
        areas: fetch_all_training_areas(conn, cancel)?,
        files: Vec::new(),
        files_unavailable: false,
    })
}

/// Inserts a material inside the caller's transaction: the player's, or with `coach_change_id`
/// the Coach's, marked with the change that creates it.
fn insert_material_tx(
    conn: &Connection,
    id: &str,
    ValidatedMaterialFields(fields): &ValidatedMaterialFields,
    now: i64,
    coach_change_id: Option<&str>,
) -> rusqlite::Result<()> {
    let writer = if coach_change_id.is_some() {
        NotebookEntryWriter::Coach
    } else {
        NotebookEntryWriter::User
    };
    conn.execute(
        "INSERT INTO TrainingMaterials ( \
            Id, Title, Kind, AreaId, Location, Note, Source, Series, Status, CreatedAt, \
            UpdatedAt, CoachChangeId, Writer \
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10, ?11, ?12)",
        params![
            id,
            &fields.title,
            fields.kind.as_deref(),
            fields.area_id.as_deref(),
            fields.location.as_deref(),
            &fields.note,
            fields.source.as_deref(),
            fields.series.as_deref(),
            fields.status.map(TrainingMaterialStatus::as_db),
            now,
            coach_change_id,
            writer.as_str(),
        ],
    )?;
    Ok(())
}

/// Changes a material's details inside the caller's transaction (the player's edit and the
/// Coach's share it): `NotFound` for a missing material, `InvalidInput` for a missing area.
fn update_material_tx(
    conn: &Connection,
    id: &str,
    ValidatedMaterialFields(fields): &ValidatedMaterialFields,
    now: i64,
) -> Result<(), StoreOpError<NotebookError>> {
    if fetch_material_by_id(conn, id)?.is_none() {
        return Err(StoreOpError::Domain(NotebookError::NotFound));
    }
    if let Some(area_id) = &fields.area_id {
        ensure_training_row_exists(conn, TrainingRefTable::Areas, area_id)?;
    }
    conn.execute(
        "UPDATE TrainingMaterials \
         SET Title = ?1, Kind = ?2, AreaId = ?3, Location = ?4, Note = ?5, Source = ?6, \
             Series = ?7, Status = ?8, UpdatedAt = ?9 \
         WHERE Id = ?10",
        params![
            &fields.title,
            fields.kind.as_deref(),
            fields.area_id.as_deref(),
            fields.location.as_deref(),
            &fields.note,
            fields.source.as_deref(),
            fields.series.as_deref(),
            fields.status.map(TrainingMaterialStatus::as_db),
            now,
            id,
        ],
    )?;
    Ok(())
}

struct ValidatedSessionNoteFields {
    date: String,
    minutes: u32,
    area_id: Option<String>,
    material_id: Option<String>,
    text: String,
}

fn validate_session_note_fields(
    date: &str,
    minutes: u32,
    area_id: &Option<String>,
    material_id: &Option<String>,
    text: &str,
) -> Result<ValidatedSessionNoteFields, NotebookError> {
    let date = validate_calendar_date(date)?;
    if !(MIN_SESSION_MINUTES..=MAX_SESSION_MINUTES).contains(&minutes) {
        return Err(NotebookError::InvalidInput);
    }
    let area_id = validate_optional_id(area_id)?;
    let material_id = validate_optional_id(material_id)?;
    validate_bounded_text(text, MAX_SESSION_TEXT_BYTES)?;
    Ok(ValidatedSessionNoteFields {
        date,
        minutes,
        area_id,
        material_id,
        text: text.to_owned(),
    })
}

/// Checks a session note's area and material exist (`InvalidInput` otherwise).
fn ensure_session_note_refs(
    conn: &Connection,
    validated: &ValidatedSessionNoteFields,
) -> Result<(), StoreOpError<NotebookError>> {
    if let Some(area_id) = &validated.area_id {
        ensure_training_row_exists(conn, TrainingRefTable::Areas, area_id)?;
    }
    if let Some(material_id) = &validated.material_id {
        ensure_training_row_exists(conn, TrainingRefTable::Materials, material_id)?;
    }
    Ok(())
}

/// Logs a session inside the caller's transaction (the player's and the Coach's share it):
/// `Full` past `max_session_notes`.
fn insert_session_note_tx(
    conn: &Connection,
    id: &str,
    validated: &ValidatedSessionNoteFields,
    now: i64,
    max_session_notes: usize,
) -> Result<TrainingSessionNote, StoreOpError<NotebookError>> {
    let count: i64 = conn.query_row("SELECT COUNT(*) FROM TrainingSessionNotes", [], |row| {
        row.get(0)
    })?;
    if count >= max_session_notes as i64 {
        return Err(StoreOpError::Domain(NotebookError::Full));
    }
    ensure_session_note_refs(conn, validated)?;
    conn.execute(
        "INSERT INTO TrainingSessionNotes ( \
            Id, Date, Minutes, AreaId, MaterialId, Text, CreatedAt, UpdatedAt \
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            id,
            &validated.date,
            i64::from(validated.minutes),
            validated.area_id.as_deref(),
            validated.material_id.as_deref(),
            &validated.text,
            now,
            now,
        ],
    )?;
    fetch_session_note_by_id(conn, id)?.ok_or(StoreOpError::Domain(NotebookError::NotFound))
}

/// Changes a logged session inside the caller's transaction.
fn update_session_note_tx(
    conn: &Connection,
    id: &str,
    validated: &ValidatedSessionNoteFields,
    now: i64,
) -> Result<TrainingSessionNote, StoreOpError<NotebookError>> {
    if fetch_session_note_by_id(conn, id)?.is_none() {
        return Err(StoreOpError::Domain(NotebookError::NotFound));
    }
    ensure_session_note_refs(conn, validated)?;
    conn.execute(
        "UPDATE TrainingSessionNotes \
         SET Date = ?1, Minutes = ?2, AreaId = ?3, MaterialId = ?4, Text = ?5, UpdatedAt = ?6 \
         WHERE Id = ?7",
        params![
            &validated.date,
            i64::from(validated.minutes),
            validated.area_id.as_deref(),
            validated.material_id.as_deref(),
            &validated.text,
            now,
            id,
        ],
    )?;
    fetch_session_note_by_id(conn, id)?.ok_or(StoreOpError::Domain(NotebookError::NotFound))
}

fn row_to_session_note(row: &rusqlite::Row<'_>) -> rusqlite::Result<TrainingSessionNote> {
    let minutes: i64 = row.get(2)?;
    let created_at: i64 = row.get(8)?;
    let updated_at: i64 = row.get(9)?;
    let writer: String = row.get(10)?;
    Ok(TrainingSessionNote {
        id: row.get(0)?,
        date: row.get(1)?,
        minutes: u32::try_from(minutes.max(0)).unwrap_or(u32::MAX),
        area_id: row.get(3)?,
        area_name: row.get(4)?,
        material_id: row.get(5)?,
        material_title: row.get(6)?,
        text: row.get(7)?,
        coach_written: writer == "coach",
        created_at: created_at as f64,
        updated_at: updated_at as f64,
    })
}

fn fetch_session_note_by_id(
    conn: &Connection,
    id: &str,
) -> rusqlite::Result<Option<TrainingSessionNote>> {
    conn.query_row(
        "SELECT s.Id, s.Date, s.Minutes, s.AreaId, a.Name, \
                s.MaterialId, m.Title, s.Text, s.CreatedAt, s.UpdatedAt, s.Writer \
         FROM TrainingSessionNotes s \
         LEFT JOIN TrainingAreas a ON a.Id = s.AreaId \
         LEFT JOIN TrainingMaterials m ON m.Id = s.MaterialId \
         WHERE s.Id = ?1",
        [id],
        row_to_session_note,
    )
    .optional()
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_get_training_plan(
    state: tauri::State<'_, AppState>,
) -> Result<TrainingPlanState, NotebookError> {
    state.notebook.get_training_plan().await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_dismiss_training_setup(
    state: tauri::State<'_, AppState>,
) -> Result<(), NotebookError> {
    state.notebook.dismiss_training_setup().await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_save_training_plan(
    input: SaveTrainingPlanInput,
    base: EditBase,
    state: tauri::State<'_, AppState>,
) -> Result<TrainingPlan, NotebookError> {
    state.notebook.save_training_plan(input, base).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_list_materials(
    query: TrainingMaterialListQuery,
    state: tauri::State<'_, AppState>,
) -> Result<TrainingMaterialListResult, NotebookError> {
    list_materials_with_files(&state.notebook, &state.material_files, query).await
}

/// The list of materials with the summaries of their attached files (Coach step 6, F7). A file
/// store that cannot be read sets `files_unavailable`; a cancelled read cancels the list.
pub(crate) async fn list_materials_with_files(
    notebook: &Arc<NotebookStore>,
    files: &MaterialFileStore,
    query: TrainingMaterialListQuery,
) -> Result<TrainingMaterialListResult, NotebookError> {
    with_material_files(notebook, files, notebook.list_materials(query).await?).await
}

/// Every material with the summaries of their attached files, as [`list_materials_with_files`].
pub(crate) async fn all_materials_with_files(
    notebook: &Arc<NotebookStore>,
    files: &MaterialFileStore,
) -> Result<TrainingMaterialListResult, NotebookError> {
    with_material_files(notebook, files, notebook.all_materials().await?).await
}

async fn with_material_files(
    notebook: &Arc<NotebookStore>,
    files: &MaterialFileStore,
    mut result: TrainingMaterialListResult,
) -> Result<TrainingMaterialListResult, NotebookError> {
    let ids = result
        .materials
        .iter()
        .map(|material| material.id.clone())
        .collect();
    match summaries_or_unavailable(files, notebook, Some(ids)).await? {
        Some(mut summaries) => {
            result.files = result
                .materials
                .iter()
                .filter_map(|material| summaries.remove(&material.id))
                .collect();
        }
        None => result.files_unavailable = true,
    }
    Ok(result)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_create_material(
    input: CreateTrainingMaterialInput,
    state: tauri::State<'_, AppState>,
) -> Result<TrainingMaterial, NotebookError> {
    state.notebook.create_material(input).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_update_material(
    input: UpdateTrainingMaterialInput,
    base: EditBase,
    state: tauri::State<'_, AppState>,
) -> Result<TrainingMaterial, NotebookError> {
    state.notebook.update_material(input, base).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_set_material_status(
    id: String,
    status: Option<TrainingMaterialStatus>,
    state: tauri::State<'_, AppState>,
) -> Result<TrainingMaterial, NotebookError> {
    state.notebook.set_material_status(id, status).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_delete_material(
    id: String,
    state: tauri::State<'_, AppState>,
) -> Result<(), NotebookError> {
    delete_material_with_file(&state.notebook, &state.material_files, id).await
}

/// Deletes a material and then its attached file (Coach step 6, F6). A failed or cancelled second
/// step is logged and left to the sweep; the delete still answers success.
pub(crate) async fn delete_material_with_file(
    notebook: &Arc<NotebookStore>,
    files: &MaterialFileStore,
    id: String,
) -> Result<(), NotebookError> {
    notebook.delete_material(id.clone()).await?;
    remove_after_material_delete(files, id).await;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_list_session_notes(
    query: TrainingSessionNoteListQuery,
    state: tauri::State<'_, AppState>,
) -> Result<TrainingSessionNoteListResult, NotebookError> {
    state.notebook.list_session_notes(query).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_create_session_note(
    input: CreateTrainingSessionNoteInput,
    state: tauri::State<'_, AppState>,
) -> Result<TrainingSessionNote, NotebookError> {
    state.notebook.create_session_note(input).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_update_session_note(
    input: UpdateTrainingSessionNoteInput,
    base: EditBase,
    state: tauri::State<'_, AppState>,
) -> Result<TrainingSessionNote, NotebookError> {
    state.notebook.update_session_note(input, base).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_delete_session_note(
    id: String,
    state: tauri::State<'_, AppState>,
) -> Result<(), NotebookError> {
    state.notebook.delete_session_note(id).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_training_minutes_summary(
    query: TrainingMinutesSummaryQuery,
    state: tauri::State<'_, AppState>,
) -> Result<TrainingMinutesSummary, NotebookError> {
    state.notebook.training_minutes_summary(query).await
}

fn validate_review_answers(
    answers: &[TrainingReviewAnswer],
) -> Result<Vec<TrainingReviewAnswer>, NotebookError> {
    if answers.len() > MAX_REVIEW_QUESTIONS_PER_PERIOD {
        return Err(NotebookError::InvalidInput);
    }
    let mut out = Vec::with_capacity(answers.len());
    for item in answers {
        let trimmed_q = item.question.trim();
        if trimmed_q.chars().count() > MAX_REVIEW_QUESTION_CHARS
            || trimmed_q.chars().any(char::is_control)
        {
            return Err(NotebookError::InvalidInput);
        }
        validate_bounded_text(&item.answer, MAX_REVIEW_ANSWER_BYTES)?;
        out.push(TrainingReviewAnswer {
            question: trimmed_q.to_string(),
            answer: item.answer.clone(),
            writer: item.writer,
        });
    }
    Ok(out)
}

fn validate_review_ratings(
    ratings: &[TrainingReviewRatingLine],
) -> Result<Vec<TrainingReviewRatingLine>, NotebookError> {
    if ratings.len() > MAX_REVIEW_RATING_LINES {
        return Err(NotebookError::InvalidInput);
    }
    let mut out = Vec::with_capacity(ratings.len());
    for line in ratings {
        let label = validate_required_short(&line.label, MAX_REVIEW_RATING_LABEL_CHARS)?;
        if line.value > MAX_REVIEW_RATING_VALUE {
            return Err(NotebookError::InvalidInput);
        }
        out.push(TrainingReviewRatingLine {
            label,
            value: line.value,
            writer: line.writer,
        });
    }
    Ok(out)
}

fn validate_review_facts_json(raw: Option<String>) -> Result<Option<String>, NotebookError> {
    let Some(text) = raw else {
        return Ok(None);
    };
    validate_bounded_text(&text, MAX_REVIEW_FACTS_BYTES)?;
    Ok(Some(text))
}

fn validate_full_date_key(raw: &str) -> Result<String, NotebookError> {
    let bytes = raw.as_bytes();
    if bytes.len() != 8 || !bytes.iter().all(u8::is_ascii_digit) {
        return Err(NotebookError::InvalidInput);
    }
    let year: i32 = raw[0..4].parse().map_err(|_| NotebookError::InvalidInput)?;
    let month: u32 = raw[4..6].parse().map_err(|_| NotebookError::InvalidInput)?;
    let day: u32 = raw[6..8].parse().map_err(|_| NotebookError::InvalidInput)?;
    if !(MIN_CALENDAR_YEAR..=MAX_CALENDAR_YEAR).contains(&year) {
        return Err(NotebookError::InvalidInput);
    }
    if NaiveDate::from_ymd_opt(year, month, day).is_none() {
        return Err(NotebookError::InvalidInput);
    }
    Ok(raw.to_string())
}

fn validate_calendar_date_range(
    start_raw: &str,
    end_raw: &str,
) -> Result<(String, String), NotebookError> {
    let start = validate_calendar_date(start_raw)?;
    let end = validate_calendar_date(end_raw)?;
    if start > end {
        return Err(NotebookError::InvalidInput);
    }
    Ok((start, end))
}

fn prepare_training_review_insert(
    open: &mut OpenNotebook,
    period_kind: TrainingReviewPeriodKind,
    start_date: &str,
    max_reviews: usize,
    today: NaiveDate,
    cancel: &CancellationToken,
) -> Result<(), StoreOpError<NotebookError>> {
    let duplicate: i64 = open.connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM TrainingReviews WHERE PeriodKind = ?1 AND StartDate = ?2)",
        params![period_kind.as_db(), start_date],
        |row| row.get(0),
    )?;
    if duplicate != 0 {
        return Err(StoreOpError::Domain(NotebookError::InvalidInput));
    }

    let count: i64 =
        open.connection
            .query_row("SELECT COUNT(*) FROM TrainingReviews", [], |row| row.get(0))?;
    if usize::try_from(count).unwrap_or(usize::MAX) >= max_reviews {
        return Err(StoreOpError::Domain(NotebookError::Full));
    }

    maybe_run_daily_backup(open, today, cancel);
    Ok(())
}

fn row_to_training_review(row: &rusqlite::Row<'_>) -> rusqlite::Result<TrainingReview> {
    let kind_raw: String = row.get(1)?;
    let period_kind = TrainingReviewPeriodKind::from_db(&kind_raw)?;
    let answers_raw: String = row.get(4)?;
    let ratings_raw: String = row.get(5)?;
    let answers: Vec<TrainingReviewAnswer> = serde_json::from_str(&answers_raw).map_err(|err| {
        rusqlite::Error::FromSqlConversionFailure(4, rusqlite::types::Type::Text, Box::new(err))
    })?;
    let ratings: Vec<TrainingReviewRatingLine> =
        serde_json::from_str(&ratings_raw).map_err(|err| {
            rusqlite::Error::FromSqlConversionFailure(5, rusqlite::types::Type::Text, Box::new(err))
        })?;
    let created_at: i64 = row.get(7)?;
    let updated_at: i64 = row.get(8)?;
    Ok(TrainingReview {
        id: row.get(0)?,
        period_kind,
        start_date: row.get(2)?,
        end_date: row.get(3)?,
        answers,
        ratings,
        facts_json: row.get(6)?,
        created_at: created_at as f64,
        updated_at: updated_at as f64,
    })
}

fn fetch_training_review_by_id(
    conn: &Connection,
    id: &str,
) -> rusqlite::Result<Option<TrainingReview>> {
    conn.query_row(
        "SELECT Id, PeriodKind, StartDate, EndDate, AnswersJson, RatingsJson, FactsJson, CreatedAt, UpdatedAt \
         FROM TrainingReviews \
         WHERE Id = ?1 AND Skipped = 0",
        [id],
        row_to_training_review,
    )
    .optional()
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_training_review_offer_facts(
    query: TrainingReviewOfferFactsQuery,
    state: tauri::State<'_, AppState>,
) -> Result<TrainingReviewOfferFacts, NotebookError> {
    state.notebook.training_review_offer_facts(query).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_create_training_review(
    input: CreateTrainingReviewInput,
    state: tauri::State<'_, AppState>,
) -> Result<TrainingReview, NotebookError> {
    state.notebook.create_training_review(input).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_skip_training_review(
    input: SkipTrainingReviewInput,
    state: tauri::State<'_, AppState>,
) -> Result<(), NotebookError> {
    state.notebook.skip_training_review(input).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_update_training_review(
    input: UpdateTrainingReviewInput,
    base: EditBase,
    state: tauri::State<'_, AppState>,
) -> Result<TrainingReview, NotebookError> {
    state.notebook.update_training_review(input, base).await
}

/// Stores the facts of a review the Coach created without them (area 3): only while the review
/// has none, so a second fill changes nothing. Answers `false` when nothing was stored.
#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_fill_training_review_facts(
    id: String,
    facts_json: String,
    state: tauri::State<'_, AppState>,
) -> Result<bool, NotebookError> {
    state
        .notebook
        .fill_training_review_facts(id, facts_json)
        .await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_delete_training_review(
    id: String,
    state: tauri::State<'_, AppState>,
) -> Result<(), NotebookError> {
    state.notebook.delete_training_review(id).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_list_training_reviews(
    query: TrainingReviewListQuery,
    state: tauri::State<'_, AppState>,
) -> Result<TrainingReviewListResult, NotebookError> {
    state.notebook.list_training_reviews(query).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_get_training_review(
    id: String,
    state: tauri::State<'_, AppState>,
) -> Result<TrainingReview, NotebookError> {
    state.notebook.get_training_review(id).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_earlier_monthly_ratings(
    before_start_date: String,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<EarlierMonthlyRatings>, NotebookError> {
    state
        .notebook
        .earlier_monthly_ratings(before_start_date)
        .await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_game_note_facts_summary(
    query: GameNoteFactsQuery,
    state: tauri::State<'_, AppState>,
) -> Result<GameNoteFactsSummary, NotebookError> {
    state
        .notebook
        .fill_note_time_classes(&state.review_cache)
        .await?;
    state.notebook.game_note_facts_summary(query).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_list_coach_changes(
    turn_id: Option<String>,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<CoachChangeRecord>, NotebookError> {
    list_coach_changes_with_files(&state.notebook, &state.material_files, turn_id).await
}

/// The Coach's changes, where a material text replacement whose kept file the bound dropped
/// (or that the file store cannot confirm) is no longer offered for undo (area 3, D-files).
pub(crate) async fn list_coach_changes_with_files(
    notebook: &Arc<NotebookStore>,
    files: &MaterialFileStore,
    turn_id: Option<String>,
) -> Result<Vec<CoachChangeRecord>, NotebookError> {
    let mut changes = notebook.list_coach_changes(turn_id).await?;
    let mut keyed = Vec::new();
    for (index, change) in changes.iter().enumerate() {
        if change.can_undo
            && change.entry_kind == CoachChangeKind::Material
            && change.action == CoachChangeAction::Changed
        {
            if let Some(planned) = notebook.planned_coach_change(change.id.clone()).await? {
                if let Some((_, key)) = planned.material_text {
                    keyed.push((index, key));
                }
            }
        }
    }
    if keyed.is_empty() {
        return Ok(changes);
    }
    let kept = match files
        .kept_keys(keyed.iter().map(|(_, key)| key.clone()).collect())
        .await
    {
        Ok(kept) => kept,
        Err(MaterialStoreError::Cancelled) => return Err(NotebookError::Cancelled),
        // Without the file store the kept texts cannot be confirmed: not offered for undo.
        Err(error) => {
            log::warn!(
                "notebook: the kept material texts could not be read: {}",
                error.category()
            );
            std::collections::HashSet::new()
        }
    };
    for (index, key) in keyed {
        if !kept.contains(&key) {
            changes[index].can_undo = false;
        }
    }
    Ok(changes)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_undo_coach_change(
    change_id: String,
    sources: Vec<ReviewSourceInput>,
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<(), NotebookError> {
    // A game-comment change restores a game in a Library database (area 2).
    state
        .folder_switch
        .wait_for_migration(
            crate::infra::path_authority::FolderSwitchKind::Database,
            None,
        )
        .await
        .map_err(migration_failed)?;
    let games = NativeCoachGames::of(&app);
    super::game_comments::undo_one_everywhere(
        &state.notebook,
        &state.material_files,
        games.as_deref(),
        &sources,
        change_id,
        &CancellationToken::new(),
    )
    .await
}

/// The ids an undo selection names are well-formed and within [`MAX_COACH_UNDO_IDS`].
fn validate_undo_selection(selection: &CoachUndoSelection) -> Result<(), NotebookError> {
    match selection {
        CoachUndoSelection::Turn(turn_id) => validate_id(turn_id),
        CoachUndoSelection::LastAnswer { current_turn_id } => validate_id(current_turn_id),
        CoachUndoSelection::Ids(ids) => {
            if ids.is_empty() || ids.len() > MAX_COACH_UNDO_IDS {
                return Err(NotebookError::InvalidInput);
            }
            ids.iter().try_for_each(|id| validate_id(id))
        }
    }
}

/// A Databases-folder move that failed before an undo could restore a game; a shutdown cancels.
fn migration_failed(error: crate::error::Error) -> NotebookError {
    if matches!(error, crate::error::Error::Cancellation) {
        return NotebookError::Cancelled;
    }
    log::warn!(
        "notebook: undo waited for a Databases move and failed: {}",
        error.diagnostic()
    );
    NotebookError::GameNotRestored
}

/// Undoes a set of Coach changes ([`CoachUndoSelection`]: one turn's "Undo all", the Coach's ids,
/// or the last answer; area 1) and then removes the files of the Coach-created materials it
/// removed, like [`undo_coach_change_with_file`].
pub(crate) async fn undo_coach_changes_with_files(
    notebook: &Arc<NotebookStore>,
    files: &MaterialFileStore,
    selection: CoachUndoSelection,
) -> Result<CoachUndoOutcome, NotebookError> {
    let outcome = notebook.undo_coach_changes(selection).await?;
    for material_id in &outcome.material_ids {
        remove_after_material_delete(files, material_id.clone()).await;
    }
    Ok(outcome)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_undo_coach_turn(
    turn_id: String,
    sources: Vec<ReviewSourceInput>,
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<CoachTurnUndoResult, NotebookError> {
    state
        .folder_switch
        .wait_for_migration(
            crate::infra::path_authority::FolderSwitchKind::Database,
            None,
        )
        .await
        .map_err(migration_failed)?;
    let games = NativeCoachGames::of(&app);
    let outcome = super::game_comments::undo_everywhere(
        &state.notebook,
        &state.material_files,
        games.as_deref(),
        &sources,
        CoachUndoSelection::Turn(turn_id),
        &CancellationToken::new(),
    )
    .await?;
    Ok(CoachTurnUndoResult {
        undone: outcome.undone(),
        skipped: outcome.skipped(),
        failed: outcome.failed(),
    })
}

/// Undoes a Coach change and, when it removed a Coach-created material, then removes that
/// material's file like [`delete_material_with_file`] (step 21, C): a failed or cancelled second
/// step is logged and left to the sweep; the undo still answers success.
pub(crate) async fn undo_coach_change_with_file(
    notebook: &Arc<NotebookStore>,
    files: &MaterialFileStore,
    change_id: String,
) -> Result<(), NotebookError> {
    if let Some(material_id) = notebook.undo_coach_change(change_id).await? {
        remove_after_material_delete(files, material_id).await;
    }
    Ok(())
}

/// What swapping a material's kept text came to.
enum Swap {
    Done,
    NothingKept,
    Failed,
}

/// What the undo of a Coach text replacement came to (area 3, D-files).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum MaterialTextUndo {
    Undone,
    /// The change can no longer be undone (the player changed the material, or the kept file
    /// was dropped by the bound); nothing changed.
    Skipped,
    /// The file could not be restored; the change stays and can be undone later.
    Failed,
}

/// Undoes a Coach material change that replaced the text (D-files, the game-comment order): the
/// notebook's precondition is checked first, so a change the player overtook never touches the
/// file; then the kept file is swapped back, then the notebook change is undone. When the
/// notebook still refuses, the swap is rolled back, so the material keeps the Coach's text and
/// its change. A failed swap leaves the change for a later try.
pub(crate) async fn undo_material_text_change(
    notebook: &Arc<NotebookStore>,
    files: &MaterialFileStore,
    change_id: String,
    material_id: String,
    key: String,
) -> Result<MaterialTextUndo, NotebookError> {
    if !notebook.coach_change_undoable(change_id.clone()).await? {
        return Ok(MaterialTextUndo::Skipped);
    }
    let swap = |reason: &'static str| {
        let (files, material_id, key, change_id) =
            (files, material_id.clone(), key.clone(), change_id.clone());
        async move {
            match files.swap_kept(material_id, key).await {
                Ok(true) => Ok(Swap::Done),
                Ok(false) => Ok(Swap::NothingKept),
                Err(MaterialStoreError::Cancelled) => Err(NotebookError::Cancelled),
                Err(error) => {
                    log::warn!(
                        "notebook: a Coach material text could not be swapped ({reason}, change={change_id}): {}",
                        error.category()
                    );
                    Ok(Swap::Failed)
                }
            }
        }
    };
    match swap("undo").await? {
        Swap::Done => {}
        // The bound dropped the kept text: this change can no longer be undone.
        Swap::NothingKept => return Ok(MaterialTextUndo::Skipped),
        // The store failed: the change stays and can be tried again.
        Swap::Failed => return Ok(MaterialTextUndo::Failed),
    }
    match notebook.undo_coach_change(change_id.clone()).await {
        Ok(_) => {
            if let Err(error) = files.drop_kept(key).await {
                log::warn!(
                    "notebook: a kept material text stays after its undo (change={change_id}): {}",
                    error.category()
                );
            }
            Ok(MaterialTextUndo::Undone)
        }
        Err(refused @ (NotebookError::InvalidInput | NotebookError::NotFound)) => {
            // The player overtook the change between the check and the undo: put it back.
            match swap("rollback").await {
                Ok(Swap::Done) => Ok(MaterialTextUndo::Skipped),
                _ => {
                    log::warn!(
                        "notebook: the Coach's material text was not put back after a refused undo (change={change_id}): {refused:?}"
                    );
                    Ok(MaterialTextUndo::Failed)
                }
            }
        }
        Err(error) => {
            let _ = swap("rollback").await;
            Err(error)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::profile::ProfileField;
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

    /// A locked store in a fresh directory with the default entry limit (step 18 tests).
    pub(super) async fn test_store() -> (Arc<NotebookStore>, tempfile::TempDir) {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        (store, dir)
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
            picture_id: None,
            when_to_use: None,

            ..Default::default()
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
            picture_id: None,
            when_to_use: None,

            ..Default::default()
        }
    }

    fn procedure_input(title: &str) -> CreateNotebookEntryInput {
        CreateNotebookEntryInput {
            kind: NotebookEntryKind::Procedure,
            title: title.into(),
            body: "Read the matching procedure before the task.".into(),
            group: None,
            source: None,
            in_focus: false,
            position_fen: None,
            orientation: None,
            line_san: Vec::new(),
            picture_id: None,
            when_to_use: Some("When the player asks for a review.".into()),

            ..Default::default()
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
            picture_id: None,
            when_to_use: None,

            ..Default::default()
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
            picture_id: None,
            when_to_use: None,

            ..Default::default()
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

    impl NotebookStore {
        /// Every entry of `kind`, archived ones included, as the list shows them.
        async fn list_entries_for_test(
            self: &Arc<Self>,
            kind: NotebookEntryKind,
        ) -> Vec<NotebookEntry> {
            let mut query = default_query(kind);
            query.include_archived = true;
            self.list_entries(query).await.unwrap().entries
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
                store
                    .update_entry(update_input(bad_id, "Valid"), EditBase::Replace)
                    .await,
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
                picture_id: None,
                when_to_use: None,

                ..Default::default()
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
            .update_entry(
                UpdateNotebookEntryInput {
                    id: created.id.clone(),
                    title: "Develop before attacking".into(),
                    body: "Castle early.".into(),
                    group: Some("   ".into()), // whitespace normalizes to None
                    source: None,
                    in_focus: true,
                    position_fen: None,
                    orientation: None,
                    line_san: Vec::new(),
                    picture_id: None,
                    when_to_use: None,

                    ..Default::default()
                },
                EditBase::Replace,
            )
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
            .update_entry(
                UpdateNotebookEntryInput {
                    id: ids[0].clone(),
                    title: "P1 edited".into(),
                    body: "Updated".into(),
                    group: None,
                    source: None,
                    in_focus: true,
                    position_fen: None,
                    orientation: None,
                    line_san: Vec::new(),
                    picture_id: None,
                    when_to_use: None,

                    ..Default::default()
                },
                EditBase::Replace,
            )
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
                .update_entry(
                    update_input("does-not-exist".into(), "Missing"),
                    EditBase::Replace
                )
                .await,
            Err(NotebookError::NotFound)
        );
        assert_eq!(
            store
                .update_entry(
                    UpdateNotebookEntryInput {
                        in_focus: true,
                        ..update_input(note.id, "Note focused")
                    },
                    EditBase::Replace
                )
                .await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store
                .update_entry(
                    UpdateNotebookEntryInput {
                        in_focus: true,
                        ..update_input(ids[0].clone(), "Archived focused")
                    },
                    EditBase::Replace
                )
                .await,
            Err(NotebookError::InvalidInput)
        );
        // Currently 5 principles are in focus (ids[1..=4] + p6); focusing an unfocused 6th via update_entry fails
        let p7 = store.create_entry(principle_input("P7")).await.unwrap();
        assert_eq!(
            store
                .update_entry(
                    UpdateNotebookEntryInput {
                        in_focus: true,
                        ..update_input(p7.id, "P7 focused")
                    },
                    EditBase::Replace
                )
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
                notes: 1,
                coach_notes: 0,
                game_notes: 0,
                procedures: 0,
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
                .update_entry(update_input("any-id".into(), "Title"), EditBase::Replace)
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
            conn.execute_batch(&format!(
                "PRAGMA user_version = {}; CREATE TABLE Entries(Id TEXT);",
                SCHEMA_VERSION + 1
            ))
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
                picture_id: None,
                when_to_use: None,

                ..Default::default()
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
                coach_notes: 0,
                game_notes: 0,
                procedures: 0,
            }
        );
        let found = listed.entries.iter().find(|e| e.id == created.id).unwrap();
        assert_eq!(found.line_san, vec!["c5", "Nf3"]);

        // Update lesson position, orientation, and line; then clear them
        let updated = store
            .update_entry(
                UpdateNotebookEntryInput {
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
                    picture_id: None,
                    when_to_use: None,

                    ..Default::default()
                },
                EditBase::Replace,
            )
            .await
            .unwrap();
        assert_eq!(updated.orientation, Some(BoardOrientation::White));
        assert_eq!(updated.line_san, vec!["d6", "d4", "cxd4"]);

        let cleared = store
            .update_entry(
                UpdateNotebookEntryInput {
                    id: created.id.clone(),
                    title: "Sicilian cleared".into(),
                    body: String::new(),
                    group: None,
                    source: None,
                    in_focus: false,
                    position_fen: None,
                    orientation: None,
                    line_san: Vec::new(),
                    picture_id: None,
                    when_to_use: None,

                    ..Default::default()
                },
                EditBase::Replace,
            )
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
                .update_entry(
                    UpdateNotebookEntryInput {
                        orientation: Some(BoardOrientation::White),
                        ..update_input(p.id, "P")
                    },
                    EditBase::Replace
                )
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

        // Well-formed but illegal SAN: Nf6 from the start, White to move.
        let start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
        let mut illegal_line = lesson_input("Illegal SAN");
        illegal_line.position_fen = Some(start.into());
        illegal_line.orientation = Some(BoardOrientation::White);
        illegal_line.line_san = vec!["Nf6".into()];
        assert_eq!(
            store.create_entry(illegal_line).await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store
                .coach_write_entry(CoachWriteEntryInput {
                    turn_id: "turn-illegal-line".into(),
                    kind: NotebookEntryKind::Lesson,
                    title: "Illegal SAN".into(),
                    body: "Keep the bishop pair.".into(),
                    lesson: CoachLessonFields {
                        position_fen: Some(start.into()),
                        orientation: Some(BoardOrientation::White),
                        line_san: vec!["Nf6".into()],
                        ..Default::default()
                    },
                    ..Default::default()
                })
                .await,
            Err(NotebookError::InvalidInput)
        );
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
            .update_entry(update_input(entry.id.clone(), "Updated"), EditBase::Replace)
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
        store
            .create_entry(procedure_input("Review games first"))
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
        assert!(md.contains("## Procedures"));
        assert!(md.contains("#### Review games first"));
        assert!(md.contains("- When to use: When the player asks for a review."));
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
            map_native_export_error("markdown", durability_err),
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

    // -----------------------------------------------------------------------
    // Phase 1 tests: Schema v2 migration, game notes, and mistake categories
    // -----------------------------------------------------------------------

    fn create_v1_notebook_with_entry(dir: &tempfile::TempDir, title: &str) -> std::path::PathBuf {
        let coach_dir = dir.path().join("coach");
        fs::create_dir_all(&coach_dir).unwrap();
        let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(&notebook_v1_schema_sql()).unwrap();
        conn.execute(
            "INSERT INTO Entries ( \
                Id, Kind, Title, Body, GroupName, Source, InFocus, Archived, \
                PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt \
             ) VALUES (?1, 'principle', ?2, 'Body text', NULL, NULL, 1, 0, NULL, NULL, NULL, ?3, 1000, 1000)",
            params!["p-v1-1", title, title.to_lowercase()],
        )
        .unwrap();
        db_path
    }

    fn read_user_version(path: &std::path::Path) -> i32 {
        let conn = Connection::open(path).unwrap();
        conn.query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap()
    }

    fn default_cat_names() -> Vec<String> {
        vec![
            "Own candidate move missed".into(),
            "Opponent's candidate move missed".into(),
            "Calculation error".into(),
            "Evaluation error".into(),
        ]
    }

    fn sample_analysis_key(byte_hex: &str) -> String {
        byte_hex.repeat(32)
    }

    fn sample_game_note_input(analysis_key: String) -> SaveGameNoteInput {
        SaveGameNoteInput {
            analysis_key,
            white: "Carlsen".into(),
            black: "Caruana".into(),
            date: "2026.11.28".into(),
            date_key: Some("20261128".into()),
            result: "1-0".into(),
            event: "World Championship".into(),
            mainline_plies: 4,
            start_fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1".into(),
            orientation: BoardOrientation::White,
            mainline_san: vec!["e4".into(), "e5".into(), "Nf3".into(), "Nc6".into()],
            conclusion: "Calculate forcing lines to the end.".into(),
            principle_marks: vec![GameNotePrincipleMark {
                principle_id: "p-1".into(),
                principle_title: "Check candidate moves".into(),
                kept: true,
            }],
            takeaways: vec![SaveGameNoteTakeawayInput {
                moves_before: Some(0),
                position_fen: Some(
                    "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1".into(),
                ),
                move_san: Some("e4".into()),
                move_label: Some("1. e4".into()),
                category_id: None,
                text: "First move takeaway".into(),
            }],
            source_id: None,
            content_id: None,
            row_number_hint: None,
            time_class: None,
        }
    }

    #[tokio::test]
    async fn migrates_v1_notebook_creating_validated_backup_and_keeping_entries() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = create_v1_notebook_with_entry(&dir, "Check forcing moves");
        assert_eq!(read_user_version(&db_path), 1);

        // Plant a leftover .tmp file that must be overwritten.
        let backups_dir = dir.path().join("coach").join(BACKUPS_DIR_NAME);
        fs::create_dir_all(&backups_dir).unwrap();
        let tmp_path = backups_dir.join(MIGRATION_V2_TMP_NAME);
        fs::write(&tmp_path, b"stale tmp bytes").unwrap();

        let store = make_store(&dir, true, MAX_ENTRIES);
        let listed = store
            .list_entries(default_query(NotebookEntryKind::Principle))
            .await
            .unwrap();
        assert_eq!(listed.entries.len(), 1);
        assert_eq!(listed.entries[0].title, "Check forcing moves");
        assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);

        let backup_path = backups_dir.join(MIGRATION_V2_BACKUP_NAME);
        assert!(backup_path.exists(), "migration backup must be created");
        assert!(!tmp_path.exists(), "leftover .tmp must be renamed away");
        assert_eq!(read_user_version(&backup_path), 1);

        // Existing migration backup is kept on a subsequent v1 open (never overwritten).
        store.shutdown().await;
        fs::write(&backup_path, b"sentinel-keep-me").unwrap();
        // Reset notebook.db3 back to v1 to verify existing backup is preserved.
        fs::remove_file(&db_path).unwrap();
        create_v1_notebook_with_entry(&dir, "Second v1");
        let store2 = make_store(&dir, true, MAX_ENTRIES);
        let listed2 = store2
            .list_entries(default_query(NotebookEntryKind::Principle))
            .await
            .unwrap();
        assert_eq!(listed2.entries[0].title, "Second v1");
        assert_eq!(fs::read(&backup_path).unwrap(), b"sentinel-keep-me");
    }

    #[tokio::test]
    async fn failed_migration_copy_or_rename_leaves_v1_untouched_and_store_unavailable() {
        for fault in [
            MigrationFault::FailBackupCopy,
            MigrationFault::FailBackupRename,
        ] {
            let dir = tempfile::tempdir().unwrap();
            let db_path = create_v1_notebook_with_entry(&dir, "Keep me v1");
            let store = make_store(&dir, true, MAX_ENTRIES);
            store.set_migration_fault(Some(fault));

            assert_eq!(
                store
                    .list_entries(default_query(NotebookEntryKind::Principle))
                    .await,
                Err(NotebookError::Unavailable)
            );
            assert_eq!(read_user_version(&db_path), 1);
            let backups_dir = dir.path().join("coach").join(BACKUPS_DIR_NAME);
            assert!(!backups_dir.join(MIGRATION_V2_BACKUP_NAME).exists());
            assert!(!backups_dir.join(MIGRATION_V2_TMP_NAME).exists());

            // Store stays unavailable for the rest of the run (not damaged).
            assert_eq!(
                store
                    .list_entries(default_query(NotebookEntryKind::Principle))
                    .await,
                Err(NotebookError::Unavailable)
            );
        }
    }

    #[tokio::test]
    async fn failed_migration_sql_rolls_back_to_v1_and_marks_store_unavailable() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = create_v1_notebook_with_entry(&dir, "Rollback me");
        let store = make_store(&dir, true, MAX_ENTRIES);
        store.set_migration_fault(Some(MigrationFault::FailMigrationSql));

        assert_eq!(
            store
                .list_entries(default_query(NotebookEntryKind::Principle))
                .await,
            Err(NotebookError::Unavailable)
        );
        assert_eq!(read_user_version(&db_path), 1);
        assert!(dir
            .path()
            .join("coach")
            .join(BACKUPS_DIR_NAME)
            .join(MIGRATION_V2_BACKUP_NAME)
            .exists());
    }

    #[tokio::test]
    async fn cancelled_open_leaves_store_unopened_and_next_request_migrates() {
        for fault in [
            MigrationFault::CancelBeforeBackup,
            MigrationFault::CancelBeforeMigration,
        ] {
            let dir = tempfile::tempdir().unwrap();
            let db_path = create_v1_notebook_with_entry(&dir, "Cancel then migrate");
            let store = make_store(&dir, true, MAX_ENTRIES);
            store.set_migration_fault(Some(fault));

            assert_eq!(
                store
                    .list_entries(default_query(NotebookEntryKind::Principle))
                    .await,
                Err(NotebookError::Cancelled)
            );
            assert_eq!(read_user_version(&db_path), 1);

            // Next request on the SAME store succeeds and migrates to v2!
            let listed = store
                .list_entries(default_query(NotebookEntryKind::Principle))
                .await
                .unwrap();
            assert_eq!(listed.entries.len(), 1);
            assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
        }
    }

    #[tokio::test]
    async fn corrupt_v1_file_stays_damaged_untouched_and_not_migrated() {
        let dir = tempfile::tempdir().unwrap();
        let coach_dir = dir.path().join("coach");
        fs::create_dir_all(&coach_dir).unwrap();
        let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
        {
            // Version 1 but missing required table Entries -> damaged, not migrated.
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch("PRAGMA user_version = 1; CREATE TABLE Other(X INT);")
                .unwrap();
        }
        let original = fs::read(&db_path).unwrap();

        let store = make_store(&dir, true, MAX_ENTRIES);
        assert_eq!(
            store
                .list_entries(default_query(NotebookEntryKind::Principle))
                .await,
            Err(NotebookError::Damaged)
        );
        assert_eq!(fs::read(&db_path).unwrap(), original);
        assert!(!coach_dir
            .join(BACKUPS_DIR_NAME)
            .join(MIGRATION_V2_BACKUP_NAME)
            .exists());
    }

    #[tokio::test]
    async fn v1_daily_backup_can_be_restored_and_migrated_on_next_open() {
        let dir = tempfile::tempdir().unwrap();
        let coach_dir = dir.path().join("coach");
        let backups_dir = coach_dir.join(BACKUPS_DIR_NAME);
        fs::create_dir_all(&backups_dir).unwrap();

        // Create a valid v1 daily backup.
        let backup_path = backups_dir.join("notebook-20261127.db3");
        {
            let conn = Connection::open(&backup_path).unwrap();
            conn.execute_batch(&notebook_v1_schema_sql()).unwrap();
            conn.execute(
                "INSERT INTO Entries ( \
                    Id, Kind, Title, Body, GroupName, Source, InFocus, Archived, \
                    PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt \
                 ) VALUES ('p-bak', 'principle', 'From v1 backup', '', NULL, NULL, 0, 0, NULL, NULL, NULL, 'from v1 backup', 1000, 1000)",
                [],
            )
            .unwrap();
        }

        // Plant a damaged live notebook.db3.
        let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
        fs::write(&db_path, b"corrupt bytes").unwrap();

        let store = make_store(&dir, true, MAX_ENTRIES);
        assert_eq!(
            store
                .list_entries(default_query(NotebookEntryKind::Principle))
                .await,
            Err(NotebookError::Damaged)
        );

        let status = store.damaged_status().await.unwrap();
        assert_eq!(status.restorable_backup_date.as_deref(), Some("2026-11-27"));

        store.restore_backup().await.unwrap();
        // Restored v1 file is left unopened at v1 until the next request migrates it.
        assert_eq!(read_user_version(&db_path), 1);

        let listed = store
            .list_entries(default_query(NotebookEntryKind::Principle))
            .await
            .unwrap();
        assert_eq!(listed.entries.len(), 1);
        assert_eq!(listed.entries[0].title, "From v1 backup");
        assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
    }

    #[tokio::test]
    async fn mistake_categories_seed_once_and_support_crud_reorder_and_clear_takeaways() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);

        let cats = store
            .list_mistake_categories(default_cat_names())
            .await
            .unwrap();
        assert_eq!(cats.len(), 4);
        assert_eq!(cats[0].name, "Own candidate move missed");

        // Deleting all four defaults does NOT cause them to be re-seeded.
        for cat in &cats {
            store.delete_mistake_category(cat.id.clone()).await.unwrap();
        }
        let after_delete_all = store
            .list_mistake_categories(default_cat_names())
            .await
            .unwrap();
        assert!(after_delete_all.is_empty());

        // Add, rename, case-insensitive duplicate refusal, reorder, and 17th refusal.
        let c1 = store
            .create_mistake_category("Tactics".into())
            .await
            .unwrap();
        assert_eq!(
            store.create_mistake_category("tactics".into()).await,
            Err(NotebookError::InvalidInput)
        );
        let c2 = store
            .create_mistake_category("Time trouble".into())
            .await
            .unwrap();
        assert_eq!(
            store
                .rename_mistake_category(c2.id.clone(), "TACTICS".into())
                .await,
            Err(NotebookError::InvalidInput)
        );
        let c1_renamed = store
            .rename_mistake_category(c1.id.clone(), "Tactical oversight".into())
            .await
            .unwrap();
        assert_eq!(c1_renamed.name, "Tactical oversight");

        let reordered = store
            .reorder_mistake_categories(vec![c2.id.clone(), c1.id.clone()])
            .await
            .unwrap();
        assert_eq!(reordered[0].id, c2.id);
        assert_eq!(reordered[1].id, c1.id);

        // Missing category refused with NotFound.
        assert_eq!(
            store
                .rename_mistake_category("missing-id".into(), "Valid".into())
                .await,
            Err(NotebookError::NotFound)
        );
        assert_eq!(
            store.delete_mistake_category("missing-id".into()).await,
            Err(NotebookError::NotFound)
        );
        assert_eq!(
            store
                .reorder_mistake_categories(vec!["missing-id".into(), c1.id.clone()])
                .await,
            Err(NotebookError::NotFound)
        );

        // Save a game note referencing c1, then delete c1 and verify takeaway keeps text with category cleared.
        let key = sample_analysis_key("aa");
        let mut input = sample_game_note_input(key.clone());
        input.takeaways[0].category_id = Some(c1.id.clone());
        let saved = store
            .save_game_note(input, EditBase::Replace)
            .await
            .unwrap();
        assert_eq!(
            saved.takeaways[0].category_id.as_deref(),
            Some(c1.id.as_str())
        );

        store.delete_mistake_category(c1.id.clone()).await.unwrap();
        let reloaded = store.get_game_note(key).await.unwrap().unwrap();
        assert_eq!(reloaded.takeaways[0].text, "First move takeaway");
        assert_eq!(reloaded.takeaways[0].category_id, None);

        // Fill up to 16 categories and verify 17th is refused with Full.
        for i in 0..15 {
            store
                .create_mistake_category(format!("Category {i}"))
                .await
                .unwrap();
        }
        assert_eq!(
            store.create_mistake_category("Seventeenth".into()).await,
            Err(NotebookError::Full)
        );
    }

    #[tokio::test]
    async fn the_query_for_existing_game_notes_answers_in_order_within_its_bound() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        let with_note = sample_analysis_key("0a");
        let without = sample_analysis_key("0b");
        let mut input = sample_game_note_input(with_note.clone());
        input.principle_marks.clear();
        store
            .save_game_note(input, EditBase::Replace)
            .await
            .unwrap();

        assert_eq!(
            store
                .game_notes_exist(vec![without.clone(), with_note.clone(), without.clone()])
                .await,
            Ok(vec![false, true, false])
        );
        assert_eq!(store.game_notes_exist(vec![]).await, Ok(vec![]));
        assert_eq!(
            store
                .game_notes_exist(vec![without.clone(); MAX_GAME_NOTE_EXISTS_KEYS])
                .await
                .map(|answer| answer.len()),
            Ok(MAX_GAME_NOTE_EXISTS_KEYS)
        );
        assert_eq!(
            store
                .game_notes_exist(vec![without; MAX_GAME_NOTE_EXISTS_KEYS + 1])
                .await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store.game_notes_exist(vec!["not-a-key".into()]).await,
            Err(NotebookError::InvalidInput)
        );
    }

    fn import_note(key: &str, category: Option<&str>) -> SaveGameNoteInput {
        let mut input = sample_game_note_input(sample_analysis_key(key));
        input.principle_marks.clear();
        input.conclusion = format!("Imported {key}");
        input.takeaways[0].category_id = category.map(str::to_owned);
        input
    }

    #[tokio::test]
    async fn an_import_save_stores_every_note_as_the_board_does_in_one_transaction() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        let categories = store
            .list_mistake_categories(default_cat_names())
            .await
            .unwrap();
        let category = categories[1].id.clone();
        let answer = store
            .save_game_notes(vec![
                import_note("a1", Some(&category)),
                import_note("a2", None),
            ])
            .await
            .unwrap();
        assert_eq!(
            answer,
            GameNotesSaveResult {
                saved: 2,
                left_out: 0
            }
        );

        // Each note reads back exactly as the board's save would have stored it.
        let stored = store
            .get_game_note(sample_analysis_key("a1"))
            .await
            .unwrap()
            .unwrap();
        let board_dir = tempfile::tempdir().unwrap();
        let board = make_store(&board_dir, true, MAX_ENTRIES);
        let board_categories = board
            .list_mistake_categories(default_cat_names())
            .await
            .unwrap();
        let board_input = import_note("a1", Some(&board_categories[1].id));
        let from_board = board
            .save_game_note(board_input, EditBase::Replace)
            .await
            .unwrap();
        assert_eq!(stored.conclusion, from_board.conclusion);
        assert_eq!(stored.mainline_san, from_board.mainline_san);
        assert_eq!(stored.white, from_board.white);
        assert_eq!(stored.takeaways.len(), from_board.takeaways.len());
        assert_eq!(
            stored.takeaways[0].move_label,
            from_board.takeaways[0].move_label
        );
        assert_eq!(
            stored.takeaways[0].category_id.as_deref(),
            Some(category.as_str())
        );
        assert!(stored.principle_marks.is_empty());
    }

    /// A tracking-sheet proposal for `key`: the game, the sheet's conclusion and takeaways only.
    fn sheet_note(
        key: &str,
        conclusion: &str,
        takeaways: &[(Option<u32>, &str)],
    ) -> SaveGameNoteInput {
        let mut input = sample_game_note_input(sample_analysis_key(key));
        input.principle_marks.clear();
        input.conclusion = conclusion.into();
        let start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
        input.takeaways = takeaways
            .iter()
            .map(|(moves_before, text)| match moves_before {
                Some(n) => SaveGameNoteTakeawayInput {
                    moves_before: Some(*n),
                    position_fen: Some(start.into()),
                    move_san: Some("e4".into()),
                    move_label: Some("1. e4".into()),
                    category_id: None,
                    text: (*text).into(),
                },
                None => SaveGameNoteTakeawayInput {
                    moves_before: None,
                    position_fen: None,
                    move_san: None,
                    move_label: None,
                    category_id: None,
                    text: (*text).into(),
                },
            })
            .collect();
        input
    }

    #[tokio::test]
    async fn a_sheet_import_creates_fresh_notes_and_merges_into_existing_ones() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        let categories = store
            .list_mistake_categories(default_cat_names())
            .await
            .unwrap();
        // The note written at the board: a conclusion, a takeaway with a kind of mistake, a mark.
        let mut board = sample_game_note_input(sample_analysis_key("c1"));
        board.conclusion = "Played too fast.".into();
        board.takeaways[0].category_id = Some(categories[0].id.clone());
        let before = store
            .save_game_note(board, EditBase::Replace)
            .await
            .unwrap();

        let answer = store
            .import_game_notes(vec![
                sheet_note(
                    "c1",
                    "Zeiteinteilung mittel.\n\nBesser: schneller entscheiden",
                    &[
                        (Some(0), "24 min für den Zug"),
                        (None, "Gut: Druck aufgebaut"),
                    ],
                ),
                sheet_note("c2", "Eröffnung sehr gut.", &[]),
            ])
            .await
            .unwrap();
        assert_eq!(
            answer,
            GameNotesImportResult {
                created: 1,
                merged: 1,
                unchanged: 0
            }
        );
        let merged = store
            .get_game_note(sample_analysis_key("c1"))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            merged.conclusion,
            "Played too fast.\n\nZeiteinteilung mittel.\n\nBesser: schneller entscheiden"
        );
        assert_eq!(merged.principle_marks, before.principle_marks);
        assert_eq!(merged.created_at, before.created_at);
        assert_eq!(merged.white, before.white);
        assert_eq!(merged.takeaways.len(), 2);
        assert_eq!(
            merged.takeaways[0].text,
            "First move takeaway\n24 min für den Zug"
        );
        assert_eq!(
            merged.takeaways[0].category_id,
            Some(categories[0].id.clone())
        );
        assert_eq!(merged.takeaways[1].moves_before, None);
        assert_eq!(merged.takeaways[1].text, "Gut: Druck aufgebaut");
        let fresh = store
            .get_game_note(sample_analysis_key("c2"))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(fresh.conclusion, "Eröffnung sehr gut.");
        assert!(fresh.principle_marks.is_empty());
    }

    #[tokio::test]
    async fn reading_the_same_sheet_again_changes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        let first = sheet_note("d1", "C1", &[(Some(0), "t"), (None, "whole game")]);
        store.import_game_notes(vec![first.clone()]).await.unwrap();
        let stored = store
            .get_game_note(sample_analysis_key("d1"))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            store.import_game_notes(vec![first]).await,
            Ok(GameNotesImportResult {
                created: 0,
                merged: 0,
                unchanged: 1
            })
        );
        // An earlier save held only the first paragraph: only the new one is added.
        let fuller = sheet_note("d1", "C1\n\nC2", &[(Some(0), "t"), (None, "whole game")]);
        assert_eq!(
            store.import_game_notes(vec![fuller.clone()]).await,
            Ok(GameNotesImportResult {
                created: 0,
                merged: 1,
                unchanged: 0
            })
        );
        let after = store
            .get_game_note(sample_analysis_key("d1"))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(after.conclusion, "C1\n\nC2");
        assert_eq!(after.takeaways.len(), stored.takeaways.len());
        // A whole-game takeaway that a stored whole-game takeaway contains adds nothing.
        assert_eq!(
            store
                .import_game_notes(vec![sheet_note("d1", "C2", &[(None, "game")])])
                .await,
            Ok(GameNotesImportResult {
                created: 0,
                merged: 0,
                unchanged: 1
            })
        );
        assert_eq!(
            store.import_game_notes(vec![fuller]).await,
            Ok(GameNotesImportResult {
                created: 0,
                merged: 0,
                unchanged: 1
            })
        );
    }

    #[tokio::test]
    async fn a_sheet_import_refuses_marks_kinds_and_repeated_keys_and_a_full_notebook_stores_nothing(
    ) {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, 1);
        let mut marked = sheet_note("e1", "c", &[]);
        marked.principle_marks = sample_game_note_input(sample_analysis_key("e1")).principle_marks;
        let mut kind = sheet_note("e1", "c", &[(Some(0), "t")]);
        // Refused before the store is asked, whether or not the kind exists.
        kind.takeaways[0].category_id = Some("c-1".into());
        for inputs in [
            vec![marked],
            vec![kind],
            vec![sheet_note("e1", "a", &[]), sheet_note("e1", "b", &[])],
            Vec::new(),
        ] {
            assert_eq!(
                store.import_game_notes(inputs).await,
                Err(NotebookError::InvalidInput)
            );
        }
        // One note fits; two fresh ones do not, and neither is stored.
        assert_eq!(
            store
                .import_game_notes(vec![sheet_note("e1", "a", &[]), sheet_note("e2", "b", &[])])
                .await,
            Err(NotebookError::Full)
        );
        assert_eq!(
            store.get_game_note(sample_analysis_key("e1")).await,
            Ok(None)
        );
    }

    #[tokio::test]
    async fn an_import_save_never_overwrites_and_counts_what_it_leaves_out() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        let mut existing = import_note("b1", None);
        existing.conclusion = "Written at the board".into();
        store
            .save_game_note(existing, EditBase::Replace)
            .await
            .unwrap();

        let answer = store
            .save_game_notes(vec![
                import_note("b1", None),
                import_note("b2", None),
                import_note("b2", None),
            ])
            .await
            .unwrap();
        assert_eq!(
            answer,
            GameNotesSaveResult {
                saved: 1,
                left_out: 2
            }
        );
        let kept = store
            .get_game_note(sample_analysis_key("b1"))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(kept.conclusion, "Written at the board");

        // Every note left out: nothing stored, zero saved.
        assert_eq!(
            store
                .save_game_notes(vec![import_note("b1", None), import_note("b2", None)])
                .await,
            Ok(GameNotesSaveResult {
                saved: 0,
                left_out: 2
            })
        );
    }

    #[tokio::test]
    async fn any_other_refusal_of_an_import_save_stores_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, 2);
        store
            .list_mistake_categories(default_cat_names())
            .await
            .unwrap();
        let count = || async {
            store
                .list_game_notes(GameNoteListQuery {
                    include_archived: true,
                    search: None,
                    category_id: None,
                    limit: MAX_GAME_NOTES_PAGE_LIMIT,
                    offset: 0,
                })
                .await
                .unwrap()
                .total
        };
        // An unknown kind of mistake.
        assert_eq!(
            store
                .save_game_notes(vec![
                    import_note("c1", None),
                    import_note("c2", Some("nope"))
                ])
                .await,
            Err(NotebookError::InvalidInput)
        );
        // A note outside the bounds.
        let mut empty = import_note("c3", None);
        empty.conclusion = String::new();
        empty.takeaways.clear();
        assert_eq!(
            store
                .save_game_notes(vec![import_note("c1", None), empty])
                .await,
            Err(NotebookError::InvalidInput)
        );
        // The notebook would pass its capacity (two game notes here).
        assert_eq!(
            store
                .save_game_notes(vec![
                    import_note("c1", None),
                    import_note("c2", None),
                    import_note("c4", None),
                ])
                .await,
            Err(NotebookError::Full)
        );
        assert_eq!(count().await, 0);
        // Empty and oversized saves are refused before the store is touched.
        assert_eq!(
            store.save_game_notes(vec![]).await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store
                .save_game_notes(vec![import_note("c1", None); MAX_GAME_NOTES_PER_SAVE + 1])
                .await,
            Err(NotebookError::InvalidInput)
        );
    }

    #[tokio::test]
    async fn game_note_crud_ordering_empty_and_bounds() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, 2);

        let cats = store
            .list_mistake_categories(default_cat_names())
            .await
            .unwrap();

        let key1 = sample_analysis_key("01");
        assert_eq!(store.get_game_note(key1.clone()).await.unwrap(), None);

        // Empty note refused.
        let mut empty = sample_game_note_input(key1.clone());
        empty.conclusion = "   ".into();
        empty.principle_marks.clear();
        empty.takeaways.clear();
        assert_eq!(
            store.save_game_note(empty, EditBase::Replace).await,
            Err(NotebookError::InvalidInput)
        );

        // Unknown category refused.
        let mut bad_cat = sample_game_note_input(key1.clone());
        bad_cat.takeaways[0].category_id = Some("does-not-exist".into());
        assert_eq!(
            store.save_game_note(bad_cat, EditBase::Replace).await,
            Err(NotebookError::InvalidInput)
        );

        // Save with moves_before = None (whole game), 5, and 0 -> returned in order 0, 5, None.
        let mut note = sample_game_note_input(key1.clone());
        note.takeaways = vec![
            SaveGameNoteTakeawayInput {
                moves_before: None,
                position_fen: None,
                move_san: None,
                move_label: None,
                category_id: Some(cats[0].id.clone()),
                text: "Whole game".into(),
            },
            SaveGameNoteTakeawayInput {
                moves_before: Some(5),
                position_fen: Some(
                    "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1".into(),
                ),
                move_san: Some("Nf3".into()),
                move_label: Some("3... Nf3".into()),
                category_id: None,
                text: "Later move".into(),
            },
            SaveGameNoteTakeawayInput {
                moves_before: Some(0),
                position_fen: Some(
                    "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1".into(),
                ),
                move_san: Some("e4".into()),
                move_label: Some("1. e4".into()),
                category_id: Some(cats[1].id.clone()),
                text: "First move".into(),
            },
        ];
        let saved = store.save_game_note(note, EditBase::Replace).await.unwrap();
        assert_eq!(saved.takeaways.len(), 3);
        assert_eq!(saved.takeaways[0].moves_before, Some(0));
        assert_eq!(saved.takeaways[1].moves_before, Some(5));
        assert_eq!(saved.takeaways[2].moves_before, None);

        // Update same analysis_key preserves created_at and replaces content.
        let mut updated_input = sample_game_note_input(key1.clone());
        updated_input.mainline_san.clear(); // without mainline (e.g. > 600 moves)
        updated_input.conclusion = "Updated conclusion".into();
        let updated = store
            .save_game_note(updated_input, EditBase::Replace)
            .await
            .unwrap();
        assert_eq!(updated.created_at, saved.created_at);
        assert!(updated.updated_at > saved.updated_at);
        assert!(updated.mainline_san.is_empty());

        // Second note fills max_game_notes = 2; third fails with Full; updating key1 still works.
        let key2 = sample_analysis_key("02");
        store
            .save_game_note(sample_game_note_input(key2.clone()), EditBase::Replace)
            .await
            .unwrap();
        let key3 = sample_analysis_key("03");
        assert_eq!(
            store
                .save_game_note(sample_game_note_input(key3), EditBase::Replace)
                .await,
            Err(NotebookError::Full)
        );
        store
            .save_game_note(sample_game_note_input(key1.clone()), EditBase::Replace)
            .await
            .unwrap();

        // Delete works and second delete returns NotFound.
        store
            .delete_game_note(key1.clone(), EditBase::Replace)
            .await
            .unwrap();
        assert_eq!(store.get_game_note(key1.clone()).await.unwrap(), None);
        assert_eq!(
            store.delete_game_note(key1, EditBase::Replace).await,
            Err(NotebookError::NotFound)
        );
    }

    #[tokio::test]
    async fn game_note_bounds_and_malformed_fields_refused() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        let key = sample_analysis_key("ab");

        // Bad analysis key (short / uppercase)
        let mut bad = sample_game_note_input("short".into());
        assert_eq!(
            store.save_game_note(bad, EditBase::Replace).await,
            Err(NotebookError::InvalidInput)
        );
        bad = sample_game_note_input("AB".repeat(32));
        assert_eq!(
            store.save_game_note(bad, EditBase::Replace).await,
            Err(NotebookError::InvalidInput)
        );

        // Conclusion > 4 KiB
        bad = sample_game_note_input(key.clone());
        bad.conclusion = "x".repeat(MAX_CONCLUSION_BYTES + 1);
        assert_eq!(
            store.save_game_note(bad, EditBase::Replace).await,
            Err(NotebookError::InvalidInput)
        );

        // > 30 takeaways
        bad = sample_game_note_input(key.clone());
        bad.takeaways = (0..=MAX_TAKEAWAYS_PER_NOTE)
            .map(|i| SaveGameNoteTakeawayInput {
                moves_before: None,
                position_fen: None,
                move_san: None,
                move_label: None,
                category_id: None,
                text: format!("T{i}"),
            })
            .collect();
        assert_eq!(
            store.save_game_note(bad, EditBase::Replace).await,
            Err(NotebookError::InvalidInput)
        );

        // Takeaway text > 1 KiB
        bad = sample_game_note_input(key.clone());
        bad.takeaways[0].text = "x".repeat(MAX_TAKEAWAY_TEXT_BYTES + 1);
        assert_eq!(
            store.save_game_note(bad, EditBase::Replace).await,
            Err(NotebookError::InvalidInput)
        );

        // > 10 principle marks
        bad = sample_game_note_input(key.clone());
        bad.principle_marks = (0..=MAX_PRINCIPLE_MARKS_PER_NOTE)
            .map(|i| GameNotePrincipleMark {
                principle_id: format!("p-{i}"),
                principle_title: "Title".into(),
                kept: true,
            })
            .collect();
        assert_eq!(
            store.save_game_note(bad, EditBase::Replace).await,
            Err(NotebookError::InvalidInput)
        );

        // Meta > 200 chars
        bad = sample_game_note_input(key.clone());
        bad.white = "a".repeat(MAX_GAME_META_CHARS + 1);
        assert_eq!(
            store.save_game_note(bad, EditBase::Replace).await,
            Err(NotebookError::InvalidInput)
        );

        // Position > 128 chars or non-ASCII
        bad = sample_game_note_input(key.clone());
        bad.start_fen = "a".repeat(MAX_POSITION_FEN_CHARS + 1);
        assert_eq!(
            store.save_game_note(bad, EditBase::Replace).await,
            Err(NotebookError::InvalidInput)
        );
        bad = sample_game_note_input(key.clone());
        bad.start_fen = "rnbqkbnr/é".into();
        assert_eq!(
            store.save_game_note(bad, EditBase::Replace).await,
            Err(NotebookError::InvalidInput)
        );

        // Mainline > 600 moves or malformed move
        bad = sample_game_note_input(key.clone());
        bad.mainline_san = vec!["e4".into(); MAX_GAME_MAINLINE_MOVES + 1];
        assert_eq!(
            store.save_game_note(bad, EditBase::Replace).await,
            Err(NotebookError::InvalidInput)
        );
        bad = sample_game_note_input(key.clone());
        bad.mainline_san = vec!["bad move".into()];
        assert_eq!(
            store.save_game_note(bad, EditBase::Replace).await,
            Err(NotebookError::InvalidInput)
        );

        // moves_before > 5,000 or label > 16 chars
        bad = sample_game_note_input(key.clone());
        bad.takeaways[0].moves_before = Some(MAX_TAKEAWAY_MOVES_BEFORE + 1);
        assert_eq!(
            store.save_game_note(bad, EditBase::Replace).await,
            Err(NotebookError::InvalidInput)
        );
        bad = sample_game_note_input(key.clone());
        bad.takeaways[0].move_label = Some("1".repeat(MAX_MOVE_LABEL_CHARS + 1));
        assert_eq!(
            store.save_game_note(bad, EditBase::Replace).await,
            Err(NotebookError::InvalidInput)
        );

        // moves_before = None with position_fen = Some refused
        bad = sample_game_note_input(key.clone());
        bad.takeaways[0].moves_before = None;
        assert_eq!(
            store.save_game_note(bad, EditBase::Replace).await,
            Err(NotebookError::InvalidInput)
        );

        // Invalid date keys refused via review_cache::is_valid_date_key (F4)
        for bad_date_key in ["00009999", "20260015"] {
            bad = sample_game_note_input(key.clone());
            bad.date_key = Some(bad_date_key.into());
            assert_eq!(
                store.save_game_note(bad, EditBase::Replace).await,
                Err(NotebookError::InvalidInput),
                "expected invalid date_key {bad_date_key} to be refused"
            );
        }

        // Category name empty, > 64 chars, control chars; empty default list on first unseeded open (F12)
        assert_eq!(
            store.list_mistake_categories(Vec::new()).await,
            Err(NotebookError::InvalidInput)
        );
        for bad_cat_name in [
            "".to_owned(),
            "   ".to_owned(),
            "x".repeat(MAX_CATEGORY_NAME_CHARS + 1),
            "Line\nbreak".to_owned(),
        ] {
            assert_eq!(
                store.create_mistake_category(bad_cat_name).await,
                Err(NotebookError::InvalidInput)
            );
        }

        // Empty and whitespace-only takeaway text refused (F12)
        for bad_text in ["", "   \t  "] {
            bad = sample_game_note_input(key.clone());
            bad.takeaways[0].text = bad_text.into();
            assert_eq!(
                store.save_game_note(bad, EditBase::Replace).await,
                Err(NotebookError::InvalidInput)
            );
        }

        // Move SAN over 12 chars refused in mainline and takeaway (F12)
        let long_move = "a".repeat(MAX_LINE_MOVE_CHARS + 1);
        bad = sample_game_note_input(key.clone());
        bad.mainline_san = vec![long_move.clone()];
        assert_eq!(
            store.save_game_note(bad, EditBase::Replace).await,
            Err(NotebookError::InvalidInput)
        );
        bad = sample_game_note_input(key.clone());
        bad.takeaways[0].move_san = Some(long_move);
        assert_eq!(
            store.save_game_note(bad, EditBase::Replace).await,
            Err(NotebookError::InvalidInput)
        );

        // Principle mark title over 200 chars is cut to 200 chars (G1, F12)
        let mut cut_title_input = sample_game_note_input(key);
        let long_title = format!("{}TAIL", "P".repeat(MAX_TITLE_CHARS));
        cut_title_input.principle_marks[0].principle_title = long_title;
        let saved = store
            .save_game_note(cut_title_input, EditBase::Replace)
            .await
            .unwrap();
        assert_eq!(
            saved.principle_marks[0].principle_title.chars().count(),
            MAX_TITLE_CHARS
        );
        assert_eq!(
            saved.principle_marks[0].principle_title,
            "P".repeat(MAX_TITLE_CHARS)
        );
    }

    #[tokio::test]
    async fn list_game_notes_pages_orders_and_searches() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);

        // Bounds on limit and search
        assert_eq!(
            store
                .list_game_notes(GameNoteListQuery {
                    include_archived: false,
                    search: None,
                    category_id: None,
                    limit: 0,
                    offset: 0,
                })
                .await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store
                .list_game_notes(GameNoteListQuery {
                    include_archived: false,
                    search: None,
                    category_id: None,
                    limit: MAX_GAME_NOTES_PAGE_LIMIT + 1,
                    offset: 0,
                })
                .await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store
                .list_game_notes(GameNoteListQuery {
                    include_archived: false,
                    search: Some("a".repeat(MAX_SEARCH_CHARS + 1)),
                    category_id: None,
                    limit: 10,
                    offset: 0,
                })
                .await,
            Err(NotebookError::InvalidInput)
        );

        let key_old = sample_analysis_key("11");
        let key_new = sample_analysis_key("22");
        let key_same_date_newer = sample_analysis_key("33");
        let key_nodate = sample_analysis_key("44");

        let mut old_note = sample_game_note_input(key_old.clone());
        old_note.white = "Alice".into();
        old_note.black = "Bob".into();
        old_note.date = "2026.10.01".into();
        old_note.date_key = Some("20261001".into());
        old_note.conclusion = "Endgame technique".into();
        store
            .save_game_note(old_note, EditBase::Replace)
            .await
            .unwrap();

        let mut new_note = sample_game_note_input(key_new.clone());
        new_note.white = "Felix".into();
        new_note.black = "Elena".into();
        new_note.date = "2026.11.20".into();
        new_note.date_key = Some("20261120".into());
        new_note.conclusion = "Solid opening".into();
        new_note.takeaways[0].text = "Missed rook lift".into();
        store
            .save_game_note(new_note, EditBase::Replace)
            .await
            .unwrap();

        let mut same_date = sample_game_note_input(key_same_date_newer.clone());
        same_date.white = "Felix".into();
        same_date.black = "Marcus".into();
        same_date.date = "2026.11.20".into();
        same_date.date_key = Some("20261120".into());
        same_date.conclusion = "Time trouble".into();
        store
            .save_game_note(same_date, EditBase::Replace)
            .await
            .unwrap();

        let mut nodate = sample_game_note_input(key_nodate.clone());
        nodate.white = "Clara".into();
        nodate.black = "David".into();
        nodate.date = "".into();
        nodate.date_key = None;
        nodate.conclusion = "Undated blitz".into();
        store
            .save_game_note(nodate, EditBase::Replace)
            .await
            .unwrap();

        // Page 1 of size 2: newest date first, then updated_at desc, undated last
        let page1 = store
            .list_game_notes(GameNoteListQuery {
                include_archived: false,
                search: None,
                category_id: None,
                limit: 2,
                offset: 0,
            })
            .await
            .unwrap();
        assert_eq!(page1.total, 4);
        assert_eq!(page1.counts.game_notes, 4);
        assert_eq!(
            page1
                .notes
                .iter()
                .map(|n| n.analysis_key.as_str())
                .collect::<Vec<_>>(),
            vec![key_same_date_newer.as_str(), key_new.as_str()]
        );

        // Page 2 of size 2: older dated note, then undated note last
        let page2 = store
            .list_game_notes(GameNoteListQuery {
                include_archived: false,
                search: None,
                category_id: None,
                limit: 2,
                offset: 2,
            })
            .await
            .unwrap();
        assert_eq!(page2.total, 4);
        assert_eq!(
            page2
                .notes
                .iter()
                .map(|n| n.analysis_key.as_str())
                .collect::<Vec<_>>(),
            vec![key_old.as_str(), key_nodate.as_str()]
        );

        // Search matches player name, conclusion, and takeaway text case-insensitively
        let by_name = store
            .list_game_notes(GameNoteListQuery {
                include_archived: false,
                search: Some("ALICE".into()),
                category_id: None,
                limit: 50,
                offset: 0,
            })
            .await
            .unwrap();
        assert_eq!(by_name.total, 1);
        assert_eq!(by_name.notes[0].analysis_key, key_old);

        let by_takeaway = store
            .list_game_notes(GameNoteListQuery {
                include_archived: false,
                search: Some("ROOK LIFT".into()),
                category_id: None,
                limit: 50,
                offset: 0,
            })
            .await
            .unwrap();
        assert_eq!(by_takeaway.total, 1);
        assert_eq!(by_takeaway.notes[0].analysis_key, key_new);

        // K2: GameNoteListResult returns current mistake categories in sort order
        store
            .list_mistake_categories(vec!["Calculation".into(), "Evaluation".into()])
            .await
            .unwrap();
        let with_cats = store
            .list_game_notes(GameNoteListQuery {
                include_archived: false,
                search: None,
                category_id: None,
                limit: 50,
                offset: 0,
            })
            .await
            .unwrap();
        assert_eq!(
            with_cats
                .categories
                .iter()
                .map(|c| (c.name.as_str(), c.sort_order))
                .collect::<Vec<_>>(),
            vec![("Calculation", 0), ("Evaluation", 1)]
        );
    }

    #[tokio::test]
    async fn list_game_notes_filters_by_kind_of_mistake() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        let cats = store
            .list_mistake_categories(vec!["Calculation".into(), "Evaluation".into()])
            .await
            .unwrap();
        let (cat_calc, cat_eval) = (cats[0].id.clone(), cats[1].id.clone());

        let takeaway = |category: &str, text: &str| SaveGameNoteTakeawayInput {
            moves_before: None,
            position_fen: None,
            move_san: None,
            move_label: None,
            category_id: Some(category.to_owned()),
            text: text.into(),
        };
        let key_calc = sample_analysis_key("51");
        let key_both = sample_analysis_key("52");
        let key_eval = sample_analysis_key("53");
        for (key, white, day, takeaways) in [
            (&key_calc, "Anna", "01", vec![takeaway(&cat_calc, "calc")]),
            (
                &key_both,
                "Berta",
                "02",
                vec![takeaway(&cat_calc, "calc"), takeaway(&cat_eval, "eval")],
            ),
            (&key_eval, "Anna", "03", vec![takeaway(&cat_eval, "eval")]),
        ] {
            let mut input = sample_game_note_input(key.clone());
            input.white = white.into();
            input.date = format!("2026.11.{day}");
            input.date_key = Some(format!("202611{day}"));
            input.takeaways = takeaways;
            store
                .save_game_note(input, EditBase::Replace)
                .await
                .unwrap();
        }

        let query = |search: Option<&str>, category_id: Option<&str>| GameNoteListQuery {
            include_archived: false,
            search: search.map(str::to_owned),
            category_id: category_id.map(str::to_owned),
            limit: 50,
            offset: 0,
        };
        let keys = |result: &GameNoteListResult| {
            result
                .notes
                .iter()
                .map(|n| n.analysis_key.clone())
                .collect::<Vec<_>>()
        };

        // The kind filter narrows the list and its total; the tab count stays the search's.
        let calc = store
            .list_game_notes(query(None, Some(&cat_calc)))
            .await
            .unwrap();
        assert_eq!(keys(&calc), vec![key_both.clone(), key_calc.clone()]);
        assert_eq!(calc.total, 2);
        assert_eq!(calc.counts.game_notes, 3);

        // Search and kind filter combine.
        let anna_eval = store
            .list_game_notes(query(Some("anna"), Some(&cat_eval)))
            .await
            .unwrap();
        assert_eq!(keys(&anna_eval), vec![key_eval.clone()]);
        assert_eq!(anna_eval.total, 1);
        assert_eq!(anna_eval.counts.game_notes, 2);

        // A kind no takeaway carries lists nothing; a malformed id is refused.
        let none = store
            .list_game_notes(query(None, Some("no-such-kind")))
            .await
            .unwrap();
        assert!(none.notes.is_empty());
        assert_eq!(none.total, 0);
        assert_eq!(
            store.list_game_notes(query(None, Some(""))).await,
            Err(NotebookError::InvalidInput)
        );
    }

    #[tokio::test]
    async fn mistake_tally_windows_more_than_30_notes_and_removed_category() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);

        let cats = store
            .list_mistake_categories(vec!["Calculation".into(), "Evaluation".into()])
            .await
            .unwrap();
        let cat_calc = cats[0].id.clone();
        let cat_eval = cats[1].id.clone();

        // Save 35 game notes ordered by date_key 20260101..=20260135 (using day offsets).
        // Newest 10 (indices 25..35): 2 calc each, 1 eval on even index, 0 uncategorized
        // Middle 20 (indices 5..25): 1 calc each, 1 uncategorized each
        // Oldest 5 (indices 0..5): 3 eval each
        for i in 0u32..35 {
            let key = format!("{:064x}", i + 1);
            let mut input = sample_game_note_input(key);
            input.white = format!("Player{i}");
            input.black = "Opponent".into();
            let month = 1 + (i / 28);
            let day = 1 + (i % 28);
            input.date = format!("2026.{month:02}.{day:02}");
            input.date_key = Some(format!("2026{month:02}{day:02}"));
            input.principle_marks.clear();
            input.takeaways.clear();
            if i >= 25 {
                for _ in 0..2 {
                    input.takeaways.push(SaveGameNoteTakeawayInput {
                        moves_before: None,
                        position_fen: None,
                        move_san: None,
                        move_label: None,
                        category_id: Some(cat_calc.clone()),
                        text: "calc".into(),
                    });
                }
                if i % 2 == 0 {
                    input.takeaways.push(SaveGameNoteTakeawayInput {
                        moves_before: None,
                        position_fen: None,
                        move_san: None,
                        move_label: None,
                        category_id: Some(cat_eval.clone()),
                        text: "eval".into(),
                    });
                }
            } else if i >= 5 {
                input.takeaways.push(SaveGameNoteTakeawayInput {
                    moves_before: None,
                    position_fen: None,
                    move_san: None,
                    move_label: None,
                    category_id: Some(cat_calc.clone()),
                    text: "calc".into(),
                });
                input.takeaways.push(SaveGameNoteTakeawayInput {
                    moves_before: None,
                    position_fen: None,
                    move_san: None,
                    move_label: None,
                    category_id: None,
                    text: "uncat".into(),
                });
            } else {
                for _ in 0..3 {
                    input.takeaways.push(SaveGameNoteTakeawayInput {
                        moves_before: None,
                        position_fen: None,
                        move_san: None,
                        move_label: None,
                        category_id: Some(cat_eval.clone()),
                        text: "eval".into(),
                    });
                }
            }
            store
                .save_game_note(input, EditBase::Replace)
                .await
                .unwrap();
        }

        // Last 10: 10 notes (25..35), 20 calc, 5 eval (26,28,30,32,34), 0 uncategorized
        let t10 = store
            .mistake_tally(MistakeTallyWindow::Last10, Vec::new())
            .await
            .unwrap();
        assert_eq!(t10.total_notes_in_window, 10);
        assert_eq!(t10.rows.len(), 10);
        assert_eq!(t10.category_totals, vec![20, 5]);
        assert_eq!(t10.uncategorized_total, 0);
        // J9: assert per-row analysis_key, category_counts, and uncategorized_count for newest rows
        assert_eq!(t10.rows[0].analysis_key, format!("{:064x}", 35));
        assert_eq!(t10.rows[0].category_counts, vec![2, 1]);
        assert_eq!(t10.rows[0].uncategorized_count, 0);
        assert_eq!(t10.rows[1].analysis_key, format!("{:064x}", 34));
        assert_eq!(t10.rows[1].category_counts, vec![2, 0]);
        assert_eq!(t10.rows[1].uncategorized_count, 0);
        assert_eq!(t10.rows[9].analysis_key, format!("{:064x}", 26));
        assert_eq!(t10.rows[9].category_counts, vec![2, 0]);
        assert_eq!(t10.rows[9].uncategorized_count, 0);

        // Last 30: 30 notes (5..35), 20+20=40 calc, 5 eval, 20 uncategorized
        let t30 = store
            .mistake_tally(MistakeTallyWindow::Last30, Vec::new())
            .await
            .unwrap();
        assert_eq!(t30.total_notes_in_window, 30);
        assert_eq!(t30.rows.len(), 30);
        assert_eq!(t30.category_totals, vec![40, 5]);
        assert_eq!(t30.uncategorized_total, 20);
        assert_eq!(t30.rows[0].analysis_key, format!("{:064x}", 35));
        assert_eq!(t30.rows[10].analysis_key, format!("{:064x}", 25));
        assert_eq!(t30.rows[10].category_counts, vec![1, 0]);
        assert_eq!(t30.rows[10].uncategorized_count, 1);
        assert_eq!(t30.rows[29].analysis_key, format!("{:064x}", 6));
        assert_eq!(t30.rows[29].category_counts, vec![1, 0]);
        assert_eq!(t30.rows[29].uncategorized_count, 1);

        // All: 35 notes in window, sums over all 35 (40 calc, 5+15=20 eval, 20 uncategorized),
        // and rows are strictly the newest 30 (indices 34 down to 5, keys 35 down to 6).
        let tall = store
            .mistake_tally(MistakeTallyWindow::All, Vec::new())
            .await
            .unwrap();
        assert_eq!(tall.total_notes_in_window, 35);
        assert_eq!(tall.rows.len(), 30);
        assert_eq!(tall.category_totals, vec![40, 20]);
        assert_eq!(tall.uncategorized_total, 20);
        assert_eq!(tall.rows[0].analysis_key, format!("{:064x}", 35));
        assert_eq!(tall.rows[0].category_counts, vec![2, 1]);
        assert_eq!(tall.rows[29].analysis_key, format!("{:064x}", 6));
        assert_eq!(tall.rows[29].category_counts, vec![1, 0]);
        assert_eq!(tall.rows[29].uncategorized_count, 1);
        assert!(tall
            .rows
            .iter()
            .all(|r| r.analysis_key != format!("{:064x}", 1)));

        // Removing Evaluation removes its column and moves its 20 takeaways to uncategorized
        store.delete_mistake_category(cat_eval).await.unwrap();
        let after_del = store
            .mistake_tally(MistakeTallyWindow::All, Vec::new())
            .await
            .unwrap();
        assert_eq!(after_del.categories.len(), 1);
        assert_eq!(after_del.categories[0].name, "Calculation");
        assert_eq!(after_del.category_totals, vec![40]);
        assert_eq!(after_del.uncategorized_total, 40);
    }

    #[tokio::test]
    async fn principle_counts_uses_newest_ten_marking_notes_and_handles_deleted_principle() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);

        let p_active = store
            .create_entry(CreateNotebookEntryInput {
                kind: NotebookEntryKind::Principle,
                title: "Check candidate moves".into(),
                body: "".into(),
                group: None,
                source: None,
                in_focus: true,
                position_fen: None,
                orientation: None,
                line_san: vec![],
                picture_id: None,
                when_to_use: None,

                ..Default::default()
            })
            .await
            .unwrap();

        let p_deleted = store
            .create_entry(CreateNotebookEntryInput {
                kind: NotebookEntryKind::Principle,
                title: "Old principle".into(),
                body: "".into(),
                group: None,
                source: None,
                in_focus: true,
                position_fen: None,
                orientation: None,
                line_san: vec![],
                picture_id: None,
                when_to_use: None,

                ..Default::default()
            })
            .await
            .unwrap();

        // Create 15 notes:
        // Notes 1..=12 mark p_active (notes 1..=2 broken, notes 3..=12: 7 kept + 3 broken),
        // with 3 non-marking notes interleaved (indices 100, 101, 102 with dates in between).
        // Newest 10 marking notes for p_active should be notes 3..=12 -> 7 kept of 10 rated.
        for i in 1u32..=12 {
            let key = format!("{:064x}", i);
            let mut input = sample_game_note_input(key);
            input.date = format!("2026.11.{i:02}");
            input.date_key = Some(format!("202611{i:02}"));
            let kept = i >= 6; // among 3..=12: 6,7,8,9,10,11,12 = 7 kept; 3,4,5 = 3 broken
            input.principle_marks = vec![GameNotePrincipleMark {
                principle_id: p_active.id.clone(),
                principle_title: p_active.title.clone(),
                kept,
            }];
            if i <= 3 {
                input.principle_marks.push(GameNotePrincipleMark {
                    principle_id: p_deleted.id.clone(),
                    principle_title: p_deleted.title.clone(),
                    kept: i != 2, // 2 kept of 3 rated
                });
            }
            store
                .save_game_note(input, EditBase::Replace)
                .await
                .unwrap();
        }

        // Interleave 3 notes that do NOT mark p_active (newer dates)
        for j in 13u32..=15 {
            let key = format!("{:064x}", j);
            let mut input = sample_game_note_input(key);
            input.date = format!("2026.11.{j:02}");
            input.date_key = Some(format!("202611{j:02}"));
            input.principle_marks.clear();
            store
                .save_game_note(input, EditBase::Replace)
                .await
                .unwrap();
        }

        // Delete p_deleted from Entries; marks outlive the principle
        store.delete_entry(p_deleted.id.clone()).await.unwrap();

        let counts = store
            .principle_counts(
                vec![
                    p_active.id.clone(),
                    p_deleted.id.clone(),
                    "unmarked-id".into(),
                ],
                vec![],
            )
            .await
            .unwrap();

        assert_eq!(
            counts,
            vec![
                PrincipleFocusCount {
                    principle_id: p_active.id.clone(),
                    kept: 7,
                    rated: 10,
                },
                PrincipleFocusCount {
                    principle_id: p_deleted.id,
                    kept: 2,
                    rated: 3,
                },
            ]
        );

        // J12: empty list, duplicate ids (deduplicated), invalid id, and > MAX_PAGE_LIMIT ids
        assert_eq!(
            store.principle_counts(vec![], vec![]).await.unwrap(),
            vec![]
        );
        assert_eq!(
            store
                .principle_counts(vec![p_active.id.clone(), p_active.id.clone()], vec![])
                .await
                .unwrap(),
            vec![PrincipleFocusCount {
                principle_id: p_active.id,
                kept: 7,
                rated: 10,
            }]
        );
        assert_eq!(
            store.principle_counts(vec!["".into()], vec![]).await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store.principle_counts(vec!["bad\nid".into()], vec![]).await,
            Err(NotebookError::InvalidInput)
        );
        let too_many: Vec<String> = (0..=(MAX_PAGE_LIMIT as usize))
            .map(|i| format!("p-{i}"))
            .collect();
        assert_eq!(
            store.principle_counts(too_many, vec![]).await,
            Err(NotebookError::InvalidInput)
        );
    }

    #[tokio::test]
    async fn export_markdown_includes_game_notes_after_entries() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);

        let cats = store
            .list_mistake_categories(vec!["Calculation error".into()])
            .await
            .unwrap();

        store
            .create_entry(CreateNotebookEntryInput {
                kind: NotebookEntryKind::Principle,
                title: "Activate pieces".into(),
                body: "Develop before attacking.".into(),
                group: None,
                source: None,
                in_focus: true,
                position_fen: None,
                orientation: None,
                line_san: vec![],
                picture_id: None,
                when_to_use: None,

                ..Default::default()
            })
            .await
            .unwrap();

        let key = sample_analysis_key("cd");
        let mut input = sample_game_note_input(key);
        input.white = "Felix".into();
        input.black = "Elena".into();
        input.date = "2026.11.28".into();
        input.date_key = Some("20261128".into());
        input.result = "1-0".into();
        input.event = "Club Rapid".into();
        input.conclusion = "Good endgame conversion.".into();
        input.principle_marks = vec![GameNotePrincipleMark {
            principle_id: "p-1".into(),
            principle_title: "Activate pieces".into(),
            kept: true,
        }];
        input.takeaways = vec![SaveGameNoteTakeawayInput {
            moves_before: Some(0),
            position_fen: Some("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1".into()),
            move_san: Some("e4".into()),
            move_label: Some("1. e4".into()),
            category_id: Some(cats[0].id.clone()),
            text: "Missed central break".into(),
        }];
        store
            .save_game_note(input, EditBase::Replace)
            .await
            .unwrap();

        let md = store.export_markdown().await.unwrap();
        let entries_pos = md.find("## Principles").expect("entries section");
        let game_notes_pos = md.find("## Game notes").expect("game notes section");
        assert!(game_notes_pos > entries_pos);
        assert!(md.contains("### Felix – Elena"));
        assert!(md.contains("Good endgame conversion."));
        assert!(md.contains("- Activate pieces: Kept"));
        assert!(md.contains("**1. e4** [Calculation error]: Missed central break"));
        assert!(md.contains(
            "Position (FEN): `rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1`"
        ));
    }

    #[tokio::test]
    async fn list_game_notes_respects_include_archived_for_kind_counts() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);

        let active = store
            .create_entry(CreateNotebookEntryInput {
                kind: NotebookEntryKind::Principle,
                title: "Active principle".into(),
                body: String::new(),
                group: None,
                source: None,
                in_focus: false,
                position_fen: None,
                orientation: None,
                line_san: vec![],
                picture_id: None,
                when_to_use: None,

                ..Default::default()
            })
            .await
            .unwrap();
        let archived = store
            .create_entry(CreateNotebookEntryInput {
                kind: NotebookEntryKind::Principle,
                title: "Archived principle".into(),
                body: String::new(),
                group: None,
                source: None,
                in_focus: false,
                position_fen: None,
                orientation: None,
                line_san: vec![],
                picture_id: None,
                when_to_use: None,

                ..Default::default()
            })
            .await
            .unwrap();
        store.set_entry_archived(archived.id, true).await.unwrap();
        let _ = active;

        store
            .save_game_note(
                sample_game_note_input(sample_analysis_key("aa")),
                EditBase::Replace,
            )
            .await
            .unwrap();

        let without_archived = store
            .list_game_notes(GameNoteListQuery {
                include_archived: false,
                search: None,
                category_id: None,
                limit: 50,
                offset: 0,
            })
            .await
            .unwrap();
        assert_eq!(without_archived.counts.principles, 1);
        assert_eq!(without_archived.counts.game_notes, 1);
        assert_eq!(without_archived.total, 1);

        let with_archived = store
            .list_game_notes(GameNoteListQuery {
                include_archived: true,
                search: None,
                category_id: None,
                limit: 50,
                offset: 0,
            })
            .await
            .unwrap();
        assert_eq!(with_archived.counts.principles, 2);
        assert_eq!(with_archived.counts.game_notes, 1);
        assert_eq!(with_archived.total, 1);
    }

    #[tokio::test]
    async fn rename_category_keeps_id_takeaways_and_tally_counts() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);

        let cats = store
            .list_mistake_categories(vec!["Calculation error".into(), "Evaluation error".into()])
            .await
            .unwrap();
        let calc_id = cats[0].id.clone();

        let key = sample_analysis_key("ee");
        let mut input = sample_game_note_input(key.clone());
        input.takeaways = vec![
            SaveGameNoteTakeawayInput {
                moves_before: Some(0),
                position_fen: Some(
                    "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1".into(),
                ),
                move_san: Some("e4".into()),
                move_label: Some("1. e4".into()),
                category_id: Some(calc_id.clone()),
                text: "First calculation miss".into(),
            },
            SaveGameNoteTakeawayInput {
                moves_before: None,
                position_fen: None,
                move_san: None,
                move_label: None,
                category_id: Some(calc_id.clone()),
                text: "Second calculation miss".into(),
            },
        ];
        store
            .save_game_note(input, EditBase::Replace)
            .await
            .unwrap();

        let tally_before = store
            .mistake_tally(MistakeTallyWindow::All, Vec::new())
            .await
            .unwrap();
        assert_eq!(tally_before.category_totals, vec![2, 0]);
        assert_eq!(tally_before.rows[0].category_counts, vec![2, 0]);

        let renamed = store
            .rename_mistake_category(calc_id.clone(), "Tactical miscalculation".into())
            .await
            .unwrap();
        assert_eq!(renamed.id, calc_id);
        assert_eq!(renamed.name, "Tactical miscalculation");

        let note = store.get_game_note(key).await.unwrap().unwrap();
        assert_eq!(note.takeaways.len(), 2);
        assert_eq!(
            note.takeaways[0].category_id.as_deref(),
            Some(calc_id.as_str())
        );
        assert_eq!(
            note.takeaways[1].category_id.as_deref(),
            Some(calc_id.as_str())
        );

        let tally_after = store
            .mistake_tally(MistakeTallyWindow::All, Vec::new())
            .await
            .unwrap();
        assert_eq!(tally_after.categories[0].id, calc_id);
        assert_eq!(tally_after.categories[0].name, "Tactical miscalculation");
        assert_eq!(tally_after.category_totals, vec![2, 0]);
        assert_eq!(tally_after.rows[0].category_counts, vec![2, 0]);
    }

    // -----------------------------------------------------------------------
    // Step 2c Phase 1 tests: v3 migration, calendar date, plan, areas, materials
    // -----------------------------------------------------------------------

    fn create_v2_notebook_with_entry_and_game_note(
        dir: &tempfile::TempDir,
        entry_title: &str,
        analysis_key: &str,
    ) -> std::path::PathBuf {
        let coach_dir = dir.path().join("coach");
        fs::create_dir_all(&coach_dir).unwrap();
        let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(&notebook_v2_schema_sql()).unwrap();
        conn.execute(
            "INSERT INTO Entries ( \
                Id, Kind, Title, Body, GroupName, Source, InFocus, Archived, \
                PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt \
             ) VALUES ('p-v2', 'principle', ?1, 'Body v2', NULL, NULL, 0, 0, NULL, NULL, NULL, ?2, 1000, 1000)",
            params![entry_title, entry_title.to_lowercase()],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO GameNotes ( \
                AnalysisKey, White, Black, Date, DateKey, Result, Event, MainlinePlies, \
                StartFen, Orientation, MainlineSan, Conclusion, SearchText, CreatedAt, UpdatedAt \
             ) VALUES (?1, 'Alice', 'Bob', '2026.11.20', '20261120', '1-0', 'Club', 2, \
                'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', 'white', 'e4 e5', \
                'Good endgame', 'alice bob good endgame', 2000, 2000)",
            [analysis_key],
        )
        .unwrap();
        db_path
    }

    #[tokio::test]
    async fn v2_notebook_migrates_to_v3_with_backup_and_preserves_entries_and_game_notes() {
        let dir = tempfile::tempdir().unwrap();
        let key = format!("{:064x}", 99);
        let db_path = create_v2_notebook_with_entry_and_game_note(&dir, "Keep v2 entry", &key);

        let backups_dir = dir.path().join("coach").join(BACKUPS_DIR_NAME);
        fs::create_dir_all(&backups_dir).unwrap();
        let tmp_path = backups_dir.join(MIGRATION_V3_TMP_NAME);
        fs::write(&tmp_path, b"stale v3 tmp").unwrap();

        let store = make_store(&dir, true, MAX_ENTRIES);
        let listed = store
            .list_entries(default_query(NotebookEntryKind::Principle))
            .await
            .unwrap();
        assert_eq!(listed.entries.len(), 1);
        assert_eq!(listed.entries[0].title, "Keep v2 entry");
        let note = store.get_game_note(key).await.unwrap().unwrap();
        assert_eq!(note.conclusion, "Good endgame");
        assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);

        let backup_path = backups_dir.join(MIGRATION_V3_BACKUP_NAME);
        assert!(backup_path.exists());
        assert!(!tmp_path.exists());
        assert_eq!(read_user_version(&backup_path), SCHEMA_VERSION_V2);

        // Existing migration backup is kept on a subsequent v2 open (never overwritten).
        store.shutdown().await;
        fs::write(&backup_path, b"sentinel-v3-keep").unwrap();
        fs::remove_file(&db_path).unwrap();
        create_v2_notebook_with_entry_and_game_note(&dir, "Second v2", &format!("{:064x}", 100));
        let store2 = make_store(&dir, true, MAX_ENTRIES);
        let listed2 = store2
            .list_entries(default_query(NotebookEntryKind::Principle))
            .await
            .unwrap();
        assert_eq!(listed2.entries[0].title, "Second v2");
        assert_eq!(fs::read(&backup_path).unwrap(), b"sentinel-v3-keep");
    }

    #[tokio::test]
    async fn v1_notebook_migrates_through_v2_to_v3_with_both_backups() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = create_v1_notebook_with_entry(&dir, "From v1 to v3");
        let store = make_store(&dir, true, MAX_ENTRIES);

        let listed = store
            .list_entries(default_query(NotebookEntryKind::Principle))
            .await
            .unwrap();
        assert_eq!(listed.entries.len(), 1);
        assert_eq!(listed.entries[0].title, "From v1 to v3");
        assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);

        let backups_dir = dir.path().join("coach").join(BACKUPS_DIR_NAME);
        let v2_bak = backups_dir.join(MIGRATION_V2_BACKUP_NAME);
        let v3_bak = backups_dir.join(MIGRATION_V3_BACKUP_NAME);
        assert!(v2_bak.exists());
        assert!(v3_bak.exists());
        assert_eq!(read_user_version(&v2_bak), SCHEMA_VERSION_V1);
        assert_eq!(read_user_version(&v3_bak), SCHEMA_VERSION_V2);
    }

    #[tokio::test]
    async fn v2_to_v3_migration_faults_leave_v2_untouched_or_cancelled() {
        for fault in [
            MigrationFault::FailBackupCopy,
            MigrationFault::FailBackupRename,
        ] {
            let dir = tempfile::tempdir().unwrap();
            let db_path = create_v2_notebook_with_entry_and_game_note(
                &dir,
                "Keep v2",
                &format!("{:064x}", 101),
            );
            let store = make_store(&dir, true, MAX_ENTRIES);
            store.set_migration_fault(Some(fault));
            assert_eq!(
                store.get_training_plan().await,
                Err(NotebookError::Unavailable)
            );
            assert_eq!(read_user_version(&db_path), SCHEMA_VERSION_V2);
            let backups_dir = dir.path().join("coach").join(BACKUPS_DIR_NAME);
            assert!(!backups_dir.join(MIGRATION_V3_BACKUP_NAME).exists());
            assert!(!backups_dir.join(MIGRATION_V3_TMP_NAME).exists());
        }

        // SQL failure rolls back to v2 and keeps backup.
        {
            let dir = tempfile::tempdir().unwrap();
            let db_path = create_v2_notebook_with_entry_and_game_note(
                &dir,
                "Rollback v2",
                &format!("{:064x}", 102),
            );
            let store = make_store(&dir, true, MAX_ENTRIES);
            store.set_migration_fault(Some(MigrationFault::FailMigrationSql));
            assert_eq!(
                store.get_training_plan().await,
                Err(NotebookError::Unavailable)
            );
            assert_eq!(read_user_version(&db_path), SCHEMA_VERSION_V2);
            assert!(dir
                .path()
                .join("coach")
                .join(BACKUPS_DIR_NAME)
                .join(MIGRATION_V3_BACKUP_NAME)
                .exists());
        }

        // Cancel on v2->v3 leaves v2 untouched and next request migrates to v3.
        for fault in [
            MigrationFault::CancelBeforeBackup,
            MigrationFault::CancelBeforeMigration,
        ] {
            let dir = tempfile::tempdir().unwrap();
            let db_path = create_v2_notebook_with_entry_and_game_note(
                &dir,
                "Cancel v2",
                &format!("{:064x}", 103),
            );
            let store = make_store(&dir, true, MAX_ENTRIES);
            store.set_migration_fault(Some(fault));
            assert_eq!(
                store.get_training_plan().await,
                Err(NotebookError::Cancelled)
            );
            assert_eq!(read_user_version(&db_path), SCHEMA_VERSION_V2);
            let state = store.get_training_plan().await.unwrap();
            assert!(state.plan.is_none());
            assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
        }

        // Fault on step 2->3 during a 1->2->3 migration leaves the file at version 2.
        {
            let dir = tempfile::tempdir().unwrap();
            let db_path = create_v1_notebook_with_entry(&dir, "Chain v1->v2->v3 fail at v3");
            let store = make_store(&dir, true, MAX_ENTRIES);
            store.set_migration_fault_for_step(SCHEMA_VERSION_V3, MigrationFault::FailMigrationSql);
            assert_eq!(
                store.get_training_plan().await,
                Err(NotebookError::Unavailable)
            );
            assert_eq!(read_user_version(&db_path), SCHEMA_VERSION_V2);
            let backups_dir = dir.path().join("coach").join(BACKUPS_DIR_NAME);
            assert!(backups_dir.join(MIGRATION_V2_BACKUP_NAME).exists());
            assert!(backups_dir.join(MIGRATION_V3_BACKUP_NAME).exists());
        }
    }

    #[tokio::test]
    async fn corrupt_v2_file_stays_damaged_untouched_and_not_migrated() {
        let dir = tempfile::tempdir().unwrap();
        let coach_dir = dir.path().join("coach");
        fs::create_dir_all(&coach_dir).unwrap();
        let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
        {
            let conn = Connection::open(&db_path).unwrap();
            // Version 2 but missing required v2 tables -> damaged, untouched, not copied.
            conn.execute_batch("PRAGMA user_version = 2; CREATE TABLE Entries(Id TEXT);")
                .unwrap();
        }
        let original = fs::read(&db_path).unwrap();

        let store = make_store(&dir, true, MAX_ENTRIES);
        assert_eq!(store.get_training_plan().await, Err(NotebookError::Damaged));
        assert_eq!(fs::read(&db_path).unwrap(), original);
        assert!(!coach_dir
            .join(BACKUPS_DIR_NAME)
            .join(MIGRATION_V3_BACKUP_NAME)
            .exists());
    }

    #[tokio::test]
    async fn v2_daily_backup_can_be_restored_and_migrated_on_next_open() {
        let dir = tempfile::tempdir().unwrap();
        let coach_dir = dir.path().join("coach");
        let backups_dir = coach_dir.join(BACKUPS_DIR_NAME);
        fs::create_dir_all(&backups_dir).unwrap();

        let backup_path = backups_dir.join("notebook-20261127.db3");
        {
            let conn = Connection::open(&backup_path).unwrap();
            conn.execute_batch(&notebook_v2_schema_sql()).unwrap();
            conn.execute(
                "INSERT INTO Entries ( \
                    Id, Kind, Title, Body, GroupName, Source, InFocus, Archived, \
                    PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt \
                 ) VALUES ('p-v2-bak', 'principle', 'From v2 backup', '', NULL, NULL, 0, 0, NULL, NULL, NULL, 'from v2 backup', 1000, 1000)",
                [],
            )
            .unwrap();
        }

        let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
        fs::write(&db_path, b"corrupt bytes").unwrap();

        let store = make_store(&dir, true, MAX_ENTRIES);
        assert_eq!(store.get_training_plan().await, Err(NotebookError::Damaged));

        let status = store.damaged_status().await.unwrap();
        assert_eq!(status.restorable_backup_date.as_deref(), Some("2026-11-27"));

        store.restore_backup().await.unwrap();
        assert_eq!(read_user_version(&db_path), SCHEMA_VERSION_V2);

        let listed = store
            .list_entries(default_query(NotebookEntryKind::Principle))
            .await
            .unwrap();
        assert_eq!(listed.entries.len(), 1);
        assert_eq!(listed.entries[0].title, "From v2 backup");
        assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
    }

    #[test]
    fn validate_calendar_date_checks_real_dates_and_year_bounds() {
        assert_eq!(validate_calendar_date("1970-01-01").unwrap(), "1970-01-01");
        assert_eq!(validate_calendar_date("2024-02-29").unwrap(), "2024-02-29");
        assert_eq!(validate_calendar_date("2199-12-31").unwrap(), "2199-12-31");
        for bad in [
            "",
            "2026-2-01",
            "2026/02/01",
            "1969-12-31",
            "2200-01-01",
            "2026-02-29",
            "2026-04-31",
            "2026-00-10",
            "2026-13-01",
            "2026-01-00",
            "2026-01-32",
            "2026-01-01T00:00:00",
        ] {
            assert_eq!(
                validate_calendar_date(bad),
                Err(NotebookError::InvalidInput),
                "expected {bad:?} to be rejected"
            );
        }
    }

    #[tokio::test]
    async fn training_plan_save_load_and_dismiss_setup() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);

        let initial = store.get_training_plan().await.unwrap();
        assert!(initial.plan.is_none());
        assert!(!initial.setup_dismissed);

        store.dismiss_training_setup().await.unwrap();
        let dismissed = store.get_training_plan().await.unwrap();
        assert!(dismissed.plan.is_none());
        assert!(dismissed.setup_dismissed);

        // Reopen on a new store instance and verify dismissal persisted.
        store.shutdown().await;
        let store2 = make_store(&dir, true, MAX_ENTRIES);
        let reopened = store2.get_training_plan().await.unwrap();
        assert!(reopened.plan.is_none());
        assert!(reopened.setup_dismissed);

        let saved = store2
            .save_training_plan(
                SaveTrainingPlanInput {
                    goal: "Reach 1800 FIDE".into(),
                    note: "Rest on Sundays.".into(),
                    first_weekday: 7,
                    areas: vec![
                        SaveTrainingAreaInput {
                            id: None,
                            name: "  Tactics  ".into(),
                            weekly_target_minutes: Some(90),
                        },
                        SaveTrainingAreaInput {
                            id: None,
                            name: "Endgames".into(),
                            weekly_target_minutes: None,
                        },
                    ],
                    weekly_questions: vec!["What went well?".into()],
                    monthly_questions: vec!["What improved?".into(), "Focus next month?".into()],
                },
                EditBase::Replace,
            )
            .await
            .unwrap();

        assert_eq!(saved.goal, "Reach 1800 FIDE");
        assert_eq!(saved.note, "Rest on Sundays.");
        assert_eq!(saved.first_weekday, 7);
        assert_eq!(saved.areas.len(), 2);
        assert_eq!(saved.areas[0].name, "Tactics");
        assert_eq!(saved.areas[0].weekly_target_minutes, Some(90));
        assert_eq!(saved.areas[1].name, "Endgames");
        assert_eq!(saved.areas[1].weekly_target_minutes, None);
        assert_eq!(saved.weekly_questions.len(), 1);
        assert_eq!(saved.monthly_questions.len(), 2);

        let loaded = store2.get_training_plan().await.unwrap().plan.unwrap();
        assert_eq!(loaded, saved);
    }

    #[tokio::test]
    async fn training_areas_rename_swap_duplicate_and_remove_clears_notes_and_materials() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);

        let plan1 = store
            .save_training_plan(
                SaveTrainingPlanInput {
                    goal: String::new(),
                    note: String::new(),
                    first_weekday: 1,
                    areas: vec![
                        SaveTrainingAreaInput {
                            id: None,
                            name: "Tactics".into(),
                            weekly_target_minutes: Some(60),
                        },
                        SaveTrainingAreaInput {
                            id: None,
                            name: "Endgames".into(),
                            weekly_target_minutes: Some(45),
                        },
                    ],
                    weekly_questions: vec![],
                    monthly_questions: vec![],
                },
                EditBase::Replace,
            )
            .await
            .unwrap();
        let tactics_id = plan1.areas[0].id.clone();
        let endgames_id = plan1.areas[1].id.clone();

        // Create a material and a session note linked to each area.
        let mat_tactics = store
            .create_material(CreateTrainingMaterialInput {
                title: "Woodpecker".into(),
                kind: Some("Book".into()),
                area_id: Some(tactics_id.clone()),
                location: None,
                note: String::new(),
                source: None,
                series: None,
                status: None,
            })
            .await
            .unwrap();
        let mat_endgames = store
            .create_material(CreateTrainingMaterialInput {
                title: "100 Endgames".into(),
                kind: Some("Book".into()),
                area_id: Some(endgames_id.clone()),
                location: None,
                note: String::new(),
                source: None,
                series: None,
                status: None,
            })
            .await
            .unwrap();

        // Insert two session notes directly into TrainingSessionNotes (table created in phase 1).
        let db_path = dir.path().join("coach").join(NOTEBOOK_FILE_NAME);
        store.shutdown().await;
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute(
                "INSERT INTO TrainingSessionNotes (Id, Date, Minutes, AreaId, MaterialId, Text, CreatedAt, UpdatedAt) \
                 VALUES ('sn-1', '2026-11-28', 30, ?1, ?2, 'Puzzles', 1000, 1000)",
                params![&tactics_id, &mat_tactics.id],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO TrainingSessionNotes (Id, Date, Minutes, AreaId, MaterialId, Text, CreatedAt, UpdatedAt) \
                 VALUES ('sn-2', '2026-11-28', 45, ?1, ?2, 'Rook endings', 1000, 1000)",
                params![&endgames_id, &mat_endgames.id],
            )
            .unwrap();
        }

        let store = make_store(&dir, true, MAX_ENTRIES);

        // Duplicate name without regard to case is refused.
        assert_eq!(
            store
                .save_training_plan(
                    SaveTrainingPlanInput {
                        goal: String::new(),
                        note: String::new(),
                        first_weekday: 1,
                        areas: vec![
                            SaveTrainingAreaInput {
                                id: Some(tactics_id.clone()),
                                name: "Tactics".into(),
                                weekly_target_minutes: None,
                            },
                            SaveTrainingAreaInput {
                                id: None,
                                name: "tactics".into(),
                                weekly_target_minutes: None,
                            },
                        ],
                        weekly_questions: vec![],
                        monthly_questions: vec![],
                    },
                    EditBase::Replace
                )
                .await,
            Err(NotebookError::InvalidInput)
        );

        // Unknown area id is refused.
        assert_eq!(
            store
                .save_training_plan(
                    SaveTrainingPlanInput {
                        goal: String::new(),
                        note: String::new(),
                        first_weekday: 1,
                        areas: vec![SaveTrainingAreaInput {
                            id: Some("does-not-exist".into()),
                            name: "Ghost".into(),
                            weekly_target_minutes: None,
                        }],
                        weekly_questions: vec![],
                        monthly_questions: vec![],
                    },
                    EditBase::Replace
                )
                .await,
            Err(NotebookError::InvalidInput)
        );

        // Rename tactics_id to the old temporary pattern of endgames_id to prove the two-phase
        // placeholder lies outside the valid name domain and never collides.
        let old_tmp_pattern = format!("__tmp_{endgames_id}");
        let plan_with_pattern = store
            .save_training_plan(
                SaveTrainingPlanInput {
                    goal: String::new(),
                    note: String::new(),
                    first_weekday: 1,
                    areas: vec![
                        SaveTrainingAreaInput {
                            id: Some(tactics_id.clone()),
                            name: old_tmp_pattern.clone(),
                            weekly_target_minutes: Some(60),
                        },
                        SaveTrainingAreaInput {
                            id: Some(endgames_id.clone()),
                            name: "Endgames".into(),
                            weekly_target_minutes: Some(45),
                        },
                    ],
                    weekly_questions: vec![],
                    monthly_questions: vec![],
                },
                EditBase::Replace,
            )
            .await
            .unwrap();
        assert_eq!(plan_with_pattern.areas[0].id, tactics_id);
        assert_eq!(plan_with_pattern.areas[0].name, old_tmp_pattern);
        assert_eq!(plan_with_pattern.areas[1].id, endgames_id);

        // Rename tactics_id to "Calculation", add a new area named "Tactics" (its old name),
        // and remove endgames_id in one transaction.
        let plan2 = store
            .save_training_plan(
                SaveTrainingPlanInput {
                    goal: String::new(),
                    note: String::new(),
                    first_weekday: 1,
                    areas: vec![
                        SaveTrainingAreaInput {
                            id: Some(tactics_id.clone()),
                            name: "Calculation".into(),
                            weekly_target_minutes: Some(90),
                        },
                        SaveTrainingAreaInput {
                            id: None,
                            name: "Tactics".into(),
                            weekly_target_minutes: Some(30),
                        },
                    ],
                    weekly_questions: vec![],
                    monthly_questions: vec![],
                },
                EditBase::Replace,
            )
            .await
            .unwrap();
        assert_eq!(plan2.areas.len(), 2);
        assert_eq!(plan2.areas[0].id, tactics_id);
        assert_eq!(plan2.areas[0].name, "Calculation");
        assert_ne!(plan2.areas[1].id, tactics_id);
        assert_eq!(plan2.areas[1].name, "Tactics");

        // Material for kept area still points to tactics_id; removed area's material lost its area.
        let mats = store
            .list_materials(TrainingMaterialListQuery {
                include_completed: true,
                limit: 100,
                offset: 0,
            })
            .await
            .unwrap();
        let m1 = mats
            .materials
            .iter()
            .find(|m| m.id == mat_tactics.id)
            .unwrap();
        let m2 = mats
            .materials
            .iter()
            .find(|m| m.id == mat_endgames.id)
            .unwrap();
        assert_eq!(m1.area_id.as_deref(), Some(tactics_id.as_str()));
        assert_eq!(m2.area_id, None);

        // Session note for kept area still points to tactics_id; removed area's session note lost its area.
        store.shutdown().await;
        let conn = Connection::open(&db_path).unwrap();
        let sn1_area: Option<String> = conn
            .query_row(
                "SELECT AreaId FROM TrainingSessionNotes WHERE Id = 'sn-1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let sn2_area: Option<String> = conn
            .query_row(
                "SELECT AreaId FROM TrainingSessionNotes WHERE Id = 'sn-2'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(sn1_area.as_deref(), Some(tactics_id.as_str()));
        assert_eq!(sn2_area, None);
    }

    #[tokio::test]
    async fn training_plan_bounds_refused() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);

        let base = || SaveTrainingPlanInput {
            goal: String::new(),
            note: String::new(),
            first_weekday: 1,
            areas: vec![],
            weekly_questions: vec![],
            monthly_questions: vec![],
        };

        let mut over_goal = base();
        over_goal.goal = "a".repeat(MAX_PLAN_GOAL_BYTES + 1);
        assert_eq!(
            store.save_training_plan(over_goal, EditBase::Replace).await,
            Err(NotebookError::InvalidInput)
        );

        let mut nul_goal = base();
        nul_goal.goal = "ok\0bad".into();
        assert_eq!(
            store.save_training_plan(nul_goal, EditBase::Replace).await,
            Err(NotebookError::InvalidInput)
        );

        let mut over_note = base();
        over_note.note = "b".repeat(MAX_PLAN_NOTE_BYTES + 1);
        assert_eq!(
            store.save_training_plan(over_note, EditBase::Replace).await,
            Err(NotebookError::InvalidInput)
        );

        for bad_day in [0u8, 8u8] {
            let mut bad = base();
            bad.first_weekday = bad_day;
            assert_eq!(
                store.save_training_plan(bad, EditBase::Replace).await,
                Err(NotebookError::InvalidInput)
            );
        }

        let mut too_many_areas = base();
        for i in 0..=MAX_TRAINING_AREAS {
            too_many_areas.areas.push(SaveTrainingAreaInput {
                id: None,
                name: format!("Area {i}"),
                weekly_target_minutes: None,
            });
        }
        assert_eq!(
            store
                .save_training_plan(too_many_areas, EditBase::Replace)
                .await,
            Err(NotebookError::InvalidInput)
        );

        let mut over_target = base();
        over_target.areas.push(SaveTrainingAreaInput {
            id: None,
            name: "Tactics".into(),
            weekly_target_minutes: Some(MAX_WEEKLY_TARGET_MINUTES + 1),
        });
        assert_eq!(
            store
                .save_training_plan(over_target, EditBase::Replace)
                .await,
            Err(NotebookError::InvalidInput)
        );

        let mut long_area = base();
        long_area.areas.push(SaveTrainingAreaInput {
            id: None,
            name: "x".repeat(MAX_TRAINING_AREA_NAME_CHARS + 1),
            weekly_target_minutes: None,
        });
        assert_eq!(
            store.save_training_plan(long_area, EditBase::Replace).await,
            Err(NotebookError::InvalidInput)
        );

        let mut too_many_wq = base();
        too_many_wq.weekly_questions = (0..=MAX_REVIEW_QUESTIONS_PER_PERIOD)
            .map(|i| format!("Q{i}"))
            .collect();
        assert_eq!(
            store
                .save_training_plan(too_many_wq, EditBase::Replace)
                .await,
            Err(NotebookError::InvalidInput)
        );

        let mut too_many_mq = base();
        too_many_mq.monthly_questions = (0..=MAX_REVIEW_QUESTIONS_PER_PERIOD)
            .map(|i| format!("M{i}"))
            .collect();
        assert_eq!(
            store
                .save_training_plan(too_many_mq, EditBase::Replace)
                .await,
            Err(NotebookError::InvalidInput)
        );

        let mut long_q = base();
        long_q.weekly_questions = vec!["?".repeat(MAX_REVIEW_QUESTION_CHARS + 1)];
        assert_eq!(
            store.save_training_plan(long_q, EditBase::Replace).await,
            Err(NotebookError::InvalidInput)
        );
    }

    #[tokio::test]
    async fn training_materials_crud_finish_reopen_delete_clears_session_notes() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);

        let plan = store
            .save_training_plan(
                SaveTrainingPlanInput {
                    goal: String::new(),
                    note: String::new(),
                    first_weekday: 1,
                    areas: vec![SaveTrainingAreaInput {
                        id: None,
                        name: "Openings".into(),
                        weekly_target_minutes: None,
                    }],
                    weekly_questions: vec![],
                    monthly_questions: vec![],
                },
                EditBase::Replace,
            )
            .await
            .unwrap();
        let area_id = plan.areas[0].id.clone();

        let created = store
            .create_material(CreateTrainingMaterialInput {
                title: "  Sicilian Najdorf  ".into(),
                kind: Some("  Course  ".into()),
                area_id: Some(area_id.clone()),
                location: Some("https://example.com/najdorf".into()),
                note: "Chapter 1–3".into(),
                source: None,
                series: None,
                status: None,
            })
            .await
            .unwrap();
        assert_eq!(created.title, "Sicilian Najdorf");
        assert_eq!(created.kind.as_deref(), Some("Course"));
        assert_eq!(created.area_id.as_deref(), Some(area_id.as_str()));
        assert_eq!(
            created.location.as_deref(),
            Some("https://example.com/najdorf")
        );
        assert_eq!(created.status, None);

        let updated = store
            .update_material(
                UpdateTrainingMaterialInput {
                    id: created.id.clone(),
                    title: "Sicilian Najdorf 2nd ed".into(),
                    kind: Some("Book".into()),
                    area_id: None,
                    location: Some("Shelf 2".into()),
                    note: "Updated note".into(),
                    source: None,
                    series: None,
                    status: None,
                },
                EditBase::Replace,
            )
            .await
            .unwrap();
        assert_eq!(updated.title, "Sicilian Najdorf 2nd ed");
        assert_eq!(updated.kind.as_deref(), Some("Book"));
        assert_eq!(updated.area_id, None);
        assert_eq!(updated.location.as_deref(), Some("Shelf 2"));

        // Updating a missing material returns NotFound; unknown area_id returns InvalidInput
        // and leaves the existing material unchanged.
        assert_eq!(
            store
                .update_material(
                    UpdateTrainingMaterialInput {
                        id: "missing-material".into(),
                        title: "Ghost".into(),
                        kind: None,
                        area_id: None,
                        location: None,
                        note: String::new(),
                        source: None,
                        series: None,
                        status: None,
                    },
                    EditBase::Replace
                )
                .await,
            Err(NotebookError::NotFound)
        );
        assert_eq!(
            store
                .update_material(
                    UpdateTrainingMaterialInput {
                        id: created.id.clone(),
                        title: "Should not save".into(),
                        kind: None,
                        area_id: Some("unknown-area".into()),
                        location: None,
                        note: String::new(),
                        source: None,
                        series: None,
                        status: None,
                    },
                    EditBase::Replace
                )
                .await,
            Err(NotebookError::InvalidInput)
        );
        let unchanged = store
            .list_materials(TrainingMaterialListQuery {
                include_completed: true,
                limit: 100,
                offset: 0,
            })
            .await
            .unwrap();
        assert_eq!(unchanged.materials.len(), 1);
        assert_eq!(unchanged.materials[0].title, "Sicilian Najdorf 2nd ed");

        let finished = store
            .set_material_status(created.id.clone(), Some(TrainingMaterialStatus::Completed))
            .await
            .unwrap();
        assert_eq!(finished.status, Some(TrainingMaterialStatus::Completed));

        let active_only = store
            .list_materials(TrainingMaterialListQuery {
                include_completed: false,
                limit: 100,
                offset: 0,
            })
            .await
            .unwrap();
        assert_eq!(active_only.total, 0);
        assert_eq!(active_only.kinds, vec!["Book".to_string()]);
        assert_eq!(active_only.areas.len(), 1);

        let reopened = store
            .set_material_status(created.id.clone(), None)
            .await
            .unwrap();
        assert_eq!(reopened.status, None);

        // Link a session note to this material, then delete the material and verify MaterialId is cleared.
        let db_path = dir.path().join("coach").join(NOTEBOOK_FILE_NAME);
        store.shutdown().await;
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute(
                "INSERT INTO TrainingSessionNotes (Id, Date, Minutes, AreaId, MaterialId, Text, CreatedAt, UpdatedAt) \
                 VALUES ('sn-mat', '2026-11-28', 25, NULL, ?1, 'Lines', 1000, 1000)",
                [&created.id],
            )
            .unwrap();
        }

        let store = make_store(&dir, true, MAX_ENTRIES);
        store.delete_material(created.id.clone()).await.unwrap();
        assert_eq!(
            store.delete_material(created.id.clone()).await,
            Err(NotebookError::NotFound)
        );
        assert_eq!(
            store
                .set_material_status("missing-id".into(), Some(TrainingMaterialStatus::Completed))
                .await,
            Err(NotebookError::NotFound)
        );

        store.shutdown().await;
        let conn = Connection::open(&db_path).unwrap();
        let mat_ref: Option<String> = conn
            .query_row(
                "SELECT MaterialId FROM TrainingSessionNotes WHERE Id = 'sn-mat'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(mat_ref, None);
    }

    #[tokio::test]
    async fn training_materials_paging_order_bounds_and_full_limit() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, 3);

        let m1 = store
            .create_material(CreateTrainingMaterialInput {
                title: "First".into(),
                kind: Some("Book".into()),
                area_id: None,
                location: None,
                note: String::new(),
                source: None,
                series: None,
                status: None,
            })
            .await
            .unwrap();
        let m2 = store
            .create_material(CreateTrainingMaterialInput {
                title: "Second".into(),
                kind: Some("Course".into()),
                area_id: None,
                location: None,
                note: String::new(),
                source: None,
                series: None,
                status: None,
            })
            .await
            .unwrap();
        let m3 = store
            .create_material(CreateTrainingMaterialInput {
                title: "Third".into(),
                kind: Some("Book".into()),
                area_id: None,
                location: None,
                note: String::new(),
                source: None,
                series: None,
                status: None,
            })
            .await
            .unwrap();

        // Full limit (3 in test config) refused with Full.
        assert_eq!(
            store
                .create_material(CreateTrainingMaterialInput {
                    title: "Fourth".into(),
                    kind: None,
                    area_id: None,
                    location: None,
                    note: String::new(),
                    source: None,
                    series: None,
                    status: None,
                })
                .await,
            Err(NotebookError::Full)
        );

        // A completed m2 comes after the others (m3, m1 newest first).
        store
            .set_material_status(m2.id.clone(), Some(TrainingMaterialStatus::Completed))
            .await
            .unwrap();

        let page1 = store
            .list_materials(TrainingMaterialListQuery {
                include_completed: true,
                limit: 2,
                offset: 0,
            })
            .await
            .unwrap();
        assert_eq!(page1.total, 3);
        assert_eq!(page1.materials.len(), 2);
        assert_eq!(page1.materials[0].id, m3.id);
        assert_eq!(page1.materials[1].id, m1.id);

        let page2 = store
            .list_materials(TrainingMaterialListQuery {
                include_completed: true,
                limit: 2,
                offset: 2,
            })
            .await
            .unwrap();
        assert_eq!(page2.materials.len(), 1);
        assert_eq!(page2.materials[0].id, m2.id);

        // Bounds checks on list limit and material fields.
        for bad_limit in [0, MAX_TRAINING_PAGE_LIMIT + 1] {
            assert_eq!(
                store
                    .list_materials(TrainingMaterialListQuery {
                        include_completed: false,
                        limit: bad_limit,
                        offset: 0,
                    })
                    .await,
                Err(NotebookError::InvalidInput)
            );
        }
        assert_eq!(
            store
                .create_material(CreateTrainingMaterialInput {
                    title: "   ".into(),
                    kind: None,
                    area_id: None,
                    location: None,
                    note: String::new(),
                    source: None,
                    series: None,
                    status: None,
                })
                .await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store
                .create_material(CreateTrainingMaterialInput {
                    title: "t".repeat(MAX_MATERIAL_TITLE_CHARS + 1),
                    kind: None,
                    area_id: None,
                    location: None,
                    note: String::new(),
                    source: None,
                    series: None,
                    status: None,
                })
                .await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store
                .create_material(CreateTrainingMaterialInput {
                    title: "Valid".into(),
                    kind: Some("k".repeat(MAX_MATERIAL_KIND_CHARS + 1)),
                    area_id: None,
                    location: None,
                    note: String::new(),
                    source: None,
                    series: None,
                    status: None,
                })
                .await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store
                .create_material(CreateTrainingMaterialInput {
                    title: "Valid".into(),
                    kind: None,
                    area_id: None,
                    location: Some("l".repeat(MAX_MATERIAL_LOCATION_CHARS + 1)),
                    note: String::new(),
                    source: None,
                    series: None,
                    status: None,
                })
                .await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store
                .create_material(CreateTrainingMaterialInput {
                    title: "Valid".into(),
                    kind: None,
                    area_id: None,
                    location: None,
                    note: "n".repeat(MAX_MATERIAL_NOTE_BYTES + 1),
                    source: None,
                    series: None,
                    status: None,
                })
                .await,
            Err(NotebookError::InvalidInput)
        );
        // Unknown area_id refused (delete m3 first so Full doesn't mask InvalidInput).
        store.delete_material(m3.id).await.unwrap();
        assert_eq!(
            store
                .create_material(CreateTrainingMaterialInput {
                    title: "Valid".into(),
                    kind: None,
                    area_id: Some("missing-area".into()),
                    location: None,
                    note: String::new(),
                    source: None,
                    series: None,
                    status: None,
                })
                .await,
            Err(NotebookError::InvalidInput)
        );
    }

    #[tokio::test]
    async fn session_notes_crud_paging_order_bounds_and_minutes_summary() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, 4);

        let plan = store
            .save_training_plan(
                SaveTrainingPlanInput {
                    goal: String::new(),
                    note: String::new(),
                    first_weekday: 1,
                    areas: vec![
                        SaveTrainingAreaInput {
                            id: None,
                            name: "Tactics".into(),
                            weekly_target_minutes: Some(90),
                        },
                        SaveTrainingAreaInput {
                            id: None,
                            name: "Endgames".into(),
                            weekly_target_minutes: Some(60),
                        },
                    ],
                    weekly_questions: vec![],
                    monthly_questions: vec![],
                },
                EditBase::Replace,
            )
            .await
            .unwrap();
        let tactics_id = plan.areas[0].id.clone();
        let endgames_id = plan.areas[1].id.clone();

        let mat = store
            .create_material(CreateTrainingMaterialInput {
                title: "Woodpecker".into(),
                kind: Some("Book".into()),
                area_id: Some(tactics_id.clone()),
                location: None,
                note: String::new(),
                source: None,
                series: None,
                status: None,
            })
            .await
            .unwrap();

        // Create 4 session notes across dates (fills max_session_notes = 4).
        let n1 = store
            .create_session_note(CreateTrainingSessionNoteInput {
                date: "2026-11-24".into(),
                minutes: 45,
                area_id: Some(tactics_id.clone()),
                material_id: Some(mat.id.clone()),
                text: "Cycle 1 set A".into(),
            })
            .await
            .unwrap();
        assert_eq!(n1.area_name.as_deref(), Some("Tactics"));
        assert_eq!(n1.material_title.as_deref(), Some("Woodpecker"));

        let n2 = store
            .create_session_note(CreateTrainingSessionNoteInput {
                date: "2026-11-26".into(),
                minutes: 30,
                area_id: Some(endgames_id.clone()),
                material_id: None,
                text: "Lucena drill".into(),
            })
            .await
            .unwrap();

        // Same date as n2, newer CreatedAt -> sorts before n2.
        let n3 = store
            .create_session_note(CreateTrainingSessionNoteInput {
                date: "2026-11-26".into(),
                minutes: 25,
                area_id: None,
                material_id: None,
                text: "Casual blitz review".into(),
            })
            .await
            .unwrap();

        // Outside the week 2026-11-23..2026-11-29.
        let n4 = store
            .create_session_note(CreateTrainingSessionNoteInput {
                date: "2026-11-22".into(),
                minutes: 60,
                area_id: Some(tactics_id.clone()),
                material_id: None,
                text: "Earlier week".into(),
            })
            .await
            .unwrap();

        // Capacity limit reached -> Full.
        assert_eq!(
            store
                .create_session_note(CreateTrainingSessionNoteInput {
                    date: "2026-11-27".into(),
                    minutes: 15,
                    area_id: None,
                    material_id: None,
                    text: String::new(),
                })
                .await,
            Err(NotebookError::Full)
        );

        // Paging and newest-first order without date filter.
        let page1 = store
            .list_session_notes(TrainingSessionNoteListQuery {
                start_date: None,
                end_date: None,
                limit: 2,
                offset: 0,
            })
            .await
            .unwrap();
        assert_eq!(page1.total, 4);
        assert_eq!(
            page1
                .notes
                .iter()
                .map(|n| n.id.as_str())
                .collect::<Vec<_>>(),
            vec![n3.id.as_str(), n2.id.as_str()]
        );

        let page2 = store
            .list_session_notes(TrainingSessionNoteListQuery {
                start_date: None,
                end_date: None,
                limit: 2,
                offset: 2,
            })
            .await
            .unwrap();
        assert_eq!(page2.total, 4);
        assert_eq!(
            page2
                .notes
                .iter()
                .map(|n| n.id.as_str())
                .collect::<Vec<_>>(),
            vec![n1.id.as_str(), n4.id.as_str()]
        );

        // Date-range filtered list.
        let week_list = store
            .list_session_notes(TrainingSessionNoteListQuery {
                start_date: Some("2026-11-23".into()),
                end_date: Some("2026-11-29".into()),
                limit: MAX_TRAINING_PAGE_LIMIT,
                offset: 0,
            })
            .await
            .unwrap();
        assert_eq!(week_list.total, 3);
        assert_eq!(
            week_list
                .notes
                .iter()
                .map(|n| n.id.as_str())
                .collect::<Vec<_>>(),
            vec![n3.id.as_str(), n2.id.as_str(), n1.id.as_str()]
        );

        // Minutes summary for the week (excludes n4 on 2026-11-22).
        let summary = store
            .training_minutes_summary(TrainingMinutesSummaryQuery {
                start_date: "2026-11-23".into(),
                end_date: "2026-11-29".into(),
            })
            .await
            .unwrap();
        assert_eq!(summary.total_minutes, 100);
        assert_eq!(summary.without_area_minutes, 25);
        assert_eq!(summary.session_count, 3);
        assert_eq!(summary.by_area.len(), 2);
        let tactics_sum = summary
            .by_area
            .iter()
            .find(|a| a.area_id == tactics_id)
            .map(|a| a.minutes);
        let endgames_sum = summary
            .by_area
            .iter()
            .find(|a| a.area_id == endgames_id)
            .map(|a| a.minutes);
        assert_eq!(tactics_sum, Some(45));
        assert_eq!(endgames_sum, Some(30));

        // Empty range returns zeros.
        let empty_summary = store
            .training_minutes_summary(TrainingMinutesSummaryQuery {
                start_date: "2026-12-01".into(),
                end_date: "2026-12-07".into(),
            })
            .await
            .unwrap();
        assert_eq!(empty_summary.total_minutes, 0);
        assert_eq!(empty_summary.without_area_minutes, 0);
        assert_eq!(empty_summary.session_count, 0);
        assert!(empty_summary.by_area.is_empty());

        // Update n2 -> move to tactics, change minutes and text.
        let updated = store
            .update_session_note(
                UpdateTrainingSessionNoteInput {
                    id: n2.id.clone(),
                    date: "2026-11-25".into(),
                    minutes: 50,
                    area_id: Some(tactics_id.clone()),
                    material_id: None,
                    text: "Updated note".into(),
                },
                EditBase::Replace,
            )
            .await
            .unwrap();
        assert_eq!(updated.date, "2026-11-25");
        assert_eq!(updated.minutes, 50);
        assert_eq!(updated.area_id.as_deref(), Some(tactics_id.as_str()));
        assert_eq!(updated.text, "Updated note");

        let summary_after_update = store
            .training_minutes_summary(TrainingMinutesSummaryQuery {
                start_date: "2026-11-23".into(),
                end_date: "2026-11-29".into(),
            })
            .await
            .unwrap();
        assert_eq!(summary_after_update.total_minutes, 120);
        assert_eq!(summary_after_update.by_area.len(), 1);
        assert_eq!(summary_after_update.by_area[0].area_id, tactics_id);
        assert_eq!(summary_after_update.by_area[0].minutes, 95);

        // Delete n4 and verify NotFound on second delete and update.
        store.delete_session_note(n4.id.clone()).await.unwrap();
        assert_eq!(
            store.delete_session_note(n4.id.clone()).await,
            Err(NotebookError::NotFound)
        );
        assert_eq!(
            store
                .update_session_note(
                    UpdateTrainingSessionNoteInput {
                        id: n4.id,
                        date: "2026-11-25".into(),
                        minutes: 10,
                        area_id: None,
                        material_id: None,
                        text: String::new(),
                    },
                    EditBase::Replace
                )
                .await,
            Err(NotebookError::NotFound)
        );

        // Validation refusals: bounds, dates, unknown ids, bad page limits, inverted ranges.
        assert_eq!(
            store
                .create_session_note(CreateTrainingSessionNoteInput {
                    date: "2026-02-29".into(),
                    minutes: 30,
                    area_id: None,
                    material_id: None,
                    text: String::new(),
                })
                .await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store
                .create_session_note(CreateTrainingSessionNoteInput {
                    date: "2026-11-27".into(),
                    minutes: 0,
                    area_id: None,
                    material_id: None,
                    text: String::new(),
                })
                .await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store
                .create_session_note(CreateTrainingSessionNoteInput {
                    date: "2026-11-27".into(),
                    minutes: MAX_SESSION_MINUTES + 1,
                    area_id: None,
                    material_id: None,
                    text: String::new(),
                })
                .await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store
                .create_session_note(CreateTrainingSessionNoteInput {
                    date: "2026-11-27".into(),
                    minutes: 15,
                    area_id: None,
                    material_id: None,
                    text: "x".repeat(MAX_SESSION_TEXT_BYTES + 1),
                })
                .await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store
                .create_session_note(CreateTrainingSessionNoteInput {
                    date: "2026-11-27".into(),
                    minutes: 15,
                    area_id: None,
                    material_id: None,
                    text: "bad\0text".into(),
                })
                .await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store
                .create_session_note(CreateTrainingSessionNoteInput {
                    date: "2026-11-27".into(),
                    minutes: 15,
                    area_id: Some("missing-area".into()),
                    material_id: None,
                    text: String::new(),
                })
                .await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store
                .create_session_note(CreateTrainingSessionNoteInput {
                    date: "2026-11-27".into(),
                    minutes: 15,
                    area_id: None,
                    material_id: Some("missing-material".into()),
                    text: String::new(),
                })
                .await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store
                .list_session_notes(TrainingSessionNoteListQuery {
                    start_date: None,
                    end_date: None,
                    limit: 0,
                    offset: 0,
                })
                .await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store
                .list_session_notes(TrainingSessionNoteListQuery {
                    start_date: None,
                    end_date: None,
                    limit: MAX_TRAINING_PAGE_LIMIT + 1,
                    offset: 0,
                })
                .await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store
                .list_session_notes(TrainingSessionNoteListQuery {
                    start_date: Some("2026-11-29".into()),
                    end_date: Some("2026-11-23".into()),
                    limit: 10,
                    offset: 0,
                })
                .await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store
                .training_minutes_summary(TrainingMinutesSummaryQuery {
                    start_date: "2026-11-29".into(),
                    end_date: "2026-11-23".into(),
                })
                .await,
            Err(NotebookError::InvalidInput)
        );
    }

    #[tokio::test]
    async fn training_reviews_crud_duplicate_skip_paging_and_offer_facts() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, 100);

        // Initial offer facts: no plan, no reviews, no session notes.
        let facts0 = store
            .training_review_offer_facts(TrainingReviewOfferFactsQuery {
                week_start_date: "2026-11-16".into(),
                week_end_date: "2026-11-22".into(),
                month_start_date: "2026-10-01".into(),
                month_end_date: "2026-10-31".into(),
            })
            .await
            .unwrap();
        assert!(!facts0.plan_exists);
        assert_eq!(facts0.first_weekday, 1);
        assert_eq!(facts0.newest_weekly_end_date, None);
        assert_eq!(facts0.newest_monthly_end_date, None);
        assert!(!facts0.has_week_session_note);
        assert!(!facts0.has_month_session_note);

        // Add a session note in the week range.
        store
            .create_session_note(CreateTrainingSessionNoteInput {
                date: "2026-11-18".into(),
                minutes: 30,
                area_id: None,
                material_id: None,
                text: "Puzzles".into(),
            })
            .await
            .unwrap();

        let facts1 = store
            .training_review_offer_facts(TrainingReviewOfferFactsQuery {
                week_start_date: "2026-11-16".into(),
                week_end_date: "2026-11-22".into(),
                month_start_date: "2026-10-01".into(),
                month_end_date: "2026-10-31".into(),
            })
            .await
            .unwrap();
        assert!(facts1.has_week_session_note);
        assert!(!facts1.has_month_session_note);

        // Create a written weekly review.
        let stored_facts = r#"{"version":1,"training":{"status":"unavailable"},"ownGames":{"status":"unavailable"},"gameNotes":{"status":"unavailable"}}"#.to_string();
        let r1 = store
            .create_training_review(CreateTrainingReviewInput {
                period_kind: TrainingReviewPeriodKind::Week,
                start_date: "2026-11-16".into(),
                end_date: "2026-11-22".into(),
                answers: vec![TrainingReviewAnswer {
                    question: "What went well?".into(),
                    answer: "Consistent tactics".into(),
                    writer: NotebookEntryWriter::User,
                }],
                ratings: Vec::new(),
                facts_json: Some(stored_facts.clone()),
            })
            .await
            .unwrap();
        assert_eq!(r1.period_kind, TrainingReviewPeriodKind::Week);
        assert_eq!(r1.facts_json.as_deref(), Some(stored_facts.as_str()));

        // Second record for same kind & start_date is refused with InvalidInput and leaves first unchanged.
        assert_eq!(
            store
                .create_training_review(CreateTrainingReviewInput {
                    period_kind: TrainingReviewPeriodKind::Week,
                    start_date: "2026-11-16".into(),
                    end_date: "2026-11-22".into(),
                    answers: vec![TrainingReviewAnswer {
                        question: "Other".into(),
                        answer: "Overwrite attempt".into(),
                        writer: NotebookEntryWriter::User,
                    }],
                    ratings: Vec::new(),
                    facts_json: None,
                })
                .await,
            Err(NotebookError::InvalidInput)
        );
        let fetched = store.get_training_review(r1.id.clone()).await.unwrap();
        assert_eq!(fetched.answers[0].answer, "Consistent tactics");

        // Update keeps facts untouched while updating answers and ratings.
        let updated = store
            .update_training_review(
                UpdateTrainingReviewInput {
                    id: r1.id.clone(),
                    answers: vec![TrainingReviewAnswer {
                        question: "What went well?".into(),
                        answer: "Updated answer".into(),
                        writer: NotebookEntryWriter::User,
                    }],
                    ratings: Vec::new(),
                },
                EditBase::Replace,
            )
            .await
            .unwrap();
        assert_eq!(updated.answers[0].answer, "Updated answer");
        assert_eq!(updated.facts_json.as_deref(), Some(stored_facts.as_str()));

        // Skip a monthly review: does not appear in list_training_reviews, DOES update newest_monthly_end_date.
        store
            .skip_training_review(SkipTrainingReviewInput {
                period_kind: TrainingReviewPeriodKind::Month,
                start_date: "2026-10-01".into(),
                end_date: "2026-10-31".into(),
            })
            .await
            .unwrap();
        // Duplicate skip refused.
        assert_eq!(
            store
                .skip_training_review(SkipTrainingReviewInput {
                    period_kind: TrainingReviewPeriodKind::Month,
                    start_date: "2026-10-01".into(),
                    end_date: "2026-10-31".into(),
                })
                .await,
            Err(NotebookError::InvalidInput)
        );

        let facts2 = store
            .training_review_offer_facts(TrainingReviewOfferFactsQuery {
                week_start_date: "2026-11-16".into(),
                week_end_date: "2026-11-22".into(),
                month_start_date: "2026-10-01".into(),
                month_end_date: "2026-10-31".into(),
            })
            .await
            .unwrap();
        assert_eq!(facts2.newest_weekly_end_date.as_deref(), Some("2026-11-22"));
        assert_eq!(
            facts2.newest_monthly_end_date.as_deref(),
            Some("2026-10-31")
        );

        // Add a second written weekly review (newer) and verify paging & newest-first order.
        let r2 = store
            .create_training_review(CreateTrainingReviewInput {
                period_kind: TrainingReviewPeriodKind::Week,
                start_date: "2026-11-23".into(),
                end_date: "2026-11-29".into(),
                answers: Vec::new(),
                ratings: Vec::new(),
                facts_json: None,
            })
            .await
            .unwrap();

        let page1 = store
            .list_training_reviews(TrainingReviewListQuery {
                limit: 1,
                offset: 0,
            })
            .await
            .unwrap();
        assert_eq!(page1.total, 2);
        assert_eq!(page1.reviews.len(), 1);
        assert_eq!(page1.reviews[0].id, r2.id);

        let page2 = store
            .list_training_reviews(TrainingReviewListQuery {
                limit: 1,
                offset: 1,
            })
            .await
            .unwrap();
        assert_eq!(page2.reviews.len(), 1);
        assert_eq!(page2.reviews[0].id, r1.id);

        // Delete r1 and verify NotFound on second delete.
        store.delete_training_review(r1.id.clone()).await.unwrap();
        assert_eq!(
            store.delete_training_review(r1.id.clone()).await,
            Err(NotebookError::NotFound)
        );
        assert_eq!(
            store.get_training_review(r1.id).await,
            Err(NotebookError::NotFound)
        );
    }

    #[tokio::test]
    async fn training_reviews_bounds_capacity_and_earlier_monthly_ratings() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, 8);

        // Facts over 16 KiB refused.
        assert_eq!(
            store
                .create_training_review(CreateTrainingReviewInput {
                    period_kind: TrainingReviewPeriodKind::Week,
                    start_date: "2026-11-01".into(),
                    end_date: "2026-11-07".into(),
                    answers: Vec::new(),
                    ratings: Vec::new(),
                    facts_json: Some("x".repeat(MAX_REVIEW_FACTS_BYTES + 1)),
                })
                .await,
            Err(NotebookError::InvalidInput)
        );
        // Answer over 4 KiB refused.
        assert_eq!(
            store
                .create_training_review(CreateTrainingReviewInput {
                    period_kind: TrainingReviewPeriodKind::Week,
                    start_date: "2026-11-01".into(),
                    end_date: "2026-11-07".into(),
                    answers: vec![TrainingReviewAnswer {
                        question: "Q".into(),
                        answer: "a".repeat(MAX_REVIEW_ANSWER_BYTES + 1),
                        writer: NotebookEntryWriter::User,
                    }],
                    ratings: Vec::new(),
                    facts_json: None,
                })
                .await,
            Err(NotebookError::InvalidInput)
        );
        // Rating over 4,000 or > 6 lines refused.
        assert_eq!(
            store
                .create_training_review(CreateTrainingReviewInput {
                    period_kind: TrainingReviewPeriodKind::Month,
                    start_date: "2026-01-01".into(),
                    end_date: "2026-01-31".into(),
                    answers: Vec::new(),
                    ratings: vec![TrainingReviewRatingLine {
                        label: "Rapid".into(),
                        value: MAX_REVIEW_RATING_VALUE + 1,
                        writer: NotebookEntryWriter::User,
                    }],
                    facts_json: None,
                })
                .await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store
                .create_training_review(CreateTrainingReviewInput {
                    period_kind: TrainingReviewPeriodKind::Month,
                    start_date: "2026-01-01".into(),
                    end_date: "2026-01-31".into(),
                    answers: Vec::new(),
                    ratings: (0..=MAX_REVIEW_RATING_LINES)
                        .map(|i| TrainingReviewRatingLine {
                            label: format!("R{i}"),
                            value: 1500,
                            writer: NotebookEntryWriter::User,
                        })
                        .collect(),
                    facts_json: None,
                })
                .await,
            Err(NotebookError::InvalidInput)
        );

        // Create 7 monthly reviews + 1 skipped = 8 (hits max_reviews = 8).
        for month in 1..=7u32 {
            store
                .create_training_review(CreateTrainingReviewInput {
                    period_kind: TrainingReviewPeriodKind::Month,
                    start_date: format!("2026-{month:02}-01"),
                    end_date: format!("2026-{month:02}-28"),
                    answers: Vec::new(),
                    ratings: vec![TrainingReviewRatingLine {
                        label: "Lichess rapid".into(),
                        value: 1500 + month * 10,
                        writer: NotebookEntryWriter::User,
                    }],
                    facts_json: None,
                })
                .await
                .unwrap();
        }
        store
            .skip_training_review(SkipTrainingReviewInput {
                period_kind: TrainingReviewPeriodKind::Month,
                start_date: "2026-08-01".into(),
                end_date: "2026-08-31".into(),
            })
            .await
            .unwrap();

        // 9th review hits Full.
        assert_eq!(
            store
                .create_training_review(CreateTrainingReviewInput {
                    period_kind: TrainingReviewPeriodKind::Month,
                    start_date: "2026-09-01".into(),
                    end_date: "2026-09-30".into(),
                    answers: Vec::new(),
                    ratings: Vec::new(),
                    facts_json: None,
                })
                .await,
            Err(NotebookError::Full)
        );

        // Earlier monthly ratings before 2026-09-01 returns at most 6 newest written months (07 down to 02).
        let earlier = store
            .earlier_monthly_ratings("2026-09-01".into())
            .await
            .unwrap();
        assert_eq!(earlier.len(), 6);
        assert_eq!(earlier[0].start_date, "2026-07-01");
        assert_eq!(earlier[0].ratings[0].value, 1570);
        assert_eq!(earlier[5].start_date, "2026-02-01");
        assert_eq!(earlier[5].ratings[0].value, 1520);
    }

    #[tokio::test]
    async fn game_note_facts_summary_excludes_partial_date_keys_and_counts_categories_and_marks() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, 100);

        let cat = store
            .create_mistake_category("Time trouble".into())
            .await
            .unwrap();
        let principle = store
            .create_entry(principle_input("Check forcing moves"))
            .await
            .unwrap();

        let make_note =
            |key: &str, date_key: Option<&str>, kept: bool, with_cat: bool| SaveGameNoteInput {
                analysis_key: key.into(),
                white: "Alice".into(),
                black: "Bob".into(),
                date: "2026.10.28".into(),
                date_key: date_key.map(String::from),
                result: "1-0".into(),
                event: "Club".into(),
                mainline_plies: 20,
                start_fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1".into(),
                orientation: BoardOrientation::White,
                mainline_san: vec!["e4".into(), "e5".into()],
                conclusion: "Note".into(),
                principle_marks: vec![GameNotePrincipleMark {
                    principle_id: principle.id.clone(),
                    principle_title: principle.title.clone(),
                    kept,
                }],
                takeaways: vec![SaveGameNoteTakeawayInput {
                    moves_before: None,
                    position_fen: None,
                    move_san: None,
                    move_label: None,
                    category_id: if with_cat { Some(cat.id.clone()) } else { None },
                    text: "Takeaway".into(),
                }],
                source_id: None,
                content_id: None,
                row_number_hint: None,
                time_class: None,
            };

        // Full date inside cross-month range 20261026..20261101.
        store
            .save_game_note(
                make_note(&"a".repeat(64), Some("20261028"), true, true),
                EditBase::Replace,
            )
            .await
            .unwrap();
        store
            .save_game_note(
                make_note(&"b".repeat(64), Some("20261101"), false, false),
                EditBase::Replace,
            )
            .await
            .unwrap();
        // Partial date key 20261100 sorts between 20261026 and 20261101, MUST be excluded (difference 4).
        store
            .save_game_note(
                make_note(&"c".repeat(64), Some("20261100"), true, true),
                EditBase::Replace,
            )
            .await
            .unwrap();
        // Outside range.
        store
            .save_game_note(
                make_note(&"d".repeat(64), Some("20261102"), true, true),
                EditBase::Replace,
            )
            .await
            .unwrap();

        let summary = store
            .game_note_facts_summary(GameNoteFactsQuery {
                start_date_key: "20261026".into(),
                end_date_key: "20261101".into(),
                time_classes: Vec::new(),
            })
            .await
            .unwrap();
        assert_eq!(summary.note_count, 2);
        assert_eq!(summary.principles_kept, 1);
        assert_eq!(summary.principles_broken, 1);
        assert_eq!(summary.takeaways_by_category.len(), 2);
        assert_eq!(
            summary.takeaways_by_category[0].category_name.as_deref(),
            Some("Time trouble")
        );
        assert_eq!(summary.takeaways_by_category[0].count, 1);
        assert_eq!(summary.takeaways_by_category[1].category_id, None);
        assert_eq!(summary.takeaways_by_category[1].count, 1);
    }

    #[tokio::test]
    async fn export_markdown_dates_entries_by_the_local_day() {
        // f-20261211-06: an entry written at 2026-12-10T23:30Z is dated 2026-12-11 at UTC+1.
        let dir = tempfile::tempdir().unwrap();
        let store = NotebookStore::for_test_in_zone(
            AppDataDir::for_test(dir.path()),
            true,
            100,
            test_clock(1_796_945_400_000),
            chrono::FixedOffset::east_opt(3_600).unwrap(),
        );
        store.create_entry(principle_input("Late")).await.unwrap();
        store
            .save_game_note(
                sample_game_note_input(sample_analysis_key("cd")),
                EditBase::Replace,
            )
            .await
            .unwrap();

        let markdown = store.export_markdown().await.unwrap();
        assert!(markdown.contains("## Game notes"), "{markdown}");
        // One entry and one game note, each with a Created and an Updated line.
        assert_eq!(
            markdown.matches("- Created: 2026-12-11\n").count(),
            2,
            "{markdown}"
        );
        assert_eq!(
            markdown.matches("- Updated: 2026-12-11\n").count(),
            2,
            "{markdown}"
        );
    }

    #[tokio::test]
    async fn export_markdown_keeps_multi_line_session_and_event_notes_inside_their_bullet() {
        // f-20261211-07: a blank line or a "## " line in a note stays inside its list item.
        use super::calendar::{CalendarEventInput, CalendarEventKind};
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, 100);
        store
            .create_session_note(CreateTrainingSessionNoteInput {
                date: "2026-11-18".into(),
                minutes: 30,
                area_id: None,
                material_id: None,
                text: "a\n\n## b\r\n- c\r## d".into(),
            })
            .await
            .unwrap();
        store
            .create_event(CalendarEventInput {
                kind: CalendarEventKind::Club,
                title: "Club evening".into(),
                start_date: "2026-12-16".into(),
                end_date: "2026-12-16".into(),
                start_time: None,
                end_time: None,
                location: String::new(),
                note: "a\n\n## b".into(),
                repeat_weekly: false,
                repeat_until: None,
            })
            .await
            .unwrap();

        let markdown = store.export_markdown().await.unwrap();
        assert!(
            markdown.contains("** — 30 min: a\n\n  ## b\n  - c\n  ## d\n"),
            "{markdown}"
        );
        assert!(
            markdown.contains("Club evening: a\n\n  ## b\n"),
            "{markdown}"
        );
        let headings: Vec<&str> = markdown
            .lines()
            .filter(|line| line.starts_with("## "))
            .collect();
        assert_eq!(headings, ["## Session notes", "## Calendar"], "{markdown}");
    }

    #[tokio::test]
    async fn export_markdown_includes_training_plan_materials_sessions_by_month_and_reviews() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, 100);

        let plan = store
            .save_training_plan(
                SaveTrainingPlanInput {
                    goal: "Reach 1800 rapid".into(),
                    note: "Sunday rest".into(),
                    first_weekday: 1,
                    areas: vec![SaveTrainingAreaInput {
                        id: None,
                        name: "Tactics".into(),
                        weekly_target_minutes: Some(120),
                    }],
                    weekly_questions: vec!["What went well?".into()],
                    monthly_questions: vec!["What improved?".into()],
                },
                EditBase::Replace,
            )
            .await
            .unwrap();
        let tactics_id = plan.areas[0].id.clone();

        let mat = store
            .create_material(CreateTrainingMaterialInput {
                title: "Woodpecker Method".into(),
                kind: Some("Book".into()),
                area_id: Some(tactics_id.clone()),
                location: None,
                note: "Cycle 1".into(),
                source: Some("Quality Chess".into()),
                series: Some("Tactics *books*".into()),
                status: Some(TrainingMaterialStatus::Active),
            })
            .await
            .unwrap();

        store
            .create_session_note(CreateTrainingSessionNoteInput {
                date: "2026-10-28".into(),
                minutes: 45,
                area_id: Some(tactics_id.clone()),
                material_id: Some(mat.id.clone()),
                text: "October set".into(),
            })
            .await
            .unwrap();
        store
            .create_session_note(CreateTrainingSessionNoteInput {
                date: "2026-11-18".into(),
                minutes: 30,
                area_id: Some(tactics_id),
                material_id: None,
                text: "November set".into(),
            })
            .await
            .unwrap();

        // Review with valid v1 facts.
        let valid_facts = serde_json::json!({
            "version": 1,
            "training": {
                "status": "ok",
                "areas": [{ "name": "Tactics", "minutes": 90, "targetMinutes": 120 }],
                "withoutAreaMinutes": 0,
                "totalMinutes": 90,
                "sessionCount": 2
            },
            "ownGames": {
                "status": "ok",
                "gameCount": 4,
                "mistakesByKind": {
                    "allowsMate": 1,
                    "missesMate": 0,
                    "losesMaterial": 2,
                    "missesMaterial": 0,
                    "missesWin": 0,
                    "decisive": 0,
                    "other": 0
                },
                "cut": false
            },
            "gameNotes": {
                "status": "ok",
                "noteCount": 2,
                "takeawaysByCategory": [{ "categoryName": "Time trouble", "count": 2 }],
                "principlesKept": 3,
                "principlesBroken": 1,
                "timeClasses": ["rapid", "classical"]
            }
        })
        .to_string();

        store
            .create_training_review(CreateTrainingReviewInput {
                period_kind: TrainingReviewPeriodKind::Week,
                start_date: "2026-11-16".into(),
                end_date: "2026-11-22".into(),
                answers: vec![TrainingReviewAnswer {
                    question: "What went well?".into(),
                    answer: "Focused calculation".into(),
                    writer: NotebookEntryWriter::User,
                }],
                ratings: Vec::new(),
                facts_json: Some(valid_facts),
            })
            .await
            .unwrap();

        // Review with unreadable / newer-version facts must NOT fail export.
        store
            .create_training_review(CreateTrainingReviewInput {
                period_kind: TrainingReviewPeriodKind::Month,
                start_date: "2026-10-01".into(),
                end_date: "2026-10-31".into(),
                answers: vec![TrainingReviewAnswer {
                    question: "What improved?".into(),
                    answer: "Endgame conversion".into(),
                    writer: NotebookEntryWriter::User,
                }],
                ratings: vec![TrainingReviewRatingLine {
                    label: "Rapid".into(),
                    value: 1650,
                    writer: NotebookEntryWriter::User,
                }],
                facts_json: Some(r#"{"version":99,"future":true}"#.into()),
            })
            .await
            .unwrap();

        // Skipped review must NOT appear in export.
        store
            .skip_training_review(SkipTrainingReviewInput {
                period_kind: TrainingReviewPeriodKind::Week,
                start_date: "2026-11-09".into(),
                end_date: "2026-11-15".into(),
            })
            .await
            .unwrap();

        let md = store.export_markdown().await.unwrap();
        assert!(md.contains("## Training plan"));
        assert!(md.contains("Reach 1800 rapid"));
        assert!(md.contains("## Training materials"));
        assert!(md.contains("### Woodpecker Method (Active)"));
        assert!(md.contains("Source: Quality Chess · Series: Tactics \\*books\\*"));
        assert!(md.contains("## Session notes"));
        let nov_pos = md.find("### 2026-11").unwrap();
        let oct_pos = md.find("### 2026-10").unwrap();
        assert!(
            nov_pos < oct_pos,
            "session notes months must be newest first"
        );
        assert!(md.contains("## Training reviews"));
        assert!(md.contains("Focused calculation"));
        assert!(md.contains("90 min across 2 sessions"));
        assert!(md.contains("- Game notes (rapid, classical): 2 notes; principles kept: 3"));
        assert!(md.contains("Endgame conversion"));
        assert!(md.contains("Rapid: 1650"));
        assert!(md.contains("stored facts for this review could not be read"));
        assert!(!md.contains("2026-11-09"));
    }

    #[tokio::test]
    async fn corrupt_review_answers_or_ratings_return_storage_and_export_degrades_cleanly() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, 100);

        let r1 = store
            .create_training_review(CreateTrainingReviewInput {
                period_kind: TrainingReviewPeriodKind::Month,
                start_date: "2026-09-01".into(),
                end_date: "2026-09-30".into(),
                answers: vec![TrainingReviewAnswer {
                    question: "Q1".into(),
                    answer: "Real answer".into(),
                    writer: NotebookEntryWriter::User,
                }],
                ratings: vec![TrainingReviewRatingLine {
                    label: "Rapid".into(),
                    value: 1650,
                    writer: NotebookEntryWriter::User,
                }],
                facts_json: None,
            })
            .await
            .unwrap();

        // Corrupt AnswersJson directly in SQLite.
        let db_path = dir.path().join("coach").join("notebook.db3");
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute(
                "UPDATE TrainingReviews SET AnswersJson = '{not-json' WHERE Id = ?1",
                [&r1.id],
            )
            .unwrap();
        }

        assert_eq!(
            make_store(&dir, true, 100)
                .get_training_review(r1.id.clone())
                .await,
            Err(NotebookError::Storage)
        );
        assert_eq!(
            make_store(&dir, true, 100)
                .list_training_reviews(TrainingReviewListQuery {
                    limit: 10,
                    offset: 0,
                })
                .await,
            Err(NotebookError::Storage)
        );
        // Update checks fetch_training_review_by_id first, so it fails with Storage and never overwrites.
        assert_eq!(
            make_store(&dir, true, 100)
                .update_training_review(
                    UpdateTrainingReviewInput {
                        id: r1.id.clone(),
                        answers: Vec::new(),
                        ratings: Vec::new(),
                    },
                    EditBase::Replace
                )
                .await,
            Err(NotebookError::Storage)
        );

        // Export never fails and writes the single degradation line instead of fabricating empty answers.
        let md = make_store(&dir, true, 100).export_markdown().await.unwrap();
        assert!(md.contains("stored text for this review could not be read"));

        // Corrupt RatingsJson as well -> earlier_monthly_ratings returns Storage.
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute(
                "UPDATE TrainingReviews SET AnswersJson = '[]', RatingsJson = '{bad' WHERE Id = ?1",
                [&r1.id],
            )
            .unwrap();
        }
        assert_eq!(
            make_store(&dir, true, 100)
                .earlier_monthly_ratings("2026-10-01".into())
                .await,
            Err(NotebookError::Storage)
        );
        assert_eq!(
            make_store(&dir, true, 100)
                .get_training_review(r1.id.clone())
                .await,
            Err(NotebookError::Storage)
        );
        let md2 = make_store(&dir, true, 100).export_markdown().await.unwrap();
        assert!(md2.contains("stored text for this review could not be read"));
    }

    #[tokio::test]
    async fn training_reviews_unguarded_validation_and_capacity_branches() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, 1);

        // Answers over 8 refused.
        assert_eq!(
            store
                .create_training_review(CreateTrainingReviewInput {
                    period_kind: TrainingReviewPeriodKind::Week,
                    start_date: "2026-11-02".into(),
                    end_date: "2026-11-08".into(),
                    answers: (0..=MAX_REVIEW_QUESTIONS_PER_PERIOD)
                        .map(|i| TrainingReviewAnswer {
                            question: format!("Q{i}"),
                            answer: "ok".into(),
                            writer: NotebookEntryWriter::User,
                        })
                        .collect(),
                    ratings: Vec::new(),
                    facts_json: None,
                })
                .await,
            Err(NotebookError::InvalidInput)
        );

        // Question over 200 chars refused.
        assert_eq!(
            store
                .create_training_review(CreateTrainingReviewInput {
                    period_kind: TrainingReviewPeriodKind::Week,
                    start_date: "2026-11-02".into(),
                    end_date: "2026-11-08".into(),
                    answers: vec![TrainingReviewAnswer {
                        question: "q".repeat(MAX_REVIEW_QUESTION_CHARS + 1),
                        answer: "ok".into(),
                        writer: NotebookEntryWriter::User,
                    }],
                    ratings: Vec::new(),
                    facts_json: None,
                })
                .await,
            Err(NotebookError::InvalidInput)
        );

        // Rating label empty and over 64 chars refused.
        for bad_label in ["", "   ", &"r".repeat(MAX_REVIEW_RATING_LABEL_CHARS + 1)] {
            assert_eq!(
                store
                    .create_training_review(CreateTrainingReviewInput {
                        period_kind: TrainingReviewPeriodKind::Month,
                        start_date: "2026-10-01".into(),
                        end_date: "2026-10-31".into(),
                        answers: Vec::new(),
                        ratings: vec![TrainingReviewRatingLine {
                            label: bad_label.into(),
                            value: 1500,
                            writer: NotebookEntryWriter::User,
                        }],
                        facts_json: None,
                    })
                    .await,
                Err(NotebookError::InvalidInput)
            );
        }

        // Invalid dates & inverted ranges across offer facts, create, skip, and game-note facts.
        assert_eq!(
            store
                .training_review_offer_facts(TrainingReviewOfferFactsQuery {
                    week_start_date: "2026-11-22".into(),
                    week_end_date: "2026-11-16".into(),
                    month_start_date: "2026-10-01".into(),
                    month_end_date: "2026-10-31".into(),
                })
                .await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store
                .training_review_offer_facts(TrainingReviewOfferFactsQuery {
                    week_start_date: "2026-11-16".into(),
                    week_end_date: "2026-11-22".into(),
                    month_start_date: "not-a-date".into(),
                    month_end_date: "2026-10-31".into(),
                })
                .await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store
                .create_training_review(CreateTrainingReviewInput {
                    period_kind: TrainingReviewPeriodKind::Week,
                    start_date: "2026-11-22".into(),
                    end_date: "2026-11-16".into(),
                    answers: Vec::new(),
                    ratings: Vec::new(),
                    facts_json: None,
                })
                .await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store
                .skip_training_review(SkipTrainingReviewInput {
                    period_kind: TrainingReviewPeriodKind::Week,
                    start_date: "2026-02-30".into(),
                    end_date: "2026-03-05".into(),
                })
                .await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store
                .skip_training_review(SkipTrainingReviewInput {
                    period_kind: TrainingReviewPeriodKind::Week,
                    start_date: "2026-11-22".into(),
                    end_date: "2026-11-16".into(),
                })
                .await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store
                .game_note_facts_summary(GameNoteFactsQuery {
                    start_date_key: "20261122".into(),
                    end_date_key: "20261116".into(),
                    time_classes: Vec::new(),
                })
                .await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store
                .game_note_facts_summary(GameNoteFactsQuery {
                    start_date_key: "20261100".into(),
                    end_date_key: "20261122".into(),
                    time_classes: Vec::new(),
                })
                .await,
            Err(NotebookError::InvalidInput)
        );

        // Update on missing review -> NotFound.
        assert_eq!(
            store
                .update_training_review(
                    UpdateTrainingReviewInput {
                        id: "missing-review-id".into(),
                        answers: Vec::new(),
                        ratings: Vec::new(),
                    },
                    EditBase::Replace
                )
                .await,
            Err(NotebookError::NotFound)
        );

        // Fill capacity (max_reviews = 1) with a skipped review.
        store
            .skip_training_review(SkipTrainingReviewInput {
                period_kind: TrainingReviewPeriodKind::Week,
                start_date: "2026-11-09".into(),
                end_date: "2026-11-15".into(),
            })
            .await
            .unwrap();

        // Update on a skipped review -> NotFound.
        let skipped_id: String = {
            let db_path = dir.path().join("coach").join("notebook.db3");
            let conn = Connection::open(&db_path).unwrap();
            conn.query_row(
                "SELECT Id FROM TrainingReviews WHERE Skipped = 1 LIMIT 1",
                [],
                |row| row.get(0),
            )
            .unwrap()
        };
        assert_eq!(
            store
                .update_training_review(
                    UpdateTrainingReviewInput {
                        id: skipped_id,
                        answers: Vec::new(),
                        ratings: Vec::new(),
                    },
                    EditBase::Replace
                )
                .await,
            Err(NotebookError::NotFound)
        );

        // skip_training_review at capacity -> Full.
        assert_eq!(
            store
                .skip_training_review(SkipTrainingReviewInput {
                    period_kind: TrainingReviewPeriodKind::Week,
                    start_date: "2026-11-16".into(),
                    end_date: "2026-11-22".into(),
                })
                .await,
            Err(NotebookError::Full)
        );
    }

    // -----------------------------------------------------------------------
    // Schema v4 migration, Coach writes, change log, undo, search, export (C2, C7, C10)
    // -----------------------------------------------------------------------

    fn create_v3_notebook_with_entry_and_plan(
        dir: &tempfile::TempDir,
        entry_title: &str,
        plan_goal: &str,
    ) -> std::path::PathBuf {
        let coach_dir = dir.path().join("coach");
        fs::create_dir_all(&coach_dir).unwrap();
        let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(&notebook_v3_schema_sql()).unwrap();
        conn.execute(
            "INSERT INTO Entries ( \
                Id, Kind, Title, Body, GroupName, Source, InFocus, Archived, \
                PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt \
             ) VALUES ('p-v3-1', 'principle', ?1, 'v3 body', 'Endgame', NULL, 1, 0, NULL, NULL, NULL, ?2, 1000, 1000)",
            params![entry_title, entry_title.to_lowercase()],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO TrainingPlan (Id, Goal, Note, FirstWeekday, CreatedAt, UpdatedAt) \
             VALUES (1, ?1, 'v3 note', 1, 1000, 1000)",
            params![plan_goal],
        )
        .unwrap();
        db_path
    }

    #[tokio::test]
    async fn v4_notebook_migrates_to_v5_keeping_coach_changes_and_adding_the_profile() {
        let dir = tempfile::tempdir().unwrap();
        let coach_dir = dir.path().join("coach");
        fs::create_dir_all(&coach_dir).unwrap();
        let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(&notebook_v4_schema_sql()).unwrap();
            conn.execute(
                "INSERT INTO Entries ( \
                    Id, Kind, Writer, Title, Body, GroupName, Source, InFocus, Archived, \
                    PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt \
                 ) VALUES ('n-v4-1', 'coachNote', 'coach', 'Goal', 'FM title', NULL, NULL, 0, 0, \
                    NULL, NULL, NULL, 'goal fm title', 1000, 1000)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO CoachChanges ( \
                    Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, Undone \
                 ) VALUES ('c-v4-1', 1000, 'turn-v4', 'written', 'n-v4-1', 'coachNote', 'Goal', 0)",
                [],
            )
            .unwrap();
        }
        let store = make_store(&dir, true, MAX_ENTRIES);
        let changes = store.list_coach_changes(None).await.unwrap();
        assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
        assert_eq!(changes.len(), 1);
        assert_eq!(changes[0].entry_kind, CoachChangeKind::CoachNote);
        assert!(changes[0].can_undo);
        assert!(dir
            .path()
            .join("coach")
            .join(BACKUPS_DIR_NAME)
            .join(MIGRATION_V5_BACKUP_NAME)
            .exists());
        store
            .coach_update_profile("turn-v5".into(), ProfileField::Style, "Positional".into())
            .await
            .unwrap();
        assert_eq!(
            store
                .get_player_profile()
                .await
                .unwrap()
                .text_of(ProfileField::Style),
            Some("Positional")
        );
        // The old change is still undoable after the rebuild.
        store.undo_coach_change("c-v4-1".into()).await.unwrap();
        assert!(
            store
                .list_coach_changes(Some("turn-v4".into()))
                .await
                .unwrap()[0]
                .undone
        );
    }

    #[tokio::test]
    async fn v3_notebook_migrates_to_v4_with_backup_and_existing_entries_become_users() {
        let dir = tempfile::tempdir().unwrap();
        let db_path =
            create_v3_notebook_with_entry_and_plan(&dir, "Keep v3 principle", "Reach 1800");

        let backups_dir = dir.path().join("coach").join(BACKUPS_DIR_NAME);
        fs::create_dir_all(&backups_dir).unwrap();
        let tmp_path = backups_dir.join(MIGRATION_V4_TMP_NAME);
        fs::write(&tmp_path, b"stale v4 tmp").unwrap();

        let store = make_store(&dir, true, MAX_ENTRIES);
        let listed = store
            .list_entries(default_query(NotebookEntryKind::Principle))
            .await
            .unwrap();
        assert_eq!(listed.entries.len(), 1);
        assert_eq!(listed.entries[0].title, "Keep v3 principle");
        assert_eq!(listed.entries[0].writer, NotebookEntryWriter::User);
        assert!(listed.entries[0].in_focus);
        let plan_state = store.get_training_plan().await.unwrap();
        assert_eq!(plan_state.plan.unwrap().goal, "Reach 1800");
        assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);

        let backup_path = backups_dir.join(MIGRATION_V4_BACKUP_NAME);
        assert!(backup_path.exists());
        assert!(!tmp_path.exists());
        assert_eq!(read_user_version(&backup_path), SCHEMA_VERSION_V3);

        // Existing migration backup is kept on a subsequent v3 open (never overwritten).
        store.shutdown().await;
        fs::write(&backup_path, b"sentinel-v4-keep").unwrap();
        fs::remove_file(&db_path).unwrap();
        create_v3_notebook_with_entry_and_plan(&dir, "Second v3", "Goal 2");
        let store2 = make_store(&dir, true, MAX_ENTRIES);
        let listed2 = store2
            .list_entries(default_query(NotebookEntryKind::Principle))
            .await
            .unwrap();
        assert_eq!(listed2.entries[0].title, "Second v3");
        assert_eq!(listed2.entries[0].writer, NotebookEntryWriter::User);
        assert_eq!(fs::read(&backup_path).unwrap(), b"sentinel-v4-keep");
    }

    #[tokio::test]
    async fn v1_notebook_migrates_through_v2_v3_to_v4_with_all_backups() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = create_v1_notebook_with_entry(&dir, "From v1 to v4");
        let store = make_store(&dir, true, MAX_ENTRIES);

        let listed = store
            .list_entries(default_query(NotebookEntryKind::Principle))
            .await
            .unwrap();
        assert_eq!(listed.entries.len(), 1);
        assert_eq!(listed.entries[0].title, "From v1 to v4");
        assert_eq!(listed.entries[0].writer, NotebookEntryWriter::User);
        assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);

        let backups_dir = dir.path().join("coach").join(BACKUPS_DIR_NAME);
        let v2_bak = backups_dir.join(MIGRATION_V2_BACKUP_NAME);
        let v3_bak = backups_dir.join(MIGRATION_V3_BACKUP_NAME);
        let v4_bak = backups_dir.join(MIGRATION_V4_BACKUP_NAME);
        assert!(v2_bak.exists());
        assert!(v3_bak.exists());
        assert!(v4_bak.exists());
        assert_eq!(read_user_version(&v2_bak), SCHEMA_VERSION_V1);
        assert_eq!(read_user_version(&v3_bak), SCHEMA_VERSION_V2);
        assert_eq!(read_user_version(&v4_bak), SCHEMA_VERSION_V3);
    }

    #[tokio::test]
    async fn v3_to_v4_migration_faults_leave_v3_untouched_or_cancelled() {
        for fault in [
            MigrationFault::FailBackupCopy,
            MigrationFault::FailBackupRename,
        ] {
            let dir = tempfile::tempdir().unwrap();
            let db_path = create_v3_notebook_with_entry_and_plan(&dir, "Keep v3", "Goal");
            let store = make_store(&dir, true, MAX_ENTRIES);
            store.set_migration_fault(Some(fault));
            assert_eq!(
                store.list_coach_changes(None).await,
                Err(NotebookError::Unavailable)
            );
            assert_eq!(read_user_version(&db_path), SCHEMA_VERSION_V3);
            let backups_dir = dir.path().join("coach").join(BACKUPS_DIR_NAME);
            assert!(!backups_dir.join(MIGRATION_V4_BACKUP_NAME).exists());
            assert!(!backups_dir.join(MIGRATION_V4_TMP_NAME).exists());
        }

        // SQL failure rolls back to v3 and keeps backup.
        {
            let dir = tempfile::tempdir().unwrap();
            let db_path = create_v3_notebook_with_entry_and_plan(&dir, "Rollback v3", "Goal");
            let store = make_store(&dir, true, MAX_ENTRIES);
            store.set_migration_fault(Some(MigrationFault::FailMigrationSql));
            assert_eq!(
                store.list_coach_changes(None).await,
                Err(NotebookError::Unavailable)
            );
            assert_eq!(read_user_version(&db_path), SCHEMA_VERSION_V3);
            assert!(dir
                .path()
                .join("coach")
                .join(BACKUPS_DIR_NAME)
                .join(MIGRATION_V4_BACKUP_NAME)
                .exists());
        }

        // Cancel on v3->v4 leaves v3 untouched and next request migrates to v4.
        for fault in [
            MigrationFault::CancelBeforeBackup,
            MigrationFault::CancelBeforeMigration,
        ] {
            let dir = tempfile::tempdir().unwrap();
            let db_path = create_v3_notebook_with_entry_and_plan(&dir, "Cancel v3", "Goal");
            let store = make_store(&dir, true, MAX_ENTRIES);
            store.set_migration_fault(Some(fault));
            assert_eq!(
                store.list_coach_changes(None).await,
                Err(NotebookError::Cancelled)
            );
            assert_eq!(read_user_version(&db_path), SCHEMA_VERSION_V3);
            let changes = store.list_coach_changes(None).await.unwrap();
            assert!(changes.is_empty());
            assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
        }

        // Fault on step 3->4 during a 1->2->3->4 chain leaves the file at version 3.
        {
            let dir = tempfile::tempdir().unwrap();
            let db_path = create_v1_notebook_with_entry(&dir, "Chain v1->v4 fail at v4");
            let store = make_store(&dir, true, MAX_ENTRIES);
            store.set_migration_fault_for_step(SCHEMA_VERSION_V4, MigrationFault::FailMigrationSql);
            assert_eq!(
                store.list_coach_changes(None).await,
                Err(NotebookError::Unavailable)
            );
            assert_eq!(read_user_version(&db_path), SCHEMA_VERSION_V3);
            let backups_dir = dir.path().join("coach").join(BACKUPS_DIR_NAME);
            assert!(backups_dir.join(MIGRATION_V2_BACKUP_NAME).exists());
            assert!(backups_dir.join(MIGRATION_V3_BACKUP_NAME).exists());
            assert!(backups_dir.join(MIGRATION_V4_BACKUP_NAME).exists());
        }
    }

    #[tokio::test]
    async fn corrupt_v3_file_stays_damaged_untouched_and_not_migrated() {
        let dir = tempfile::tempdir().unwrap();
        let coach_dir = dir.path().join("coach");
        fs::create_dir_all(&coach_dir).unwrap();
        let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch("PRAGMA user_version = 3; CREATE TABLE Entries(Id TEXT);")
                .unwrap();
        }
        let original = fs::read(&db_path).unwrap();

        let store = make_store(&dir, true, MAX_ENTRIES);
        assert_eq!(
            store.list_coach_changes(None).await,
            Err(NotebookError::Damaged)
        );
        assert_eq!(fs::read(&db_path).unwrap(), original);
        assert!(!coach_dir
            .join(BACKUPS_DIR_NAME)
            .join(MIGRATION_V4_BACKUP_NAME)
            .exists());
    }

    #[tokio::test]
    async fn v3_daily_backup_can_be_restored_and_migrated_to_v4_on_next_open() {
        let dir = tempfile::tempdir().unwrap();
        let coach_dir = dir.path().join("coach");
        let backups_dir = coach_dir.join(BACKUPS_DIR_NAME);
        fs::create_dir_all(&backups_dir).unwrap();

        let backup_path = backups_dir.join("notebook-20261128.db3");
        {
            let conn = Connection::open(&backup_path).unwrap();
            conn.execute_batch(&notebook_v3_schema_sql()).unwrap();
            conn.execute(
                "INSERT INTO Entries ( \
                    Id, Kind, Title, Body, GroupName, Source, InFocus, Archived, \
                    PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt \
                 ) VALUES ('p-v3-bak', 'note', 'From v3 backup', '', NULL, NULL, 0, 0, NULL, NULL, NULL, 'from v3 backup', 1000, 1000)",
                [],
            )
            .unwrap();
        }

        let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
        fs::write(&db_path, b"corrupt bytes").unwrap();

        let store = make_store(&dir, true, MAX_ENTRIES);
        assert_eq!(
            store.list_coach_changes(None).await,
            Err(NotebookError::Damaged)
        );

        let status = store.damaged_status().await.unwrap();
        assert_eq!(status.restorable_backup_date.as_deref(), Some("2026-11-28"));

        store.restore_backup().await.unwrap();
        assert_eq!(read_user_version(&db_path), SCHEMA_VERSION_V3);

        let listed = store
            .list_entries(default_query(NotebookEntryKind::Note))
            .await
            .unwrap();
        assert_eq!(listed.entries.len(), 1);
        assert_eq!(listed.entries[0].title, "From v3 backup");
        assert_eq!(listed.entries[0].writer, NotebookEntryWriter::User);
        assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
    }

    #[tokio::test]
    async fn coach_write_change_archive_and_turn_limit() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);

        // A Coach-written lesson is stored with Writer=coach.
        let lesson = store
            .coach_write_entry(CoachWriteEntryInput {
                turn_id: "turn-1".into(),
                kind: NotebookEntryKind::Lesson,
                title: "Sicilian start".into(),
                body: String::new(),
                group: None,
                when_to_use: None,
                lesson: CoachLessonFields {
                    position_fen: Some(
                        "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1".into(),
                    ),
                    orientation: Some(BoardOrientation::Black),
                    line_san: vec!["c5".into()],
                    ..Default::default()
                },
            })
            .await
            .unwrap();
        assert_eq!(lesson.writer, NotebookEntryWriter::Coach);
        assert_eq!(lesson.kind, NotebookEntryKind::Lesson);
        assert_eq!(
            lesson.position_fen.as_deref(),
            Some("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1")
        );
        assert_eq!(lesson.orientation, Some(BoardOrientation::Black));
        assert_eq!(lesson.line_san, vec!["c5".to_string()]);
        assert_eq!(MAX_COACH_CHANGES_PER_TURN, 20);

        // Allowed kinds: Principle, Note, CoachNote, Lesson.
        let p = store
            .coach_write_entry(CoachWriteEntryInput {
                turn_id: "turn-1".into(),
                kind: NotebookEntryKind::Principle,
                title: "Calculate forcing moves".into(),
                body: "Checks first.".into(),
                group: Some("Tactics".into()),
                when_to_use: None,

                ..Default::default()
            })
            .await
            .unwrap();
        assert_eq!(p.writer, NotebookEntryWriter::Coach);
        assert_eq!(p.kind, NotebookEntryKind::Principle);

        let n = store
            .coach_write_entry(CoachWriteEntryInput {
                turn_id: "turn-1".into(),
                kind: NotebookEntryKind::Note,
                title: "Endgame reminder".into(),
                body: "Activate the king.".into(),
                group: None,
                when_to_use: None,

                ..Default::default()
            })
            .await
            .unwrap();
        assert_eq!(n.writer, NotebookEntryWriter::Coach);

        let cn = store
            .coach_write_entry(CoachWriteEntryInput {
                turn_id: "turn-1".into(),
                kind: NotebookEntryKind::CoachNote,
                title: "Player profile".into(),
                body: "Plays 15+10 rapid, wants to reach 1800.".into(),
                group: Some("Goals".into()),
                when_to_use: None,

                ..Default::default()
            })
            .await
            .unwrap();
        assert_eq!(cn.writer, NotebookEntryWriter::Coach);
        assert_eq!(cn.kind, NotebookEntryKind::CoachNote);

        // 5th change in turn-1: change CoachNote.
        let cn_changed = store
            .coach_change_entry(CoachChangeEntryInput {
                turn_id: "turn-1".into(),
                id: cn.id.clone(),
                title: "Player profile updated".into(),
                body: "Plays 15+10 rapid, 5 hours a week.".into(),
                group: Some("Profile".into()),
                when_to_use: None,

                ..Default::default()
            })
            .await
            .unwrap()
            .done();
        assert_eq!(cn_changed.writer, NotebookEntryWriter::Coach);
        assert_eq!(cn_changed.title, "Player profile updated");
        assert_eq!(cn_changed.group.as_deref(), Some("Profile"));

        // 6th change in turn-1: archive Note.
        let n_archived = store
            .coach_archive_entry("turn-1".into(), n.id.clone())
            .await
            .unwrap()
            .done();
        assert!(n_archived.archived);
        assert_eq!(n_archived.writer, NotebookEntryWriter::Coach);

        // Archiving an already archived entry is refused, naming why (step 21, D).
        assert_eq!(
            store
                .coach_archive_entry("turn-1".into(), n.id.clone())
                .await,
            Ok(CoachEntryOutcome::Refused(CoachEntryRefusal::Archived))
        );
        // Changing an archived entry is refused.
        assert_eq!(
            store
                .coach_change_entry(CoachChangeEntryInput {
                    turn_id: "turn-1".into(),
                    id: n.id.clone(),
                    title: "Nope".into(),
                    body: String::new(),
                    group: None,
                    when_to_use: None,

                    ..Default::default()
                })
                .await,
            Ok(CoachEntryOutcome::Refused(CoachEntryRefusal::Archived))
        );

        // Remaining changes in turn-1 succeed up to the cap, which the new lesson is not part of.
        for index in 6..=MAX_COACH_CHANGES_PER_TURN {
            store
                .coach_write_entry(CoachWriteEntryInput {
                    turn_id: "turn-1".into(),
                    kind: NotebookEntryKind::CoachNote,
                    title: format!("Change {index}"),
                    body: String::new(),
                    group: None,
                    when_to_use: None,

                    ..Default::default()
                })
                .await
                .unwrap();
        }

        // The next change in turn-1 is refused with Full for write, change, and archive alike.
        assert_eq!(
            store
                .coach_write_entry(CoachWriteEntryInput {
                    turn_id: "turn-1".into(),
                    kind: NotebookEntryKind::CoachNote,
                    title: "Over the cap".into(),
                    body: String::new(),
                    group: None,
                    when_to_use: None,

                    ..Default::default()
                })
                .await,
            Err(NotebookError::Full)
        );
        assert_eq!(
            store
                .coach_change_entry(CoachChangeEntryInput {
                    turn_id: "turn-1".into(),
                    id: cn.id.clone(),
                    title: "Seventh via change".into(),
                    body: String::new(),
                    group: None,
                    when_to_use: None,

                    ..Default::default()
                })
                .await,
            Err(NotebookError::Full)
        );
        assert_eq!(
            store
                .coach_archive_entry("turn-1".into(), cn.id.clone())
                .await,
            Err(NotebookError::Full)
        );

        // New lessons have a cap of their own, which the other changes do not use up.
        let lesson = |turn: &str| CoachWriteEntryInput {
            turn_id: turn.into(),
            kind: NotebookEntryKind::Lesson,
            title: "Lesson".into(),
            ..Default::default()
        };
        for _ in 1..MAX_COACH_LESSONS_PER_TURN {
            store.coach_write_entry(lesson("turn-1")).await.unwrap();
        }
        assert_eq!(
            store.coach_write_entry(lesson("turn-1")).await,
            Err(NotebookError::Full)
        );
        // Lessons alone leave the other changes their whole cap.
        for _ in 0..MAX_COACH_LESSONS_PER_TURN {
            store
                .coach_write_entry(lesson("turn-lessons"))
                .await
                .unwrap();
        }
        store
            .coach_write_entry(CoachWriteEntryInput {
                kind: NotebookEntryKind::Note,
                ..lesson("turn-lessons")
            })
            .await
            .unwrap();

        // A new turn has its own budget.
        store
            .coach_write_entry(CoachWriteEntryInput {
                turn_id: "turn-2".into(),
                kind: NotebookEntryKind::CoachNote,
                title: "Fresh turn".into(),
                body: String::new(),
                group: None,
                when_to_use: None,

                ..Default::default()
            })
            .await
            .unwrap();

        let turn1_changes = store
            .list_coach_changes(Some("turn-1".into()))
            .await
            .unwrap();
        assert_eq!(
            turn1_changes.len(),
            MAX_COACH_CHANGES_PER_TURN + MAX_COACH_LESSONS_PER_TURN
        );
        let turn2_changes = store
            .list_coach_changes(Some("turn-2".into()))
            .await
            .unwrap();
        assert_eq!(turn2_changes.len(), 1);
    }

    fn user_note_input(title: &str) -> CreateNotebookEntryInput {
        CreateNotebookEntryInput {
            kind: NotebookEntryKind::Note,
            title: title.into(),
            body: "Mine".into(),
            group: None,
            source: None,
            in_focus: false,
            position_fen: None,
            orientation: None,
            line_san: Vec::new(),
            picture_id: None,
            when_to_use: None,

            ..Default::default()
        }
    }

    fn edit_input(entry: &NotebookEntry, title: &str) -> UpdateNotebookEntryInput {
        UpdateNotebookEntryInput {
            id: entry.id.clone(),
            title: title.into(),
            body: entry.body.clone(),
            group: entry.group.clone(),
            source: entry.source.clone(),
            in_focus: entry.in_focus,
            position_fen: entry.position_fen.clone(),
            orientation: entry.orientation,
            line_san: entry.line_san.clone(),
            picture_id: entry.picture_id.clone(),
            when_to_use: None,

            ..Default::default()
        }
    }

    /// Step 21, D: the Coach changes an entry the player wrote, which stays the player's and
    /// carries the change as its mark; the player's edit clears the mark and blocks the undo.
    #[tokio::test]
    async fn the_coach_changes_a_players_entry_and_the_players_edit_blocks_the_undo() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        let user_note = store
            .create_entry(user_note_input("User note"))
            .await
            .unwrap();
        assert!(!user_note.coach_changed);

        let changed = store
            .coach_change_entry(CoachChangeEntryInput {
                turn_id: "t1".into(),
                id: user_note.id.clone(),
                title: "Sharpened".into(),
                body: "Mine, sharper".into(),
                group: Some("Endgames".into()),
                when_to_use: None,

                ..Default::default()
            })
            .await
            .unwrap()
            .done();
        assert_eq!(changed.writer, NotebookEntryWriter::User);
        assert!(changed.coach_changed);
        assert_eq!(changed.title, "Sharpened");
        let change = &store.list_coach_changes(Some("t1".into())).await.unwrap()[0];
        assert_eq!(change.entry_kind, CoachChangeKind::Note);
        assert!(change.can_undo);

        let edited = store
            .update_entry(edit_input(&changed, "Edited by me"), EditBase::Replace)
            .await
            .unwrap();
        assert!(!edited.coach_changed, "a player write clears the mark");
        let change = &store.list_coach_changes(Some("t1".into())).await.unwrap()[0];
        assert!(!change.can_undo);
        assert_eq!(
            store.undo_coach_change(change.id.clone()).await,
            Err(NotebookError::InvalidInput)
        );
        let kept = store.list_entries_for_test(NotebookEntryKind::Note).await;
        assert_eq!(kept[0].title, "Edited by me");
    }

    /// Step 21, D: undo of a Coach change of the player's entry restores the text and group and
    /// the mark the change replaced; a second change's undo leaves the first change's mark.
    #[tokio::test]
    async fn undo_of_a_change_to_a_players_entry_restores_text_and_the_previous_mark() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        let user_note = store
            .create_entry(user_note_input("Original"))
            .await
            .unwrap();
        let change = |title: &str, turn: &str| CoachChangeEntryInput {
            turn_id: turn.into(),
            id: user_note.id.clone(),
            title: title.into(),
            body: format!("{title} body"),
            group: None,
            when_to_use: None,

            ..Default::default()
        };
        store
            .coach_change_entry(change("First", "t1"))
            .await
            .unwrap()
            .done();
        store
            .coach_change_entry(change("Second", "t2"))
            .await
            .unwrap()
            .done();
        let second = store.list_coach_changes(Some("t2".into())).await.unwrap()[0].clone();
        let first = store.list_coach_changes(Some("t1".into())).await.unwrap()[0].clone();
        assert!(second.can_undo);
        assert!(!first.can_undo, "a later change comes first");

        assert_eq!(store.undo_coach_change(second.id.clone()).await, Ok(None));
        let entry = store
            .list_entries_for_test(NotebookEntryKind::Note)
            .await
            .remove(0);
        assert_eq!(entry.title, "First");
        assert!(entry.coach_changed, "the first change's mark is back");
        assert!(store.list_coach_changes(Some("t1".into())).await.unwrap()[0].can_undo);

        assert_eq!(store.undo_coach_change(first.id).await, Ok(None));
        let entry = store
            .list_entries_for_test(NotebookEntryKind::Note)
            .await
            .remove(0);
        assert_eq!(entry.title, "Original");
        assert_eq!(entry.body, "Mine");
        assert!(!entry.coach_changed);
    }

    /// Step 21, D: a Coach change of a lesson keeps its position, line and picture; archiving a
    /// principle in focus is refused with its own reason; an archive of the player's entry is
    /// undone with its mark.
    #[tokio::test]
    async fn the_coach_keeps_a_lessons_position_and_never_archives_a_focused_principle() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        let mut input = lesson_input("Lesson");
        input.picture_id = Some(photo_id('c'));
        let lesson = store.create_entry(input).await.unwrap();
        let changed = store
            .coach_change_entry(CoachChangeEntryInput {
                turn_id: "t1".into(),
                id: lesson.id.clone(),
                title: "Lesson, clearer".into(),
                body: "Why the knight goes to d5.".into(),
                group: None,
                when_to_use: None,

                ..Default::default()
            })
            .await
            .unwrap()
            .done();
        assert_eq!(changed.position_fen, lesson.position_fen);
        assert_eq!(changed.orientation, lesson.orientation);
        assert_eq!(changed.line_san, lesson.line_san);
        assert_eq!(changed.picture_id, lesson.picture_id);
        assert_eq!(changed.kind, NotebookEntryKind::Lesson);
        assert_eq!(
            store.list_coach_changes(Some("t1".into())).await.unwrap()[0].entry_kind,
            CoachChangeKind::Lesson
        );

        let mut principle = user_note_input("Focus");
        principle.kind = NotebookEntryKind::Principle;
        principle.in_focus = true;
        let principle = store.create_entry(principle).await.unwrap();
        assert_eq!(
            store
                .coach_archive_entry("t2".into(), principle.id.clone())
                .await,
            Ok(CoachEntryOutcome::Refused(CoachEntryRefusal::InFocus))
        );
        assert!(store
            .list_coach_changes(Some("t2".into()))
            .await
            .unwrap()
            .is_empty());

        let note = store
            .create_entry(user_note_input("Old idea"))
            .await
            .unwrap();
        let archived = store
            .coach_archive_entry("t3".into(), note.id.clone())
            .await
            .unwrap()
            .done();
        assert!(archived.archived && archived.coach_changed);
        let change = store
            .list_coach_changes(Some("t3".into()))
            .await
            .unwrap()
            .remove(0);
        assert_eq!(store.undo_coach_change(change.id).await, Ok(None));
        let restored = store.list_entries_for_test(NotebookEntryKind::Note).await;
        let restored = restored.iter().find(|e| e.id == note.id).unwrap();
        assert!(!restored.archived && !restored.coach_changed);
    }

    #[tokio::test]
    async fn user_actions_claim_coach_entries_and_block_the_coachs_undo() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);

        // 1) User edit makes Coach entry the user's; the Coach's write can no longer be undone.
        let e1 = store
            .coach_write_entry(CoachWriteEntryInput {
                turn_id: "t2".into(),
                kind: NotebookEntryKind::CoachNote,
                title: "Coach note 1".into(),
                body: "Original".into(),
                group: None,
                when_to_use: None,

                ..Default::default()
            })
            .await
            .unwrap();
        let e1_edited = store
            .update_entry(edit_input(&e1, "Edited by user"), EditBase::Replace)
            .await
            .unwrap();
        assert_eq!(e1_edited.writer, NotebookEntryWriter::User);
        let t2_changes = store.list_coach_changes(Some("t2".into())).await.unwrap();
        assert!(!t2_changes[0].can_undo);
        assert_eq!(
            store.undo_coach_change(t2_changes[0].id.clone()).await,
            Err(NotebookError::InvalidInput)
        );

        // 2) User archive makes Coach entry the user's.
        let e2 = store
            .coach_write_entry(CoachWriteEntryInput {
                turn_id: "t3".into(),
                kind: NotebookEntryKind::CoachNote,
                title: "Coach note 2".into(),
                body: String::new(),
                group: None,
                when_to_use: None,

                ..Default::default()
            })
            .await
            .unwrap();
        let e2_archived = store.set_entry_archived(e2.id.clone(), true).await.unwrap();
        assert_eq!(e2_archived.writer, NotebookEntryWriter::User);

        // 3) User restore of a Coach-archived entry makes it the user's; the archive's undo is
        // refused.
        let e3 = store
            .coach_write_entry(CoachWriteEntryInput {
                turn_id: "t4".into(),
                kind: NotebookEntryKind::CoachNote,
                title: "Coach note 3".into(),
                body: String::new(),
                group: None,
                when_to_use: None,

                ..Default::default()
            })
            .await
            .unwrap();
        store
            .coach_archive_entry("t4".into(), e3.id.clone())
            .await
            .unwrap()
            .done();
        let e3_restored = store
            .set_entry_archived(e3.id.clone(), false)
            .await
            .unwrap();
        assert_eq!(e3_restored.writer, NotebookEntryWriter::User);
        let archive = store
            .list_coach_changes(Some("t4".into()))
            .await
            .unwrap()
            .remove(0);
        assert_eq!(
            store.undo_coach_change(archive.id).await,
            Err(NotebookError::InvalidInput)
        );

        // 4) User focus set makes Coach principle the user's.
        let p1 = store
            .coach_write_entry(CoachWriteEntryInput {
                turn_id: "t5".into(),
                kind: NotebookEntryKind::Principle,
                title: "Coach principle".into(),
                body: String::new(),
                group: None,
                when_to_use: None,

                ..Default::default()
            })
            .await
            .unwrap();
        let p1_focused = store
            .set_principle_focus(p1.id.clone(), true)
            .await
            .unwrap();
        assert_eq!(p1_focused.writer, NotebookEntryWriter::User);
        assert_eq!(
            store.coach_archive_entry("t5".into(), p1.id.clone()).await,
            Ok(CoachEntryOutcome::Refused(CoachEntryRefusal::InFocus))
        );
    }

    #[tokio::test]
    async fn coach_change_undo_all_actions_ordering_idempotency_and_not_found() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);

        // Write -> Change -> Archive on the same entry.
        let entry = store
            .coach_write_entry(CoachWriteEntryInput {
                turn_id: "turn-a".into(),
                kind: NotebookEntryKind::CoachNote,
                title: "Initial title".into(),
                body: "Initial body".into(),
                group: Some("Initial group".into()),
                when_to_use: None,

                ..Default::default()
            })
            .await
            .unwrap();
        store
            .coach_change_entry(CoachChangeEntryInput {
                turn_id: "turn-a".into(),
                id: entry.id.clone(),
                title: "Changed title".into(),
                body: "Changed body".into(),
                group: None,
                when_to_use: None,

                ..Default::default()
            })
            .await
            .unwrap();
        store
            .coach_archive_entry("turn-a".into(), entry.id.clone())
            .await
            .unwrap()
            .done();

        let changes = store
            .list_coach_changes(Some("turn-a".into()))
            .await
            .unwrap();
        assert_eq!(changes.len(), 3);
        // Newest first: archived (can_undo), changed (!can_undo), written (!can_undo).
        let archived_rec = &changes[0];
        let changed_rec = &changes[1];
        let written_rec = &changes[2];
        assert_eq!(archived_rec.action, CoachChangeAction::Archived);
        assert!(archived_rec.can_undo);
        assert_eq!(changed_rec.action, CoachChangeAction::Changed);
        assert!(!changed_rec.can_undo);
        assert_eq!(written_rec.action, CoachChangeAction::Written);
        assert!(!written_rec.can_undo);

        // Undoing an earlier record while a later Coach change exists -> InvalidInput.
        assert_eq!(
            store.undo_coach_change(changed_rec.id.clone()).await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store.undo_coach_change(written_rec.id.clone()).await,
            Err(NotebookError::InvalidInput)
        );

        // 1) Undo archived -> entry restored, still Coach's.
        store
            .undo_coach_change(archived_rec.id.clone())
            .await
            .unwrap();
        let listed = store
            .list_entries(default_query(NotebookEntryKind::CoachNote))
            .await
            .unwrap();
        assert_eq!(listed.entries.len(), 1);
        assert!(!listed.entries[0].archived);
        assert_eq!(listed.entries[0].writer, NotebookEntryWriter::Coach);

        // Undoing an already-undone record succeeds as a no-op.
        store
            .undo_coach_change(archived_rec.id.clone())
            .await
            .unwrap();

        // 2) Undo changed -> previous title, body, group restored, search text updated.
        let changes_after_1 = store
            .list_coach_changes(Some("turn-a".into()))
            .await
            .unwrap();
        assert!(changes_after_1[0].undone);
        assert!(!changes_after_1[0].can_undo);
        assert!(changes_after_1[1].can_undo);

        store
            .undo_coach_change(changed_rec.id.clone())
            .await
            .unwrap();
        let listed = store
            .list_entries(NotebookListQuery {
                kind: NotebookEntryKind::CoachNote,
                include_archived: false,
                search: Some("initial body".into()),
                limit: 50,
                offset: 0,
            })
            .await
            .unwrap();
        assert_eq!(listed.entries.len(), 1);
        assert_eq!(listed.entries[0].title, "Initial title");
        assert_eq!(listed.entries[0].body, "Initial body");
        assert_eq!(listed.entries[0].group.as_deref(), Some("Initial group"));
        assert_eq!(listed.entries[0].writer, NotebookEntryWriter::Coach);

        // 3) Undo written -> entry deleted.
        store
            .undo_coach_change(written_rec.id.clone())
            .await
            .unwrap();
        let listed = store
            .list_entries(NotebookListQuery {
                kind: NotebookEntryKind::CoachNote,
                include_archived: true,
                search: None,
                limit: 50,
                offset: 0,
            })
            .await
            .unwrap();
        assert!(listed.entries.is_empty());

        // Missing entry -> NotFound.
        let e_del = store
            .coach_write_entry(CoachWriteEntryInput {
                turn_id: "turn-b".into(),
                kind: NotebookEntryKind::CoachNote,
                title: "Will be deleted".into(),
                body: String::new(),
                group: None,
                when_to_use: None,

                ..Default::default()
            })
            .await
            .unwrap();
        let rec_del = store
            .list_coach_changes(Some("turn-b".into()))
            .await
            .unwrap()
            .pop()
            .unwrap();
        store.delete_entry(e_del.id).await.unwrap();
        let rec_after_del = store
            .list_coach_changes(Some("turn-b".into()))
            .await
            .unwrap()
            .pop()
            .unwrap();
        assert!(!rec_after_del.can_undo);
        assert_eq!(
            store.undo_coach_change(rec_del.id).await,
            Err(NotebookError::NotFound)
        );

        // Unknown change id -> NotFound.
        assert_eq!(
            store.undo_coach_change("no-such-change".into()).await,
            Err(NotebookError::NotFound)
        );
    }

    #[tokio::test]
    async fn coach_change_log_prunes_at_500_and_list_returns_newest_50() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);

        let entry = store
            .coach_write_entry(CoachWriteEntryInput {
                turn_id: "turn-0".into(),
                kind: NotebookEntryKind::CoachNote,
                title: "Base".into(),
                body: String::new(),
                group: None,
                when_to_use: None,

                ..Default::default()
            })
            .await
            .unwrap();
        let oldest_change_id = store
            .list_coach_changes(Some("turn-0".into()))
            .await
            .unwrap()[0]
            .id
            .clone();

        // Add 505 more changes across distinct turns (total 506; oldest 6 pruned).
        for i in 1..=505 {
            store
                .coach_change_entry(CoachChangeEntryInput {
                    turn_id: format!("turn-{i}"),
                    id: entry.id.clone(),
                    title: format!("Title {i}"),
                    body: String::new(),
                    group: None,
                    when_to_use: None,

                    ..Default::default()
                })
                .await
                .unwrap();
        }

        // Verify DB retains at most 500 rows.
        let total_rows: i64 = {
            let db_path = dir.path().join("coach").join(NOTEBOOK_FILE_NAME);
            let conn = Connection::open(&db_path).unwrap();
            conn.query_row("SELECT COUNT(*) FROM CoachChanges", [], |row| row.get(0))
                .unwrap()
        };
        assert_eq!(total_rows, MAX_COACH_CHANGES_LOG as i64);

        // Dropped record returns NotFound on undo.
        assert_eq!(
            store.undo_coach_change(oldest_change_id).await,
            Err(NotebookError::NotFound)
        );

        // list_coach_changes(None) returns newest 50, newest first.
        let newest = store.list_coach_changes(None).await.unwrap();
        assert_eq!(newest.len(), MAX_COACH_CHANGES_LIST_LIMIT);
        assert_eq!(newest[0].entry_title, "Title 505");
        assert!(newest[0].can_undo);
        assert_eq!(newest[49].entry_title, "Title 456");
        assert!(!newest[49].can_undo);
    }

    #[tokio::test]
    async fn search_finds_coach_notes_and_export_includes_section_and_writers() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);

        store
            .create_entry(CreateNotebookEntryInput {
                kind: NotebookEntryKind::Principle,
                title: "My own principle".into(),
                body: "Check queen safety.".into(),
                group: None,
                source: None,
                in_focus: false,
                position_fen: None,
                orientation: None,
                line_san: Vec::new(),
                picture_id: None,
                when_to_use: None,

                ..Default::default()
            })
            .await
            .unwrap();

        let coach_note = store
            .coach_write_entry(CoachWriteEntryInput {
                turn_id: "turn-export".into(),
                kind: NotebookEntryKind::CoachNote,
                title: "Time trouble pattern".into(),
                body: "Often spends 8 minutes on move 12.".into(),
                group: Some("Habits".into()),
                when_to_use: None,

                ..Default::default()
            })
            .await
            .unwrap();

        // Search finds the Coach's note and counts it.
        let search_res = store
            .list_entries(NotebookListQuery {
                kind: NotebookEntryKind::CoachNote,
                include_archived: false,
                search: Some("MOVE 12".into()),
                limit: 50,
                offset: 0,
            })
            .await
            .unwrap();
        assert_eq!(search_res.entries.len(), 1);
        assert_eq!(search_res.entries[0].id, coach_note.id);
        assert_eq!(search_res.counts.coach_notes, 1);

        // Markdown export includes Coach's notes section and writer lines for every entry.
        let md = store.export_markdown().await.unwrap();
        assert!(md.contains("## Principles\n"));
        assert!(md.contains("#### My own principle\n\n- Written by: User\n"));
        assert!(md.contains("## Coach's notes\n"));
        assert!(md.contains("#### Time trouble pattern\n\n- Written by: Coach\n"));
    }

    #[tokio::test]
    async fn coach_change_log_orders_and_prunes_by_monotonic_seq_even_when_clock_steps_backwards() {
        let dir = tempfile::tempdir().unwrap();
        let clock_val = Arc::new(AtomicI64::new(5_000_000));
        let clock_ref = Arc::clone(&clock_val);
        let store = NotebookStore::for_test(
            AppDataDir::for_test(dir.path()),
            true,
            MAX_ENTRIES,
            Arc::new(move || clock_ref.load(Ordering::SeqCst)),
        );

        // First change at t = 5_000_000.
        let entry = store
            .coach_write_entry(CoachWriteEntryInput {
                turn_id: "turn-back".into(),
                kind: NotebookEntryKind::CoachNote,
                title: "Earlier at higher timestamp".into(),
                body: String::new(),
                group: None,
                when_to_use: None,

                ..Default::default()
            })
            .await
            .unwrap();
        let first_id = store
            .list_coach_changes(Some("turn-back".into()))
            .await
            .unwrap()[0]
            .id
            .clone();

        // Wall clock steps backwards on every subsequent change, so surviving rows have timestamps
        // that strictly disagree with their monotonic Seq order (Later 500 has the smallest
        // ChangedAt but the highest Seq).
        for i in 1..=500_i64 {
            clock_val.store(4_000_000 - i * 1_000, Ordering::SeqCst);
            store
                .coach_change_entry(CoachChangeEntryInput {
                    turn_id: format!("turn-later-{i}"),
                    id: entry.id.clone(),
                    title: format!("Later {i}"),
                    body: String::new(),
                    group: None,
                    when_to_use: None,

                    ..Default::default()
                })
                .await
                .unwrap();
        }

        // The earliest Seq record (with the highest timestamp) was pruned, NOT the newest Seq record.
        assert_eq!(
            store.undo_coach_change(first_id).await,
            Err(NotebookError::NotFound)
        );
        // list_coach_changes orders surviving rows by Seq DESC, NOT ChangedAt DESC.
        let newest = store.list_coach_changes(None).await.unwrap();
        assert_eq!(newest[0].entry_title, "Later 500");
        assert!(newest[0].can_undo);
        assert_eq!(newest[1].entry_title, "Later 499");
        assert!(!newest[1].can_undo);
        assert!(newest[0].changed_at < newest[1].changed_at);
    }

    #[tokio::test]
    async fn coach_change_log_failure_rolls_back_write_change_and_archive() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);

        // 1) Write rolled back when log insert fails.
        store.set_coach_change_log_fault(true);
        assert_eq!(
            store
                .coach_write_entry(CoachWriteEntryInput {
                    turn_id: "turn-rb".into(),
                    kind: NotebookEntryKind::CoachNote,
                    title: "Should roll back".into(),
                    body: "Never persisted".into(),
                    group: None,
                    when_to_use: None,

                    ..Default::default()
                })
                .await,
            Err(NotebookError::Storage)
        );
        let listed = store
            .list_entries(default_query(NotebookEntryKind::CoachNote))
            .await
            .unwrap();
        assert!(listed.entries.is_empty());
        assert!(store.list_coach_changes(None).await.unwrap().is_empty());

        // Write cleanly once.
        let entry = store
            .coach_write_entry(CoachWriteEntryInput {
                turn_id: "turn-ok".into(),
                kind: NotebookEntryKind::CoachNote,
                title: "Original".into(),
                body: "Original body".into(),
                group: Some("G1".into()),
                when_to_use: None,

                ..Default::default()
            })
            .await
            .unwrap();

        // 2) Change rolled back when log insert fails.
        store.set_coach_change_log_fault(true);
        assert_eq!(
            store
                .coach_change_entry(CoachChangeEntryInput {
                    turn_id: "turn-rb".into(),
                    id: entry.id.clone(),
                    title: "Mutated".into(),
                    body: "Mutated body".into(),
                    group: None,
                    when_to_use: None,

                    ..Default::default()
                })
                .await,
            Err(NotebookError::Storage)
        );
        let listed = store
            .list_entries(default_query(NotebookEntryKind::CoachNote))
            .await
            .unwrap();
        assert_eq!(listed.entries[0].title, "Original");
        assert_eq!(listed.entries[0].body, "Original body");
        assert_eq!(listed.entries[0].group.as_deref(), Some("G1"));
        assert_eq!(store.list_coach_changes(None).await.unwrap().len(), 1);

        // 3) Archive rolled back when log insert fails.
        store.set_coach_change_log_fault(true);
        assert_eq!(
            store
                .coach_archive_entry("turn-rb".into(), entry.id.clone())
                .await,
            Err(NotebookError::Storage)
        );
        let listed = store
            .list_entries(default_query(NotebookEntryKind::CoachNote))
            .await
            .unwrap();
        assert_eq!(listed.entries.len(), 1);
        assert!(!listed.entries[0].archived);
        assert_eq!(store.list_coach_changes(None).await.unwrap().len(), 1);
    }

    #[tokio::test]
    async fn material_totals_sums_time_per_material() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, 100);
        let empty = store.material_totals().await.unwrap();
        assert_eq!(
            empty,
            MaterialTotals {
                by_material: vec![]
            }
        );

        let material = |title: &str| CreateTrainingMaterialInput {
            title: title.into(),
            kind: None,
            area_id: None,
            location: None,
            note: String::new(),
            source: None,
            series: None,
            status: None,
        };
        let a = store.create_material(material("Woodpecker")).await.unwrap();
        let b = store
            .create_material(material("Endgame course"))
            .await
            .unwrap();
        let _c = store
            .create_material(material("Unused book"))
            .await
            .unwrap();
        store
            .set_material_status(b.id.clone(), Some(TrainingMaterialStatus::Completed))
            .await
            .unwrap();
        for (date, minutes, material_id) in [
            ("2026-11-24", 45, Some(a.id.clone())),
            ("2026-11-26", 30, Some(a.id.clone())),
            ("2026-10-01", 20, Some(b.id.clone())),
            ("2026-11-27", 15, None),
        ] {
            store
                .create_session_note(CreateTrainingSessionNoteInput {
                    date: date.into(),
                    minutes,
                    area_id: None,
                    material_id,
                    text: String::new(),
                })
                .await
                .unwrap();
        }
        let totals = store.material_totals().await.unwrap();
        let mut by_material = totals.by_material.clone();
        by_material.sort_by_key(|x| x.minutes);
        assert_eq!(
            by_material,
            vec![
                MaterialTime {
                    material_id: b.id.clone(),
                    minutes: 20,
                    sessions: 1,
                    last_date: "2026-10-01".into(),
                },
                MaterialTime {
                    material_id: a.id.clone(),
                    minutes: 75,
                    sessions: 2,
                    last_date: "2026-11-26".into(),
                },
            ]
        );
    }

    // -- Notes import (Coach 5a) ---------------------------------------------------------

    fn check(title: &str, body: &str) -> ImportCheckProposal {
        ImportCheckProposal {
            title: title.into(),
            body: body.into(),
        }
    }

    fn import_entry(kind: NotebookEntryKind, title: &str) -> ImportSaveEntry {
        ImportSaveEntry {
            kind,
            title: title.into(),
            body: "From my notes.".into(),
            group: Some("Openings".into()),
            position_fen: None,
            orientation: None,
        }
    }

    #[tokio::test]
    async fn the_import_check_compares_titles_and_long_bodies_without_case_and_white_space() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, 10);
        let mut kept = principle_input("Develop  your PIECES");
        kept.body = "Bring every piece out before the queen moves.".into();
        store.create_entry(kept).await.unwrap();
        let mut short = note_input("Short body");
        short.body = "Castle early.".into();
        store.create_entry(short).await.unwrap();
        // Bodies of exactly 19 and 20 characters after normalising: only the second is compared.
        let mut nineteen = note_input("Nineteen");
        nineteen.body = "abcdefghij  klmnopqr".into();
        store.create_entry(nineteen).await.unwrap();
        let mut twenty = note_input("Twenty");
        twenty.body = "abcdefghij klmnopqrs".into();
        store.create_entry(twenty).await.unwrap();
        let archived = store
            .create_entry(note_input("Archived title"))
            .await
            .unwrap();
        store.set_entry_archived(archived.id, true).await.unwrap();

        let result = store
            .import_check(vec![
                check(" develop your\tpieces ", ""),
                check("Other", "bring every piece out   before the QUEEN moves."),
                check("Other", "castle early."),
                check("Archived title", ""),
                check("New", ""),
                check("Other", "ABCDEFGHIJ KLMNOPQR"),
                check("Other", "ABCDEFGHIJ\tKLMNOPQRS"),
            ])
            .await
            .unwrap();
        // By title, by a body of at least 20 characters; short bodies and archived entries never.
        assert_eq!(
            result.in_notebook,
            vec![true, true, false, false, false, false, true]
        );
        assert_eq!(result.free, 5);
    }

    #[tokio::test]
    async fn the_import_check_refuses_a_page_over_fifty_and_a_field_over_its_bound() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        let page: Vec<_> = (0..MAX_IMPORT_CHECK_PAGE)
            .map(|n| check(&format!("T{n}"), ""))
            .collect();
        assert_eq!(
            store
                .import_check(page.clone())
                .await
                .unwrap()
                .in_notebook
                .len(),
            MAX_IMPORT_CHECK_PAGE
        );
        let mut over = page;
        over.push(check("one more", ""));
        assert_eq!(
            store.import_check(over).await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store
                .import_check(vec![check(&"t".repeat(MAX_TITLE_CHARS + 1), "")])
                .await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store
                .import_check(vec![check("t", &"b".repeat(MAX_BODY_BYTES + 1))])
                .await,
            Err(NotebookError::InvalidInput)
        );
    }

    #[tokio::test]
    async fn the_import_save_stores_every_entry_as_the_users_with_its_source_in_one_go() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, 10);
        let saved = store
            .import_save(
                vec![
                    import_entry(NotebookEntryKind::Principle, "Develop"),
                    import_entry(NotebookEntryKind::Lesson, "Rook endgames"),
                    import_entry(NotebookEntryKind::Note, "Trainer"),
                ],
                "Import, Schach-Training.docx, 30.11.2026".into(),
            )
            .await
            .unwrap();
        assert_eq!(saved, 3);
        for kind in [
            NotebookEntryKind::Principle,
            NotebookEntryKind::Lesson,
            NotebookEntryKind::Note,
        ] {
            let list = store.list_entries(default_query(kind)).await.unwrap();
            assert_eq!(list.entries.len(), 1);
            let entry = &list.entries[0];
            assert_eq!(entry.writer, NotebookEntryWriter::User);
            assert_eq!(
                entry.source.as_deref(),
                Some("Import, Schach-Training.docx, 30.11.2026")
            );
            assert_eq!(entry.group.as_deref(), Some("Openings"));
            assert!(entry.position_fen.is_none() && !entry.in_focus && !entry.archived);
        }
    }

    #[tokio::test]
    async fn the_import_save_is_one_transaction_and_takes_at_most_six_hundred_entries() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        store.create_entry(note_input("Existing")).await.unwrap();
        let source = || "Import, pasted text, 30.11.2026".to_owned();
        let notes = || async {
            store
                .list_entries(default_query(NotebookEntryKind::Note))
                .await
                .unwrap()
                .entries
                .len()
        };

        // A failure in the middle of the inserts (a trigger refuses the second row after every
        // check has passed) leaves none of the earlier rows behind.
        let conn = Connection::open(dir.path().join("coach").join(NOTEBOOK_FILE_NAME)).unwrap();
        conn.execute_batch(
            "CREATE TRIGGER refuse_boom BEFORE INSERT ON Entries WHEN NEW.Title = 'boom' \
             BEGIN SELECT RAISE(ABORT, 'refused'); END;",
        )
        .unwrap();
        drop(conn);
        let refused = store
            .import_save(
                vec![
                    import_entry(NotebookEntryKind::Note, "first"),
                    import_entry(NotebookEntryKind::Note, "boom"),
                    import_entry(NotebookEntryKind::Note, "third"),
                ],
                source(),
            )
            .await;
        assert!(refused.is_err());
        assert_eq!(notes().await, 1);

        // 600 entries are one import's bound; 601 are refused before anything is written.
        let many = |count: usize| -> Vec<ImportSaveEntry> {
            (0..count)
                .map(|n| import_entry(NotebookEntryKind::Note, &format!("Entry {n}")))
                .collect()
        };
        assert_eq!(
            store
                .import_save(many(MAX_IMPORT_SAVE_ENTRIES + 1), source())
                .await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(notes().await, 1);
        assert_eq!(
            store
                .import_save(many(MAX_IMPORT_SAVE_ENTRIES), source())
                .await,
            Ok(MAX_IMPORT_SAVE_ENTRIES as u32)
        );
    }

    #[tokio::test]
    async fn the_import_save_stores_a_lessons_confirmed_position_and_refuses_a_refused_one_whole() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, 10);
        let source = || "Import, Diagrams.docx, 01.12.2026".to_owned();
        let fen = "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1";
        let mut lesson = import_entry(NotebookEntryKind::Lesson, "King in front of the pawn");
        lesson.position_fen = Some(fen.into());
        lesson.orientation = Some(BoardOrientation::Black);
        let mut without_orientation = import_entry(NotebookEntryKind::Lesson, "White below");
        without_orientation.position_fen = Some(format!("  {fen}  "));
        let plain = import_entry(NotebookEntryKind::Lesson, "No position");
        assert_eq!(
            store
                .import_save(vec![lesson, without_orientation, plain], source())
                .await,
            Ok(3)
        );
        let lessons = store
            .list_entries(default_query(NotebookEntryKind::Lesson))
            .await
            .unwrap()
            .entries;
        let by_title = |title: &str| {
            lessons
                .iter()
                .find(|entry| entry.title == title)
                .expect("saved")
                .clone()
        };
        let stored = by_title("King in front of the pawn");
        assert_eq!(stored.position_fen.as_deref(), Some(fen));
        assert_eq!(stored.orientation, Some(BoardOrientation::Black));
        assert_eq!(stored.source.as_deref(), Some(source().as_str()));
        // A position without an orientation is seen from White's side, trimmed as sent.
        let white = by_title("White below");
        assert_eq!(white.position_fen.as_deref(), Some(fen));
        assert_eq!(white.orientation, Some(BoardOrientation::White));
        let none = by_title("No position");
        assert_eq!(none.position_fen, None);
        assert_eq!(none.orientation, None);

        // A refused position refuses the whole save: bad shape, a position on a principle or a
        // note, an orientation without a position.
        let mut control = import_entry(NotebookEntryKind::Lesson, "Control");
        control.position_fen = Some("4k3/8/8/8/8/8/4P3/4K3 w - -\n0 1".into());
        let mut too_long = import_entry(NotebookEntryKind::Lesson, "Too long");
        too_long.position_fen = Some("8".repeat(MAX_POSITION_FEN_CHARS + 1));
        let mut non_ascii = import_entry(NotebookEntryKind::Lesson, "Non ASCII");
        non_ascii.position_fen = Some("4k3/8/8/8/8/8/4P3/4K3 w - – 0 1".into());
        let mut on_principle = import_entry(NotebookEntryKind::Principle, "On a principle");
        on_principle.position_fen = Some(fen.into());
        let mut on_note = import_entry(NotebookEntryKind::Note, "On a note");
        on_note.orientation = Some(BoardOrientation::White);
        let mut orientation_only = import_entry(NotebookEntryKind::Lesson, "Orientation only");
        orientation_only.orientation = Some(BoardOrientation::Black);
        for refused in [
            control,
            too_long,
            non_ascii,
            on_principle,
            on_note,
            orientation_only,
        ] {
            let title = refused.title.clone();
            assert_eq!(
                store
                    .import_save(
                        vec![import_entry(NotebookEntryKind::Note, "Kept back"), refused],
                        source()
                    )
                    .await,
                Err(NotebookError::InvalidInput),
                "{title}"
            );
        }
        let notes = store
            .list_entries(default_query(NotebookEntryKind::Note))
            .await
            .unwrap()
            .entries;
        assert!(notes.is_empty());
    }

    #[test]
    fn an_import_save_entry_takes_an_optional_position_and_refuses_unknown_fields() {
        let entry: ImportSaveEntry = serde_json::from_value(serde_json::json!({
            "kind": "lesson", "title": "t", "body": "", "group": null,
            "positionFen": "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1", "orientation": "black"
        }))
        .unwrap();
        assert_eq!(entry.orientation, Some(BoardOrientation::Black));
        let plain: ImportSaveEntry = serde_json::from_value(serde_json::json!({
            "kind": "note", "title": "t", "body": "", "group": null
        }))
        .unwrap();
        assert_eq!(plain.position_fen, None);
        assert!(
            serde_json::from_value::<ImportSaveEntry>(serde_json::json!({
                "kind": "lesson", "title": "t", "body": "", "group": null, "picture": "data:x"
            }))
            .is_err()
        );
    }

    #[tokio::test]
    async fn the_import_save_stores_nothing_when_one_entry_is_refused_or_the_notebook_would_be_full(
    ) {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, 3);
        store.create_entry(note_input("Existing")).await.unwrap();
        let source = || "Import, pasted text, 30.11.2026".to_owned();
        let count = || async {
            let mut total = 0;
            for kind in [NotebookEntryKind::Principle, NotebookEntryKind::Note] {
                total += store
                    .list_entries(default_query(kind))
                    .await
                    .unwrap()
                    .entries
                    .len();
            }
            total
        };

        // One title over its bound, a coach note, an over-long source, no entries: nothing stored.
        let mut bad = import_entry(NotebookEntryKind::Note, "b");
        bad.title = "t".repeat(MAX_TITLE_CHARS + 1);
        for (entries, source) in [
            (
                vec![import_entry(NotebookEntryKind::Principle, "a"), bad],
                source(),
            ),
            (
                vec![import_entry(NotebookEntryKind::CoachNote, "c")],
                source(),
            ),
            (
                vec![import_entry(NotebookEntryKind::Procedure, "p")],
                source(),
            ),
            (
                vec![import_entry(NotebookEntryKind::Note, "d")],
                "s".repeat(MAX_SOURCE_CHARS + 1),
            ),
            (
                vec![import_entry(NotebookEntryKind::Note, "e")],
                "  ".to_owned(),
            ),
            (Vec::new(), source()),
        ] {
            assert_eq!(
                store.import_save(entries, source).await,
                Err(NotebookError::InvalidInput)
            );
        }
        assert_eq!(count().await, 1);

        // Three more would pass the capacity of 3: `full`, and nothing stored.
        let three: Vec<_> = ["x", "y", "z"]
            .iter()
            .map(|title| import_entry(NotebookEntryKind::Principle, title))
            .collect();
        assert_eq!(
            store.import_save(three.clone(), source()).await,
            Err(NotebookError::Full)
        );
        assert_eq!(count().await, 1);
        assert_eq!(
            store.import_save(three[..2].to_vec(), source()).await,
            Ok(2)
        );
        assert_eq!(count().await, 3);
        assert_eq!(store.import_check(vec![]).await.unwrap().free, 0);
    }

    // -----------------------------------------------------------------------
    // Schema 6: a lesson's picture (photo store id) and the photo sweep's read
    // -----------------------------------------------------------------------

    fn photo_id(hex: char) -> String {
        std::iter::repeat_n(hex, crate::coach::scoresheet_photo_store::PHOTO_ID_HEX_LEN).collect()
    }

    #[tokio::test]
    async fn v5_notebook_migrates_to_v6_and_its_lessons_have_no_picture() {
        let dir = tempfile::tempdir().unwrap();
        let coach_dir = dir.path().join("coach");
        fs::create_dir_all(&coach_dir).unwrap();
        let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(&notebook_v5_schema_sql()).unwrap();
            conn.execute(
                "INSERT INTO Entries ( \
                    Id, Kind, Writer, Title, Body, GroupName, Source, InFocus, Archived, \
                    PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt \
                 ) VALUES ('l-v5-1', 'lesson', 'user', 'Old lesson', '', NULL, NULL, 0, 0, \
                    NULL, NULL, NULL, 'old lesson', 1000, 1000)",
                [],
            )
            .unwrap();
        }
        let store = make_store(&dir, true, MAX_ENTRIES);
        let listed = store
            .list_entries(default_query(NotebookEntryKind::Lesson))
            .await
            .unwrap();
        assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
        assert_eq!(listed.entries.len(), 1);
        assert_eq!(listed.entries[0].title, "Old lesson");
        assert_eq!(listed.entries[0].picture_id, None);
        let backup = coach_dir
            .join(BACKUPS_DIR_NAME)
            .join(MIGRATION_V6_BACKUP_NAME);
        assert_eq!(read_user_version(&backup), SCHEMA_VERSION_V5);
    }

    // -----------------------------------------------------------------------
    // Schema 7: the chess background field (step 19, E)
    // -----------------------------------------------------------------------

    #[tokio::test]
    async fn v6_notebook_migrates_to_v7_keeps_its_profile_and_takes_a_background() {
        let dir = tempfile::tempdir().unwrap();
        let coach_dir = dir.path().join("coach");
        fs::create_dir_all(&coach_dir).unwrap();
        let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(&notebook_v6_schema_sql()).unwrap();
            conn.execute(
                "INSERT INTO PlayerProfile (Field, Text, Writer, UpdatedAt) \
                 VALUES ('style', 'Positional', 'coach', 1000), ('other', 'Blitz fan', 'user', 2000)",
                [],
            )
            .unwrap();
            // Schema 6 refuses the new field: the reason for the rebuild.
            assert!(conn
                .execute(
                    "INSERT INTO PlayerProfile (Field, Text, Writer, UpdatedAt) \
                     VALUES ('background', 'x', 'user', 1)",
                    [],
                )
                .is_err());
        }
        let store = make_store(&dir, true, MAX_ENTRIES);
        let profile = store.get_player_profile().await.unwrap();
        assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
        assert_eq!(profile.text_of(ProfileField::Style), Some("Positional"));
        assert_eq!(profile.text_of(ProfileField::Other), Some("Blitz fan"));
        let profile = store
            .set_player_profile_field(
                ProfileField::Background,
                "Ich spiele seit 1998.".into(),
                EditBase::Replace,
            )
            .await
            .unwrap();
        assert_eq!(
            profile.fields.iter().map(|f| f.field).collect::<Vec<_>>(),
            vec![
                ProfileField::Background,
                ProfileField::Style,
                ProfileField::Other
            ]
        );
        let backup = coach_dir
            .join(BACKUPS_DIR_NAME)
            .join(MIGRATION_V7_BACKUP_NAME);
        assert_eq!(read_user_version(&backup), SCHEMA_VERSION_V6);
    }

    // -----------------------------------------------------------------------
    // Schema 8: tasks and dates (step 20)
    // -----------------------------------------------------------------------

    #[tokio::test]
    async fn v7_notebook_migrates_to_v8_keeps_its_sessions_and_takes_tasks_and_dates() {
        let dir = tempfile::tempdir().unwrap();
        let coach_dir = dir.path().join("coach");
        fs::create_dir_all(&coach_dir).unwrap();
        let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(&notebook_v7_schema_sql()).unwrap();
            conn.execute(
                "INSERT INTO TrainingSessionNotes ( \
                    Id, Date, Minutes, AreaId, MaterialId, Text, CreatedAt, UpdatedAt \
                 ) VALUES ('sn-v7', '2026-12-01', 40, NULL, NULL, 'Old session', 1000, 1000)",
                [],
            )
            .unwrap();
        }
        let store = make_store(&dir, true, MAX_ENTRIES);
        let summary = store
            .training_minutes_summary(TrainingMinutesSummaryQuery {
                start_date: "2026-12-01".into(),
                end_date: "2026-12-07".into(),
            })
            .await
            .unwrap();
        assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
        assert_eq!(summary.total_minutes, 40);
        let tasks = store
            .create_tasks(calendar::CreateTrainingTasksInput {
                date: "2026-12-02".into(),
                title: "Tactics".into(),
                minutes: Some(20),
                area_id: None,
                material_id: None,
                repeat: None,
            })
            .await
            .unwrap();
        assert_eq!(tasks.len(), 1);
        let backup = coach_dir
            .join(BACKUPS_DIR_NAME)
            .join(MIGRATION_V8_BACKUP_NAME);
        assert_eq!(read_user_version(&backup), SCHEMA_VERSION_V7);
    }

    #[test]
    fn the_sweep_reads_the_lesson_picture_ids_of_a_v7_notebook() {
        let dir = tempfile::tempdir().unwrap();
        let app_data = AppDataDir::for_test(dir.path());
        let token = CancellationToken::new();
        let coach_dir = dir.path().join("coach");
        fs::create_dir_all(&coach_dir).unwrap();
        let conn = Connection::open(coach_dir.join(NOTEBOOK_FILE_NAME)).unwrap();
        conn.execute_batch(&notebook_v7_schema_sql()).unwrap();
        conn.execute(
            &format!(
                "INSERT INTO Entries ( \
                    Id, Kind, Writer, Title, Body, GroupName, Source, InFocus, Archived, \
                    PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt, PictureId \
                 ) VALUES ('l-v7', 'lesson', 'user', 'Old', '', NULL, NULL, 0, 0, \
                    NULL, NULL, NULL, 'old', 1000, 1000, '{}')",
                photo_id('d')
            ),
            [],
        )
        .unwrap();
        drop(conn);
        assert_eq!(
            lesson_picture_ids_for_sweep(&app_data, &token),
            Ok(vec![photo_id('d')])
        );
    }

    #[tokio::test]
    async fn a_v1_notebook_migrates_through_every_step_to_the_current_schema() {
        let dir = tempfile::tempdir().unwrap();
        let coach_dir = dir.path().join("coach");
        fs::create_dir_all(&coach_dir).unwrap();
        let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
        Connection::open(&db_path)
            .unwrap()
            .execute_batch(&notebook_v1_schema_sql())
            .unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        let mut input = lesson_input("After v1");
        input.picture_id = Some(photo_id('a'));
        let created = store.create_entry(input).await.unwrap();
        assert_eq!(created.picture_id, Some(photo_id('a')));
        assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
    }

    #[tokio::test]
    async fn only_a_lesson_keeps_a_valid_picture_id_and_update_writes_it_as_given() {
        let (store, _dir) = test_store().await;

        let mut input = lesson_input("Pictured");
        input.picture_id = Some(photo_id('b'));
        let lesson = store.create_entry(input).await.unwrap();
        assert_eq!(lesson.picture_id, Some(photo_id('b')));

        // A picture without a position is allowed.
        let mut input = lesson_input("Picture only");
        input.position_fen = None;
        input.orientation = None;
        input.line_san = Vec::new();
        input.picture_id = Some(photo_id('c'));
        let picture_only = store.create_entry(input).await.unwrap();
        assert_eq!(picture_only.position_fen, None);
        assert_eq!(picture_only.picture_id, Some(photo_id('c')));

        // Malformed ids (a path, upper case, too short) and an id on another kind are refused.
        for bad in ["../notebook.db3".to_owned(), photo_id('B'), "ab".repeat(31)] {
            let mut input = lesson_input("Bad");
            input.picture_id = Some(bad.clone());
            assert_eq!(
                store.create_entry(input).await,
                Err(NotebookError::InvalidInput),
                "{bad}"
            );
        }
        let mut principle = principle_input("No pictures");
        principle.picture_id = Some(photo_id('d'));
        assert_eq!(
            store.create_entry(principle).await,
            Err(NotebookError::InvalidInput)
        );
        let note = store.create_entry(note_input("A note")).await.unwrap();
        let mut update = update_input(note.id.clone(), "A note");
        update.picture_id = Some(photo_id('d'));
        assert_eq!(
            store.update_entry(update, EditBase::Replace).await,
            Err(NotebookError::InvalidInput)
        );

        // Archiving keeps the picture; update replaces it and `None` removes it.
        let archived = store
            .set_entry_archived(lesson.id.clone(), true)
            .await
            .unwrap();
        assert_eq!(archived.picture_id, Some(photo_id('b')));
        let mut update = update_input(lesson.id.clone(), "Pictured");
        update.picture_id = Some(photo_id('e'));
        let updated = store.update_entry(update, EditBase::Replace).await.unwrap();
        assert_eq!(updated.picture_id, Some(photo_id('e')));
        let updated = store
            .update_entry(
                update_input(lesson.id.clone(), "Pictured"),
                EditBase::Replace,
            )
            .await
            .unwrap();
        assert_eq!(updated.picture_id, None);
    }

    #[tokio::test]
    async fn the_sweep_reads_the_lesson_picture_ids_of_a_v6_notebook() {
        let (store, dir) = test_store().await;
        let app_data = AppDataDir::for_test(dir.path());
        let token = CancellationToken::new();
        // No coach root yet: no references.
        assert_eq!(
            lesson_picture_ids_for_sweep(&app_data, &token),
            Ok(Vec::new())
        );

        let mut input = lesson_input("Pictured");
        input.picture_id = Some(photo_id('a'));
        store.create_entry(input).await.unwrap();
        store.create_entry(lesson_input("Without")).await.unwrap();
        // A lesson without a picture (NULL) stays in the notebook and is not read.
        store
            .create_entry(lesson_input("Still without"))
            .await
            .unwrap();
        // A stored value that is no photo id names nothing and is skipped.
        {
            let conn = Connection::open(dir.path().join("coach").join(NOTEBOOK_FILE_NAME)).unwrap();
            conn.execute(
                "UPDATE Entries SET PictureId = '../x' WHERE Title = 'Without'",
                [],
            )
            .unwrap();
        }
        assert_eq!(
            lesson_picture_ids_for_sweep(&app_data, &token),
            Ok(vec![photo_id('a')])
        );
    }

    #[test]
    fn the_picture_id_must_be_sent_and_only_null_means_no_picture() {
        let update =
            |value: serde_json::Value| serde_json::from_value::<UpdateNotebookEntryInput>(value);
        let fields = serde_json::json!({
            "id": "e1", "title": "T", "body": "", "group": null, "source": null,
            "inFocus": false, "positionFen": null, "orientation": null, "lineSan": [],
            "whenToUse": null,
            "sourceId": null, "contentId": null, "rowNumberHint": null,
            "originLabel": null, "originWhite": null
        });
        assert!(
            update(fields.clone()).is_err(),
            "an absent pictureId is refused"
        );
        let mut with_null = fields.clone();
        with_null["pictureId"] = serde_json::Value::Null;
        assert_eq!(update(with_null.clone()).unwrap().picture_id, None);
        assert_eq!(update(with_null.clone()).unwrap().when_to_use, None);
        assert_eq!(update(with_null).unwrap().source_id, None);
        let mut with_id = fields.clone();
        with_id["pictureId"] = serde_json::json!(photo_id('a'));
        assert_eq!(update(with_id).unwrap().picture_id, Some(photo_id('a')));
        let mut without_when = fields.clone();
        without_when["pictureId"] = serde_json::Value::Null;
        without_when.as_object_mut().unwrap().remove("whenToUse");
        assert!(
            update(without_when).is_err(),
            "an absent whenToUse is refused"
        );
        let mut without_origin = fields.clone();
        without_origin["pictureId"] = serde_json::Value::Null;
        without_origin.as_object_mut().unwrap().remove("sourceId");
        assert!(
            update(without_origin).is_err(),
            "an absent sourceId is refused"
        );

        let create = serde_json::json!({
            "kind": "lesson", "title": "T", "body": "", "group": null, "source": null,
            "inFocus": false, "positionFen": null, "orientation": null, "lineSan": []
        });
        assert!(serde_json::from_value::<CreateNotebookEntryInput>(create).is_err());
        let create_without_origin = serde_json::json!({
            "kind": "lesson", "title": "T", "body": "", "group": null, "source": null,
            "inFocus": false, "positionFen": null, "orientation": null, "lineSan": [],
            "pictureId": null
        });
        assert!(serde_json::from_value::<CreateNotebookEntryInput>(create_without_origin).is_err());
    }

    #[test]
    fn the_sweep_read_treats_only_valid_older_notebooks_as_without_pictures() {
        let dir = tempfile::tempdir().unwrap();
        let app_data = AppDataDir::for_test(dir.path());
        let token = CancellationToken::new();
        let coach_dir = dir.path().join("coach");
        fs::create_dir_all(&coach_dir).unwrap();
        let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
        // Coach root without a notebook: no references.
        assert_eq!(
            lesson_picture_ids_for_sweep(&app_data, &token),
            Ok(Vec::new())
        );

        // A valid version-5 notebook has no PictureId column yet: no references.
        Connection::open(&db_path)
            .unwrap()
            .execute_batch(&notebook_v5_schema_sql())
            .unwrap();
        assert_eq!(
            lesson_picture_ids_for_sweep(&app_data, &token),
            Ok(Vec::new())
        );

        // A newer notebook may hold pictures this build cannot read: abort.
        Connection::open(&db_path)
            .unwrap()
            .execute_batch(&format!("PRAGMA user_version = {};", SCHEMA_VERSION + 1))
            .unwrap();
        assert_eq!(
            lesson_picture_ids_for_sweep(&app_data, &token),
            Err(ErrorCategory::Database)
        );

        // A zero-byte file reads as version 0: damaged, abort.
        fs::remove_file(&db_path).unwrap();
        fs::write(&db_path, b"").unwrap();
        assert_eq!(
            lesson_picture_ids_for_sweep(&app_data, &token),
            Err(ErrorCategory::Database)
        );

        // Bytes that are no SQLite file: abort.
        fs::write(
            &db_path,
            b"not a sqlite database, only garbage bytes ......",
        )
        .unwrap();
        assert!(lesson_picture_ids_for_sweep(&app_data, &token).is_err());

        // A version-6 number without the column (a damaged schema): abort.
        fs::remove_file(&db_path).unwrap();
        Connection::open(&db_path)
            .unwrap()
            .execute_batch(&format!(
                "CREATE TABLE Entries (Id TEXT); PRAGMA user_version = {SCHEMA_VERSION};"
            ))
            .unwrap();
        assert_eq!(
            lesson_picture_ids_for_sweep(&app_data, &token),
            Err(ErrorCategory::Database)
        );
    }

    // -----------------------------------------------------------------------
    // Schema 9: the Coach's memory of the player (step 21)
    // -----------------------------------------------------------------------

    #[tokio::test]
    async fn v8_notebook_migrates_to_v9_keeps_entries_changes_and_materials() {
        let dir = tempfile::tempdir().unwrap();
        let coach_dir = dir.path().join("coach");
        fs::create_dir_all(&coach_dir).unwrap();
        let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(&notebook_v8_schema_sql()).unwrap();
            conn.execute_batch(
                "INSERT INTO Entries ( \
                    Id, Kind, Writer, Title, Body, GroupName, Source, InFocus, Archived, \
                    PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt \
                 ) VALUES ('e-v8', 'note', 'coach', 'Kept', 'Body', NULL, NULL, 0, 0, \
                    NULL, NULL, NULL, 'kept', 1000, 1000); \
                 INSERT INTO CoachChanges ( \
                    Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, Undone \
                 ) VALUES ('c-v8', 1000, 'turn-v8', 'written', 'e-v8', 'note', 'Kept', 0); \
                 INSERT INTO TrainingMaterials ( \
                    Id, Title, Kind, AreaId, Location, Note, Finished, CreatedAt, UpdatedAt \
                 ) VALUES ('m-v8', 'Old book', NULL, NULL, NULL, '', 0, 1000, 1000);",
            )
            .unwrap();
        }
        let store = make_store(&dir, true, MAX_ENTRIES);
        let changes = store
            .list_coach_changes(Some("turn-v8".into()))
            .await
            .unwrap();
        assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
        assert_eq!(changes.len(), 1);
        assert!(changes[0].can_undo, "a v8 Coach entry keeps its undo");
        let entries = store.list_entries_for_test(NotebookEntryKind::Note).await;
        assert_eq!(entries[0].title, "Kept");
        assert!(!entries[0].coach_changed);
        let conn = Connection::open(&db_path).unwrap();
        let material_mark: Option<String> = conn
            .query_row(
                "SELECT CoachChangeId FROM TrainingMaterials WHERE Id = 'm-v8'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(material_mark, None);
        // The rebuilt log admits the new kinds.
        conn.execute(
            "INSERT INTO CoachChanges (Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle) \
             VALUES ('c-m', 1, 't', 'written', 'm-v8', 'material', 'Old book')",
            [],
        )
        .unwrap();
        let backup = coach_dir
            .join(BACKUPS_DIR_NAME)
            .join(MIGRATION_V9_BACKUP_NAME);
        assert_eq!(read_user_version(&backup), SCHEMA_VERSION_V8);
    }

    #[test]
    fn the_sweep_reads_the_lesson_picture_ids_of_a_v8_and_a_v9_notebook() {
        for (name, schema) in [
            ("v8", notebook_v8_schema_sql()),
            ("v9", notebook_schema_sql()),
        ] {
            let dir = tempfile::tempdir().unwrap();
            let app_data = AppDataDir::for_test(dir.path());
            let token = CancellationToken::new();
            let coach_dir = dir.path().join("coach");
            fs::create_dir_all(&coach_dir).unwrap();
            let conn = Connection::open(coach_dir.join(NOTEBOOK_FILE_NAME)).unwrap();
            conn.execute_batch(&schema).unwrap();
            conn.execute(
                &format!(
                    "INSERT INTO Entries ( \
                        Id, Kind, Writer, Title, Body, GroupName, Source, InFocus, Archived, \
                        PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt, PictureId \
                     ) VALUES ('l', 'lesson', 'user', 'L', '', NULL, NULL, 0, 0, \
                        NULL, NULL, NULL, 'l', 1000, 1000, '{}')",
                    photo_id('e')
                ),
                [],
            )
            .unwrap();
            drop(conn);
            assert_eq!(
                lesson_picture_ids_for_sweep(&app_data, &token),
                Ok(vec![photo_id('e')]),
                "{name}"
            );
        }
    }

    fn coach_material_input(turn: &str, title: &str) -> CoachCreateMaterialInput {
        CoachCreateMaterialInput {
            turn_id: turn.into(),
            title: title.into(),
            kind: Some("notes".into()),
            area_id: None,
            note: String::new(),
            source: None,
            series: None,
            status: None,
        }
    }

    /// Step 21, C: a Coach material is created with its change record and mark, counts in the
    /// turn's changes, is undone while unchanged, and the take-back removes both rows.
    #[tokio::test]
    async fn a_coach_material_is_recorded_undone_and_taken_back() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        let created = store
            .coach_create_material(coach_material_input("t1", "Notes from Michel"))
            .await
            .unwrap();
        assert_eq!(created.material.title, "Notes from Michel");
        let changes = store.list_coach_changes(Some("t1".into())).await.unwrap();
        assert_eq!(changes.len(), 1);
        assert_eq!(changes[0].entry_kind, CoachChangeKind::Material);
        assert_eq!(changes[0].action, CoachChangeAction::Written);
        assert_eq!(changes[0].id, created.change_id);
        assert!(changes[0].can_undo);

        // Undo deletes the material and answers its id, whose file the caller removes.
        assert_eq!(
            store.undo_coach_change(created.change_id.clone()).await,
            Ok(Some(created.material.id.clone()))
        );
        assert!(store.material_titles().await.unwrap().is_empty());
        assert_eq!(store.undo_coach_change(created.change_id).await, Ok(None));

        // The take-back after a failed file store removes the material and its record.
        let second = store
            .coach_create_material(coach_material_input("t2", "Pasted"))
            .await
            .unwrap();
        store
            .coach_discard_material(second.change_id.clone(), second.material.id.clone())
            .await
            .unwrap();
        assert!(store.material_titles().await.unwrap().is_empty());
        assert!(store
            .list_coach_changes(Some("t2".into()))
            .await
            .unwrap()
            .is_empty());

        // Six changes per turn, materials included.
        for index in 0..MAX_COACH_CHANGES_PER_TURN {
            store
                .coach_create_material(coach_material_input("t3", &format!("M{index}")))
                .await
                .unwrap();
        }
        assert_eq!(
            store
                .coach_create_material(coach_material_input("t3", "Seventh"))
                .await,
            Err(NotebookError::Full)
        );
    }

    /// Step 21, C: the undo of a Coach material is refused once the player changed it, logged a
    /// session with it, or attached or removed its file (the mark is cleared).
    #[tokio::test]
    async fn a_coach_materials_undo_is_refused_once_the_player_used_it() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);

        let edited = store
            .coach_create_material(coach_material_input("t1", "Edited"))
            .await
            .unwrap();
        store
            .update_material(
                UpdateTrainingMaterialInput {
                    id: edited.material.id.clone(),
                    title: "Edited by me".into(),
                    kind: None,
                    area_id: None,
                    location: None,
                    note: String::new(),
                    source: None,
                    series: None,
                    status: None,
                },
                EditBase::Replace,
            )
            .await
            .unwrap();
        assert!(!store.list_coach_changes(Some("t1".into())).await.unwrap()[0].can_undo);
        assert_eq!(
            store.undo_coach_change(edited.change_id).await,
            Err(NotebookError::InvalidInput)
        );

        let finished = store
            .coach_create_material(coach_material_input("t2", "Finished"))
            .await
            .unwrap();
        store
            .set_material_status(
                finished.material.id.clone(),
                Some(TrainingMaterialStatus::Completed),
            )
            .await
            .unwrap();
        assert_eq!(
            store.undo_coach_change(finished.change_id).await,
            Err(NotebookError::InvalidInput)
        );

        let used = store
            .coach_create_material(coach_material_input("t3", "Used"))
            .await
            .unwrap();
        store
            .create_session_note(CreateTrainingSessionNoteInput {
                date: "2026-12-09".into(),
                minutes: 30,
                area_id: None,
                material_id: Some(used.material.id.clone()),
                text: String::new(),
            })
            .await
            .unwrap();
        assert!(!store.list_coach_changes(Some("t3".into())).await.unwrap()[0].can_undo);
        assert_eq!(
            store.undo_coach_change(used.change_id).await,
            Err(NotebookError::InvalidInput)
        );

        let filed = store
            .coach_create_material(coach_material_input("t4", "Filed"))
            .await
            .unwrap();
        store
            .clear_material_coach_mark(filed.material.id.clone())
            .await
            .unwrap();
        assert_eq!(
            store.undo_coach_change(filed.change_id).await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(store.material_titles().await.unwrap().len(), 4);
    }

    /// Step 21, C: the undo command path removes the file of the Coach material it deletes.
    #[tokio::test]
    async fn undoing_a_coach_material_removes_its_file() {
        use crate::coach::material_file::{parts_from_text, MaterialFileKind};
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        let files = MaterialFileStore::for_test(AppDataDir::for_test(dir.path()));
        let created = store
            .coach_create_material(coach_material_input("t1", "Pasted"))
            .await
            .unwrap();
        files
            .store_file(
                created.material.id.clone(),
                "Pasted.txt".into(),
                5,
                parts_from_text("# One\nText", MaterialFileKind::Text),
            )
            .await
            .unwrap();
        assert_eq!(files.file_summaries(&store, None).await.unwrap().len(), 1);
        undo_coach_change_with_file(&store, &files, created.change_id)
            .await
            .unwrap();
        assert!(files.file_summaries(&store, None).await.unwrap().is_empty());
    }

    /// Step 21, B: the map counts active principles, lessons and notes by kind and group.
    #[tokio::test]
    async fn the_notebook_map_counts_active_entries_by_kind_and_group() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        for (kind, group, archived) in [
            (NotebookEntryKind::Principle, Some("Endgames"), false),
            (NotebookEntryKind::Principle, Some("Endgames"), false),
            (NotebookEntryKind::Principle, None, false),
            (NotebookEntryKind::Principle, Some("Endgames"), true),
            (NotebookEntryKind::Note, Some("Openings"), false),
        ] {
            let mut input = user_note_input("Entry");
            input.kind = kind;
            input.group = group.map(str::to_owned);
            let entry = store.create_entry(input).await.unwrap();
            if archived {
                store.set_entry_archived(entry.id, true).await.unwrap();
            }
        }
        store
            .coach_write_entry(CoachWriteEntryInput {
                turn_id: "t".into(),
                kind: NotebookEntryKind::CoachNote,
                title: "Not on the map".into(),
                body: String::new(),
                group: Some("Profile".into()),
                when_to_use: None,

                ..Default::default()
            })
            .await
            .unwrap();
        let mut map = store.notebook_map().await.unwrap();
        map.sort_by(|a, b| (a.kind.as_str(), &a.group).cmp(&(b.kind.as_str(), &b.group)));
        assert_eq!(
            map,
            vec![
                NotebookMapGroup {
                    kind: NotebookEntryKind::Note,
                    group: Some("Openings".into()),
                    count: 1
                },
                NotebookMapGroup {
                    kind: NotebookEntryKind::Principle,
                    group: None,
                    count: 1
                },
                NotebookMapGroup {
                    kind: NotebookEntryKind::Principle,
                    group: Some("Endgames".into()),
                    count: 2
                },
            ]
        );
    }

    /// Step 21, D: a change without a group keeps the entry's group, an empty group removes it,
    /// and undo restores the group the change replaced.
    #[tokio::test]
    async fn a_coach_change_keeps_or_removes_the_group_and_undo_restores_it() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        let mut input = user_note_input("Grouped");
        input.group = Some("Endgames".into());
        let note = store.create_entry(input).await.unwrap();
        let change = |group: Option<&str>, turn: &str| CoachChangeEntryInput {
            turn_id: turn.into(),
            id: note.id.clone(),
            title: "Grouped".into(),
            body: "New words".into(),
            group: group.map(str::to_owned),
            when_to_use: None,

            ..Default::default()
        };
        let kept = store
            .coach_change_entry(change(None, "t1"))
            .await
            .unwrap()
            .done();
        assert_eq!(kept.group.as_deref(), Some("Endgames"));
        let removed = store
            .coach_change_entry(change(Some(""), "t2"))
            .await
            .unwrap()
            .done();
        assert_eq!(removed.group, None);
        let last = store
            .list_coach_changes(Some("t2".into()))
            .await
            .unwrap()
            .remove(0);
        store.undo_coach_change(last.id).await.unwrap();
        let entry = store
            .list_entries_for_test(NotebookEntryKind::Note)
            .await
            .remove(0);
        assert_eq!(entry.group.as_deref(), Some("Endgames"));
    }

    /// Step 21, C: a task that uses a Coach material ends its undo too.
    #[tokio::test]
    async fn a_task_with_a_coach_material_ends_its_undo() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        let planned = store
            .coach_create_material(coach_material_input("t1", "Planned"))
            .await
            .unwrap();
        store
            .create_tasks(calendar::CreateTrainingTasksInput {
                date: "2026-12-10".into(),
                title: "Read it".into(),
                minutes: Some(20),
                area_id: None,
                material_id: Some(planned.material.id.clone()),
                repeat: None,
            })
            .await
            .unwrap();
        assert!(!store.list_coach_changes(Some("t1".into())).await.unwrap()[0].can_undo);
        assert_eq!(
            store.undo_coach_change(planned.change_id).await,
            Err(NotebookError::InvalidInput)
        );
    }

    // ---- Coach write access, area 1: the Coach writes game notes ----

    /// A 64-hex analysis key from a short hex pattern.
    fn note_key(pattern: &str) -> String {
        pattern.repeat(64 / pattern.len())
    }

    fn coach_note_header(key: &str) -> GameNoteHeader {
        let input = sample_game_note_input(note_key(key));
        GameNoteHeader {
            analysis_key: input.analysis_key,
            white: input.white,
            black: input.black,
            date: input.date,
            date_key: input.date_key,
            result: input.result,
            event: input.event,
            mainline_plies: input.mainline_plies,
            start_fen: input.start_fen,
            orientation: input.orientation,
            mainline_san: input.mainline_san,
            time_class: None,
        }
    }

    fn coach_takeaway(moves_before: Option<u32>, text: &str) -> CoachGameNoteTakeaway {
        match moves_before {
            Some(n) => CoachGameNoteTakeaway {
                moves_before: Some(n),
                position_fen: Some(
                    "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1".into(),
                ),
                move_san: Some("e4".into()),
                move_label: Some("1. e4".into()),
                category: None,
                text: text.into(),
            },
            None => CoachGameNoteTakeaway {
                moves_before: None,
                position_fen: None,
                move_san: None,
                move_label: None,
                category: None,
                text: text.into(),
            },
        }
    }

    fn coach_note_write(turn: &str, key: &str, conclusion: &str) -> CoachGameNoteWrite {
        CoachGameNoteWrite {
            turn_id: turn.into(),
            header: coach_note_header(key),
            conclusion: conclusion.into(),
            takeaways: Vec::new(),
            principle_marks: Vec::new(),
            mode: GameNoteWriteMode::Add,
            player_agreed: false,
            source_id: None,
            content_id: None,
            row_number_hint: None,
        }
    }

    fn created_change(outcome: CoachGameNoteOutcome) -> (GameNote, String) {
        match outcome {
            CoachGameNoteOutcome::Created { note, change_id }
            | CoachGameNoteOutcome::Updated { note, change_id } => (note, change_id),
            other => panic!("expected a write, got {other:?}"),
        }
    }

    async fn stored_note(store: &Arc<NotebookStore>, key: &str) -> Option<GameNote> {
        store.get_game_note(note_key(key)).await.unwrap()
    }

    /// f-20261211-05: the game note dialog's save is refused when the Coach wrote the note after
    /// the dialog loaded it, and the Coach's note stays. After the conflict the player can still
    /// save their version on purpose.
    #[tokio::test]
    async fn a_player_save_over_a_game_note_the_coach_wrote_meanwhile_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        let mut draft = sample_game_note_input(note_key("a"));
        draft.conclusion = "Mine.".into();

        // The dialog opened on a game without a note; the Coach writes one meanwhile.
        let (coach_note, _) = created_change(
            store
                .coach_write_game_note(coach_note_write("t1", "a", "Coach text."))
                .await
                .unwrap(),
        );
        assert_eq!(
            store.save_game_note(draft.clone(), EditBase::Nothing).await,
            Err(NotebookError::Conflict)
        );
        assert_eq!(stored_note(&store, "a").await, Some(coach_note.clone()));

        // A dialog that loaded the Coach's note saves over it.
        let saved = store
            .save_game_note(
                draft.clone(),
                EditBase::Loaded {
                    updated_at: coach_note.updated_at,
                },
            )
            .await
            .unwrap();
        assert_eq!(saved.conclusion, "Mine.");

        // The Coach adds to it; the stamp the dialog loaded is now stale.
        let (added, _) = created_change(
            store
                .coach_write_game_note(coach_note_write("t2", "a", "More."))
                .await
                .unwrap(),
        );
        assert_eq!(
            store
                .save_game_note(
                    draft.clone(),
                    EditBase::Loaded {
                        updated_at: saved.updated_at,
                    },
                )
                .await,
            Err(NotebookError::Conflict)
        );
        assert_eq!(stored_note(&store, "a").await, Some(added.clone()));

        // Emptying the note it loaded deletes nothing the Coach wrote since.
        assert_eq!(
            store
                .delete_game_note(
                    note_key("a"),
                    EditBase::Loaded {
                        updated_at: saved.updated_at,
                    },
                )
                .await,
            Err(NotebookError::Conflict)
        );
        assert_eq!(stored_note(&store, "a").await, Some(added));

        // Told about the change, the player saves their version anyway.
        let replaced = store
            .save_game_note(draft, EditBase::Replace)
            .await
            .unwrap();
        assert_eq!(replaced.conclusion, "Mine.");
    }

    /// f-20261211-05: a note entry the Coach changed while the player's dialog was open is not
    /// overwritten by the dialog's save.
    #[tokio::test]
    async fn a_player_save_over_an_entry_the_coach_changed_meanwhile_is_refused() {
        let (store, _dir) = test_store().await;
        let loaded = store.create_entry(note_input("Calculate")).await.unwrap();
        store
            .coach_change_entry(CoachChangeEntryInput {
                turn_id: "turn-1".into(),
                id: loaded.id.clone(),
                title: "Calculate".into(),
                body: "Coach body.".into(),
                group: None,
                when_to_use: None,

                ..Default::default()
            })
            .await
            .unwrap()
            .done();
        assert_eq!(
            store
                .update_entry(
                    update_input(loaded.id.clone(), "Mine"),
                    EditBase::Loaded {
                        updated_at: loaded.updated_at,
                    },
                )
                .await,
            Err(NotebookError::Conflict)
        );
        let stored = store.list_entries_for_test(NotebookEntryKind::Note).await;
        assert_eq!(stored.len(), 1);
        assert_eq!(stored[0].body, "Coach body.");
    }

    /// f-20261211-05: every other player editor of a training item refuses a save based on an
    /// older load. The Coach's writers store through the same `*_tx` helpers as these player
    /// saves, so a second save stands in for the Coach's write.
    #[tokio::test]
    async fn training_saves_based_on_an_older_load_are_refused() {
        let (store, _dir) = test_store().await;
        let plan_input = |goal: &str| SaveTrainingPlanInput {
            goal: goal.into(),
            note: String::new(),
            first_weekday: 1,
            areas: Vec::new(),
            weekly_questions: Vec::new(),
            monthly_questions: Vec::new(),
        };
        let plan = store
            .save_training_plan(plan_input("First"), EditBase::Nothing)
            .await
            .unwrap();
        assert_eq!(
            store
                .save_training_plan(plan_input("Second"), EditBase::Nothing)
                .await,
            Err(NotebookError::Conflict),
            "a dialog that found no plan cannot replace one stored meanwhile"
        );
        store
            .save_training_plan(
                plan_input("Second"),
                EditBase::Loaded {
                    updated_at: plan.updated_at,
                },
            )
            .await
            .unwrap();
        assert_eq!(
            store
                .save_training_plan(
                    plan_input("Third"),
                    EditBase::Loaded {
                        updated_at: plan.updated_at,
                    },
                )
                .await,
            Err(NotebookError::Conflict)
        );
        let stored_plan = store.get_training_plan().await.unwrap().plan.unwrap();
        assert_eq!(stored_plan.goal, "Second");

        let material_input = |id: &str, note: &str| UpdateTrainingMaterialInput {
            id: id.into(),
            title: "Woodpecker".into(),
            kind: None,
            area_id: None,
            location: None,
            note: note.into(),
            source: None,
            series: None,
            status: None,
        };
        let material = store
            .create_material(CreateTrainingMaterialInput {
                title: "Woodpecker".into(),
                kind: None,
                area_id: None,
                location: None,
                note: String::new(),
                source: None,
                series: None,
                status: None,
            })
            .await
            .unwrap();
        let loaded = EditBase::Loaded {
            updated_at: material.updated_at,
        };
        store
            .update_material(material_input(&material.id, "Other window."), loaded)
            .await
            .unwrap();
        assert_eq!(
            store
                .update_material(material_input(&material.id, "Mine."), loaded)
                .await,
            Err(NotebookError::Conflict)
        );

        let session_input = |id: &str, text: &str| UpdateTrainingSessionNoteInput {
            id: id.into(),
            date: "2026-11-26".into(),
            minutes: 30,
            area_id: None,
            material_id: None,
            text: text.into(),
        };
        let session = store
            .create_session_note(CreateTrainingSessionNoteInput {
                date: "2026-11-26".into(),
                minutes: 30,
                area_id: None,
                material_id: None,
                text: "Lucena drill".into(),
            })
            .await
            .unwrap();
        let loaded = EditBase::Loaded {
            updated_at: session.updated_at,
        };
        store
            .update_session_note(session_input(&session.id, "Other window."), loaded)
            .await
            .unwrap();
        assert_eq!(
            store
                .update_session_note(session_input(&session.id, "Mine."), loaded)
                .await,
            Err(NotebookError::Conflict)
        );

        let answer = |text: &str| TrainingReviewAnswer {
            question: "What went well?".into(),
            answer: text.into(),
            writer: NotebookEntryWriter::User,
        };
        let review = store
            .create_training_review(CreateTrainingReviewInput {
                period_kind: TrainingReviewPeriodKind::Week,
                start_date: "2026-11-16".into(),
                end_date: "2026-11-22".into(),
                answers: vec![answer("Tactics")],
                ratings: Vec::new(),
                facts_json: None,
            })
            .await
            .unwrap();
        let review_input = |text: &str| UpdateTrainingReviewInput {
            id: review.id.clone(),
            answers: vec![answer(text)],
            ratings: Vec::new(),
        };
        let loaded = EditBase::Loaded {
            updated_at: review.updated_at,
        };
        store
            .update_training_review(review_input("Tactics and a Coach addition."), loaded)
            .await
            .unwrap();
        assert_eq!(
            store
                .update_training_review(review_input("Mine."), loaded)
                .await,
            Err(NotebookError::Conflict)
        );
        let stored_review = store.get_training_review(review.id.clone()).await.unwrap();
        assert_eq!(
            stored_review.answers[0].answer,
            "Tactics and a Coach addition."
        );
    }

    /// Area 1: the Coach creates a note (its own), adds to it, a repeated write changes and records
    /// nothing, and both changes undo in order back to no note.
    #[tokio::test]
    async fn the_coach_creates_and_adds_to_a_game_note_and_a_retry_records_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        let (note, created) = created_change(
            store
                .coach_write_game_note(coach_note_write("t1", "a", "Played too fast."))
                .await
                .unwrap(),
        );
        assert_eq!(note.writer, NotebookEntryWriter::Coach);
        assert!(!note.coach_changed);
        let mut more = coach_note_write("t1", "a", "Played too fast.\n\nMissed 21...g4.");
        more.takeaways = vec![coach_takeaway(Some(0), "Think first.")];
        let (note, added) =
            created_change(store.coach_write_game_note(more.clone()).await.unwrap());
        assert_eq!(note.conclusion, "Played too fast.\n\nMissed 21...g4.");
        assert_eq!(note.takeaways.len(), 1);
        assert!(matches!(
            store.coach_write_game_note(more).await.unwrap(),
            CoachGameNoteOutcome::Unchanged { .. }
        ));
        let changes = store.list_coach_changes(Some("t1".into())).await.unwrap();
        assert_eq!(changes.len(), 2, "the retry recorded nothing");
        assert_eq!(changes[0].entry_kind, CoachChangeKind::GameNote);
        assert_eq!(changes[0].entry_title, "Carlsen – Caruana, 2026.11.28");
        assert!(changes[0].can_undo);
        assert!(
            !changes[1].can_undo,
            "a later change blocks the earlier one"
        );

        store.undo_coach_change(added).await.unwrap();
        assert_eq!(
            stored_note(&store, "a").await.unwrap().conclusion,
            "Played too fast."
        );
        store.undo_coach_change(created).await.unwrap();
        assert!(stored_note(&store, "a").await.is_none());
    }

    /// Area 1: undoing the creation of a note with takeaways and marks deletes them with it (the
    /// notebook enforces no foreign keys), and an addition merges a mark of a principle the note
    /// does not mark yet beside the stored one.
    #[tokio::test]
    async fn undoing_a_created_note_deletes_its_takeaways_and_marks_and_adds_merge_marks() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        let mut principle_ids = Vec::new();
        for title in ["Calm", "Candidate moves"] {
            let principle = store.create_entry(principle_input(title)).await.unwrap();
            store
                .set_principle_focus(principle.id.clone(), true)
                .await
                .unwrap();
            principle_ids.push(principle.id);
        }
        let mut first = coach_note_write("t1", "a", "Kept calm.");
        first.takeaways = vec![coach_takeaway(Some(0), "Think first.")];
        first.principle_marks = vec![CoachGameNoteMark {
            principle_id: principle_ids[0].clone(),
            kept: true,
        }];
        let (_, created) = created_change(store.coach_write_game_note(first).await.unwrap());
        let mut more = coach_note_write("t2", "a", "Kept calm.");
        more.principle_marks = vec![
            CoachGameNoteMark {
                principle_id: principle_ids[0].clone(),
                kept: false,
            },
            CoachGameNoteMark {
                principle_id: principle_ids[1].clone(),
                kept: false,
            },
        ];
        let (note, added) = created_change(store.coach_write_game_note(more).await.unwrap());
        assert_eq!(note.principle_marks.len(), 2);
        assert!(
            note.principle_marks[0].kept,
            "the stored mark is not overwritten"
        );
        assert_eq!(note.principle_marks[1].principle_id, principle_ids[1]);

        store.undo_coach_change(added).await.unwrap();
        store.undo_coach_change(created).await.unwrap();
        let conn = Connection::open(dir.path().join("coach").join(NOTEBOOK_FILE_NAME)).unwrap();
        for table in ["GameNoteTakeaways", "GameNotePrincipleMarks"] {
            let left: i64 = conn
                .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
                .unwrap();
            assert_eq!(left, 0, "{table} went with the note");
        }
    }

    /// Area 1: content outside a note's bounds or no content at all is refused, and a new note
    /// does not fit a full notebook; neither stores anything.
    #[tokio::test]
    async fn an_empty_write_and_a_full_notebook_are_refused() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, 1);
        assert_eq!(
            store
                .coach_write_game_note(coach_note_write("t1", "a", "   "))
                .await
                .unwrap(),
            CoachGameNoteOutcome::Refused(CoachGameNoteRefusal::Invalid)
        );
        created_change(
            store
                .coach_write_game_note(coach_note_write("t1", "a", "One."))
                .await
                .unwrap(),
        );
        assert_eq!(
            store
                .coach_write_game_note(coach_note_write("t1", "b", "Two."))
                .await
                .unwrap(),
            CoachGameNoteOutcome::Refused(CoachGameNoteRefusal::Full)
        );
        assert!(stored_note(&store, "b").await.is_none());
    }

    /// Area 1: a more recent turn whose changes the player has overtaken is passed over for the
    /// next turn that still has one to undo.
    #[tokio::test]
    async fn undoing_the_last_answer_passes_over_a_turn_the_player_overtook() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        store
            .coach_write_game_note(coach_note_write("t1", "a", "Older."))
            .await
            .unwrap();
        let mut mine = sample_game_note_input(note_key("b"));
        mine.principle_marks.clear();
        store
            .save_game_note(mine.clone(), EditBase::Replace)
            .await
            .unwrap();
        store
            .coach_write_game_note(coach_note_write("t2", "b", "Added."))
            .await
            .unwrap();
        store.save_game_note(mine, EditBase::Replace).await.unwrap();
        let outcome = store
            .undo_coach_changes(CoachUndoSelection::LastAnswer {
                current_turn_id: "t3".into(),
            })
            .await
            .unwrap();
        assert_eq!(outcome.turn_id.as_deref(), Some("t1"));
        assert_eq!(outcome.undone(), 1);
        assert!(stored_note(&store, "a").await.is_none());
    }

    /// Area 1: the player's note takes additions (staying the player's, marked as changed by the
    /// Coach); a replace needs the player's agreement and keeps the note the player's; a save of
    /// the player clears the mark and the undo.
    #[tokio::test]
    async fn a_players_note_is_added_to_and_replaced_only_with_agreement() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        let mut mine = sample_game_note_input(note_key("b"));
        mine.principle_marks.clear();
        store
            .save_game_note(mine.clone(), EditBase::Replace)
            .await
            .unwrap();

        let (note, added) = created_change(
            store
                .coach_write_game_note(coach_note_write("t1", "b", "The Coach adds this."))
                .await
                .unwrap(),
        );
        assert_eq!(note.writer, NotebookEntryWriter::User);
        assert!(note.coach_changed);
        assert!(note
            .conclusion
            .starts_with("Calculate forcing lines to the end."));

        let mut replace = coach_note_write("t1", "b", "Only this.");
        replace.mode = GameNoteWriteMode::Replace;
        assert_eq!(
            store.coach_write_game_note(replace.clone()).await.unwrap(),
            CoachGameNoteOutcome::Refused(CoachGameNoteRefusal::PlayersNote)
        );
        replace.player_agreed = true;
        let (note, replaced) =
            created_change(store.coach_write_game_note(replace.clone()).await.unwrap());
        assert_eq!(note.conclusion, "Only this.");
        assert_eq!(
            note.writer,
            NotebookEntryWriter::User,
            "a replace keeps it the player's"
        );
        replace.player_agreed = false;
        replace.conclusion = "Again.".into();
        assert_eq!(
            store.coach_write_game_note(replace).await.unwrap(),
            CoachGameNoteOutcome::Refused(CoachGameNoteRefusal::PlayersNote),
            "every later replace needs agreement again"
        );

        store.undo_coach_change(replaced).await.unwrap();
        let back = stored_note(&store, "b").await.unwrap();
        assert!(back.conclusion.ends_with("The Coach adds this."));
        assert!(
            back.coach_changed,
            "the mark of the earlier change came back"
        );

        store.save_game_note(mine, EditBase::Replace).await.unwrap();
        let saved = stored_note(&store, "b").await.unwrap();
        assert!(!saved.coach_changed);
        assert_eq!(saved.writer, NotebookEntryWriter::User);
        assert_eq!(
            store.undo_coach_change(added).await,
            Err(NotebookError::InvalidInput),
            "the player's save ends the Coach's undo"
        );
    }

    /// Area 1: a note the Coach wrote is replaced freely; identical content is unchanged.
    #[tokio::test]
    async fn a_coach_note_is_replaced_freely_and_identical_content_is_unchanged() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        store
            .coach_write_game_note(coach_note_write("t1", "c", "First."))
            .await
            .unwrap();
        let mut replace = coach_note_write("t1", "c", "Second.");
        replace.mode = GameNoteWriteMode::Replace;
        let (note, _) = created_change(store.coach_write_game_note(replace.clone()).await.unwrap());
        assert_eq!(note.conclusion, "Second.");
        assert_eq!(note.writer, NotebookEntryWriter::Coach);
        assert!(matches!(
            store.coach_write_game_note(replace).await.unwrap(),
            CoachGameNoteOutcome::Unchanged { .. }
        ));
    }

    /// Area 1: kinds of mistake and principle marks are checked on the incoming items only: a mark
    /// the note holds of a principle no longer in focus does not stop an addition; an incoming
    /// unfocused principle or unknown kind is refused and stores nothing.
    #[tokio::test]
    async fn only_incoming_marks_and_kinds_are_checked() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        let principle = store.create_entry(principle_input("Calm")).await.unwrap();
        store
            .set_principle_focus(principle.id.clone(), true)
            .await
            .unwrap();
        let mut marked = coach_note_write("t1", "d", "Kept calm.");
        marked.principle_marks = vec![CoachGameNoteMark {
            principle_id: principle.id.clone(),
            kept: true,
        }];
        let (note, _) = created_change(store.coach_write_game_note(marked).await.unwrap());
        assert_eq!(note.principle_marks[0].principle_title, "Calm");
        store
            .set_principle_focus(principle.id.clone(), false)
            .await
            .unwrap();

        let (note, _) = created_change(
            store
                .coach_write_game_note(coach_note_write("t1", "d", "More."))
                .await
                .unwrap(),
        );
        assert_eq!(note.principle_marks.len(), 1, "the stored mark stays");

        let mut unfocused = coach_note_write("t1", "d", "Even more.");
        unfocused.principle_marks = vec![CoachGameNoteMark {
            principle_id: principle.id,
            kept: false,
        }];
        assert_eq!(
            store.coach_write_game_note(unfocused).await.unwrap(),
            CoachGameNoteOutcome::Refused(CoachGameNoteRefusal::PrincipleNotInFocus)
        );
        let mut unknown = coach_note_write("t1", "d", "Even more.");
        let mut takeaway = coach_takeaway(None, "Time trouble.");
        takeaway.category = Some("No such kind".into());
        unknown.takeaways = vec![takeaway];
        assert_eq!(
            store.coach_write_game_note(unknown).await.unwrap(),
            CoachGameNoteOutcome::Refused(CoachGameNoteRefusal::UnknownCategory)
        );
        assert!(!stored_note(&store, "d")
            .await
            .unwrap()
            .conclusion
            .contains("Even more"));
    }

    /// Area 1: a kind of mistake is named case-insensitively; one deleted after a Coach change is
    /// dropped from the restored note on undo instead of coming back dangling.
    #[tokio::test]
    async fn an_undo_drops_a_kind_of_mistake_deleted_since() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        let kind = store
            .create_mistake_category("Rushed decision".into())
            .await
            .unwrap();
        let mut first = coach_note_write("t1", "e", "First.");
        let mut takeaway = coach_takeaway(Some(0), "Too fast.");
        takeaway.category = Some("rushed DECISION".into());
        first.takeaways = vec![takeaway];
        let (note, _) = created_change(store.coach_write_game_note(first).await.unwrap());
        assert_eq!(
            note.takeaways[0].category_id.as_deref(),
            Some(kind.id.as_str())
        );
        let (_, second) = created_change(
            store
                .coach_write_game_note(coach_note_write("t2", "e", "Second."))
                .await
                .unwrap(),
        );
        store.delete_mistake_category(kind.id).await.unwrap();
        store.undo_coach_change(second).await.unwrap();
        let restored = stored_note(&store, "e").await.unwrap();
        assert_eq!(restored.conclusion, "First.");
        assert_eq!(restored.takeaways[0].category_id, None);
    }

    /// Area 1: game notes have their own per-turn cap; six of them do not block a note of the
    /// Coach in the same turn, and the turn's list holds all its changes beyond the list limit.
    #[tokio::test]
    async fn game_notes_have_their_own_turn_cap_and_the_turn_list_holds_them_all() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        for i in 0..MAX_COACH_GAME_NOTE_CHANGES_PER_TURN {
            let key = format!("{i:02x}");
            created_change(
                store
                    .coach_write_game_note(coach_note_write("t1", &key, "Note."))
                    .await
                    .unwrap(),
            );
        }
        assert_eq!(
            store
                .coach_write_game_note(coach_note_write("t1", "ff", "One too many."))
                .await
                .unwrap(),
            CoachGameNoteOutcome::Refused(CoachGameNoteRefusal::TurnLimit)
        );
        store
            .coach_write_entry(CoachWriteEntryInput {
                turn_id: "t1".into(),
                kind: NotebookEntryKind::CoachNote,
                title: "Plays fast".into(),
                body: "Seen in many games.".into(),
                group: None,
                when_to_use: None,

                ..Default::default()
            })
            .await
            .unwrap();
        let changes = store.list_coach_changes(Some("t1".into())).await.unwrap();
        assert_eq!(changes.len(), MAX_COACH_GAME_NOTE_CHANGES_PER_TURN + 1);
        assert!(changes.len() > MAX_COACH_CHANGES_LIST_LIMIT);
        assert_eq!(
            store.list_coach_changes(None).await.unwrap().len(),
            MAX_COACH_CHANGES_LIST_LIMIT
        );
    }

    /// Area 1: "Undo all" over a turn with every kind: newest first, a change the player has
    /// overtaken skipped, the material's file removed after the commit.
    #[tokio::test]
    async fn undoing_a_turn_reverts_every_kind_newest_first_and_skips_the_overtaken() {
        use crate::coach::material_file::{parts_from_text, MaterialFileKind};
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        let files = MaterialFileStore::for_test(AppDataDir::for_test(dir.path()));
        let entry = store
            .coach_write_entry(CoachWriteEntryInput {
                turn_id: "t1".into(),
                kind: NotebookEntryKind::CoachNote,
                title: "Plays fast".into(),
                body: "Seen often.".into(),
                group: None,
                when_to_use: None,

                ..Default::default()
            })
            .await
            .unwrap();
        store
            .coach_update_profile("t1".into(), ProfileField::Style, "Positional".into())
            .await
            .unwrap();
        let material = store
            .coach_create_material(coach_material_input("t1", "Pasted"))
            .await
            .unwrap();
        files
            .store_file(
                material.material.id.clone(),
                "Pasted.txt".into(),
                5,
                parts_from_text("# One\nText", MaterialFileKind::Text),
            )
            .await
            .unwrap();
        store
            .coach_write_game_note(coach_note_write("t1", "a", "First."))
            .await
            .unwrap();
        store
            .coach_write_game_note(coach_note_write("t1", "a", "Second."))
            .await
            .unwrap();
        let mut mine = sample_game_note_input(note_key("b"));
        mine.principle_marks.clear();
        store
            .save_game_note(mine.clone(), EditBase::Replace)
            .await
            .unwrap();
        store
            .coach_write_game_note(coach_note_write("t1", "b", "Added."))
            .await
            .unwrap();
        store.save_game_note(mine, EditBase::Replace).await.unwrap();

        let outcome =
            undo_coach_changes_with_files(&store, &files, CoachUndoSelection::Turn("t1".into()))
                .await
                .unwrap();
        assert_eq!(outcome.undone(), 5);
        assert_eq!(
            outcome.skipped(),
            1,
            "the change the player saved over stays"
        );
        assert!(
            stored_note(&store, "a").await.is_none(),
            "both changes of one note undone"
        );
        assert!(stored_note(&store, "b").await.is_some());
        assert!(store
            .list_entries_for_test(NotebookEntryKind::CoachNote)
            .await
            .iter()
            .all(|e| e.id != entry.id));
        assert!(files.file_summaries(&store, None).await.unwrap().is_empty());
        assert_eq!(store.material_titles().await.unwrap().len(), 0);
    }

    /// Area 1: an undo by ids takes them in any order and repeated, newest first; an id without a
    /// record is skipped.
    #[tokio::test]
    async fn an_undo_by_ids_given_oldest_first_undoes_both_changes_of_a_note() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        let (_, first) = created_change(
            store
                .coach_write_game_note(coach_note_write("t1", "a", "First."))
                .await
                .unwrap(),
        );
        let (_, second) = created_change(
            store
                .coach_write_game_note(coach_note_write("t2", "a", "Second."))
                .await
                .unwrap(),
        );
        let outcome = store
            .undo_coach_changes(CoachUndoSelection::Ids(vec![
                first.clone(),
                second,
                first,
                "missing-change".into(),
            ]))
            .await
            .unwrap();
        assert_eq!(outcome.undone(), 2);
        assert_eq!(outcome.skipped(), 1);
        assert!(stored_note(&store, "a").await.is_none());
        assert_eq!(
            store
                .undo_coach_changes(CoachUndoSelection::Ids(Vec::new()))
                .await,
            Err(NotebookError::InvalidInput)
        );
    }

    /// Area 1: "undo the last batch" takes the most recent other turn that still has a change to
    /// undo, never the current turn; with nothing left it undoes nothing.
    #[tokio::test]
    async fn undoing_the_last_answer_takes_the_most_recent_other_turn() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        store
            .coach_write_game_note(coach_note_write("t1", "a", "Older."))
            .await
            .unwrap();
        store
            .coach_write_game_note(coach_note_write("t2", "b", "Newer."))
            .await
            .unwrap();
        store
            .coach_write_game_note(coach_note_write("t3", "c", "Current."))
            .await
            .unwrap();
        let last = CoachUndoSelection::LastAnswer {
            current_turn_id: "t3".into(),
        };
        let outcome = store.undo_coach_changes(last.clone()).await.unwrap();
        assert_eq!(outcome.turn_id.as_deref(), Some("t2"));
        assert!(stored_note(&store, "b").await.is_none());
        assert!(stored_note(&store, "c").await.is_some());
        let outcome = store.undo_coach_changes(last.clone()).await.unwrap();
        assert_eq!(outcome.turn_id.as_deref(), Some("t1"));
        let outcome = store.undo_coach_changes(last).await.unwrap();
        assert_eq!(outcome.undone(), 0);
        assert_eq!(outcome.turn_id, None);
    }

    /// Area 1: a game-note change without its previous note is corrupt; the turn's undo rolls back
    /// as a whole instead of skipping it.
    #[tokio::test]
    async fn a_corrupt_change_rolls_the_turn_undo_back() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        for (key, conclusion) in [("a", "Note a."), ("b", "First."), ("b", "Second.")] {
            store
                .coach_write_game_note(coach_note_write("t1", key, conclusion))
                .await
                .unwrap();
        }
        // The newest change is undone first, before the corrupt one is reached.
        store
            .coach_write_game_note(coach_note_write("t1", "c", "Newest."))
            .await
            .unwrap();
        {
            let conn = Connection::open(dir.path().join("coach").join(NOTEBOOK_FILE_NAME)).unwrap();
            conn.execute(
                "UPDATE CoachChanges SET PreviousGameNote = NULL WHERE Action = 'changed'",
                [],
            )
            .unwrap();
        }
        assert_eq!(
            store
                .undo_coach_changes(CoachUndoSelection::Turn("t1".into()))
                .await,
            Err(NotebookError::Storage)
        );
        assert!(
            stored_note(&store, "c").await.is_some(),
            "the newest undo rolled back"
        );
        assert!(
            stored_note(&store, "a").await.is_some(),
            "nothing was undone"
        );
        let changes = store.list_coach_changes(Some("t1".into())).await.unwrap();
        assert!(changes.iter().all(|change| !change.undone));
    }

    /// Area 1: a v9 notebook migrates to v10: notes become the player's, the log keeps its records
    /// and admits game-note changes with their previous note.
    #[tokio::test]
    async fn migrates_a_v9_notebook_keeping_notes_and_the_change_log() {
        let dir = tempfile::tempdir().unwrap();
        let coach_dir = dir.path().join("coach");
        fs::create_dir_all(&coach_dir).unwrap();
        let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(&notebook_v9_schema_sql()).unwrap();
            conn.execute_batch(&format!(
                "INSERT INTO GameNotes ( \
                    AnalysisKey, White, Black, Date, DateKey, Result, Event, MainlinePlies, \
                    StartFen, Orientation, MainlineSan, Conclusion, SearchText, CreatedAt, \
                    UpdatedAt \
                 ) VALUES ('{key}', 'A', 'B', '2026.01.01', '20260101', '1-0', 'Club', 2, \
                    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', 'white', \
                    'e4 e5', 'Mine.', 'mine', 1000, 1000); \
                 INSERT INTO Entries ( \
                    Id, Kind, Writer, Title, Body, GroupName, Source, InFocus, Archived, \
                    PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt \
                 ) VALUES ('e-v9', 'coachNote', 'coach', 'Kept', 'Body', NULL, NULL, 0, 0, \
                    NULL, NULL, NULL, 'kept', 1000, 1000); \
                 INSERT INTO CoachChanges ( \
                    Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, Undone \
                 ) VALUES ('c-v9', 1000, 'turn-v9', 'written', 'e-v9', 'coachNote', 'Kept', 0);",
                key = note_key("9")
            ))
            .unwrap();
        }
        let store = make_store(&dir, true, MAX_ENTRIES);
        let note = stored_note(&store, "9").await.unwrap();
        assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
        assert_eq!(note.writer, NotebookEntryWriter::User);
        assert!(!note.coach_changed);
        let changes = store
            .list_coach_changes(Some("turn-v9".into()))
            .await
            .unwrap();
        assert!(changes[0].can_undo, "a v9 Coach entry keeps its undo");
        let (_, added) = created_change(
            store
                .coach_write_game_note(coach_note_write("t1", "9", "The Coach adds."))
                .await
                .unwrap(),
        );
        store.undo_coach_change(added).await.unwrap();
        assert_eq!(stored_note(&store, "9").await.unwrap().conclusion, "Mine.");
        let backup = coach_dir
            .join(BACKUPS_DIR_NAME)
            .join(MIGRATION_V10_BACKUP_NAME);
        assert_eq!(read_user_version(&backup), SCHEMA_VERSION_V9);
    }

    /// Area 2: a v10 notebook (the released area 1) migrates to v11: the log keeps its records
    /// and their undo, and admits game-comment changes with their previous game.
    #[tokio::test]
    async fn migrates_a_v10_notebook_keeping_the_change_log() {
        let dir = tempfile::tempdir().unwrap();
        let coach_dir = dir.path().join("coach");
        fs::create_dir_all(&coach_dir).unwrap();
        let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(&notebook_v10_schema_sql()).unwrap();
            conn.execute_batch(
                "INSERT INTO Entries ( \
                    Id, Kind, Writer, Title, Body, GroupName, Source, InFocus, Archived, \
                    PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt \
                 ) VALUES ('e-v10', 'coachNote', 'coach', 'Kept', 'Body', NULL, NULL, 0, 0, \
                    NULL, NULL, NULL, 'kept', 1000, 1000); \
                 INSERT INTO CoachChanges ( \
                    Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, Undone \
                 ) VALUES ('c-v10', 1000, 'turn-v10', 'written', 'e-v10', 'coachNote', 'Kept', \
                    0);",
            )
            .unwrap();
        }
        let store = make_store(&dir, true, MAX_ENTRIES);
        let changes = store
            .list_coach_changes(Some("turn-v10".into()))
            .await
            .unwrap();
        assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
        assert_eq!(changes.len(), 1);
        assert!(changes[0].can_undo, "a v10 Coach entry keeps its undo");
        let recorded = store
            .record_coach_game_comment(CoachGameCommentRecord {
                turn_id: "turn-v11".into(),
                entry_id: "database:games.db3#7".into(),
                title: "A - B".into(),
                previous_game: "{}".into(),
            })
            .await
            .unwrap();
        let written = store
            .list_coach_changes(Some("turn-v11".into()))
            .await
            .unwrap();
        assert_eq!(written[0].id, recorded);
        assert_eq!(written[0].entry_kind, CoachChangeKind::GameComment);
        let backup = coach_dir
            .join(BACKUPS_DIR_NAME)
            .join(MIGRATION_V11_BACKUP_NAME);
        assert_eq!(read_user_version(&backup), SCHEMA_VERSION_V10);
    }

    /// Area 3: a v11 notebook migrates to v12: the change log keeps its records, every training
    /// row becomes the player's, and a material the Coach created stays the Coach's.
    #[tokio::test]
    async fn migrates_a_v11_notebook_keeping_the_change_log_and_writers() {
        let dir = tempfile::tempdir().unwrap();
        let coach_dir = dir.path().join("coach");
        fs::create_dir_all(&coach_dir).unwrap();
        let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(&notebook_v11_schema_sql()).unwrap();
            conn.execute_batch(
                "INSERT INTO TrainingMaterials ( \
                    Id, Title, Kind, AreaId, Location, Note, Finished, CreatedAt, UpdatedAt, \
                    CoachChangeId \
                 ) VALUES ('m-coach', 'Coach book', NULL, NULL, NULL, '', 0, 1, 1, 'c-v11'), \
                    ('m-player', 'My book', NULL, NULL, NULL, '', 0, 1, 1, NULL); \
                 INSERT INTO TrainingTasks ( \
                    Id, Date, Title, Minutes, AreaId, MaterialId, Done, Comment, SeriesId, \
                    SortOrder, CreatedAt, UpdatedAt \
                 ) VALUES ('t-1', '2026-12-17', 'Tactics', NULL, NULL, NULL, 0, '', NULL, 0, 1, 1); \
                 INSERT INTO CoachChanges ( \
                    Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, Undone \
                 ) VALUES ('c-v11', 1000, 'turn-v11', 'written', 'm-coach', 'material', \
                    'Coach book', 0);",
            )
            .unwrap();
        }
        let store = make_store(&dir, true, MAX_ENTRIES);
        let changes = store
            .list_coach_changes(Some("turn-v11".into()))
            .await
            .unwrap();
        assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
        assert!(changes[0].can_undo, "a v11 Coach material keeps its undo");
        let writers: Vec<(String, String)> = store
            .run_db("test", |open, _, _| {
                let mut stmt = open.connection.prepare(
                    "SELECT Id, Writer FROM TrainingMaterials \
                     UNION ALL SELECT Id, Writer FROM TrainingTasks ORDER BY 1",
                )?;
                let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
                Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
            })
            .await
            .unwrap();
        assert_eq!(
            writers,
            vec![
                ("m-coach".to_owned(), "coach".to_owned()),
                ("m-player".to_owned(), "user".to_owned()),
                ("t-1".to_owned(), "user".to_owned()),
            ]
        );
        let backup = coach_dir
            .join(BACKUPS_DIR_NAME)
            .join(MIGRATION_V12_BACKUP_NAME);
        assert_eq!(read_user_version(&backup), SCHEMA_VERSION_V11);
    }

    fn sample_origin() -> (String, String, u32) {
        ("database:mine.db3".into(), sample_analysis_key("c1"), 4)
    }

    #[tokio::test]
    async fn migrates_a_v12_notebook_adding_null_origin_columns() {
        let dir = tempfile::tempdir().unwrap();
        let coach_dir = dir.path().join("coach");
        fs::create_dir_all(&coach_dir).unwrap();
        let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
        let key = sample_analysis_key("a1");
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(&notebook_v12_schema_sql()).unwrap();
            conn.execute(
                "INSERT INTO GameNotes ( \
                    AnalysisKey, White, Black, Date, DateKey, Result, Event, MainlinePlies, \
                    StartFen, Orientation, MainlineSan, Conclusion, SearchText, CreatedAt, \
                    UpdatedAt, Writer, CoachChangeId \
                 ) VALUES (?1, 'White', 'Black', '2026.12.01', '20261201', '1-0', 'Club', 2, \
                    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', 'white', \
                    'e4 e5', 'Keep calculating.', 'White\nBlack\nKeep calculating.', 1, 1, \
                    'user', NULL)",
                params![&key],
            )
            .unwrap();
        }
        let store = make_store(&dir, true, MAX_ENTRIES);
        let note = store.get_game_note(key).await.unwrap().unwrap();
        assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
        assert_eq!(note.source_id, None);
        assert_eq!(note.content_id, None);
        assert_eq!(note.row_number_hint, None);
        let backup = coach_dir
            .join(BACKUPS_DIR_NAME)
            .join(MIGRATION_V13_BACKUP_NAME);
        assert_eq!(read_user_version(&backup), SCHEMA_VERSION_V12);
    }

    #[tokio::test]
    async fn a_failed_v13_migration_leaves_the_notebook_at_v12() {
        let dir = tempfile::tempdir().unwrap();
        let coach_dir = dir.path().join("coach");
        fs::create_dir_all(&coach_dir).unwrap();
        let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(&notebook_v12_schema_sql()).unwrap();
        }
        let store = make_store(&dir, true, MAX_ENTRIES);
        store.set_migration_fault(Some(MigrationFault::FailMigrationSql));
        assert_eq!(
            store
                .list_game_notes(GameNoteListQuery {
                    include_archived: false,
                    search: None,
                    category_id: None,
                    limit: 10,
                    offset: 0,
                })
                .await,
            Err(NotebookError::Unavailable)
        );
        assert_eq!(read_user_version(&db_path), SCHEMA_VERSION_V12);
        assert!(coach_dir
            .join(BACKUPS_DIR_NAME)
            .join(MIGRATION_V13_BACKUP_NAME)
            .exists());
    }

    #[tokio::test]
    async fn migrates_a_v13_notebook_adding_procedure_kind_and_null_when_to_use() {
        let dir = tempfile::tempdir().unwrap();
        let coach_dir = dir.path().join("coach");
        fs::create_dir_all(&coach_dir).unwrap();
        let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(&notebook_v13_schema_sql()).unwrap();
            conn.execute(
                "INSERT INTO Entries ( \
                    Id, Kind, Writer, Title, Body, GroupName, Source, InFocus, Archived, \
                    PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt, \
                    PictureId, CoachChangeId \
                 ) VALUES ('e-v13', 'note', 'user', 'Old note', 'Body', NULL, NULL, 0, 0, \
                    NULL, NULL, NULL, 'old note body', 1000, 1000, NULL, NULL)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO CoachChanges ( \
                    Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, \
                    PreviousTitle, PreviousBody, PreviousGroup, PreviousWriter, \
                    PreviousCoachChangeId, PreviousGameNote, PreviousGame, PreviousRow, Undone \
                 ) VALUES ('chg-v13', 1000, 't-v13', 'written', 'e-v13', 'note', 'Old note', \
                    NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 0)",
                [],
            )
            .unwrap();
        }
        let store = make_store(&dir, true, MAX_ENTRIES);
        let listed = store
            .list_entries(default_query(NotebookEntryKind::Note))
            .await
            .unwrap();
        assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
        assert_eq!(listed.entries.len(), 1);
        assert_eq!(listed.entries[0].when_to_use, None);
        assert_eq!(listed.counts.procedures, 0);
        let migrated_change = store
            .list_coach_changes(Some("t-v13".into()))
            .await
            .unwrap();
        assert_eq!(migrated_change.len(), 1);
        assert_eq!(migrated_change[0].id, "chg-v13");
        assert_eq!(migrated_change[0].entry_kind, CoachChangeKind::Note);

        let procedure = store
            .create_entry(procedure_input("Review games"))
            .await
            .unwrap();
        assert_eq!(procedure.kind, NotebookEntryKind::Procedure);
        assert_eq!(
            procedure.when_to_use.as_deref(),
            Some("When the player asks for a review.")
        );
        let backup = coach_dir
            .join(BACKUPS_DIR_NAME)
            .join(MIGRATION_V14_BACKUP_NAME);
        assert_eq!(read_user_version(&backup), SCHEMA_VERSION_V13);
    }

    #[tokio::test]
    async fn a_failed_v14_migration_leaves_the_notebook_at_v13() {
        let dir = tempfile::tempdir().unwrap();
        let coach_dir = dir.path().join("coach");
        fs::create_dir_all(&coach_dir).unwrap();
        let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(&notebook_v13_schema_sql()).unwrap();
        }
        let store = make_store(&dir, true, MAX_ENTRIES);
        store.set_migration_fault(Some(MigrationFault::FailMigrationSql));
        assert_eq!(
            store
                .list_entries(default_query(NotebookEntryKind::Note))
                .await,
            Err(NotebookError::Unavailable)
        );
        assert_eq!(read_user_version(&db_path), SCHEMA_VERSION_V13);
        assert!(coach_dir
            .join(BACKUPS_DIR_NAME)
            .join(MIGRATION_V14_BACKUP_NAME)
            .exists());
    }

    #[tokio::test]
    async fn procedure_when_to_use_is_required_and_refused_on_other_kinds() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);

        let mut missing = procedure_input("No when");
        missing.when_to_use = None;
        assert_eq!(
            store.create_entry(missing).await,
            Err(NotebookError::InvalidInput)
        );

        let mut empty = procedure_input("Empty when");
        empty.when_to_use = Some("   ".into());
        assert_eq!(
            store.create_entry(empty).await,
            Err(NotebookError::InvalidInput)
        );

        let mut too_long = procedure_input("Long when");
        too_long.when_to_use = Some("w".repeat(MAX_WHEN_TO_USE_CHARS + 1));
        assert_eq!(
            store.create_entry(too_long).await,
            Err(NotebookError::InvalidInput)
        );

        let mut note = note_input("Not a procedure");
        note.when_to_use = Some("Should refuse".into());
        assert_eq!(
            store.create_entry(note).await,
            Err(NotebookError::InvalidInput)
        );

        let created = store
            .create_entry(procedure_input("Keep the king active"))
            .await
            .unwrap();
        assert_eq!(
            created.when_to_use.as_deref(),
            Some("When the player asks for a review.")
        );

        let mut update = update_input(created.id.clone(), "Keep the king active");
        update.body = created.body.clone();
        update.when_to_use = None;
        assert_eq!(
            store.update_entry(update, EditBase::Replace).await,
            Err(NotebookError::InvalidInput)
        );
    }

    #[tokio::test]
    async fn coach_write_change_and_undo_of_a_procedure_restores_when_to_use() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        let written = store
            .coach_write_entry(CoachWriteEntryInput {
                turn_id: "turn-proc".into(),
                kind: NotebookEntryKind::Procedure,
                title: "Annotate first".into(),
                body: "Read the game before commenting.".into(),
                group: None,
                when_to_use: Some("Before writing game comments.".into()),

                ..Default::default()
            })
            .await
            .unwrap();
        assert_eq!(written.kind, NotebookEntryKind::Procedure);
        assert_eq!(
            written.when_to_use.as_deref(),
            Some("Before writing game comments.")
        );

        let changed = store
            .coach_change_entry(CoachChangeEntryInput {
                turn_id: "turn-proc".into(),
                id: written.id.clone(),
                title: "Annotate first".into(),
                body: "Read the game, then comment.".into(),
                group: None,
                when_to_use: Some("When the player asks for comments.".into()),

                ..Default::default()
            })
            .await
            .unwrap()
            .done();
        assert_eq!(
            changed.when_to_use.as_deref(),
            Some("When the player asks for comments.")
        );

        let change = store
            .list_coach_changes(Some("turn-proc".into()))
            .await
            .unwrap()
            .into_iter()
            .find(|row| row.action == CoachChangeAction::Changed)
            .unwrap();
        assert_eq!(change.entry_kind, CoachChangeKind::Procedure);
        assert!(
            change.can_undo,
            "a Coach procedure change is undoable from the change list"
        );
        store.undo_coach_change(change.id).await.unwrap();
        let restored = store
            .list_entries_for_test(NotebookEntryKind::Procedure)
            .await
            .remove(0);
        assert_eq!(
            restored.when_to_use.as_deref(),
            Some("Before writing game comments.")
        );
        assert_eq!(restored.body, "Read the game before commenting.");
    }

    #[tokio::test]
    async fn search_notebook_finds_procedures_filtered_and_unfiltered() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        let procedure = store
            .create_entry(procedure_input("Endgame reviews"))
            .await
            .unwrap();
        store.create_entry(note_input("Other")).await.unwrap();

        let filtered = store
            .search_notebook_for_coach(
                Some("asks for a review".into()),
                Some(PersonalSearchKind::Procedure),
                20,
            )
            .await
            .unwrap();
        assert_eq!(filtered.len(), 1);
        assert_eq!(filtered[0].id, procedure.id);
        assert_eq!(filtered[0].kind, PersonalSearchKind::Procedure);

        let unfiltered = store
            .search_notebook_for_coach(None, None, 20)
            .await
            .unwrap();
        assert!(unfiltered.iter().any(|hit| hit.id == procedure.id));
        assert!(unfiltered
            .iter()
            .any(|hit| hit.kind == PersonalSearchKind::Note));
    }

    #[tokio::test]
    async fn write_game_note_round_trips_origin_including_null() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        let (source_id, content_id, row) = sample_origin();
        let mut input = sample_game_note_input(sample_analysis_key("a1"));
        input.source_id = Some(source_id.clone());
        input.content_id = Some(content_id.clone());
        input.row_number_hint = Some(row);
        let saved = store
            .save_game_note(input, EditBase::Replace)
            .await
            .unwrap();
        assert_eq!(saved.source_id.as_deref(), Some(source_id.as_str()));
        assert_eq!(saved.content_id.as_deref(), Some(content_id.as_str()));
        assert_eq!(saved.row_number_hint, Some(row));

        let mut without = sample_game_note_input(sample_analysis_key("a2"));
        without.conclusion = "No origin.".into();
        let saved = store
            .save_game_note(without, EditBase::Replace)
            .await
            .unwrap();
        assert_eq!(saved.source_id, None);
        assert_eq!(saved.content_id, None);
        assert_eq!(saved.row_number_hint, None);
    }

    #[tokio::test]
    async fn player_save_omitting_origin_preserves_stored_origin() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        let (source_id, content_id, row) = sample_origin();
        let mut input = sample_game_note_input(sample_analysis_key("a1"));
        input.source_id = Some(source_id.clone());
        input.content_id = Some(content_id.clone());
        input.row_number_hint = Some(row);
        store
            .save_game_note(input, EditBase::Replace)
            .await
            .unwrap();
        let mut later = sample_game_note_input(sample_analysis_key("a1"));
        later.conclusion = "Updated conclusion.".into();
        let saved = store
            .save_game_note(later, EditBase::Replace)
            .await
            .unwrap();
        assert_eq!(saved.conclusion, "Updated conclusion.");
        assert_eq!(saved.source_id.as_deref(), Some(source_id.as_str()));
        assert_eq!(saved.content_id.as_deref(), Some(content_id.as_str()));
        assert_eq!(saved.row_number_hint, Some(row));
    }

    #[tokio::test]
    async fn native_rejects_partial_or_malformed_origin() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        let (source_id, content_id, row) = sample_origin();
        let mut partial = sample_game_note_input(sample_analysis_key("a1"));
        partial.source_id = Some(source_id.clone());
        assert_eq!(
            store
                .save_game_note(partial, EditBase::Replace)
                .await
                .unwrap_err(),
            NotebookError::InvalidInput
        );
        let mut bad_content = sample_game_note_input(sample_analysis_key("a1"));
        bad_content.source_id = Some(source_id.clone());
        bad_content.content_id = Some("not-hex".into());
        bad_content.row_number_hint = Some(row);
        assert_eq!(
            store
                .save_game_note(bad_content, EditBase::Replace)
                .await
                .unwrap_err(),
            NotebookError::InvalidInput
        );
        let mut zero_row = sample_game_note_input(sample_analysis_key("a1"));
        zero_row.source_id = Some(source_id);
        zero_row.content_id = Some(content_id);
        zero_row.row_number_hint = Some(0);
        assert_eq!(
            store
                .save_game_note(zero_row, EditBase::Replace)
                .await
                .unwrap_err(),
            NotebookError::InvalidInput
        );
    }

    #[tokio::test]
    async fn merge_and_coach_writes_preserve_or_replace_origin() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        let (source_id, content_id, row) = sample_origin();
        let mut stored = sample_game_note_input(sample_analysis_key("a1"));
        stored.source_id = Some(source_id.clone());
        stored.content_id = Some(content_id.clone());
        stored.row_number_hint = Some(row);
        stored.principle_marks.clear();
        store
            .save_game_note(stored, EditBase::Replace)
            .await
            .unwrap();

        let mut incoming = sample_game_note_input(sample_analysis_key("a1"));
        incoming.principle_marks.clear();
        incoming.conclusion = "Imported extra.".into();
        incoming.takeaways.clear();
        let result = store.import_game_notes(vec![incoming]).await.unwrap();
        assert_eq!(result.merged, 1);
        let note = stored_note(&store, "a1").await.unwrap();
        assert_eq!(note.source_id.as_deref(), Some(source_id.as_str()));

        let mut incoming_origin = sample_game_note_input(sample_analysis_key("a1"));
        incoming_origin.principle_marks.clear();
        incoming_origin.conclusion = note.conclusion.clone();
        incoming_origin.takeaways.clear();
        incoming_origin.source_id = Some("database:imported.db3".into());
        incoming_origin.content_id = Some(sample_analysis_key("d9"));
        incoming_origin.row_number_hint = Some(4);
        let origin_merge = store
            .import_game_notes(vec![incoming_origin])
            .await
            .unwrap();
        assert_eq!(origin_merge.merged, 1);
        let note = stored_note(&store, "a1").await.unwrap();
        assert_eq!(note.source_id.as_deref(), Some("database:imported.db3"));
        assert_eq!(note.row_number_hint, Some(4));

        let mut add = coach_note_write("t1", "a1", "Coach adds this.");
        add.takeaways = vec![coach_takeaway(None, "Another takeaway.")];
        store.coach_write_game_note(add).await.unwrap();
        let note = stored_note(&store, "a1").await.unwrap();
        assert_eq!(note.source_id.as_deref(), Some("database:imported.db3"));

        let mut replace = coach_note_write("t1", "a1", "Replaced.");
        replace.mode = GameNoteWriteMode::Replace;
        replace.player_agreed = true;
        store.coach_write_game_note(replace).await.unwrap();
        let note = stored_note(&store, "a1").await.unwrap();
        assert_eq!(note.conclusion, "Replaced.");
        assert_eq!(note.source_id.as_deref(), Some("database:imported.db3"));

        let current = stored_note(&store, "a1").await.unwrap();
        let mut origin_only = coach_note_write("t-origin", "a1", &current.conclusion);
        origin_only.mode = GameNoteWriteMode::Replace;
        origin_only.player_agreed = true;
        origin_only.source_id = Some("database:origin-only.db3".into());
        origin_only.content_id = Some(sample_analysis_key("d8"));
        origin_only.row_number_hint = Some(3);
        let (origin_only_note, _) =
            created_change(store.coach_write_game_note(origin_only).await.unwrap());
        assert_eq!(
            origin_only_note.source_id.as_deref(),
            Some("database:origin-only.db3")
        );
        assert_eq!(origin_only_note.conclusion, current.conclusion);

        let mut with_origin = coach_note_write("t2", "a1", "New origin.");
        with_origin.mode = GameNoteWriteMode::Replace;
        with_origin.player_agreed = true;
        with_origin.source_id = Some("database:other.db3".into());
        with_origin.content_id = Some(sample_analysis_key("d2"));
        with_origin.row_number_hint = Some(9);
        let (note, change_id) =
            created_change(store.coach_write_game_note(with_origin).await.unwrap());
        assert_eq!(note.source_id.as_deref(), Some("database:other.db3"));
        assert_eq!(note.row_number_hint, Some(9));

        store.undo_coach_change(change_id).await.unwrap();
        let back = stored_note(&store, "a1").await.unwrap();
        assert_eq!(back.source_id.as_deref(), Some("database:origin-only.db3"));
        assert_eq!(
            back.content_id.as_deref(),
            Some(sample_analysis_key("d8").as_str())
        );
        assert_eq!(back.row_number_hint, Some(3));
    }

    #[test]
    fn lesson_position_fen_matches_validate_lesson_position_parity_cases() {
        let accepted = [
            (
                "brkbqrnn/pppppppp/8/8/8/8/PPPPPPPP/BRKBQRNN w FBfb - 0 1",
                "brkbqrnn/pppppppp/8/8/8/8/PPPPPPPP/BRKBQRNN w KQkq - 0 1",
            ),
            (
                "4k3/8/8/8/8/8/8/4K3 w K - 0 1",
                "4k3/8/8/8/8/8/8/4K3 w - - 0 1",
            ),
            (
                "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e6 0 1",
                "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
            ),
            (
                "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
                "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
            ),
            (
                "2Nq4/2K5/1b6/8/7R/3k4/7P/8 w - - 0 1",
                "2Nq4/2K5/1b6/8/7R/3k4/7P/8 w - - 0 1",
            ),
            (
                "4k3/8/8/8/8/8/8/R3KR1R w F - 0 1",
                "4k3/8/8/8/8/8/8/R3KR1R w F - 0 1",
            ),
            (
                "4k3/8/8/8/8/8/8/4K3 w - - 200 1",
                "4k3/8/8/8/8/8/8/4K3 w - - 150 1",
            ),
            (
                "4k3/8/8/8/8/8/8/4K3 w - - 0 10000",
                "4k3/8/8/8/8/8/8/4K3 w - - 0 9999",
            ),
            (
                "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1",
                "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
            ),
        ];
        for (raw, stored) in accepted {
            assert_eq!(validate_lesson_position_fen(raw).as_deref(), Ok(stored));
        }
        for refused in [
            "8/8/8/8/8/8/8/8 w - - 0 1",
            "8/8/8/8/8/8/8/4K3 w - - 0 1",
            "4k3/8/8/8/8/8/4R3/4K3 w - - 0 1",
            "4k2P/8/8/8/8/8/8/4K3 w - - 0 1",
            "",
        ] {
            assert!(
                validate_lesson_position_fen(refused).is_err(),
                "expected refusal for {refused}"
            );
        }
        assert_eq!(
            replay_lesson_line(
                "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
                &["Nf3".into()],
            )
            .unwrap_err(),
            "Illegal move 1 in the line: Nf3."
        );
    }

    #[tokio::test]
    async fn coach_lesson_origin_round_trips_through_change_and_restore() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        let content_id = "a".repeat(64);
        let origin = CoachLessonOrigin {
            source_id: "database:club.db3".into(),
            content_id: content_id.clone(),
            row_number_hint: 7,
            origin_label: Some("Doe – Roe, Club 2026".into()),
            origin_white: Some("Doe".into()),
        };
        let written = store
            .coach_write_entry(CoachWriteEntryInput {
                turn_id: "turn-origin".into(),
                kind: NotebookEntryKind::Lesson,
                title: "From a game".into(),
                body: "The opening.".into(),
                lesson: CoachLessonFields {
                    source: Some("Club games".into()),
                    position_fen: Some(
                        "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1".into(),
                    ),
                    orientation: Some(BoardOrientation::Black),
                    line_san: vec!["c5".into()],
                    source_id: Some(origin.source_id.clone()),
                    content_id: Some(origin.content_id.clone()),
                    row_number_hint: Some(origin.row_number_hint),
                    origin_label: origin.origin_label.clone(),
                    origin_white: origin.origin_white.clone(),
                    picture_id: None,
                },
                ..Default::default()
            })
            .await
            .unwrap();
        assert_eq!(written.source_id.as_deref(), Some("database:club.db3"));
        assert_eq!(written.content_id.as_deref(), Some(content_id.as_str()));
        assert_eq!(written.row_number_hint, Some(7));
        assert_eq!(
            written.origin_label.as_deref(),
            Some("Doe – Roe, Club 2026")
        );
        assert_eq!(written.origin_white.as_deref(), Some("Doe"));

        let changed = store
            .coach_change_entry(CoachChangeEntryInput {
                turn_id: "turn-origin".into(),
                id: written.id.clone(),
                title: "Rewritten".into(),
                body: "New body.".into(),
                source: Some("Other".into()),
                position_fen: Some(String::new()),
                orientation: None,
                line_san: Some(Vec::new()),
                clear_origin: true,
                origin: None,
                ..Default::default()
            })
            .await
            .unwrap()
            .done();
        assert_eq!(changed.position_fen, None);
        assert_eq!(changed.orientation, None);
        assert_eq!(changed.source_id, None);

        let changes = store
            .list_coach_changes(Some("turn-origin".into()))
            .await
            .unwrap();
        let change_id = changes
            .iter()
            .find(|change| change.action == CoachChangeAction::Changed)
            .unwrap()
            .id
            .clone();
        store.undo_coach_change(change_id).await.unwrap();
        let restored = store.get_entry(written.id.clone()).await.unwrap().unwrap();
        assert_eq!(restored.title, "From a game");
        assert_eq!(restored.body, "The opening.");
        assert_eq!(restored.source.as_deref(), Some("Club games"));
        assert_eq!(
            restored.position_fen.as_deref(),
            Some("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1")
        );
        assert_eq!(restored.orientation, Some(BoardOrientation::Black));
        assert_eq!(restored.line_san, vec!["c5".to_string()]);
        assert_eq!(restored.source_id.as_deref(), Some("database:club.db3"));
        assert_eq!(restored.content_id.as_deref(), Some(content_id.as_str()));
        assert_eq!(restored.row_number_hint, Some(7));
        assert_eq!(
            restored.origin_label.as_deref(),
            Some("Doe – Roe, Club 2026")
        );
        assert_eq!(restored.origin_white.as_deref(), Some("Doe"));

        let positionless = store
            .coach_write_entry(CoachWriteEntryInput {
                turn_id: "turn-none".into(),
                kind: NotebookEntryKind::Lesson,
                title: "No board".into(),
                body: "Text only.".into(),
                ..Default::default()
            })
            .await
            .unwrap();
        assert_eq!(positionless.orientation, None);
        store
            .coach_change_entry(CoachChangeEntryInput {
                turn_id: "turn-none".into(),
                id: positionless.id.clone(),
                title: "Now a position".into(),
                body: "Text only.".into(),
                position_fen: Some(
                    "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1".into(),
                ),
                orientation: Some(BoardOrientation::White),
                ..Default::default()
            })
            .await
            .unwrap()
            .done();
        let none_change = store
            .list_coach_changes(Some("turn-none".into()))
            .await
            .unwrap()
            .into_iter()
            .find(|change| change.action == CoachChangeAction::Changed)
            .unwrap();
        store.undo_coach_change(none_change.id).await.unwrap();
        let back = store
            .get_entry(positionless.id.clone())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(back.title, "No board");
        assert_eq!(back.position_fen, None);
        assert_eq!(back.orientation, None);
    }

    #[tokio::test]
    async fn restoring_a_schema14_lesson_change_keeps_lesson_fields_and_fails_closed_on_bad_snapshot(
    ) {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        let written = store
            .coach_write_entry(CoachWriteEntryInput {
                turn_id: "turn-v14".into(),
                kind: NotebookEntryKind::Lesson,
                title: "Old title".into(),
                body: "Old body.".into(),
                lesson: CoachLessonFields {
                    position_fen: Some(
                        "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1".into(),
                    ),
                    orientation: Some(BoardOrientation::Black),
                    line_san: vec!["c5".into()],
                    ..Default::default()
                },
                ..Default::default()
            })
            .await
            .unwrap();
        store
            .coach_change_entry(CoachChangeEntryInput {
                turn_id: "turn-v14".into(),
                id: written.id.clone(),
                title: "New title".into(),
                body: "New body.".into(),
                position_fen: Some(String::new()),
                line_san: Some(Vec::new()),
                ..Default::default()
            })
            .await
            .unwrap()
            .done();
        let change_id = store
            .list_coach_changes(Some("turn-v14".into()))
            .await
            .unwrap()
            .into_iter()
            .find(|change| change.action == CoachChangeAction::Changed)
            .unwrap()
            .id;
        let db_path = dir.path().join("coach").join(NOTEBOOK_FILE_NAME);
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute(
                "UPDATE CoachChanges SET PreviousLesson = NULL WHERE Id = ?1",
                params![&change_id],
            )
            .unwrap();
        }
        store.undo_coach_change(change_id.clone()).await.unwrap();
        let kept = store.get_entry(written.id.clone()).await.unwrap().unwrap();
        assert_eq!(kept.title, "Old title");
        assert_eq!(kept.body, "Old body.");
        assert_eq!(kept.position_fen, None);
        assert_eq!(kept.orientation, None);
        assert!(kept.line_san.is_empty());

        let again = store
            .coach_write_entry(CoachWriteEntryInput {
                turn_id: "turn-bad".into(),
                kind: NotebookEntryKind::Lesson,
                title: "Snap".into(),
                body: "Body.".into(),
                ..Default::default()
            })
            .await
            .unwrap();
        store
            .coach_change_entry(CoachChangeEntryInput {
                turn_id: "turn-bad".into(),
                id: again.id.clone(),
                title: "Changed".into(),
                body: "Body.".into(),
                ..Default::default()
            })
            .await
            .unwrap()
            .done();
        let bad_id = store
            .list_coach_changes(Some("turn-bad".into()))
            .await
            .unwrap()
            .into_iter()
            .find(|change| change.action == CoachChangeAction::Changed)
            .unwrap()
            .id;
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute(
                "UPDATE CoachChanges SET PreviousLesson = ?1 WHERE Id = ?2",
                params!["{not-json", &bad_id],
            )
            .unwrap();
        }
        assert_eq!(
            store.undo_coach_change(bad_id.clone()).await,
            Err(NotebookError::Storage)
        );
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute(
                "UPDATE CoachChanges SET PreviousLesson = ?1 WHERE Id = ?2",
                params![
                    r#"{"positionFen":"8/8/8/8/8/8/8/8 w - - 0 1","orientation":null,"lineSan":[],"source":null,"sourceId":null,"contentId":null,"rowNumberHint":null,"originLabel":null,"originWhite":null}"#,
                    &bad_id
                ],
            )
            .unwrap();
        }
        assert_eq!(
            store.undo_coach_change(bad_id).await,
            Err(NotebookError::Storage)
        );
    }

    #[tokio::test]
    async fn migrates_a_v14_notebook_dropping_lesson_writer_check_and_adding_origin() {
        let dir = tempfile::tempdir().unwrap();
        let coach_dir = dir.path().join("coach");
        fs::create_dir_all(&coach_dir).unwrap();
        let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(&notebook_v14_schema_sql()).unwrap();
            conn.execute(
                "INSERT INTO Entries ( \
                    Id, Kind, Writer, Title, Body, GroupName, Source, InFocus, Archived, \
                    PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt, \
                    PictureId, CoachChangeId, WhenToUse \
                 ) VALUES ('e-v14', 'lesson', 'user', 'Old lesson', 'Body', NULL, NULL, 0, 0, \
                    NULL, NULL, NULL, 'old lesson body', 1000, 1000, NULL, NULL, NULL)",
                [],
            )
            .unwrap();
        }
        let store = make_store(&dir, true, MAX_ENTRIES);
        let listed = store
            .list_entries(default_query(NotebookEntryKind::Lesson))
            .await
            .unwrap();
        assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
        assert_eq!(listed.entries.len(), 1);
        assert_eq!(listed.entries[0].source_id, None);
        assert_eq!(listed.entries[0].origin_label, None);

        let written = store
            .coach_write_entry(CoachWriteEntryInput {
                turn_id: "turn-lesson".into(),
                kind: NotebookEntryKind::Lesson,
                title: "Coach lesson".into(),
                body: "A lesson the Coach wrote.".into(),
                ..Default::default()
            })
            .await
            .unwrap();
        assert_eq!(written.kind, NotebookEntryKind::Lesson);
        assert_eq!(written.writer, NotebookEntryWriter::Coach);
        let backup = coach_dir
            .join(BACKUPS_DIR_NAME)
            .join(MIGRATION_V15_BACKUP_NAME);
        assert_eq!(read_user_version(&backup), SCHEMA_VERSION_V14);
    }

    fn review_input(entry_id: &str, reps: u32) -> RecordLessonReviewInput {
        RecordLessonReviewInput {
            entry_id: entry_id.into(),
            due: 1_700_086_400_000.0,
            stability: 3.2,
            difficulty: 5.1,
            elapsed_days: 0,
            scheduled_days: 1,
            reps,
            lapses: 0,
            state: LessonReviewState::Review,
            last_review: Some(1_700_000_000_000.0),
        }
    }

    fn lesson_review_rows(dir: &tempfile::TempDir) -> i64 {
        let conn = Connection::open(dir.path().join("coach").join(NOTEBOOK_FILE_NAME)).unwrap();
        conn.query_row("SELECT COUNT(*) FROM LessonReviews", [], |row| row.get(0))
            .unwrap()
    }

    #[tokio::test]
    async fn lesson_training_items_list_only_active_lessons_with_a_position() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        let mut grouped = lesson_input("Grouped");
        grouped.group = Some("Endgames".into());
        let grouped = store.create_entry(grouped).await.unwrap();
        let plain = store.create_entry(lesson_input("Plain")).await.unwrap();
        let mut same_group = lesson_input("Same group");
        same_group.group = Some("Endgames".into());
        let same_group = store.create_entry(same_group).await.unwrap();
        let mut capitalised = lesson_input("Capitalised");
        capitalised.group = Some("attack".into());
        let capitalised = store.create_entry(capitalised).await.unwrap();
        let mut no_position = lesson_input("No position");
        no_position.position_fen = None;
        no_position.line_san = Vec::new();
        no_position.orientation = None;
        no_position.group = Some("Unplayable".into());
        store.create_entry(no_position).await.unwrap();
        let mut archived = lesson_input("Archived");
        archived.group = Some("Archived group".into());
        let archived = store.create_entry(archived).await.unwrap();
        store
            .set_entry_archived(archived.id.clone(), true)
            .await
            .unwrap();
        store
            .create_entry(principle_input("Principle"))
            .await
            .unwrap();

        let listed = store.lesson_training_items().await.unwrap();
        let ids: Vec<&str> = listed
            .items
            .iter()
            .map(|item| item.entry.id.as_str())
            .collect();
        assert_eq!(
            ids,
            vec![
                grouped.id.as_str(),
                plain.id.as_str(),
                same_group.id.as_str(),
                capitalised.id.as_str()
            ]
        );
        assert!(listed.items.iter().all(|item| item.review.is_none()));
        // Sorted case-insensitively, each once; archived and position-less lessons add none.
        assert_eq!(
            listed.groups,
            vec!["attack".to_string(), "Endgames".to_string()]
        );
    }

    #[tokio::test]
    async fn record_lesson_review_stores_and_guards_the_schedule() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        let lesson = store.create_entry(lesson_input("Lesson")).await.unwrap();

        let first = store
            .record_lesson_review(review_input(&lesson.id, 1), EditBase::Nothing)
            .await
            .unwrap();
        assert_eq!(first.reps, 1);
        assert_eq!(first.state, LessonReviewState::Review);
        assert_eq!(first.last_review, Some(1_700_000_000_000.0));

        // A second window that also started from "never rated" is refused.
        assert_eq!(
            store
                .record_lesson_review(review_input(&lesson.id, 1), EditBase::Nothing)
                .await,
            Err(NotebookError::Conflict)
        );
        let second = store
            .record_lesson_review(
                review_input(&lesson.id, 2),
                EditBase::Loaded {
                    updated_at: first.updated_at,
                },
            )
            .await
            .unwrap();
        assert_eq!(second.reps, 2);
        // Same clock millisecond: the stored time still moves, so the old base is stale now.
        assert!(second.updated_at > first.updated_at);
        assert_eq!(
            store
                .record_lesson_review(
                    review_input(&lesson.id, 3),
                    EditBase::Loaded {
                        updated_at: first.updated_at,
                    },
                )
                .await,
            Err(NotebookError::Conflict)
        );

        let listed = store.lesson_training_items().await.unwrap();
        assert_eq!(listed.items[0].review.as_ref(), Some(&second));
    }

    #[tokio::test]
    async fn record_lesson_review_round_trips_every_state_and_a_missing_last_review() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        let lesson = store.create_entry(lesson_input("Lesson")).await.unwrap();
        let mut base = EditBase::Nothing;
        for state in [
            LessonReviewState::New,
            LessonReviewState::Learning,
            LessonReviewState::Review,
            LessonReviewState::Relearning,
        ] {
            let stored = store
                .record_lesson_review(
                    RecordLessonReviewInput {
                        state,
                        last_review: None,
                        ..review_input(&lesson.id, 1)
                    },
                    base,
                )
                .await
                .unwrap();
            assert_eq!(stored.state, state);
            assert_eq!(stored.last_review, None);
            let listed = store.lesson_training_items().await.unwrap();
            assert_eq!(listed.items[0].review.as_ref(), Some(&stored));
            base = EditBase::Loaded {
                updated_at: stored.updated_at,
            };
        }
    }

    #[tokio::test]
    async fn record_lesson_review_refuses_other_kinds_missing_entries_and_bad_values() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        let lesson = store.create_entry(lesson_input("Lesson")).await.unwrap();
        let principle = store
            .create_entry(principle_input("Principle"))
            .await
            .unwrap();

        assert_eq!(
            store
                .record_lesson_review(review_input(&principle.id, 1), EditBase::Nothing)
                .await,
            Err(NotebookError::NotFound)
        );
        assert_eq!(
            store
                .record_lesson_review(review_input("missing-id", 1), EditBase::Nothing)
                .await,
            Err(NotebookError::NotFound)
        );
        for bad in [
            RecordLessonReviewInput {
                due: f64::NAN,
                ..review_input(&lesson.id, 1)
            },
            RecordLessonReviewInput {
                stability: -1.0,
                ..review_input(&lesson.id, 1)
            },
            RecordLessonReviewInput {
                difficulty: f64::INFINITY,
                ..review_input(&lesson.id, 1)
            },
            RecordLessonReviewInput {
                last_review: Some(MAX_LESSON_REVIEW_TIME_MS + 1.0),
                ..review_input(&lesson.id, 1)
            },
        ] {
            assert_eq!(
                store.record_lesson_review(bad, EditBase::Nothing).await,
                Err(NotebookError::InvalidInput)
            );
        }
        assert_eq!(lesson_review_rows(&dir), 0);
    }

    #[tokio::test]
    async fn deleting_a_lesson_deletes_its_schedule() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        let lesson = store.create_entry(lesson_input("Lesson")).await.unwrap();
        let kept = store.create_entry(lesson_input("Kept")).await.unwrap();
        for id in [&lesson.id, &kept.id] {
            store
                .record_lesson_review(review_input(id, 1), EditBase::Nothing)
                .await
                .unwrap();
        }
        store.delete_entry(lesson.id.clone()).await.unwrap();
        assert_eq!(lesson_review_rows(&dir), 1);
        let listed = store.lesson_training_items().await.unwrap();
        assert_eq!(listed.items.len(), 1);
        assert!(listed.items[0].review.is_some());
    }

    #[tokio::test]
    async fn undoing_a_coach_written_lesson_deletes_its_schedule() {
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        let lesson = store
            .coach_write_entry(CoachWriteEntryInput {
                turn_id: "turn-lesson-review".into(),
                kind: NotebookEntryKind::Lesson,
                title: "Coach lesson".into(),
                body: String::new(),
                lesson: CoachLessonFields {
                    position_fen: Some(
                        "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1".into(),
                    ),
                    line_san: vec!["c5".into()],
                    ..Default::default()
                },
                ..Default::default()
            })
            .await
            .unwrap();
        store
            .record_lesson_review(review_input(&lesson.id, 1), EditBase::Nothing)
            .await
            .unwrap();
        let change_id: String = {
            let conn = Connection::open(dir.path().join("coach").join(NOTEBOOK_FILE_NAME)).unwrap();
            conn.query_row(
                "SELECT Id FROM CoachChanges WHERE EntryId = ?1",
                params![&lesson.id],
                |row| row.get(0),
            )
            .unwrap()
        };
        store.undo_coach_change(change_id).await.unwrap();
        assert_eq!(store.get_entry(lesson.id.clone()).await.unwrap(), None);
        assert_eq!(lesson_review_rows(&dir), 0);
    }

    #[tokio::test]
    async fn migrates_a_v15_notebook_adding_lesson_reviews() {
        let dir = tempfile::tempdir().unwrap();
        let coach_dir = dir.path().join("coach");
        fs::create_dir_all(&coach_dir).unwrap();
        let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(&notebook_v15_schema_sql()).unwrap();
        }
        let store = make_store(&dir, true, MAX_ENTRIES);
        let lesson = store.create_entry(lesson_input("Lesson")).await.unwrap();
        assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
        store
            .record_lesson_review(review_input(&lesson.id, 1), EditBase::Nothing)
            .await
            .unwrap();
        let backup = coach_dir
            .join(BACKUPS_DIR_NAME)
            .join(MIGRATION_V16_BACKUP_NAME);
        assert_eq!(read_user_version(&backup), SCHEMA_VERSION_V15);
    }

    #[tokio::test]
    async fn migrates_a_v14_notebook_through_to_lesson_reviews() {
        let dir = tempfile::tempdir().unwrap();
        let coach_dir = dir.path().join("coach");
        fs::create_dir_all(&coach_dir).unwrap();
        let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(&notebook_v14_schema_sql()).unwrap();
        }
        let store = make_store(&dir, true, MAX_ENTRIES);
        assert!(store
            .lesson_training_items()
            .await
            .unwrap()
            .items
            .is_empty());
        assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
        assert_eq!(lesson_review_rows(&dir), 0);
    }

    #[tokio::test]
    async fn a_failed_v16_migration_leaves_the_notebook_at_v15() {
        let dir = tempfile::tempdir().unwrap();
        let coach_dir = dir.path().join("coach");
        fs::create_dir_all(&coach_dir).unwrap();
        let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(&notebook_v15_schema_sql()).unwrap();
        }
        let store = make_store(&dir, true, MAX_ENTRIES);
        store.set_migration_fault(Some(MigrationFault::FailMigrationSql));
        assert_eq!(
            store.lesson_training_items().await,
            Err(NotebookError::Unavailable)
        );
        assert_eq!(read_user_version(&db_path), SCHEMA_VERSION_V15);
    }

    #[tokio::test]
    async fn a_failed_v15_migration_leaves_the_notebook_at_v14() {
        let dir = tempfile::tempdir().unwrap();
        let coach_dir = dir.path().join("coach");
        fs::create_dir_all(&coach_dir).unwrap();
        let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(&notebook_v14_schema_sql()).unwrap();
        }
        let store = make_store(&dir, true, MAX_ENTRIES);
        store.set_migration_fault(Some(MigrationFault::FailMigrationSql));
        assert_eq!(
            store
                .list_entries(default_query(NotebookEntryKind::Note))
                .await,
            Err(NotebookError::Unavailable)
        );
        assert_eq!(read_user_version(&db_path), SCHEMA_VERSION_V14);
        assert!(coach_dir
            .join(BACKUPS_DIR_NAME)
            .join(MIGRATION_V15_BACKUP_NAME)
            .exists());
    }

    /// Schema 17: `Finished` becomes `Status` in the materials and in the snapshots an undo puts
    /// back; a finished material is completed, every other one starts without a status.
    #[tokio::test]
    async fn migrates_a_v16_notebook_to_material_statuses_and_keeps_earlier_undos() {
        let dir = tempfile::tempdir().unwrap();
        let coach_dir = dir.path().join("coach");
        fs::create_dir_all(&coach_dir).unwrap();
        let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(&notebook_v16_schema_sql()).unwrap();
            conn.execute_batch(
                r#"INSERT INTO TrainingMaterials (
                    Id, Title, Kind, AreaId, Location, Note, Finished, CreatedAt, UpdatedAt,
                    CoachChangeId, Writer
                 ) VALUES
                    ('m-open', 'Open', 'course', NULL, 'shelf', 'Series · 2h', 0, 1, 5, NULL, 'user'),
                    ('m-done', 'Done', NULL, NULL, NULL, '', 1, 1, 4, NULL, 'user'),
                    ('m-edited', 'New title', NULL, NULL, NULL, '', 0, 1, 3, 'c-edit', 'user'),
                    ('m-broken', 'Broken', NULL, NULL, NULL, '', 0, 1, 2, 'c-broken', 'user'),
                    ('m-reopened', 'Reopened', NULL, NULL, NULL, '', 1, 1, 1, 'c-open', 'user');
                 INSERT INTO CoachChanges (
                    Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, PreviousRow, Undone
                 ) VALUES
                    ('c-edit', 3, 't-edit', 'changed', 'm-edited', 'material', 'New title',
                     '{"Id":"m-edited","Title":"Old title","Kind":null,"AreaId":null,"Location":null,"Note":"","Finished":1,"CreatedAt":1,"UpdatedAt":2,"CoachChangeId":null,"Writer":"user","_undoKey":"k"}', 0),
                    ('c-open', 1, 't-open', 'changed', 'm-reopened', 'material', 'Reopened',
                     '{"Id":"m-reopened","Title":"Reopened","Note":"","Finished":0,"CreatedAt":1,"UpdatedAt":1,"CoachChangeId":null,"Writer":"user"}', 0),
                    ('c-broken', 2, 't-broken', 'changed', 'm-broken', 'material', 'Broken', '{not json', 0),
                    ('c-task', 1, 't-task', 'changed', 't-1', 'task', 'Task', '{"Id":"t-1","Finished":1}', 0),
                    ('c-none', 1, 't-none', 'changed', 'm-gone', 'material', 'Gone', '{"Id":"m-gone"}', 0),
                    ('c-array', 1, 't-array', 'changed', 'm-gone', 'material', 'Gone', '[1]', 0);"#,
            )
            .unwrap();
        }
        let store = make_store(&dir, true, MAX_ENTRIES);
        let materials = store.all_materials().await.unwrap().materials;
        assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
        let shown: Vec<_> = materials
            .iter()
            .map(|m| (m.id.as_str(), m.status, &m.source, &m.series))
            .collect();
        assert_eq!(
            shown,
            vec![
                ("m-open", None, &None, &None),
                ("m-edited", None, &None, &None),
                ("m-broken", None, &None, &None),
                (
                    "m-done",
                    Some(TrainingMaterialStatus::Completed),
                    &None,
                    &None
                ),
                (
                    "m-reopened",
                    Some(TrainingMaterialStatus::Completed),
                    &None,
                    &None
                ),
            ]
        );
        // The player's own words are untouched.
        assert_eq!(materials[0].note, "Series · 2h");
        assert_eq!(materials[0].location.as_deref(), Some("shelf"));
        assert_eq!(materials[0].updated_at, 5.0);

        let snapshot = |id: &str| -> String {
            Connection::open(&db_path)
                .unwrap()
                .query_row(
                    "SELECT PreviousRow FROM CoachChanges WHERE Id = ?1",
                    [id],
                    |row| row.get(0),
                )
                .unwrap()
        };
        assert_eq!(snapshot("c-broken"), "{not json");
        assert_eq!(snapshot("c-task"), r#"{"Id":"t-1","Finished":1}"#);
        assert_eq!(snapshot("c-none"), r#"{"Id":"m-gone"}"#);
        assert_eq!(snapshot("c-array"), "[1]");

        // An edit from before the update is still undone, its finished mark included.
        store.undo_coach_change("c-edit".into()).await.unwrap();
        let restored = store.all_materials().await.unwrap().materials;
        let restored = restored.iter().find(|m| m.id == "m-edited").unwrap();
        assert_eq!(restored.title, "Old title");
        assert_eq!(restored.status, Some(TrainingMaterialStatus::Completed));
        store.undo_coach_change("c-open".into()).await.unwrap();
        let restored = store.all_materials().await.unwrap().materials;
        let reopened = restored.iter().find(|m| m.id == "m-reopened").unwrap();
        assert_eq!(reopened.status, None);
        // A broken snapshot still refuses only its own undo.
        assert_eq!(
            store.undo_coach_change("c-broken".into()).await,
            Err(NotebookError::Storage)
        );

        let backup = coach_dir
            .join(BACKUPS_DIR_NAME)
            .join(MIGRATION_V17_BACKUP_NAME);
        assert_eq!(read_user_version(&backup), SCHEMA_VERSION_V16);
    }

    #[tokio::test]
    async fn a_failed_v17_migration_leaves_the_notebook_at_v16() {
        let dir = tempfile::tempdir().unwrap();
        let coach_dir = dir.path().join("coach");
        fs::create_dir_all(&coach_dir).unwrap();
        let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
        Connection::open(&db_path)
            .unwrap()
            .execute_batch(&notebook_v16_schema_sql())
            .unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        store.set_migration_fault(Some(MigrationFault::FailMigrationSql));
        assert_eq!(store.all_materials().await, Err(NotebookError::Unavailable));
        assert_eq!(read_user_version(&db_path), SCHEMA_VERSION_V16);
    }

    #[tokio::test]
    async fn migrates_a_v17_notebook_and_takes_the_time_classes_of_its_notes_from_the_reviews() {
        use crate::coach::game_note_tools::tests::{reviewed_cache, stored_note_of};
        let dir = tempfile::tempdir().unwrap();
        let coach_dir = dir.path().join("coach");
        fs::create_dir_all(&coach_dir).unwrap();
        let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
        // The review cache's game is classical; its note's event says otherwise.
        let key = stored_note_of(&"a".repeat(64)).analysis_key;
        let insert = "INSERT INTO GameNotes (AnalysisKey, White, Black, Date, DateKey, Result, \
             Event, MainlinePlies, StartFen, Orientation, Conclusion, SearchText, CreatedAt, \
             UpdatedAt) VALUES (?1, 'Me', 'Boos', '2026.10.29', '20261029', '1-0', \
             'Club rapid', 4, 'fen', 'white', 'Mine.', 'mine.', 1, 2)";
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(&notebook_v17_schema_sql()).unwrap();
            conn.execute(insert, [&key]).unwrap();
            conn.execute(insert, ["b".repeat(64)]).unwrap();
        }
        let store = make_store(&dir, true, MAX_ENTRIES);
        let classes = |store: &Arc<NotebookStore>| {
            let store = Arc::clone(store);
            async move {
                store
                    .mistake_tally(MistakeTallyWindow::All, vec![])
                    .await
                    .unwrap()
                    .time_classes
            }
        };
        assert_eq!(classes(&store).await, vec![ReviewTimeClass::Rapid]);
        assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);

        let (reviews, _cache_dir) = reviewed_cache().await;
        store.fill_note_time_classes(&reviews).await.unwrap();
        assert_eq!(
            classes(&store).await,
            vec![ReviewTimeClass::Rapid, ReviewTimeClass::Classical]
        );
        let classical = store
            .mistake_tally(MistakeTallyWindow::All, vec![ReviewTimeClass::Classical])
            .await
            .unwrap();
        assert_eq!(classical.rows.len(), 1);
        assert_eq!(classical.rows[0].analysis_key, key);
        // Only the class is new: the note keeps its content and its edit time.
        let note = store.get_game_note(key).await.unwrap().unwrap();
        assert_eq!((note.conclusion.as_str(), note.updated_at), ("Mine.", 2.0));

        let backup = coach_dir
            .join(BACKUPS_DIR_NAME)
            .join(MIGRATION_V18_BACKUP_NAME);
        assert_eq!(read_user_version(&backup), SCHEMA_VERSION_V17);
    }

    #[tokio::test]
    async fn a_failed_v18_migration_leaves_the_notebook_at_v17() {
        let dir = tempfile::tempdir().unwrap();
        let coach_dir = dir.path().join("coach");
        fs::create_dir_all(&coach_dir).unwrap();
        let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
        Connection::open(&db_path)
            .unwrap()
            .execute_batch(&notebook_v17_schema_sql())
            .unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        store.set_migration_fault(Some(MigrationFault::FailMigrationSql));
        assert_eq!(store.all_materials().await, Err(NotebookError::Unavailable));
        assert_eq!(read_user_version(&db_path), SCHEMA_VERSION_V17);
    }

    /// Rapid notes neither count in a classical statistic nor push classical ones out of its
    /// window; a note saved again without a time control keeps the class it has.
    #[tokio::test]
    async fn the_statistics_count_only_the_chosen_time_classes() {
        use ReviewTimeClass::{Classical, Rapid};
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        let key = |index: usize| format!("{index:064x}");
        let note = |index: usize, class, kept| {
            let mut input = sample_game_note_input(key(index));
            input.date_key = Some(format!("202611{:02}", index + 1));
            input.event = "Club".into();
            input.time_class = class;
            input.principle_marks[0].kept = kept;
            input
        };
        // Eleven classical games, the oldest without a time control, then twelve rapid ones.
        for index in 0..23 {
            let class = match index {
                0 => None,
                1..=10 => Some(Classical),
                _ => Some(Rapid),
            };
            store
                .save_game_note(note(index, class, index < 11), EditBase::Nothing)
                .await
                .unwrap();
        }
        let tally = |window, classes: Vec<ReviewTimeClass>| {
            let store = Arc::clone(&store);
            async move { store.mistake_tally(window, classes).await.unwrap() }
        };
        let all = tally(MistakeTallyWindow::All, vec![]).await;
        assert_eq!(
            (all.total_notes_in_window, all.uncategorized_total),
            (23, 23)
        );
        assert_eq!(all.time_classes, vec![Rapid, Classical]);
        let classical = tally(MistakeTallyWindow::All, vec![Classical]).await;
        assert_eq!(
            (
                classical.total_notes_in_window,
                classical.uncategorized_total
            ),
            (11, 11)
        );
        assert_eq!(classical.time_classes, vec![Rapid, Classical]);
        let newest = tally(MistakeTallyWindow::Last10, vec![Classical]).await;
        assert_eq!(
            newest
                .rows
                .iter()
                .map(|row| row.analysis_key.clone())
                .collect::<Vec<_>>(),
            (1..=10).rev().map(key).collect::<Vec<_>>()
        );
        assert_eq!(newest.uncategorized_total, 10);
        let none = tally(MistakeTallyWindow::All, vec![ReviewTimeClass::Blitz]).await;
        assert_eq!(
            (none.total_notes_in_window, none.uncategorized_total),
            (0, 0)
        );

        let counts = |classes| {
            let store = Arc::clone(&store);
            async move {
                let counts = store
                    .principle_counts(vec!["p-1".into()], classes)
                    .await
                    .unwrap();
                (counts[0].kept, counts[0].rated)
            }
        };
        assert_eq!(counts(vec![]).await, (0, 10));
        assert_eq!(counts(vec![Classical]).await, (10, 10));
        assert_eq!(counts(vec![Classical, Rapid]).await, (0, 10));

        let facts = |classes| {
            let store = Arc::clone(&store);
            async move {
                let facts = store
                    .game_note_facts_summary(GameNoteFactsQuery {
                        start_date_key: "20261101".into(),
                        end_date_key: "20261130".into(),
                        time_classes: classes,
                    })
                    .await
                    .unwrap();
                (
                    facts.note_count,
                    facts.takeaways_by_category[0].count,
                    facts.principles_kept,
                    facts.principles_broken,
                )
            }
        };
        assert_eq!(facts(vec![]).await, (23, 23, 11, 12));
        assert_eq!(facts(vec![Rapid]).await, (12, 12, 0, 12));
        assert_eq!(facts(vec![Classical]).await, (11, 11, 11, 0));

        let stored = store.get_game_note(key(22)).await.unwrap().unwrap();
        store
            .save_game_note(
                note(22, None, false),
                EditBase::Loaded {
                    updated_at: stored.updated_at,
                },
            )
            .await
            .unwrap();
        let rapid = tally(MistakeTallyWindow::All, vec![Rapid]).await;
        assert_eq!(rapid.total_notes_in_window, 12);
    }

    #[tokio::test]
    async fn materials_are_listed_active_first_then_unsorted_library_and_completed() {
        use TrainingMaterialStatus::{Active, Completed, Library};
        let dir = tempfile::tempdir().unwrap();
        let store = make_store(&dir, true, MAX_ENTRIES);
        let input = |title: &str, status| CreateTrainingMaterialInput {
            title: title.into(),
            kind: None,
            area_id: None,
            location: None,
            note: String::new(),
            source: Some("  ChessMood ".into()),
            series: Some("   ".into()),
            status,
        };
        for (title, status) in [
            ("done", Some(Completed)),
            ("active", Some(Active)),
            ("shelf", Some(Library)),
            ("new", None),
        ] {
            let created = store.create_material(input(title, status)).await.unwrap();
            assert_eq!(created.source.as_deref(), Some("ChessMood"));
            assert_eq!(created.series, None);
            assert_eq!(created.status, status);
        }
        let titles = |list: TrainingMaterialListResult| -> Vec<String> {
            list.materials.into_iter().map(|m| m.title).collect()
        };
        assert_eq!(
            titles(store.all_materials().await.unwrap()),
            ["active", "new", "shelf", "done"]
        );
        let open = store
            .list_materials(TrainingMaterialListQuery {
                include_completed: false,
                limit: 10,
                offset: 0,
            })
            .await
            .unwrap();
        assert_eq!(open.total, 3);
        assert_eq!(titles(open), ["active", "new", "shelf"]);
        for (source, series) in [
            (Some("s".repeat(MAX_MATERIAL_GROUP_CHARS + 1)), None),
            (None, Some("two\nlines".to_owned())),
        ] {
            assert_eq!(
                store
                    .create_material(CreateTrainingMaterialInput {
                        source,
                        series,
                        ..input("bad", None)
                    })
                    .await,
                Err(NotebookError::InvalidInput)
            );
        }
    }
}
