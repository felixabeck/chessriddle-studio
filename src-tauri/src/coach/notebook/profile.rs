//! The player's profile in their own words (step 18, A): a few fixed fields the player edits on the
//! Coach page and the Coach keeps current through `update_profile`. A Coach change is recorded in
//! `CoachChanges` (kind `profile`, the entry id is the field's name) in the same transaction and can
//! be undone until the player edits the field.
//!
//! Step 19, E: the player's chess background is a seventh field, a long account of their chess that
//! the Coach composes with the player, maintains passage by passage, or copies from a message
//! (`save_background`).

use std::sync::Arc;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use specta::Type;
use uuid::Uuid;

use super::{
    ensure_coach_turn_change_capacity, ensure_edit_base, ensure_no_later_change,
    maybe_run_daily_backup, overtaken, record_coach_change, validate_id, CoachChangeAction,
    CoachChangeKind, EditBase, ItemState, NewCoachChange, NotebookEntryWriter, NotebookError,
    NotebookStore, StoreOpError, StoredCoachChangeRow, UndoStop,
};
use crate::coach::conversation_text::passage_range;
use crate::StudioState;

/// Most characters of one of the short profile fields.
pub(crate) const MAX_PROFILE_FIELD_CHARS: usize = 600;
/// Most characters of the chess background: the question limit, so any single message of the
/// player can be saved whole.
pub(crate) const MAX_BACKGROUND_CHARS: usize = crate::coach::MAX_QUESTION_CHARS;

/// One field of the player's profile. Goal and weekly time live in the training plan.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ProfileField {
    Style,
    MentalGame,
    TimeManagement,
    Strengths,
    Weaknesses,
    Other,
    /// The player's chess background (step 19, E): long, saved by `save_background`.
    Background,
}

impl ProfileField {
    /// The short fields, in the order the briefing and the Coach page show them. The background is
    /// not one of them: it has its own part, limit and tool.
    pub(crate) const SHORT: [Self; 6] = [
        Self::Style,
        Self::MentalGame,
        Self::TimeManagement,
        Self::Strengths,
        Self::Weaknesses,
        Self::Other,
    ];

    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Style => "style",
            Self::MentalGame => "mentalGame",
            Self::TimeManagement => "timeManagement",
            Self::Strengths => "strengths",
            Self::Weaknesses => "weaknesses",
            Self::Other => "other",
            Self::Background => "background",
        }
    }

    /// The field's English label, as the briefing names it and the change log records it.
    pub(crate) fn label(self) -> &'static str {
        match self {
            Self::Style => "Playing style",
            Self::MentalGame => "Mental game and nerves",
            Self::TimeManagement => "Time management",
            Self::Strengths => "Strengths",
            Self::Weaknesses => "Weaknesses",
            Self::Other => "Anything else",
            Self::Background => "Chess background",
        }
    }

    /// Most characters the field holds.
    pub(crate) fn max_chars(self) -> usize {
        match self {
            Self::Background => MAX_BACKGROUND_CHARS,
            _ => MAX_PROFILE_FIELD_CHARS,
        }
    }

    /// Any field, the background included.
    pub(crate) fn parse(value: &str) -> Option<Self> {
        Self::parse_short(value).or((value == "background").then_some(Self::Background))
    }

    /// One of the short fields only (what `update_profile` may set).
    pub(crate) fn parse_short(value: &str) -> Option<Self> {
        Self::SHORT
            .into_iter()
            .find(|field| field.as_str() == value)
    }

    /// Where the field is listed: the background first, then the short fields in order.
    fn order(self) -> usize {
        Self::SHORT
            .iter()
            .position(|field| *field == self)
            .map_or(0, |index| index + 1)
    }
}

/// How `save_background` changes the saved background.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum BackgroundWrite {
    /// `text` becomes the whole background. Over a saved one it needs the player's agreement and
    /// `version`, the [`background_version`] the Coach read, so a change made since then is never
    /// lost.
    Replace {
        text: String,
        version: Option<i64>,
        player_agreed: bool,
    },
    /// `text` follows the saved background after a blank line.
    Append { text: String },
    /// `text` takes the place of the one passage from `begins_with` to `ends_with`. It needs the
    /// player's agreement unless `text` still holds the passage, so that it only adds.
    Edit {
        begins_with: String,
        ends_with: String,
        text: String,
        player_agreed: bool,
    },
}

/// What `save_background` did.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum BackgroundSave {
    /// Saved; the background now holds this many characters and has this version.
    Saved {
        chars: usize,
        version: i64,
        change_id: String,
    },
    /// The background already holds the text to append: nothing written.
    AlreadyThere,
    /// The write would replace or remove saved text the player did not agree to lose: nothing
    /// written.
    NeedsAgreement,
    /// The background is not (or no longer) the version the Coach read: nothing written.
    NotTheReadVersion,
    /// The passage to edit is not named as it has to be; the reason: nothing written.
    NoSuchPassage(String),
    /// The result would hold this many characters, over [`MAX_BACKGROUND_CHARS`]: nothing written.
    TooLong { chars: usize },
    /// The text, or the background after an edit, would be empty: nothing written.
    Empty,
}

