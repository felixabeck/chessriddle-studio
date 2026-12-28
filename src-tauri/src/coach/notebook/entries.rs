//! Notebook entries: create, read, update, archive, delete, lesson reviews and the notes import,
//! with their types, limits, commands, and the row and input validation they share.

use super::*;

pub(super) const ENTRY_SELECT_COLUMNS: &str =
    "Id, Kind, Writer, Title, Body, GroupName, Source, InFocus, Archived, \
        PositionFen, Orientation, LineSan, CreatedAt, UpdatedAt, PictureId, \
        CoachChangeId, WhenToUse, OriginSourceId, OriginContentId, OriginRowNumberHint, \
        OriginLabel, OriginWhite";

/// Maximum number of stored entries (N1).
pub(crate) const MAX_ENTRIES: usize = 5_000;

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

/// Maximum character count of a search query.
pub(crate) const MAX_SEARCH_CHARS: usize = 200;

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
    pub(super) fn as_str(self) -> &'static str {
        match self {
            Self::New => "new",
            Self::Learning => "learning",
            Self::Review => "review",
            Self::Relearning => "relearning",
        }
    }

    pub(super) fn parse(value: &str) -> Option<Self> {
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
pub(super) const MAX_LESSON_REVIEW_TIME_MS: f64 = 253_402_300_799_999.0;
/// Upper bound for FSRS stability (days) and difficulty (1..10 in ts-fsrs, bounded loosely).
pub(super) const MAX_LESSON_REVIEW_STABILITY: f64 = 1_000_000.0;
pub(super) const MAX_LESSON_REVIEW_DIFFICULTY: f64 = 100.0;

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

    pub(super) fn from_db(value: &str) -> Result<Self, rusqlite::Error> {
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

    pub(super) fn from_db(value: &str) -> Result<Self, rusqlite::Error> {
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

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_list_entries(
    query: NotebookListQuery,
    state: tauri::State<'_, StudioState>,
) -> Result<NotebookListResult, NotebookError> {
    state.notebook.list_entries(query).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_create_entry(
    input: CreateNotebookEntryInput,
    state: tauri::State<'_, StudioState>,
) -> Result<NotebookEntry, NotebookError> {
    state.notebook.create_entry(input).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_import_check(
    proposals: Vec<ImportCheckProposal>,
    state: tauri::State<'_, StudioState>,
) -> Result<ImportCheckResult, NotebookError> {
    state.notebook.import_check(proposals).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_import_save(
    entries: Vec<ImportSaveEntry>,
    source: String,
    state: tauri::State<'_, StudioState>,
) -> Result<u32, NotebookError> {
    state.notebook.import_save(entries, source).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_update_entry(
    input: UpdateNotebookEntryInput,
    base: EditBase,
    state: tauri::State<'_, StudioState>,
) -> Result<NotebookEntry, NotebookError> {
    state.notebook.update_entry(input, base).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_set_entry_archived(
    id: String,
    archived: bool,
    state: tauri::State<'_, StudioState>,
) -> Result<NotebookEntry, NotebookError> {
    state.notebook.set_entry_archived(id, archived).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_set_principle_focus(
    id: String,
    in_focus: bool,
    state: tauri::State<'_, StudioState>,
) -> Result<NotebookEntry, NotebookError> {
    state.notebook.set_principle_focus(id, in_focus).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_delete_entry(
    id: String,
    state: tauri::State<'_, StudioState>,
) -> Result<(), NotebookError> {
    state.notebook.delete_entry(id).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_lesson_training_items(
    state: tauri::State<'_, StudioState>,
) -> Result<LessonTrainingItems, NotebookError> {
    state.notebook.lesson_training_items().await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_record_lesson_review(
    input: RecordLessonReviewInput,
    base: EditBase,
    state: tauri::State<'_, StudioState>,
) -> Result<LessonReview, NotebookError> {
    state.notebook.record_lesson_review(input, base).await
}

pub(super) fn row_to_entry(row: &rusqlite::Row<'_>) -> rusqlite::Result<NotebookEntry> {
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

pub(super) fn ensure_focus_capacity(tx: &Connection) -> Result<(), StoreOpError<NotebookError>> {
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

pub(super) fn count_notebook_kinds(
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
               AND (?2 IS NULL OR search_text_matches(SearchText, ?2)) \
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
         WHERE (?1 IS NULL OR search_text_matches(SearchText, ?1))",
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

impl NotebookStore {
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
                       AND (?3 IS NULL OR search_text_matches(SearchText, ?3)) \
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
}

/// Deletes an entry together with its lesson schedule; every deletion of an `Entries` row goes
/// through here (schema 16 has no foreign key, see [`V16_ADDITIONS_SQL`]). Returns whether the
/// entry existed. Callers run it inside their transaction.
pub(super) fn delete_entry_row(conn: &Connection, id: &str) -> rusqlite::Result<bool> {
    conn.execute("DELETE FROM LessonReviews WHERE EntryId = ?1", params![id])?;
    Ok(conn.execute("DELETE FROM Entries WHERE Id = ?1", params![id])? > 0)
}

pub(super) fn fetch_lesson_review(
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

pub(super) fn validate_lesson_review(input: &RecordLessonReviewInput) -> Result<(), NotebookError> {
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

pub(super) fn fetch_entry_by_id(
    conn: &Connection,
    id: &str,
) -> rusqlite::Result<Option<NotebookEntry>> {
    let sql = format!(
        "SELECT {ENTRY_SELECT_COLUMNS} \
         FROM Entries WHERE Id = ?1"
    );
    conn.query_row(&sql, params![id], row_to_entry).optional()
}

pub(super) fn validate_id(id: &str) -> Result<(), NotebookError> {
    if id.is_empty() || id.chars().count() > MAX_ID_CHARS || id.chars().any(char::is_control) {
        return Err(NotebookError::InvalidInput);
    }
    Ok(())
}

pub(super) fn validate_required_short(
    raw: &str,
    max_chars: usize,
) -> Result<String, NotebookError> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.chars().count() > max_chars
        || trimmed.chars().any(char::is_control)
    {
        return Err(NotebookError::InvalidInput);
    }
    Ok(trimmed.to_owned())
}

pub(super) fn validate_title(title: &str) -> Result<String, NotebookError> {
    validate_required_short(title, MAX_TITLE_CHARS)
}

pub(super) fn validate_when_to_use(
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

pub(super) fn validate_body(body: &str) -> Result<(), NotebookError> {
    validate_bounded_text(body, MAX_BODY_BYTES)
}

pub(super) fn validate_optional_short(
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
pub(super) fn validate_picture_id(
    kind: NotebookEntryKind,
    picture_id: Option<String>,
) -> Result<Option<String>, NotebookError> {
    match picture_id {
        None => Ok(None),
        Some(id) if kind == NotebookEntryKind::Lesson && is_valid_photo_id(&id) => Ok(Some(id)),
        Some(_) => Err(NotebookError::InvalidInput),
    }
}

pub(super) struct ValidatedLessonFields {
    pub(super) position_fen: Option<String>,
    pub(super) orientation: Option<BoardOrientation>,
    pub(super) line_san: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct ValidatedLessonOrigin {
    pub(super) source_id: Option<String>,
    pub(super) content_id: Option<String>,
    pub(super) row_number_hint: Option<u32>,
    pub(super) origin_label: Option<String>,
    pub(super) origin_white: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct LessonSnapshot {
    pub(super) position_fen: Option<String>,
    pub(super) orientation: Option<BoardOrientation>,
    pub(super) line_san: Vec<String>,
    pub(super) source: Option<String>,
    pub(super) source_id: Option<String>,
    pub(super) content_id: Option<String>,
    pub(super) row_number_hint: Option<u32>,
    pub(super) origin_label: Option<String>,
    pub(super) origin_white: Option<String>,
}

pub(super) struct RestoredLesson {
    pub(super) position_fen: Option<String>,
    pub(super) orientation: Option<BoardOrientation>,
    pub(super) line_san: Vec<String>,
    pub(super) source: Option<String>,
    pub(super) origin: ValidatedLessonOrigin,
}

impl LessonSnapshot {
    pub(super) fn from_entry(entry: &NotebookEntry) -> Self {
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

    pub(super) fn into_validated(self) -> Result<RestoredLesson, NotebookError> {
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

pub(super) fn validate_lesson_fields(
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

pub(super) fn chess_from_lesson_setup(setup: Setup) -> Result<Chess, String> {
    Chess::from_setup(setup, CastlingMode::Chess960)
        .or_else(PositionError::ignore_invalid_castling_rights)
        .or_else(PositionError::ignore_invalid_ep_square)
        .or_else(PositionError::ignore_too_much_material)
        .or_else(PositionError::ignore_impossible_check)
        .map_err(|error| format!("Invalid position: {error}"))
}

pub(super) fn lesson_position_fen(position: &Chess) -> String {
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
pub(super) fn replace_castling_fen(fen: String, setup: &Setup) -> String {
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

pub(super) fn validate_lesson_origin(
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

pub(super) fn normalize_search(value: Option<&str>) -> Result<Option<String>, NotebookError> {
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

pub(super) fn build_search_text(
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
