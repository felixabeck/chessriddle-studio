//! Coach memory writes, the bounded `CoachChanges` log, and undo (C2), with their types and
//! per-turn limits.

use super::*;

/// Maximum store changes of entries, profile fields, materials and kinds of mistake the Coach may
/// make in a single turn (C2); game notes and new lessons have their own caps.
pub(crate) const MAX_COACH_CHANGES_PER_TURN: usize = 20;
/// Maximum lessons the Coach may write in a single turn, apart from the other notebook changes: a
/// batch of 20 lessons per call fits the turn's rounds.
pub(crate) const MAX_COACH_LESSONS_PER_TURN: usize = 60;
/// Maximum game-note changes the Coach may make in a single turn (Coach write access, area 1): a
/// batch of 20 notes per call fits the turn's rounds.
pub(crate) const MAX_COACH_GAME_NOTE_CHANGES_PER_TURN: usize = 60;
/// Maximum changes of stored games the Coach may make in a single turn (Coach write access, area
/// 2): comments, details and created games, one change per game written.
pub(crate) const MAX_COACH_GAME_CHANGES_PER_TURN: usize = 60;
/// Maximum changes one undo by ids takes: every change a turn may make.
pub(crate) const MAX_COACH_UNDO_IDS: usize = MAX_COACH_CHANGES_PER_TURN
    + MAX_COACH_LESSONS_PER_TURN
    + MAX_COACH_GAME_NOTE_CHANGES_PER_TURN
    + MAX_COACH_GAME_CHANGES_PER_TURN
    + coach_training::MAX_COACH_TRAINING_CHANGES_PER_TURN
    + coach_training::MAX_COACH_SORTED_MATERIALS_PER_TURN;
/// The newest changes of stored games that keep the game content their undo restores; an older one
/// keeps its record but can no longer be undone (each content is at most 256 KiB).
pub(crate) const MAX_COACH_GAME_CONTENTS: usize = 100;
/// Maximum number of Coach change log records retained, those of the kept jobs apart; older records are pruned (C2).
pub(crate) const MAX_COACH_CHANGES_LOG: usize = 500;
/// Maximum number of Coach change log records returned in a single list query (C2, C7).
pub(crate) const MAX_COACH_CHANGES_LIST_LIMIT: usize = 50;
/// Maximum identifiers accepted in a single `read_notebook` tool call (C4).
pub(crate) const MAX_COACH_READ_IDS: usize = 6;
/// Maximum character count of a snippet returned by `search_notebook` (C4).
pub(crate) const MAX_COACH_SEARCH_SNIPPET_CHARS: usize = 200;

/// Kind of store change recorded in `CoachChanges` (C2).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum CoachChangeAction {
    Written,
    Changed,
    Archived,
    /// An item the Coach deleted (area 3; schema 19: also entries, game notes, materials and kinds
    /// of mistake); the record holds it for undo.
    Deleted,
    /// A principle put in focus (schema 19).
    Focused,
    /// A principle taken out of focus (schema 19).
    Unfocused,
    /// An archived entry brought back (schema 19).
    Restored,
}

impl CoachChangeAction {
    pub(super) fn as_str(self) -> &'static str {
        match self {
            Self::Written => "written",
            Self::Changed => "changed",
            Self::Archived => "archived",
            Self::Deleted => "deleted",
            Self::Focused => "focused",
            Self::Unfocused => "unfocused",
            Self::Restored => "restored",
        }
    }

    pub(super) fn from_db(value: &str) -> Result<Self, rusqlite::Error> {
        match value {
            "written" => Ok(Self::Written),
            "changed" => Ok(Self::Changed),
            "archived" => Ok(Self::Archived),
            "deleted" => Ok(Self::Deleted),
            "focused" => Ok(Self::Focused),
            "unfocused" => Ok(Self::Unfocused),
            "restored" => Ok(Self::Restored),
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
    /// A kind of mistake (schema 19); `entry_id` is its id.
    MistakeKind,
    /// A stored game's details, or a game the Coach created (schema 19).
    Game,
    /// A chapter or line the Coach added to a repertoire file (schema 19).
    Repertoire,
    /// A note on a ChessRiddle puzzle (schema 21); `entry_id` is the note's id.
    PuzzleNote,
    /// A repertoire move the player keeps on purpose (schema 25); `entry_id` is its key.
    KeptMove,
    /// A Library folder the Coach renamed; `entry_id` names the folder by its handle.
    Folder,
}

/// The kinds of [`CoachChangeKind::is_in_game_store`], as a condition on `CoachChanges`.
const IN_GAME_STORE_SQL: &str = "EntryKind IN ('gameComment', 'game', 'repertoire', 'folder')";

impl CoachChangeKind {
    pub(super) fn as_str(self) -> &'static str {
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
            Self::MistakeKind => "mistakeKind",
            Self::Game => "game",
            Self::Repertoire => "repertoire",
            Self::PuzzleNote => "puzzleNote",
            Self::KeptMove => "keptMove",
            Self::Folder => "folder",
        }
    }

    /// Whether the change is in a game's own store or the Library's folders, whose undo runs outside the notebook
    /// (`game_comments::undo_everywhere`).
    pub(crate) fn is_in_game_store(self) -> bool {
        matches!(
            self,
            Self::GameComment | Self::Game | Self::Repertoire | Self::Folder
        )
    }

    pub(super) fn from_db(value: &str) -> Result<Self, rusqlite::Error> {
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
            "mistakeKind" => Ok(Self::MistakeKind),
            "game" => Ok(Self::Game),
            "repertoire" => Ok(Self::Repertoire),
            "puzzleNote" => Ok(Self::PuzzleNote),
            "keptMove" => Ok(Self::KeptMove),
            "folder" => Ok(Self::Folder),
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
    pub(super) fn of_entry(kind: NotebookEntryKind) -> Self {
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
}

/// An entry a Coach write left, with the change that records it.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct CoachWrittenEntry {
    pub(crate) entry: NotebookEntry,
    pub(crate) change_id: String,
}

/// The answer to a Coach change or archive of an entry (step 21, D).
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum CoachEntryOutcome {
    Done(Box<CoachWrittenEntry>),
    Refused(CoachEntryRefusal),
}