/// A field that holds text, with who wrote it last and when.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProfileFieldValue {
    pub(crate) field: ProfileField,
    pub(crate) text: String,
    pub(crate) writer: NotebookEntryWriter,
    pub(crate) updated_at: f64,
}

/// The player's profile: the fields that hold text, the background first, then the short fields in
/// [`ProfileField::SHORT`] order.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PlayerProfile {
    pub(crate) fields: Vec<ProfileFieldValue>,
}

#[cfg(test)]
impl PlayerProfile {
    pub(crate) fn text_of(&self, field: ProfileField) -> Option<&str> {
        self.fields
            .iter()
            .find(|value| value.field == field)
            .map(|value| value.text.as_str())
    }
}

/// Why a field's text was refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ProfileTextProblem {
    /// The trimmed text holds this many characters, over [`ProfileField::max_chars`].
    TooLong { chars: usize },
    /// The text holds this control character, which is neither a line break nor a tab.
    ControlCharacter(char),
}

impl From<ProfileTextProblem> for NotebookError {
    fn from(_: ProfileTextProblem) -> Self {
        Self::InvalidInput
    }
}

/// A field's text: line ends made `\n`, trimmed, at most the field's characters
/// ([`ProfileField::max_chars`]), no control character other than a line break or a tab. Empty
/// clears the field.
pub(crate) fn validate_profile_text(
    field: ProfileField,
    raw: &str,
) -> Result<String, ProfileTextProblem> {
    let text = raw.replace("\r\n", "\n").replace('\r', "\n");
    let text = text.trim();
    if let Some(control) = text
        .chars()
        .find(|c| c.is_control() && *c != '\n' && *c != '\t')
    {
        return Err(ProfileTextProblem::ControlCharacter(control));
    }
    let chars = text.chars().count();
    if chars > field.max_chars() {
        return Err(ProfileTextProblem::TooLong { chars });
    }
    Ok(text.to_owned())
}

/// Text as the background keeps it: line ends made `\n`, control characters other than a line
/// break or a tab left out. Everything else stays exactly as written.
fn normalize_background_text(raw: &str) -> String {
    raw.replace("\r\n", "\n")
        .replace('\r', "\n")
        .chars()
        .filter(|c| !c.is_control() || *c == '\n' || *c == '\t')
        .collect()
}

/// The saved background's version, which a replace names: its `UpdatedAt`, which every write and
/// every undo moves on.
pub(crate) fn background_version(value: &ProfileFieldValue) -> i64 {
    value.updated_at as i64
}

/// The background after `write` over `saved` (its text and version; `None` when none is saved),
/// trimmed, or why nothing may be written.
fn apply_background_write(
    saved: Option<(&str, i64)>,
    write: &BackgroundWrite,
) -> Result<String, BackgroundSave> {
    let text = match (write, saved) {
        // The text the Coach read is gone: the player cleared it.
        (
            BackgroundWrite::Replace {
                version: Some(_), ..
            },
            None,
        ) => return Err(BackgroundSave::NotTheReadVersion),
        (BackgroundWrite::Replace { text, .. } | BackgroundWrite::Append { text }, None) => {
            normalize_background_text(text)
        }
        (
            BackgroundWrite::Replace {
                text,
                version,
                player_agreed,
            },
            Some((_, saved_version)),
        ) => {
            if !player_agreed {
                return Err(BackgroundSave::NeedsAgreement);
            }
            if *version != Some(saved_version) {
                return Err(BackgroundSave::NotTheReadVersion);
            }
            normalize_background_text(text)
        }
        (BackgroundWrite::Append { text }, Some((saved, _))) => {
            let text = normalize_background_text(text);
            let text = text.trim();
            if text.is_empty() {
                return Err(BackgroundSave::Empty);
            }
            if saved.contains(text) {
                return Err(BackgroundSave::AlreadyThere);
            }
            format!("{saved}\n\n{text}")
        }
        (BackgroundWrite::Edit { .. }, None) => {
            return Err(BackgroundSave::NoSuchPassage(
                "no background is saved yet".to_owned(),
            ));
        }
        (
            BackgroundWrite::Edit {
                begins_with,
                ends_with,
                text,
                player_agreed,
            },
            Some((saved, _)),
        ) => {
            let passage = passage_range(saved, begins_with, ends_with, "the background")
                .map_err(BackgroundSave::NoSuchPassage)?;
            let text = normalize_background_text(text);
            if !player_agreed && !text.contains(&saved[passage.clone()]) {
                return Err(BackgroundSave::NeedsAgreement);
            }
            format!("{}{text}{}", &saved[..passage.start], &saved[passage.end..])
        }
    };
    let text = text.trim();
    if text.is_empty() {
        return Err(BackgroundSave::Empty);
    }
    let chars = text.chars().count();
    if chars > MAX_BACKGROUND_CHARS {
        return Err(BackgroundSave::TooLong { chars });
    }
    Ok(text.to_owned())
}

struct StoredField {
    text: String,
    writer: NotebookEntryWriter,
}

fn read_field(conn: &Connection, field: ProfileField) -> rusqlite::Result<Option<StoredField>> {
    conn.query_row(
        "SELECT Text, Writer FROM PlayerProfile WHERE Field = ?1",
        params![field.as_str()],
        |row| {
            let writer: String = row.get(1)?;
            Ok(StoredField {
                text: row.get(0)?,
                writer: NotebookEntryWriter::from_db(&writer)?,
            })
        },
    )
    .optional()
}

/// The `UpdatedAt` of a field as the player's editor sees it: `None` when the field holds no text,
/// since [`read_profile`] leaves an empty (Coach-cleared) row out and the editor shows it empty.
fn shown_field_stamp(conn: &Connection, field: ProfileField) -> rusqlite::Result<Option<f64>> {
    conn.query_row(
        "SELECT UpdatedAt FROM PlayerProfile WHERE Field = ?1 AND Text <> ''",
        params![field.as_str()],
        |row| row.get::<_, i64>(0),
    )
    .optional()
    .map(|stamp| stamp.map(|stamp| stamp as f64))
}

pub(super) fn read_profile(conn: &Connection) -> rusqlite::Result<PlayerProfile> {
    let mut stmt = conn.prepare("SELECT Field, Text, Writer, UpdatedAt FROM PlayerProfile")?;
    let rows = stmt.query_map([], |row| {
        let field: String = row.get(0)?;
        let writer: String = row.get(2)?;
        let updated_at: i64 = row.get(3)?;
        Ok((
            field,
            row.get::<_, String>(1)?,
            NotebookEntryWriter::from_db(&writer)?,
            updated_at,
        ))
    })?;
    let mut fields = Vec::new();
    for row in rows {
        let (field, text, writer, updated_at) = row?;
        let Some(field) = ProfileField::parse(&field) else {
            continue;
        };
        if text.is_empty() {
            continue;
        }
        fields.push(ProfileFieldValue {
            field,
            text,
            writer,
            updated_at: updated_at as f64,
        });
    }
    fields.sort_by_key(|value| value.field.order());
    Ok(PlayerProfile { fields })
}

fn write_field(
    conn: &Connection,
    field: ProfileField,
    text: &str,
    writer: NotebookEntryWriter,
    now: i64,
) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO PlayerProfile (Field, Text, Writer, UpdatedAt) VALUES (?1, ?2, ?3, ?4) \
         ON CONFLICT(Field) DO UPDATE SET Text = ?2, Writer = ?3, UpdatedAt = ?4",
        params![field.as_str(), text, writer.as_str(), now],
    )?;
    Ok(())
}

impl NotebookStore {
    /// The player's profile (fields with text only).
    pub(crate) async fn get_player_profile(
        self: &Arc<Self>,
    ) -> Result<PlayerProfile, NotebookError> {
        self.run_db("get_player_profile", |open, _max_entries, _cancel| {
            Ok(read_profile(&open.connection)?)
        })
        .await
    }

    /// The player sets a field; empty text clears it. The field is the player's from then on, so a
    /// Coach change before it can no longer be undone. `base` is the field as the player's draft
    /// started from it, [`EditBase::Nothing`] for a field that was empty ([`ensure_edit_base`]), so
    /// a Coach write made while the player typed is refused with `Conflict`, not replaced.
    pub(crate) async fn set_player_profile_field(
        self: &Arc<Self>,
        field: ProfileField,
        text: String,
        base: EditBase,
    ) -> Result<PlayerProfile, NotebookError> {
        let text = validate_profile_text(field, &text)?;
        let now = self.now_ms();
        let today = self.local_now().date();
        self.run_db(
            "set_player_profile_field",
            move |open, _max_entries, cancel| {
                ensure_edit_base(base, shown_field_stamp(&open.connection, field)?)?;
                maybe_run_daily_backup(open, today, cancel);
                if text.is_empty() {
                    open.connection.execute(
                        "DELETE FROM PlayerProfile WHERE Field = ?1",
                        params![field.as_str()],
                    )?;
                } else {
                    write_field(
                        &open.connection,
                        field,
                        &text,
                        NotebookEntryWriter::User,
                        now,
                    )?;
                }
                Ok(read_profile(&open.connection)?)
            },
        )
        .await
    }

    /// The Coach sets a field (`update_profile`), counted in the turn's change limit and recorded
    /// with the field's previous text and writer so the change can be undone. Empty text clears the
    /// field (kept as an empty row the Coach owns, so the clearing can be undone too). Returns the
    /// change's id.
    pub(crate) async fn coach_update_profile(
        self: &Arc<Self>,
        turn_id: String,
        field: ProfileField,
        text: String,
    ) -> Result<String, NotebookError> {
        validate_id(&turn_id)?;
        let text = validate_profile_text(field, &text)?;
        let change_id = Uuid::new_v4().to_string();
        let now = self.now_ms();
        let today = self.local_now().date();
        self.run_db("coach_update_profile", move |open, _max_entries, cancel| {
            ensure_coach_turn_change_capacity(&open.connection, &turn_id)?;
            maybe_run_daily_backup(open, today, cancel);
            coach_write_field(&open.connection, &turn_id, &change_id, field, &text, now)?;
            Ok(change_id)
        })
        .await
    }