#[cfg(test)]
impl CoachEntryOutcome {
    /// The entry of a change the store did; panics on a refusal.
    pub(crate) fn done(self) -> NotebookEntry {
        match self {
            Self::Done(written) => written.entry,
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

pub(super) struct AppliedLessonChange {
    pub(super) source: Option<String>,
    pub(super) position_fen: Option<String>,
    pub(super) orientation: Option<BoardOrientation>,
    pub(super) line_san: Vec<String>,
    pub(super) origin: ValidatedLessonOrigin,
}

pub(super) fn apply_coach_lesson_change(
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

impl NotebookStore {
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
    ) -> Result<CoachWrittenEntry, NotebookError> {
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
            Ok(CoachWrittenEntry { entry, change_id })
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
            let (existing, mark) = match require_mutable_coach_entry(&open.connection, &turn_id, &id)? {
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

            let entry = fetch_entry_by_id(&tx, &id)?
                .ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
            tx.commit()?;
            Ok(CoachEntryOutcome::Done(Box::new(CoachWrittenEntry {
                entry,
                change_id,
            })))
        })
        .await
    }

    /// Archives an active entry by either writer, recording the archive and the previous mark in
    /// `CoachChanges` in the same transaction (C2; step 21, D). A principle in focus leaves it, and
    /// its undo puts it back in focus.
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
            let (existing, mark) =
                match require_mutable_coach_entry(&open.connection, &turn_id, &id)? {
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
                    previous_row: Some(&coach_access::entry_state(&existing)),
                    previous_when_to_use: None,
                    previous_lesson: None,
                },
                #[cfg(test)]
                fail_log_insert,
            )?;

            let entry = fetch_entry_by_id(&tx, &id)?
                .ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
            tx.commit()?;
            Ok(CoachEntryOutcome::Done(Box::new(CoachWrittenEntry {
                entry,
                change_id,
            })))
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
    /// all turns when `turn_id` is `None` (C2, C7), without those of jobs, which their own line
    /// stands for. Ordered monotonically by `Seq DESC` so wall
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
                              OR (c.{IN_GAME_STORE_SQL} \
                                  AND c.PreviousGame IS NOT NULL) \
                              OR c.EntryKind = 'mistakeKind' \
                              OR (c.Action = 'deleted' AND ( \
                                  (c.EntryKind IN ('principle', 'lesson', 'note', 'coachNote', \
                                       'procedure') AND e.Id IS NULL) \
                                  OR (c.EntryKind = 'gameNote' AND gn.AnalysisKey IS NULL))) \
                              OR ({training_can_undo}) \
                              OR (c.Action = 'written' AND m.Id IS NOT NULL \
                                  AND m.CoachChangeId = c.Id \
                                  AND NOT EXISTS ( \
                                      SELECT 1 FROM TrainingSessionNotes s \
                                      WHERE s.MaterialId = m.Id) \
                                  AND NOT EXISTS ( \
                                      SELECT 1 FROM TrainingTasks t \
                                      WHERE t.MaterialId = m.Id))) \
                         AND (c.{IN_GAME_STORE_SQL} \
                              OR NOT EXISTS ( \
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
                 WHERE ((?1 IS NULL AND c.JobId IS NULL) OR c.TurnId = ?1) \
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
            for change in &mut changes {
                if change.can_undo && change.entry_kind == CoachChangeKind::MistakeKind {
                    change.can_undo =
                        coach_access::can_undo_mistake_kind_change(&open.connection, &change.id)?;
                }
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
    /// - `archived`, `focused`, `unfocused`, `restored` -> restores the entry's focus and archive
    ///   flags;
    /// - `deleted` -> brings the item back, or is refused when that cannot be exact.
    ///
    /// A change or archive restores the mark the change replaced. Already undone -> succeeds as a
    /// no-op. A change that can no longer be undone is an error by its [`CoachUndoReason`]
    /// ([`CoachUndoReason::command_error`]).
    pub(crate) async fn undo_coach_change(
        self: &Arc<Self>,
        change_id: String,
    ) -> Result<Option<String>, NotebookError> {
        self.try_undo_coach_change(change_id)
            .await?
            .map_err(|reason| reason.command_error())
    }

    /// [`Self::undo_coach_change`] with the reason of a change that can no longer be undone.
    pub(super) async fn try_undo_coach_change(
        self: &Arc<Self>,
        change_id: String,
    ) -> Result<Result<Option<String>, CoachUndoReason>, NotebookError> {
        validate_id(&change_id)?;
        let now = self.now_ms();
        let today = self.local_now().date();

        self.run_db("undo_coach_change", move |open, _max_entries, cancel| {
            maybe_run_daily_backup(open, today, cancel);
            let tx = open.connection.unchecked_transaction()?;
            let material_id = match undo_one_coach_change(&tx, &change_id, now) {
                Ok(UndoOne::AlreadyUndone) => None,
                Ok(UndoOne::Undone { material_id }) => material_id,
                Err(UndoStop::Refused(reason)) => return Ok(Err(reason)),
                Err(UndoStop::Store(error)) => return Err(error),
            };
            tx.commit()?;
            Ok(Ok(material_id))
        })
        .await
    }

    /// Reverts the named Coach changes of the notebook in one transaction (area 1). They are
    /// deduplicated and undone newest first, so a change and a later change of the same item both
    /// revert. A change that can no longer be undone is skipped with its reason; a corrupt record
    /// rolls the whole undo back (`Storage`). The returned material ids are for the caller to
    /// remove the materials' files after the commit.
    pub(crate) async fn undo_coach_changes(
        self: &Arc<Self>,
        ids: Vec<String>,
    ) -> Result<CoachUndoOutcome, NotebookError> {
        validate_undo_ids(&ids)?;
        let now = self.now_ms();
        let today = self.local_now().date();

        self.run_db("undo_coach_changes", move |open, _max_entries, cancel| {
            maybe_run_daily_backup(open, today, cancel);
            let tx = open.connection.unchecked_transaction()?;
            let mut outcome = CoachUndoOutcome::default();
            let ordered = order_coach_change_ids(&tx, &ids, &mut outcome)?;
            undo_coach_change_set(&tx, &ordered, now, cancel, &mut outcome)?;
            tx.commit()?;
            Ok(outcome)
        })
        .await
    }

    /// The notebook's own changes of one turn, undone together.
    #[cfg(test)]
    pub(crate) async fn undo_coach_turn_for_test(
        self: &Arc<Self>,
        turn_id: &str,
    ) -> Result<CoachUndoOutcome, NotebookError> {
        let plan = self
            .coach_undo_plan(CoachUndoSelection::Turn(turn_id.to_owned()))
            .await?;
        self.undo_coach_changes(plan.changes.into_iter().map(|c| c.change_id).collect())
            .await
    }

    /// Records a Coach change of a stored game before the game is written (area 2): the change's
    /// `PreviousGame` holds what its undo needs. Refused past
    /// [`MAX_COACH_GAME_CHANGES_PER_TURN`] changes in the turn (`Full`), and for a creation the
    /// turn has already recorded (`Conflict`). Only the newest [`MAX_COACH_GAME_CONTENTS`] changes
    /// of games keep their content; a job's step records for its job, which keeps its own.
    pub(crate) async fn record_coach_game_change(
        self: &Arc<Self>,
        record: CoachGameRecord,
    ) -> Result<RecordedGameChange, NotebookError> {
        validate_id(&record.turn_id)?;
        let now = self.now_ms();
        self.run_db(
            "record_coach_game_change",
            move |open, _max_entries, _cancel| {
                let tx = open.connection.unchecked_transaction()?;
                let count: i64 = tx.query_row(
                    &format!(
                        "SELECT COUNT(*) FROM CoachChanges \
                         WHERE TurnId = ?1 AND {IN_GAME_STORE_SQL}"
                    ),
                    params![record.turn_id],
                    |row| row.get(0),
                )?;
                if count >= MAX_COACH_GAME_CHANGES_PER_TURN as i64 {
                    return Err(StoreOpError::Domain(NotebookError::Full));
                }
                let repeated = record.action == CoachChangeAction::Written
                    && tx.query_row(
                        "SELECT EXISTS(SELECT 1 FROM CoachChanges \
                             WHERE TurnId = ?1 AND EntryId = ?2 AND Action = 'written' \
                               AND Undone = 0)",
                        params![record.turn_id, record.entry_id],
                        |row| row.get(0),
                    )?;
                if repeated {
                    return Err(StoreOpError::Domain(NotebookError::Conflict));
                }
                let job = job_of_turn(&tx, &record.turn_id)?;
                if let Some((job, _)) = &job {
                    let added = record.previous_game.as_ref().map_or(0, String::len);
                    if job_content_is_full(&tx, job, added)? {
                        return Ok(RecordedGameChange::JobIsFull);
                    }
                }
                let (job, item) = job.unzip();
                let change_id = Uuid::new_v4().to_string();
                tx.execute(
                    "INSERT INTO CoachChanges ( \
                        Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, \
                        PreviousGame, Undone, JobId, JobItem \
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 0, ?9, ?10)",
                    params![
                        change_id,
                        now,
                        record.turn_id,
                        record.action.as_str(),
                        record.entry_id,
                        record.kind.as_str(),
                        record.title,
                        record.previous_game,
                        job,
                        item,
                    ],
                )?;
                prune_coach_changes_log(&tx)?;
                tx.execute(
                    &format!(
                        "UPDATE CoachChanges SET PreviousGame = NULL \
                         WHERE {IN_GAME_STORE_SQL} AND PreviousGame IS NOT NULL \
                           AND JobId IS NULL AND Seq NOT IN ( \
                             SELECT Seq FROM CoachChanges \
                             WHERE {IN_GAME_STORE_SQL} AND JobId IS NULL \
                             ORDER BY Seq DESC LIMIT ?1)"
                    ),
                    params![MAX_COACH_GAME_CONTENTS as i64],
                )?;
                tx.commit()?;
                Ok(RecordedGameChange::Recorded(change_id))
            },
        )
        .await
    }

    /// Replaces a game change's `PreviousGame` (what only the write could tell, such as the stamp
    /// read back). `NotFound` when the record is gone, so the change cannot be undone.
    pub(crate) async fn update_coach_game_change(
        self: &Arc<Self>,
        change_id: String,
        previous_game: String,
    ) -> Result<(), NotebookError> {
        self.change_game_record(
            "update_coach_game_change",
            "UPDATE CoachChanges SET PreviousGame = ?2 WHERE Id = ?1 AND Undone = 0",
            change_id,
            Some(previous_game),
        )
        .await
    }

    /// Removes the record of a game change whose write never happened.
    pub(crate) async fn void_coach_game_change(
        self: &Arc<Self>,
        change_id: String,
    ) -> Result<(), NotebookError> {
        self.change_game_record(
            "void_coach_game_change",
            "DELETE FROM CoachChanges WHERE Id = ?1 AND Undone = 0",
            change_id,
            None,
        )
        .await
    }

    /// Marks a game change undone after its game was restored (or found restored).
    pub(crate) async fn mark_coach_game_change_undone(
        self: &Arc<Self>,
        change_id: String,
    ) -> Result<(), NotebookError> {
        self.change_game_record(
            "mark_coach_game_change_undone",
            "UPDATE CoachChanges SET Undone = 1 WHERE Id = ?1",
            change_id,
            None,
        )
        .await
    }

    /// Runs `sql` on exactly the game change `change_id`.
    async fn change_game_record(
        self: &Arc<Self>,
        name: &'static str,
        sql: &'static str,
        change_id: String,
        value: Option<String>,
    ) -> Result<(), NotebookError> {
        validate_id(&change_id)?;
        self.run_db(name, move |open, _max_entries, _cancel| {
            let sql = format!("{sql} AND {IN_GAME_STORE_SQL}");
            let changed = match value {
                Some(value) => open.connection.execute(&sql, params![change_id, value])?,
                None => open.connection.execute(&sql, params![change_id])?,
            };
            if changed == 1 {
                Ok(())
            } else {
                Err(StoreOpError::Domain(NotebookError::NotFound))
            }
        })
        .await
    }

    /// The changes an undo of several takes, newest first. For
    /// [`CoachUndoSelection::LastAnswer`] these are the changes of the most recent other turn with
    /// one not undone, also when none of them can be undone any more. Nothing is undone or
    /// changed here; a job that has not ended refuses (`Conflict`), see [`NotebookStore::end_coach_job`].
    pub(crate) async fn coach_undo_plan(
        self: &Arc<Self>,
        selection: CoachUndoSelection,
    ) -> Result<CoachUndoPlan, NotebookError> {
        validate_undo_selection(&selection)?;
        self.run_db("coach_undo_plan", move |open, _max_entries, _cancel| {
            let conn = &open.connection;
            let of_turn =
                |turn_id: &str| planned_changes(conn, &coach_change_ids_of_turn(conn, turn_id)?);
            Ok(match selection {
                CoachUndoSelection::Turn(turn_id) => CoachUndoPlan {
                    changes: of_turn(&turn_id)?,
                    ..CoachUndoPlan::default()
                },
                CoachUndoSelection::Ids(ids) => {
                    let mut seen = std::collections::HashSet::new();
                    let unique: Vec<String> = ids
                        .into_iter()
                        .filter(|id| seen.insert(id.clone()))
                        .collect();
                    let mut changes = planned_changes(conn, &unique)?;
                    changes.sort_by_key(|change| std::cmp::Reverse(change.seq));
                    CoachUndoPlan {
                        changes,
                        ..CoachUndoPlan::default()
                    }
                }
                CoachUndoSelection::LastAnswer { current_turn_id } => {
                    let mut turns =
                        recent_turns_with_live_changes(conn, &current_turn_id)?.into_iter();
                    match turns.next() {
                        Some(answer) => CoachUndoPlan {
                            changes: of_turn(&answer.turn_id)?,
                            answer: Some(answer),
                            earlier_answers: turns.collect(),
                            next: None,
                        },
                        None => CoachUndoPlan::default(),
                    }
                }
                CoachUndoSelection::Job { job, before } => {
                    job_has_ended(conn, &job)?;
                    let ids = live_changes_of_job(conn, &job, before, JOB_UNDO_BATCH)?;
                    let changes = planned_changes(conn, &ids)?;
                    CoachUndoPlan {
                        next: (changes.len() == JOB_UNDO_BATCH)
                            .then(|| changes.last().map(|change| change.seq))
                            .flatten(),
                        changes,
                        ..CoachUndoPlan::default()
                    }
                }
            })
        })
        .await
    }

    /// The newest later change that stands in the way of undoing the game change `change` and is
    /// not undone.
    pub(crate) async fn later_coach_game_change(
        self: &Arc<Self>,
        change: &PlannedCoachChange,
        later: LaterGameChange,
    ) -> Result<Option<String>, NotebookError> {
        let seq = change.seq;
        // Both conditions take the same two parameters; the second has none to compare for a file.
        let (matches, first, second) = match later {
            LaterGameChange::Of {
                source,
                written_stamp,
            } => (
                "json_extract(PreviousGame, '$.source') = ?2 \
                 AND json_extract(PreviousGame, '$.previousStamp') = ?3",
                source,
                Some(written_stamp),
            ),
            LaterGameChange::AddedTo(prefix) => (
                "substr(EntryId, 1, length(?2)) = ?2 AND ?3 IS NULL",
                prefix,
                None,
            ),
        };
        self.run_db(
            "later_coach_game_change",
            move |open, _max_entries, _cancel| {
                Ok(open
                    .connection
                    .query_row(
                        &format!(
                            "SELECT Id FROM CoachChanges \
                             WHERE Seq > ?1 AND Undone = 0 AND {IN_GAME_STORE_SQL} AND {matches} \
                             ORDER BY Seq DESC LIMIT 1"
                        ),
                        params![seq, first, second],
                        |row| row.get(0),
                    )
                    .optional()?)
            },
        )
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

    /// Why a Coach training change can no longer be undone, or `None` while it can, changing
    /// nothing (area 3): checked before a material's kept text is swapped back, so a refused undo
    /// never touches the file.
    pub(super) async fn coach_change_refusal(
        self: &Arc<Self>,
        change_id: String,
    ) -> Result<Option<CoachUndoReason>, NotebookError> {
        validate_id(&change_id)?;
        self.run_db(
            "coach_change_refusal",
            move |open, _max_entries, _cancel| {
                let Some(record) = read_coach_change_row(&open.connection, &change_id)? else {
                    return Ok(Some(CoachUndoReason::UnknownChange));
                };
                if record.undone {
                    return Ok(Some(CoachUndoReason::ChangedSince));
                }
                match coach_training::check_undoable(&open.connection, &record, &change_id) {
                    Ok(_) => Ok(None),
                    Err(UndoStop::Refused(reason)) => Ok(Some(reason)),
                    Err(UndoStop::Store(error)) => Err(error),
                }
            },
        )
        .await
    }

    /// Writes a game note for the Coach (Coach write access, area 1) in one transaction: a game
    /// without a note gets one (the Coach's); a game with one gets the incoming content added
    /// ([`GameNoteWriteMode::Add`], through [`merge_into_note`]; refused when it does not fit) or
    /// replaces the note's content ([`GameNoteWriteMode::Replace`]), which a note of the player's
    /// takes only with `player_agreed`. Every write records a `gameNote` change with the complete
    /// previous note and marks the note with that change; a write that changes nothing records
    /// nothing. Kinds of mistake and principle marks are checked on the incoming items only. A
    /// refusal stores nothing and is an outcome; only store-wide failures are errors.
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
                        GameNoteWriteMode::Add => {
                            let merged = merge_into_note(stored.clone(), incoming);
                            if let Some(left_out) = merged.left_out {
                                return refused(Refusal::DoesNotFit(left_out));
                            }
                            match merged.write {
                                Some(write) => write,
                                None => return Ok(CoachGameNoteOutcome::Unchanged { note: stored }),
                            }
                        }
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
}

pub(super) struct StoredCoachChangeRow {
    pub(super) seq: i64,
    pub(super) action: CoachChangeAction,
    pub(super) entry_id: String,
    pub(super) previous_title: Option<String>,
    pub(super) previous_body: Option<String>,
    pub(super) previous_group: Option<String>,
    pub(super) undone: bool,
    pub(super) kind: CoachChangeKind,
    pub(super) previous_writer: Option<NotebookEntryWriter>,
    pub(super) previous_coach_change_id: Option<String>,
    pub(super) previous_game_note: Option<String>,
    /// The training item a change or delete replaced (area 3, schema 12).
    pub(super) previous_row: Option<String>,
    pub(super) previous_when_to_use: Option<String>,
    pub(super) previous_lesson: Option<String>,
    pub(super) entry_title: String,
    pub(super) turn_id: String,
}

pub(super) fn row_to_coach_change(row: &rusqlite::Row<'_>) -> rusqlite::Result<CoachChangeRecord> {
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

pub(super) struct NewCoachChange<'a> {
    pub(super) change_id: &'a str,
    pub(super) changed_at: i64,
    pub(super) turn_id: &'a str,
    pub(super) action: CoachChangeAction,
    pub(super) entry_id: &'a str,
    pub(super) entry_kind: CoachChangeKind,
    pub(super) entry_title: &'a str,
    pub(super) previous_title: Option<&'a str>,
    pub(super) previous_body: Option<&'a str>,
    pub(super) previous_group: Option<&'a str>,
    pub(super) previous_writer: Option<NotebookEntryWriter>,
    /// The mark (`CoachChangeId`) this change replaced on an entry the player wrote (step 21).
    pub(super) previous_coach_change_id: Option<&'a str>,
    /// The complete game note a Coach change of a game note replaced, as JSON (schema 10).
    pub(super) previous_game_note: Option<&'a str>,
    /// The training item a Coach change or delete replaced, as JSON (schema 12).
    pub(super) previous_row: Option<&'a str>,
    pub(super) previous_when_to_use: Option<&'a str>,
    pub(super) previous_lesson: Option<&'a str>,
}

/// An entry the Coach may change or archive with its mark, or why it may not (step 21, D).
pub(super) type MutableCoachEntry = Result<(NotebookEntry, Option<String>), CoachEntryRefusal>;

/// An active entry the Coach may change or archive, by either writer (step 21, D), with its mark;
/// a refusal names why. A missing entry is `NotFound`, a full turn `Full`.
pub(super) fn require_mutable_coach_entry(
    conn: &Connection,
    turn_id: &str,
    entry_id: &str,
) -> Result<MutableCoachEntry, StoreOpError<NotebookError>> {
    let existing =
        fetch_entry_by_id(conn, entry_id)?.ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
    if existing.archived {
        return Ok(Err(CoachEntryRefusal::Archived));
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
#[derive(Clone, Debug, PartialEq, Eq)]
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
    /// An addition the stored note has no room for; a Coach write is never cut.
    DoesNotFit(GameNoteLeftOut),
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
    /// The most recent turn other than the current one that still has a change to undo; the steps of
    /// a job are no answers.
    LastAnswer { current_turn_id: String },
    /// The next [`JOB_UNDO_BATCH`] changes of a job, older than `before` when given.
    Job { job: String, before: Option<i64> },
}

/// What recording a game change came to.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum RecordedGameChange {
    /// Recorded under this id.
    Recorded(String),
    /// The job the turn is a step of keeps as many earlier contents as its undo may; nothing was
    /// recorded.
    JobIsFull,
}

#[cfg(test)]
impl RecordedGameChange {
    pub(crate) fn id(self) -> String {
        match self {
            Self::Recorded(id) => id,
            Self::JobIsFull => panic!("the job is full"),
        }
    }
}

/// A Coach change of a stored game, as it is recorded before the write (area 2).
#[derive(Clone, Debug)]
pub(crate) struct CoachGameRecord {
    pub(crate) turn_id: String,
    pub(crate) action: CoachChangeAction,
    /// One of [`CoachChangeKind::is_in_game_store`].
    pub(crate) kind: CoachChangeKind,
    pub(crate) entry_id: String,
    pub(crate) title: String,
    /// What the undo restores and how it finds the game, as JSON (`game_comments`); `None` while
    /// there is nothing to undo yet.
    pub(crate) previous_game: Option<String>,
}

/// An answer with a change that is not undone: its turn and the time of its newest change.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct CoachAnswerRef {
    pub(crate) turn_id: String,
    pub(crate) changed_at: i64,
}

/// What an undo of several takes.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct CoachUndoPlan {
    /// The answer a [`CoachUndoSelection::LastAnswer`] undoes.
    pub(crate) answer: Option<CoachAnswerRef>,
    pub(crate) changes: Vec<PlannedCoachChange>,
    /// The answers before it with a change not undone, most recent first; never undone with it.
    pub(crate) earlier_answers: Vec<CoachAnswerRef>,
    /// Of a job with older changes left: where its next batch goes on.
    pub(crate) next: Option<i64>,
}

/// Which later game change stands in the way of an undo.
pub(crate) enum LaterGameChange {
    /// One that went on from the content the change wrote.
    Of {
        source: String,
        written_stamp: String,
    },
    /// A game added to the file whose new games' entry ids begin so.
    AddedTo(String),
}

/// One change of an undo's plan; `kind` is `None` for an id without a record.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct PlannedCoachChange {
    pub(crate) change_id: String,
    pub(super) seq: i64,
    pub(crate) kind: Option<CoachChangeKind>,
    pub(crate) title: Option<String>,
    pub(crate) undone: bool,
    pub(crate) previous_game: Option<String>,
    /// A material change that replaced the text (area 3): the material and the key its replaced
    /// file is kept under.
    pub(crate) material_text: Option<(String, String)>,
}

pub(super) fn planned_changes(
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

/// Why a Coach change cannot be undone; it stays as it is.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum CoachUndoReason {
    /// The player changed the item since: its writer or its cleared mark says so.
    ChangedByPlayer,
    /// A later Coach change of the item (its id) is not undone.
    LaterCoachChange(String),
    /// The item is not as the change left it, and nothing tells who changed it.
    ChangedSince,
    /// The item, or the database of the game, no longer exists.
    ItemGone,
    /// Something else uses the item the change created.
    InUse,
    /// The principle would be the sixth in focus.
    FocusFull,
    /// Another kind of mistake has the name the undo would give back.
    NameTaken,
    /// The kinds of mistake are at their limit.
    KindsFull,
    /// More than one game holds the content the change wrote.
    Ambiguous,
    /// The content the undo writes back is no longer kept.
    NoLongerKept,
    /// The log has no change with this id.
    UnknownChange,
}

impl CoachUndoReason {
    /// What the undo of this one change answers the renderer.
    pub(crate) fn command_error(&self) -> NotebookError {
        match self {
            Self::ItemGone | Self::UnknownChange => NotebookError::NotFound,
            Self::FocusFull => NotebookError::FocusLimit,
            Self::ChangedByPlayer
            | Self::LaterCoachChange(_)
            | Self::ChangedSince
            | Self::InUse
            | Self::NameTaken
            | Self::KindsFull
            | Self::Ambiguous
            | Self::NoLongerKept => NotebookError::InvalidInput,
        }
    }
}

/// Why an undo that was still possible did not happen; it can be tried again.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum CoachUndoFailure {
    /// The game's database is not listed in the Library right now.
    SourceUnavailable,
    /// The previous content could not be written back.
    RestoreFailed,
    /// An error ended the undo before this change.
    NotReached,
}

/// What undoing one change came to.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum CoachUndoResult {
    Undone,
    Skipped(CoachUndoReason),
    Failed(CoachUndoFailure),
}

/// One change an undo of several looked at.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct CoachUndoItem {
    pub(crate) change_id: String,
    pub(crate) entry_title: Option<String>,
    pub(crate) result: CoachUndoResult,
}

/// An answer before the one undone whose changes can still be undone.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct EarlierCoachAnswer {
    pub(crate) changed_at: i64,
    /// The changes that can be undone, newest first.
    pub(crate) changes: Vec<CoachChangeRecord>,
}

/// What an undo of several did: each change it looked at, newest first, and the materials whose
/// files the caller removes.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct CoachUndoOutcome {
    pub(crate) items: Vec<CoachUndoItem>,
    pub(crate) material_ids: Vec<String>,
    /// The answer a [`CoachUndoSelection::LastAnswer`] took.
    pub(crate) answer: Option<CoachAnswerRef>,
    /// The next older answer that can be undone, when `answer` keeps changes that were not undone:
    /// they stay the last answer's, so this one is only reached by its change ids.
    pub(crate) earlier: Option<EarlierCoachAnswer>,
    /// The error that ended the undo after some changes were undone.
    pub(crate) stopped: Option<NotebookError>,
    /// Of a job with older changes left: where its next batch goes on.
    pub(crate) next: Option<i64>,
}