    /// The Coach writes the player's chess background (`save_background`). Every check and the write
    /// run in one store operation, so a refused write leaves the saved text as it is. Recorded and
    /// undoable like `update_profile`.
    pub(crate) async fn coach_save_background(
        self: &Arc<Self>,
        turn_id: String,
        write: BackgroundWrite,
    ) -> Result<BackgroundSave, NotebookError> {
        validate_id(&turn_id)?;
        let change_id = Uuid::new_v4().to_string();
        let now = self.now_ms();
        let today = self.local_now().date();
        self.run_db(
            "coach_save_background",
            move |open, _max_entries, cancel| {
                let field = ProfileField::Background;
                ensure_coach_turn_change_capacity(&open.connection, &turn_id)?;
                let profile = read_profile(&open.connection)?;
                let saved = profile
                    .fields
                    .iter()
                    .find(|value| value.field == field)
                    .map(|value| (value.text.as_str(), background_version(value)));
                let text = match apply_background_write(saved, &write) {
                    Ok(text) => text,
                    Err(refused) => return Ok(refused),
                };
                maybe_run_daily_backup(open, today, cancel);
                coach_write_field(&open.connection, &turn_id, &change_id, field, &text, now)?;
                Ok(BackgroundSave::Saved {
                    chars: text.chars().count(),
                    version: now,
                    change_id,
                })
            },
        )
        .await
    }
}

/// Writes a field as the Coach and records the change with the field's previous text and writer,
/// in one transaction.
fn coach_write_field(
    conn: &Connection,
    turn_id: &str,
    change_id: &str,
    field: ProfileField,
    text: &str,
    now: i64,
) -> Result<(), StoreOpError<NotebookError>> {
    let previous = read_field(conn, field)?;
    let tx = conn.unchecked_transaction()?;
    write_field(&tx, field, text, NotebookEntryWriter::Coach, now)?;
    record_coach_change(
        &tx,
        NewCoachChange {
            change_id,
            changed_at: now,
            turn_id,
            action: CoachChangeAction::Changed,
            entry_id: field.as_str(),
            entry_kind: CoachChangeKind::Profile,
            entry_title: field.label(),
            previous_title: Some(field.label()),
            previous_body: Some(previous.as_ref().map_or("", |p| p.text.as_str())),
            previous_group: None,
            previous_writer: previous.as_ref().map(|p| p.writer),
            previous_coach_change_id: None,
            previous_game_note: None,
            previous_row: None,
            previous_when_to_use: None,
            previous_lesson: None,
        },
        #[cfg(test)]
        false,
    )?;
    tx.commit()?;
    Ok(())
}

/// Reverts a Coach change of a profile field inside the caller's transaction (the caller marks the
/// change undone): the field gets its previous text and writer back, or
/// is cleared when it had none. Refused when the player has edited the field since, a later change
/// of the field is not undone, or the field no longer exists.
pub(super) fn undo_profile_change(
    conn: &Connection,
    record: &StoredCoachChangeRow,
    change_id: &str,
    now: i64,
) -> Result<(), UndoStop> {
    let Some(field) = ProfileField::parse(&record.entry_id) else {
        log::warn!(
            "notebook: coach change record {change_id} of turn {} names an unknown profile field {} (category=coach_change_corrupt)",
            record.turn_id,
            record.entry_id
        );
        return Err(StoreOpError::Domain(NotebookError::Storage).into());
    };
    match read_field(conn, field)? {
        None => return Err(overtaken(conn, record, ItemState::Gone)),
        Some(current) if current.writer != NotebookEntryWriter::Coach => {
            return Err(overtaken(conn, record, ItemState::Players))
        }
        Some(_) => {}
    }
    ensure_no_later_change(conn, record)?;
    let previous_text = record.previous_body.as_deref().unwrap_or("");
    match record.previous_writer {
        // The field existed before the change: it gets its text and writer back, an empty row the
        // Coach had cleared included.
        Some(writer) => write_field(conn, field, previous_text, writer, now)?,
        None => {
            conn.execute(
                "DELETE FROM PlayerProfile WHERE Field = ?1",
                params![field.as_str()],
            )?;
        }
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_get_player_profile(
    state: tauri::State<'_, StudioState>,
) -> Result<PlayerProfile, NotebookError> {
    state.notebook.get_player_profile().await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_set_player_profile_field(
    field: ProfileField,
    text: String,
    base: EditBase,
    state: tauri::State<'_, StudioState>,
) -> Result<PlayerProfile, NotebookError> {
    state
        .notebook
        .set_player_profile_field(field, text, base)
        .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::coach::notebook::tests::test_store;
    use crate::coach::notebook::{CoachUndoReason, MAX_COACH_CHANGES_PER_TURN};

    const TURN: &str = "turn-profile-1";

    #[tokio::test]
    async fn player_sets_and_clears_fields_in_field_order() {
        let (store, _dir) = test_store().await;
        store
            .set_player_profile_field(
                ProfileField::Weaknesses,
                " Endgames \n".into(),
                EditBase::Replace,
            )
            .await
            .unwrap();
        let profile = store
            .set_player_profile_field(ProfileField::Style, "Aggressive".into(), EditBase::Replace)
            .await
            .unwrap();
        assert_eq!(
            profile.fields.iter().map(|f| f.field).collect::<Vec<_>>(),
            vec![ProfileField::Style, ProfileField::Weaknesses]
        );
        assert_eq!(profile.text_of(ProfileField::Weaknesses), Some("Endgames"));
        let profile = store
            .set_player_profile_field(ProfileField::Style, "  ".into(), EditBase::Replace)
            .await
            .unwrap();
        assert_eq!(profile.text_of(ProfileField::Style), None);
    }

    #[tokio::test]
    async fn refuses_text_over_the_bound_and_control_characters() {
        let (store, _dir) = test_store().await;
        let long = "x".repeat(MAX_PROFILE_FIELD_CHARS + 1);
        assert_eq!(
            store
                .set_player_profile_field(ProfileField::Other, long, EditBase::Replace)
                .await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store
                .set_player_profile_field(ProfileField::Other, "a\u{7}b".into(), EditBase::Replace)
                .await,
            Err(NotebookError::InvalidInput)
        );
        assert!(store
            .set_player_profile_field(
                ProfileField::Other,
                "x".repeat(MAX_PROFILE_FIELD_CHARS),
                EditBase::Replace
            )
            .await
            .is_ok());
    }

    #[tokio::test]
    async fn coach_change_is_listed_and_undo_restores_the_players_text() {
        let (store, _dir) = test_store().await;
        store
            .set_player_profile_field(
                ProfileField::TimeManagement,
                "Often short of time".into(),
                EditBase::Replace,
            )
            .await
            .unwrap();
        store
            .coach_update_profile(
                TURN.into(),
                ProfileField::TimeManagement,
                "Short of time mostly in rapid".into(),
            )
            .await
            .unwrap();
        let profile = store.get_player_profile().await.unwrap();
        let value = &profile.fields[0];
        assert_eq!(value.text, "Short of time mostly in rapid");
        assert_eq!(value.writer, NotebookEntryWriter::Coach);

        let changes = store.list_coach_changes(Some(TURN.into())).await.unwrap();
        assert_eq!(changes.len(), 1);
        assert_eq!(changes[0].entry_kind, CoachChangeKind::Profile);
        assert_eq!(changes[0].entry_id, "timeManagement");
        assert!(changes[0].can_undo);

        store
            .undo_coach_change(changes[0].id.clone())
            .await
            .unwrap();
        let profile = store.get_player_profile().await.unwrap();
        assert_eq!(
            profile.text_of(ProfileField::TimeManagement),
            Some("Often short of time")
        );
        assert_eq!(profile.fields[0].writer, NotebookEntryWriter::User);
    }

    #[tokio::test]
    async fn the_background_takes_long_text_and_the_short_fields_keep_their_bound() {
        let (store, _dir) = test_store().await;
        let long = "y".repeat(MAX_BACKGROUND_CHARS);
        let profile = store
            .set_player_profile_field(ProfileField::Background, long.clone(), EditBase::Replace)
            .await
            .unwrap();
        assert_eq!(
            profile.text_of(ProfileField::Background),
            Some(long.as_str())
        );
        assert_eq!(
            store
                .set_player_profile_field(
                    ProfileField::Background,
                    "y".repeat(MAX_BACKGROUND_CHARS + 1),
                    EditBase::Replace
                )
                .await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store
                .set_player_profile_field(
                    ProfileField::Style,
                    "y".repeat(MAX_PROFILE_FIELD_CHARS + 1),
                    EditBase::Replace
                )
                .await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            ProfileField::parse("background"),
            Some(ProfileField::Background)
        );
        assert_eq!(ProfileField::parse_short("background"), None);
    }

    fn replace(text: &str, version: Option<i64>, player_agreed: bool) -> BackgroundWrite {
        BackgroundWrite::Replace {
            text: text.into(),
            version,
            player_agreed,
        }
    }

    fn append(text: &str) -> BackgroundWrite {
        BackgroundWrite::Append { text: text.into() }
    }

    fn edit(
        begins_with: &str,
        ends_with: &str,
        text: &str,
        player_agreed: bool,
    ) -> BackgroundWrite {
        BackgroundWrite::Edit {
            begins_with: begins_with.into(),
            ends_with: ends_with.into(),
            text: text.into(),
            player_agreed,
        }
    }

    /// The saved background's text and version.
    async fn background(store: &Arc<NotebookStore>) -> Option<(String, i64)> {
        store
            .get_player_profile()
            .await
            .unwrap()
            .fields
            .into_iter()
            .find(|value| value.field == ProfileField::Background)
            .map(|value| (value.text.clone(), background_version(&value)))
    }

    async fn background_text(store: &Arc<NotebookStore>) -> Option<String> {
        background(store).await.map(|(text, _)| text)
    }

    /// Writes as the Coach in `turn` and returns the new version.
    async fn saved(store: &Arc<NotebookStore>, turn: &str, write: BackgroundWrite) -> i64 {
        match store.coach_save_background(turn.into(), write).await {
            Ok(BackgroundSave::Saved { version, .. }) => version,
            other => panic!("not saved: {other:?}"),
        }
    }

    async fn undo_turn(store: &Arc<NotebookStore>, turn: &str) {
        let change = store.list_coach_changes(Some(turn.into())).await.unwrap()[0].clone();
        store.undo_coach_change(change.id).await.unwrap();
    }

    #[tokio::test]
    async fn save_background_writes_appends_and_undoes() {
        let (store, _dir) = test_store().await;
        // Line ends become `\n`, other control characters are left out, the rest stays as written.
        // Nothing is saved yet, so a replace needs neither a version nor an agreement.
        let version = saved(
            &store,
            "t1",
            replace(
                "  1. Seit wann?\r\nSeit 1998.\u{7}\t(Verein)  ",
                None,
                false,
            ),
        )
        .await;
        assert_eq!(
            background(&store).await,
            Some(("1. Seit wann?\nSeit 1998.\t(Verein)".to_owned(), version))
        );
        // Append joins with a blank line, and the same text is not appended twice.
        saved(&store, "t2", append("2. Ziel: 2000")).await;
        assert_eq!(
            store
                .coach_save_background("t2".into(), append(" 2. Ziel: 2000\r\n"))
                .await,
            Ok(BackgroundSave::AlreadyThere)
        );
        let both = "1. Seit wann?\nSeit 1998.\t(Verein)\n\n2. Ziel: 2000";
        assert_eq!(background_text(&store).await.as_deref(), Some(both));
        // Over the limit, or without text, nothing is written.
        assert_eq!(
            store
                .coach_save_background("t3".into(), append(&"z".repeat(MAX_BACKGROUND_CHARS)))
                .await,
            Ok(BackgroundSave::TooLong {
                chars: both.chars().count() + 2 + MAX_BACKGROUND_CHARS
            })
        );
        assert_eq!(
            store
                .coach_save_background("t3".into(), append(" \u{7} "))
                .await,
            Ok(BackgroundSave::Empty)
        );
        assert_eq!(background_text(&store).await.as_deref(), Some(both));
        // Undo of the append restores the text before it, then undo of the first clears it.
        undo_turn(&store, "t2").await;
        assert_eq!(
            background_text(&store).await.as_deref(),
            Some("1. Seit wann?\nSeit 1998.\t(Verein)")
        );
        undo_turn(&store, "t1").await;
        assert_eq!(background(&store).await, None);
    }

    /// A saved background is replaced only with the player's agreement and only as the version the
    /// Coach read; every refusal leaves it as it is, and undo brings it back exactly.
    #[tokio::test]
    async fn a_background_is_replaced_only_agreed_and_as_it_was_read() {
        let (store, _dir) = test_store().await;
        let mine = "# Anfänge\n\nSeit 1998 im Verein.\n\n# Ziele\n\n2000 Elo ♞";
        store
            .set_player_profile_field(ProfileField::Background, mine.into(), EditBase::Nothing)
            .await
            .unwrap();
        let (_, read) = background(&store).await.unwrap();
        let too_long = "ä".repeat(MAX_BACKGROUND_CHARS + 1);
        for (write, refusal) in [
            (
                replace("Neu", Some(read), false),
                BackgroundSave::NeedsAgreement,
            ),
            (
                replace("Neu", None, true),
                BackgroundSave::NotTheReadVersion,
            ),
            (
                replace("Neu", Some(read - 1), true),
                BackgroundSave::NotTheReadVersion,
            ),
            (replace(" \n ", Some(read), true), BackgroundSave::Empty),
            (
                replace(&too_long, Some(read), true),
                BackgroundSave::TooLong {
                    chars: MAX_BACKGROUND_CHARS + 1,
                },
            ),
        ] {
            assert_eq!(
                store.coach_save_background("t1".into(), write).await,
                Ok(refusal)
            );
            assert_eq!(background(&store).await, Some((mine.to_owned(), read)));
        }
        // The player edits the text after the Coach read it: the rewrite is refused.
        let edited = format!("{mine}\n\nVon Hand ergänzt.");
        store
            .set_player_profile_field(ProfileField::Background, edited.clone(), EditBase::Replace)
            .await
            .unwrap();
        assert_eq!(
            store
                .coach_save_background("t1".into(), replace("Neu", Some(read), true))
                .await,
            Ok(BackgroundSave::NotTheReadVersion)
        );
        let (_, read) = background(&store).await.unwrap();
        // The longest background fits, in two-byte characters.
        let longest = "ä".repeat(MAX_BACKGROUND_CHARS);
        saved(&store, "t1", replace(&longest, Some(read), true)).await;
        assert_eq!(background_text(&store).await, Some(longest));
        undo_turn(&store, "t1").await;
        assert_eq!(background_text(&store).await, Some(edited));
        // The player clears the text: a draft based on it is refused, a new text is not.
        let (_, read) = background(&store).await.unwrap();
        store
            .set_player_profile_field(ProfileField::Background, String::new(), EditBase::Replace)
            .await
            .unwrap();
        assert_eq!(
            store
                .coach_save_background("t2".into(), replace("Neu", Some(read), true))
                .await,
            Ok(BackgroundSave::NotTheReadVersion)
        );
        assert_eq!(background(&store).await, None);
        saved(&store, "t2", replace("Neu", None, true)).await;
    }

    /// An edit touches its passage only. Adding needs no agreement, changing and removing do, and
    /// several edits fit in one turn.
    #[tokio::test]
    async fn a_background_edit_changes_one_passage() {
        let (store, _dir) = test_store().await;
        assert_eq!(
            store
                .coach_save_background("t0".into(), edit("a", "a", "b", true))
                .await,
            Ok(BackgroundSave::NoSuchPassage(
                "no background is saved yet".into()
            ))
        );
        let text = "Anfänge\nSeit 1998 im Verein.\n\nTurniere\nOpen 2004: 5/9.\n\nZiele\n2000 Elo.";
        saved(&store, "t0", replace(text, None, false)).await;
        let added = "Open 2004: 5/9. Dort schlug ich meinen ersten FM.";
        saved(&store, "t1", edit("Open 2004", "5/9.", added, false)).await;
        let with_added = text.replace("Open 2004: 5/9.", added);
        assert_eq!(
            background_text(&store).await.as_deref(),
            Some(with_added.as_str())
        );

        for (write, refusal) in [
            (
                edit("2000 Elo", "2000 Elo.", "2100 Elo.", false),
                BackgroundSave::NeedsAgreement,
            ),
            (
                edit("Ziele", "Elo.", "", false),
                BackgroundSave::NeedsAgreement,
            ),
            (
                edit("Seit 2001", "Verein.", "x", true),
                BackgroundSave::NoSuchPassage("begins_with is not in the background".into()),
            ),
            (
                edit("Anfänge", "e", "x", true),
                BackgroundSave::NoSuchPassage(
                    "ends_with occurs more than once in the background; give more words".into(),
                ),
            ),
            (
                edit("Anfänge", "2000 Elo.", " ", true),
                BackgroundSave::Empty,
            ),
        ] {
            assert_eq!(
                store.coach_save_background("t1".into(), write).await,
                Ok(refusal)
            );
            assert_eq!(
                background_text(&store).await.as_deref(),
                Some(with_added.as_str())
            );
        }
        saved(
            &store,
            "t1",
            edit("2000 Elo", "2000 Elo.", "2100 Elo.", true),
        )
        .await;
        assert_eq!(
            background_text(&store).await,
            Some(with_added.replace("2000 Elo.", "2100 Elo."))
        );
        // The turn's newest change is listed first; undoing it leaves the turn's first edit.
        undo_turn(&store, "t1").await;
        assert_eq!(
            background_text(&store).await.as_deref(),
            Some(with_added.as_str())
        );
    }

    #[tokio::test]
    async fn undo_of_a_new_field_clears_it_and_a_player_edit_blocks_undo() {
        let (store, _dir) = test_store().await;
        store
            .coach_update_profile(TURN.into(), ProfileField::Style, "Solid".into())
            .await
            .unwrap();
        let change = store.list_coach_changes(Some(TURN.into())).await.unwrap()[0].clone();
        store.undo_coach_change(change.id).await.unwrap();
        assert!(store.get_player_profile().await.unwrap().fields.is_empty());

        store
            .coach_update_profile("turn-2".into(), ProfileField::Style, "Solid".into())
            .await
            .unwrap();
        store
            .set_player_profile_field(
                ProfileField::Style,
                "Solid, but sharp in rapid".into(),
                EditBase::Replace,
            )
            .await
            .unwrap();
        let change = store
            .list_coach_changes(Some("turn-2".into()))
            .await
            .unwrap()[0]
            .clone();
        assert!(!change.can_undo);
        assert_eq!(
            store.try_undo_coach_change(change.id.clone()).await,
            Ok(Err(CoachUndoReason::ChangedByPlayer))
        );
        assert_eq!(
            store.undo_coach_change(change.id).await,
            Err(NotebookError::InvalidInput)
        );
    }

    #[tokio::test]
    async fn a_cleared_field_and_sequential_coach_changes_undo_in_order() {
        let (store, _dir) = test_store().await;
        store
            .set_player_profile_field(ProfileField::Style, "Solid".into(), EditBase::Replace)
            .await
            .unwrap();
        store
            .coach_update_profile("t1".into(), ProfileField::Style, String::new())
            .await
            .unwrap();
        assert!(store.get_player_profile().await.unwrap().fields.is_empty());
        store
            .coach_update_profile("t2".into(), ProfileField::Style, "Sharp".into())
            .await
            .unwrap();
        let first = store.list_coach_changes(Some("t1".into())).await.unwrap()[0].clone();
        let second = store.list_coach_changes(Some("t2".into())).await.unwrap()[0].clone();
        // The older change waits for the newer one.
        assert!(!first.can_undo);
        assert_eq!(
            store.try_undo_coach_change(first.id.clone()).await,
            Ok(Err(CoachUndoReason::LaterCoachChange(second.id.clone())))
        );
        assert_eq!(
            store.undo_coach_change(first.id.clone()).await,
            Err(NotebookError::InvalidInput)
        );
        // Undoing the newer change brings back the cleared (empty, Coach-owned) field ...
        store.undo_coach_change(second.id).await.unwrap();
        assert!(store.get_player_profile().await.unwrap().fields.is_empty());
        // ... and then the clearing can be undone, which restores the player's text.
        store.undo_coach_change(first.id).await.unwrap();
        let profile = store.get_player_profile().await.unwrap();
        assert_eq!(profile.text_of(ProfileField::Style), Some("Solid"));
        assert_eq!(profile.fields[0].writer, NotebookEntryWriter::User);
    }

    /// f-20261211-10: a field saved from a draft taken before a Coach write is refused and the
    /// Coach's text stays; a field the editor showed empty is checked as `Nothing`.
    #[tokio::test]
    async fn a_field_save_based_on_an_older_draft_is_refused() {
        let (store, _dir) = test_store().await;
        store
            .coach_save_background("t1".into(), replace("Seit 1998.", None, false))
            .await
            .unwrap();
        let shown = store.get_player_profile().await.unwrap();
        let loaded = EditBase::Loaded {
            updated_at: shown.fields[0].updated_at,
        };
        // The Coach appends while the player types (the test clock moves on with every write).
        store
            .coach_save_background("t2".into(), append("Ziel: 2000"))
            .await
            .unwrap();
        assert_eq!(
            store
                .set_player_profile_field(
                    ProfileField::Background,
                    "Seit 1998. Mine".into(),
                    loaded
                )
                .await,
            Err(NotebookError::Conflict)
        );
        assert_eq!(
            store
                .get_player_profile()
                .await
                .unwrap()
                .text_of(ProfileField::Background),
            Some("Seit 1998.\n\nZiel: 2000")
        );
        // The next save after the refusal replaces on purpose.
        store
            .set_player_profile_field(
                ProfileField::Background,
                "Seit 1998. Mine".into(),
                EditBase::Replace,
            )
            .await
            .unwrap();

        // An empty field the Coach filled meanwhile.
        store
            .coach_update_profile("t3".into(), ProfileField::Style, "Solid".into())
            .await
            .unwrap();
        assert_eq!(
            store
                .set_player_profile_field(ProfileField::Style, "Sharp".into(), EditBase::Nothing)
                .await,
            Err(NotebookError::Conflict)
        );
        // A Coach-cleared field is empty to the editor, so `Nothing` still matches it.
        store
            .coach_update_profile("t4".into(), ProfileField::Style, String::new())
            .await
            .unwrap();
        let profile = store
            .set_player_profile_field(ProfileField::Style, "Sharp".into(), EditBase::Nothing)
            .await
            .unwrap();
        assert_eq!(profile.text_of(ProfileField::Style), Some("Sharp"));
    }

    #[test]
    fn profile_text_keeps_tabs_and_normalises_line_ends() {
        assert_eq!(
            validate_profile_text(ProfileField::Other, "a\r\nb\rc\td ").unwrap(),
            "a\nb\nc\td"
        );
        assert_eq!(
            validate_profile_text(ProfileField::Other, "a\u{1}b"),
            Err(ProfileTextProblem::ControlCharacter('\u{1}'))
        );
        // Characters are counted, not bytes, and without the surrounding white space.
        let full = "ä".repeat(MAX_PROFILE_FIELD_CHARS);
        assert_eq!(
            validate_profile_text(ProfileField::Other, &format!(" {full}\n")),
            Ok(full.clone())
        );
        assert_eq!(
            validate_profile_text(ProfileField::Other, &format!("{full}ää")),
            Err(ProfileTextProblem::TooLong {
                chars: MAX_PROFILE_FIELD_CHARS + 2
            })
        );
    }

    #[tokio::test]
    async fn coach_profile_changes_count_in_the_turn_limit() {
        let (store, _dir) = test_store().await;
        for field in ProfileField::SHORT {
            store
                .coach_update_profile(TURN.into(), field, "x".into())
                .await
                .unwrap();
        }
        for index in ProfileField::SHORT.len()..MAX_COACH_CHANGES_PER_TURN {
            store
                .coach_update_profile(TURN.into(), ProfileField::Style, format!("x{index}"))
                .await
                .unwrap();
        }
        assert_eq!(
            store
                .coach_update_profile(TURN.into(), ProfileField::Style, "y".into())
                .await,
            Err(NotebookError::Full)
        );
    }
}