impl CoachUndoOutcome {
    /// What "Undo all" answers: an undo an error ended is that error. The page then reads the lists
    /// again, where what was undone shows.
    pub(crate) fn turn_result(&self) -> Result<CoachTurnUndoResult, NotebookError> {
        match self.stopped {
            Some(error) => Err(error),
            None => Ok(CoachTurnUndoResult {
                undone: self.undone(),
                skipped: self.skipped(),
                failed: self.failed(),
            }),
        }
    }

    fn count(&self, counted: impl Fn(&CoachUndoResult) -> bool) -> u32 {
        let count = self.items.iter().filter(|item| counted(&item.result));
        u32::try_from(count.count()).unwrap_or(u32::MAX)
    }

    pub(crate) fn undone(&self) -> u32 {
        self.count(|result| matches!(result, CoachUndoResult::Undone))
    }

    pub(crate) fn skipped(&self) -> u32 {
        self.count(|result| matches!(result, CoachUndoResult::Skipped(_)))
    }

    pub(crate) fn failed(&self) -> u32 {
        self.count(|result| matches!(result, CoachUndoResult::Failed(_)))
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
pub(super) struct GameNoteSnapshot {
    pub(super) note: GameNote,
    pub(super) coach_change_id: Option<String>,
}

/// What undoing one change in an open transaction did.
pub(super) enum UndoOne {
    AlreadyUndone,
    Undone { material_id: Option<String> },
}

/// Why undoing one change in an open transaction did not go through: the change cannot be undone,
/// or the store failed (`Storage` is a corrupt record).
pub(super) enum UndoStop {
    Refused(CoachUndoReason),
    Store(StoreOpError<NotebookError>),
}

impl From<StoreOpError<NotebookError>> for UndoStop {
    /// A store function that finds its item gone or refuses the content refuses this change only.
    fn from(error: StoreOpError<NotebookError>) -> Self {
        match error {
            StoreOpError::Domain(NotebookError::NotFound) => {
                Self::Refused(CoachUndoReason::ItemGone)
            }
            StoreOpError::Domain(NotebookError::InvalidInput) => {
                Self::Refused(CoachUndoReason::ChangedSince)
            }
            other => Self::Store(other),
        }
    }
}

impl From<rusqlite::Error> for UndoStop {
    fn from(error: rusqlite::Error) -> Self {
        Self::Store(error.into())
    }
}

/// What an item that is not as a change left it shows of who changed it.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum ItemState {
    Gone,
    /// The player wrote it last.
    Players,
    Other,
}

impl ItemState {
    /// The state a mark tells: `None` when the item is missing, `Some(None)` when unmarked. Only
    /// a write of the player's clears a mark.
    pub(super) fn of_mark(mark: Option<&Option<String>>) -> Self {
        match mark {
            None => Self::Gone,
            Some(None) => Self::Players,
            Some(Some(_)) => Self::Other,
        }
    }
}

/// The title a game-note change shows: the players and the date.
pub(super) fn game_note_change_title(white: &str, black: &str, date: &str) -> String {
    format!("{white} – {black}, {date}")
}

/// Whether a stored note already holds exactly this content (conclusion, marks, takeaways).
pub(super) fn game_note_content_equals(stored: &GameNote, note: &ValidatedGameNote) -> bool {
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
pub(super) fn game_note_coach_mark(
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

pub(super) fn read_coach_change_row(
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

/// The newest later change of the record's item that is not undone.
fn later_live_change(
    conn: &Connection,
    record: &StoredCoachChangeRow,
) -> rusqlite::Result<Option<String>> {
    conn.query_row(
        "SELECT Id FROM CoachChanges \
         WHERE EntryId = ?1 AND Seq > ?2 AND Undone = 0 \
         ORDER BY Seq DESC LIMIT 1",
        params![&record.entry_id, record.seq],
        |row| row.get(0),
    )
    .optional()
}

/// Refuses the undo while a later change of the item is not undone.
pub(super) fn ensure_no_later_change(
    conn: &Connection,
    record: &StoredCoachChangeRow,
) -> Result<(), UndoStop> {
    match later_live_change(conn, record)? {
        Some(later) => Err(UndoStop::Refused(CoachUndoReason::LaterCoachChange(later))),
        None => Ok(()),
    }
}

/// Refuses the undo unless the item is as the change left it (`as_left`, else its `mark` tells what
/// happened to it) and no later change of it is live.
pub(super) fn ensure_as_left(
    conn: &Connection,
    record: &StoredCoachChangeRow,
    as_left: bool,
    mark: Option<&Option<String>>,
) -> Result<(), UndoStop> {
    if !as_left {
        return Err(overtaken(conn, record, ItemState::of_mark(mark)));
    }
    ensure_no_later_change(conn, record)
}

/// The refusal of a change whose item is not as the change left it.
pub(super) fn overtaken(
    conn: &Connection,
    record: &StoredCoachChangeRow,
    state: ItemState,
) -> UndoStop {
    if state == ItemState::Players {
        return UndoStop::Refused(CoachUndoReason::ChangedByPlayer);
    }
    match ensure_no_later_change(conn, record) {
        Err(stop) => stop,
        Ok(()) if state == ItemState::Gone => UndoStop::Refused(CoachUndoReason::ItemGone),
        Ok(()) => UndoStop::Refused(CoachUndoReason::ChangedSince),
    }
}

/// Undoes one change inside the caller's open transaction (C2; step 21; area 1).
pub(super) fn undo_one_coach_change(
    conn: &Connection,
    change_id: &str,
    now: i64,
) -> Result<UndoOne, UndoStop> {
    let Some(record) = read_coach_change_row(conn, change_id)? else {
        return Err(UndoStop::Refused(CoachUndoReason::UnknownChange));
    };
    if record.undone {
        return Ok(UndoOne::AlreadyUndone);
    }
    let material_id = match record.kind {
        CoachChangeKind::Profile => {
            profile::undo_profile_change(conn, &record, change_id, now)?;
            None
        }
        CoachChangeKind::Material
            if matches!(
                record.action,
                CoachChangeAction::Changed | CoachChangeAction::Deleted
            ) =>
        {
            coach_training::undo_training_change(conn, &record, change_id)?;
            None
        }
        CoachChangeKind::Material => Some(undo_coach_material(conn, &record, change_id)?),
        CoachChangeKind::Plan
        | CoachChangeKind::Task
        | CoachChangeKind::Event
        | CoachChangeKind::SessionNote
        | CoachChangeKind::Review
        | CoachChangeKind::PuzzleNote
        | CoachChangeKind::KeptMove => {
            coach_training::undo_training_change(conn, &record, change_id)?;
            None
        }
        CoachChangeKind::GameNote => {
            undo_coach_game_note(conn, &record, change_id)?;
            None
        }
        CoachChangeKind::MistakeKind => {
            coach_access::undo_mistake_kind_change(conn, &record, change_id)?;
            None
        }
        // A game's or folder's restore writes another store first (`game_comments::undo_everywhere`); it is
        // never undone inside a notebook transaction.
        CoachChangeKind::GameComment
        | CoachChangeKind::Game
        | CoachChangeKind::Repertoire
        | CoachChangeKind::Folder => {
            return Err(coach_training::corrupt(
                change_id,
                "a game or folder undone in the notebook",
            )
            .into())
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
pub(super) fn undo_coach_entry(
    conn: &Connection,
    record: &StoredCoachChangeRow,
    change_id: &str,
    now: i64,
) -> Result<(), UndoStop> {
    if record.action == CoachChangeAction::Deleted {
        return coach_access::undo_entry_delete(conn, record, change_id);
    }
    let Some(existing) = fetch_entry_by_id(conn, &record.entry_id)? else {
        return Err(overtaken(conn, record, ItemState::Gone));
    };
    let mark = entry_coach_mark(conn, &record.entry_id)?.flatten();
    // A Coach-written entry is the Coach's until the player touches it; an entry the player
    // wrote carries the mark of the newest Coach change, which a player write clears (step 21).
    let still_as_changed = match existing.writer {
        NotebookEntryWriter::Coach => true,
        NotebookEntryWriter::User => mark.as_deref() == Some(change_id),
    };
    if !still_as_changed {
        return Err(overtaken(conn, record, ItemState::of_mark(Some(&mark))));
    }
    ensure_no_later_change(conn, record)?;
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
                return Err(StoreOpError::Domain(NotebookError::Storage).into());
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
                return Err(StoreOpError::Domain(NotebookError::Storage).into());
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
        CoachChangeAction::Deleted => unreachable!("undone above"),
        CoachChangeAction::Archived
        | CoachChangeAction::Focused
        | CoachChangeAction::Unfocused
        | CoachChangeAction::Restored => {
            coach_access::undo_entry_state(conn, record, change_id, now)?;
        }
    }
    Ok(())
}

/// Reverts a Coach change of a game note (area 1) inside the caller's transaction: a written
/// note is deleted with its takeaways and marks; a changed note gets its complete previous
/// content, writer and mark back, a kind of mistake deleted since dropped from its takeaways.
pub(super) fn undo_coach_game_note(
    conn: &Connection,
    record: &StoredCoachChangeRow,
    change_id: &str,
) -> Result<(), UndoStop> {
    let mark = game_note_coach_mark(conn, &record.entry_id)?;
    let as_the_coach_left_it = if record.action == CoachChangeAction::Deleted {
        mark.is_none()
    } else {
        matches!(&mark, Some(Some(mark)) if mark == change_id)
    };
    ensure_as_left(conn, record, as_the_coach_left_it, mark.as_ref())?;
    match record.action {
        CoachChangeAction::Written => {
            delete_game_note_rows(conn, &record.entry_id)?;
        }
        CoachChangeAction::Changed | CoachChangeAction::Deleted => {
            let corrupt = |reason: &str| {
                log::warn!(
                    "notebook: coach change record {change_id} of turn {} for game note {}: {reason} (category=coach_change_corrupt)",
                    record.turn_id,
                    record.entry_id
                );
                StoreOpError::Domain(NotebookError::Storage)
            };
            let Some(raw) = record.previous_game_note.as_deref() else {
                return Err(corrupt("no previous note recorded").into());
            };
            let snapshot: GameNoteSnapshot = serde_json::from_str(raw)
                .map_err(|err| corrupt(&format!("previous note unreadable: {err}")))?;
            if snapshot.note.analysis_key != record.entry_id {
                return Err(corrupt("previous note is of another game").into());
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
                    id: Some(takeaway.id),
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
            if record.action == CoachChangeAction::Deleted {
                coach_access::restore_note_time_class(conn, record, change_id)?;
            }
        }
        CoachChangeAction::Archived
        | CoachChangeAction::Focused
        | CoachChangeAction::Unfocused
        | CoachChangeAction::Restored => {
            log::warn!(
                "notebook: coach change record {change_id} of turn {} is no change of game note {} (category=coach_change_corrupt)",
                record.turn_id,
                record.entry_id
            );
            return Err(StoreOpError::Domain(NotebookError::Storage).into());
        }
    }
    Ok(())
}

/// The change ids of one turn, newest first.
pub(super) fn coach_change_ids_of_turn(
    conn: &Connection,
    turn_id: &str,
) -> rusqlite::Result<Vec<String>> {
    let mut stmt =
        conn.prepare("SELECT Id FROM CoachChanges WHERE TurnId = ?1 ORDER BY Seq DESC")?;
    let rows = stmt.query_map(params![turn_id], |row| row.get(0))?;
    rows.collect()
}

/// The ids named, deduplicated and newest first; an id without a record is skipped.
pub(super) fn order_coach_change_ids(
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
                entry_title: None,
                result: CoachUndoResult::Skipped(CoachUndoReason::UnknownChange),
            }),
        }
    }
    found.sort_by_key(|(seq, _)| std::cmp::Reverse(*seq));
    Ok(found.into_iter().map(|(_, id)| id).collect())
}

/// The turns other than `current_turn_id` with a change not undone, most recent first; bounded
/// by the log's retention.
pub(super) fn recent_turns_with_live_changes(
    conn: &Connection,
    current_turn_id: &str,
) -> rusqlite::Result<Vec<CoachAnswerRef>> {
    let mut stmt = conn.prepare(
        "SELECT TurnId, MAX(ChangedAt) FROM CoachChanges \
         WHERE Undone = 0 AND TurnId != ?1 AND JobId IS NULL \
         GROUP BY TurnId ORDER BY MAX(Seq) DESC",
    )?;
    let rows = stmt.query_map(params![current_turn_id], |row| {
        Ok(CoachAnswerRef {
            turn_id: row.get(0)?,
            changed_at: row.get(1)?,
        })
    })?;
    rows.collect()
}

/// Undoes `ids` (already newest first) in the caller's transaction, recording each in `outcome`.
pub(super) fn undo_coach_change_set(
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
        let entry_title = read_coach_change_row(conn, id)?.map(|record| record.entry_title);
        let result = match undo_one_coach_change(conn, id, now) {
            Ok(UndoOne::AlreadyUndone) => continue,
            Ok(UndoOne::Undone { material_id }) => {
                outcome.material_ids.extend(material_id);
                CoachUndoResult::Undone
            }
            Err(UndoStop::Refused(reason)) => CoachUndoResult::Skipped(reason),
            Err(UndoStop::Store(error)) => return Err(error),
        };
        outcome.items.push(CoachUndoItem {
            change_id: id.clone(),
            entry_title,
            result,
        });
    }
    Ok(())
}

/// Undoes the Coach's creation of a material (step 21, C): allowed while the material still
/// carries this change's mark and no session note or task uses it; deletes the material inside the
/// caller's transaction and answers its id, whose file the caller removes.
pub(super) fn undo_coach_material(
    conn: &Connection,
    record: &StoredCoachChangeRow,
    change_id: &str,
) -> Result<String, UndoStop> {
    if record.action != CoachChangeAction::Written {
        log::warn!(
            "notebook: coach change record {change_id} of turn {} for a material is not a creation (category=coach_change_corrupt)",
            record.turn_id
        );
        return Err(StoreOpError::Domain(NotebookError::Storage).into());
    }
    let mark: Option<Option<String>> = conn
        .query_row(
            "SELECT CoachChangeId FROM TrainingMaterials WHERE Id = ?1",
            params![&record.entry_id],
            |row| row.get(0),
        )
        .optional()?;
    let as_the_coach_left_it = matches!(&mark, Some(Some(mark)) if mark == change_id);
    ensure_as_left(conn, record, as_the_coach_left_it, mark.as_ref())?;
    let used: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM TrainingSessionNotes WHERE MaterialId = ?1) \
             OR EXISTS(SELECT 1 FROM TrainingTasks WHERE MaterialId = ?1)",
        params![&record.entry_id],
        |row| row.get(0),
    )?;
    if used {
        return Err(UndoStop::Refused(CoachUndoReason::InUse));
    }
    conn.execute(
        "DELETE FROM TrainingMaterials WHERE Id = ?1",
        params![&record.entry_id],
    )?;
    Ok(record.entry_id.clone())
}

/// The `CoachChangeId` of an entry: `None` when the entry is missing, `Some(None)` when unmarked.
pub(super) fn entry_coach_mark(
    conn: &Connection,
    entry_id: &str,
) -> rusqlite::Result<Option<Option<String>>> {
    conn.query_row(
        "SELECT CoachChangeId FROM Entries WHERE Id = ?1",
        params![entry_id],
        |row| row.get(0),
    )
    .optional()
}

pub(super) fn record_coach_change(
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

pub(super) fn ensure_coach_turn_change_capacity(
    tx: &Connection,
    turn_id: &str,
) -> Result<(), StoreOpError<NotebookError>> {
    let count: i64 = tx.query_row(
        "SELECT COUNT(*) FROM CoachChanges \
         WHERE TurnId = ?1 AND EntryKind IN ('principle', 'lesson', 'note', 'coachNote', 'procedure', \
             'profile', 'material', 'mistakeKind') \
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
pub(super) fn ensure_coach_turn_lesson_capacity(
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
pub(super) fn coach_turn_has_game_note_capacity(
    tx: &Connection,
    turn_id: &str,
) -> rusqlite::Result<bool> {
    let count: i64 = tx.query_row(
        "SELECT COUNT(*) FROM CoachChanges WHERE TurnId = ?1 AND EntryKind = 'gameNote'",
        params![turn_id],
        |row| row.get(0),
    )?;
    Ok(count < MAX_COACH_GAME_NOTE_CHANGES_PER_TURN as i64)
}

pub(super) fn prune_coach_changes_log(tx: &Connection) -> rusqlite::Result<()> {
    tx.execute(
        "DELETE FROM CoachChanges \
         WHERE JobId IS NULL AND Seq NOT IN ( \
             SELECT Seq FROM CoachChanges WHERE JobId IS NULL ORDER BY Seq DESC LIMIT ?1 \
         )",
        params![MAX_COACH_CHANGES_LOG as i64],
    )?;
    Ok(())
}
