//! The player's profile in their own words (step 18, A): a few fixed fields the player edits on the
//! Coach page and the Coach keeps current through `update_profile`. A Coach change is recorded in
//! `CoachChanges` (kind `profile`, the entry id is the field's name) in the same transaction and can
//! be undone until the player edits the field.
//!
//! Step 19, E: the player's chess background is a seventh field, long and in the player's own
//! words, that the Coach saves verbatim from the player's message (`save_background`).

use std::sync::Arc;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use specta::Type;
use uuid::Uuid;

use super::{
    ensure_coach_turn_change_capacity, ensure_edit_base, maybe_run_daily_backup,
    record_coach_change, validate_id, CoachChangeAction, CoachChangeKind, EditBase, NewCoachChange,
    NotebookEntryWriter, NotebookError, NotebookStore, StoreOpError, StoredCoachChangeRow,
};
use crate::AppState;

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
    /// The player's chess background (step 19, E): long, verbatim, saved by `save_background`.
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

/// How `save_background` combines the player's message with the saved background.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum BackgroundMode {
    Replace,
    Append,
}

/// What `save_background` did.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum BackgroundSave {
    /// Saved; the background now holds this many characters.
    Saved { chars: usize },
    /// The background was already saved in this turn: nothing written.
    AlreadySaved,
    /// The result would hold this many characters, over [`MAX_BACKGROUND_CHARS`]: nothing written.
    TooLong { chars: usize },
    /// The message holds no text: nothing written.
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

/// A field's text: line ends made `\n`, trimmed, at most the field's characters
/// ([`ProfileField::max_chars`]), no control character other than a line break or a tab. Empty
/// clears the field.
pub(crate) fn validate_profile_text(
    field: ProfileField,
    raw: &str,
) -> Result<String, NotebookError> {
    let text = raw.replace("\r\n", "\n").replace('\r', "\n");
    let text = text.trim();
    if text.chars().count() > field.max_chars()
        || text
            .chars()
            .any(|c| c.is_control() && c != '\n' && c != '\t')
    {
        return Err(NotebookError::InvalidInput);
    }
    Ok(text.to_owned())
}

/// The player's message as the background keeps it: line ends made `\n`, control characters other
/// than a line break or a tab left out, trimmed. Everything else stays exactly as written.
pub(crate) fn normalize_background_message(raw: &str) -> String {
    raw.replace("\r\n", "\n")
        .replace('\r', "\n")
        .chars()
        .filter(|c| !c.is_control() || *c == '\n' || *c == '\t')
        .collect::<String>()
        .trim()
        .to_owned()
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

fn read_profile(conn: &Connection) -> rusqlite::Result<PlayerProfile> {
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
    /// field (kept as an empty row the Coach owns, so the clearing can be undone too).
    pub(crate) async fn coach_update_profile(
        self: &Arc<Self>,
        turn_id: String,
        field: ProfileField,
        text: String,
    ) -> Result<(), NotebookError> {
        validate_id(&turn_id)?;
        let text = validate_profile_text(field, &text)?;
        let change_id = Uuid::new_v4().to_string();
        let now = self.now_ms();
        let today = self.local_now().date();
        self.run_db("coach_update_profile", move |open, _max_entries, cancel| {
            ensure_coach_turn_change_capacity(&open.connection, &turn_id)?;
            maybe_run_daily_backup(open, today, cancel);
            coach_write_field(&open.connection, &turn_id, &change_id, field, &text, now)
        })
        .await
    }

    /// The Coach saves the player's message of this turn as their chess background
    /// (`save_background`): `message` replaces the background or is appended to it after a blank
    /// line. Recorded and undoable like `update_profile`; once per turn.
    pub(crate) async fn coach_save_background(
        self: &Arc<Self>,
        turn_id: String,
        mode: BackgroundMode,
        message: String,
    ) -> Result<BackgroundSave, NotebookError> {
        validate_id(&turn_id)?;
        let message = normalize_background_message(&message);
        if message.is_empty() {
            return Ok(BackgroundSave::Empty);
        }
        let change_id = Uuid::new_v4().to_string();
        let now = self.now_ms();
        let today = self.local_now().date();
        self.run_db(
            "coach_save_background",
            move |open, _max_entries, cancel| {
                let field = ProfileField::Background;
                let saved_this_turn: bool = open.connection.query_row(
                    "SELECT EXISTS( \
                        SELECT 1 FROM CoachChanges \
                        WHERE TurnId = ?1 AND EntryKind = 'profile' AND EntryId = ?2 \
                     )",
                    params![&turn_id, field.as_str()],
                    |row| row.get(0),
                )?;
                if saved_this_turn {
                    return Ok(BackgroundSave::AlreadySaved);
                }
                ensure_coach_turn_change_capacity(&open.connection, &turn_id)?;
                let text = match mode {
                    BackgroundMode::Replace => message,
                    BackgroundMode::Append => match read_field(&open.connection, field)? {
                        Some(previous) if !previous.text.is_empty() => {
                            format!("{}\n\n{message}", previous.text)
                        }
                        _ => message,
                    },
                };
                let chars = text.chars().count();
                if chars > MAX_BACKGROUND_CHARS {
                    return Ok(BackgroundSave::TooLong { chars });
                }
                maybe_run_daily_backup(open, today, cancel);
                coach_write_field(&open.connection, &turn_id, &change_id, field, &text, now)?;
                Ok(BackgroundSave::Saved { chars })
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
/// is cleared when it had none. Refused (`InvalidInput`) when the player has edited the field since,
/// or a later change of the field is not undone; `NotFound` when the field no longer exists.
pub(super) fn undo_profile_change(
    conn: &Connection,
    record: &StoredCoachChangeRow,
    change_id: &str,
    now: i64,
) -> Result<(), StoreOpError<NotebookError>> {
    let Some(field) = ProfileField::parse(&record.entry_id) else {
        log::warn!(
            "notebook: coach change record {change_id} of turn {} names an unknown profile field {} (category=coach_change_corrupt)",
            record.turn_id,
            record.entry_id
        );
        return Err(StoreOpError::Domain(NotebookError::Storage));
    };
    let current = read_field(conn, field)?.ok_or(StoreOpError::Domain(NotebookError::NotFound))?;
    if current.writer != NotebookEntryWriter::Coach {
        return Err(StoreOpError::Domain(NotebookError::InvalidInput));
    }
    let has_later_change: bool = conn.query_row(
        "SELECT EXISTS( \
            SELECT 1 FROM CoachChanges \
            WHERE EntryId = ?1 AND EntryKind = 'profile' AND Seq > ?2 AND Undone = 0 \
         )",
        params![&record.entry_id, record.seq],
        |row| row.get(0),
    )?;
    if has_later_change {
        return Err(StoreOpError::Domain(NotebookError::InvalidInput));
    }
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
    state: tauri::State<'_, AppState>,
) -> Result<PlayerProfile, NotebookError> {
    state.notebook.get_player_profile().await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_set_player_profile_field(
    field: ProfileField,
    text: String,
    base: EditBase,
    state: tauri::State<'_, AppState>,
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
    use crate::coach::notebook::MAX_COACH_CHANGES_PER_TURN;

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

    #[tokio::test]
    async fn save_background_replaces_appends_once_per_turn_and_undoes() {
        let (store, _dir) = test_store().await;
        // Line ends become `\n`, other control characters are left out, the rest stays as written.
        assert_eq!(
            store
                .coach_save_background(
                    "t1".into(),
                    BackgroundMode::Replace,
                    "  1. Seit wann?\r\nSeit 1998.\u{7}\t(Verein)  ".into(),
                )
                .await,
            Ok(BackgroundSave::Saved { chars: 33 })
        );
        let profile = store.get_player_profile().await.unwrap();
        assert_eq!(
            profile.text_of(ProfileField::Background),
            Some("1. Seit wann?\nSeit 1998.\t(Verein)")
        );
        // Once per turn, even with another mode.
        assert_eq!(
            store
                .coach_save_background("t1".into(), BackgroundMode::Append, "More".into())
                .await,
            Ok(BackgroundSave::AlreadySaved)
        );
        // Append joins with a blank line.
        store
            .coach_save_background("t2".into(), BackgroundMode::Append, "2. Ziel: 2000".into())
            .await
            .unwrap();
        assert_eq!(
            store
                .get_player_profile()
                .await
                .unwrap()
                .text_of(ProfileField::Background),
            Some("1. Seit wann?\nSeit 1998.\t(Verein)\n\n2. Ziel: 2000")
        );
        // Over the limit nothing is written.
        assert_eq!(
            store
                .coach_save_background(
                    "t3".into(),
                    BackgroundMode::Append,
                    "z".repeat(MAX_BACKGROUND_CHARS),
                )
                .await,
            Ok(BackgroundSave::TooLong {
                chars: 48 + 2 + MAX_BACKGROUND_CHARS
            })
        );
        assert_eq!(
            store
                .coach_save_background("t3".into(), BackgroundMode::Replace, " \u{7} ".into())
                .await,
            Ok(BackgroundSave::Empty)
        );
        // Undo of the append restores the replaced text, then undo of the first clears it.
        let appended = store.list_coach_changes(Some("t2".into())).await.unwrap()[0].clone();
        assert_eq!(appended.entry_id, "background");
        store.undo_coach_change(appended.id).await.unwrap();
        assert_eq!(
            store
                .get_player_profile()
                .await
                .unwrap()
                .text_of(ProfileField::Background),
            Some("1. Seit wann?\nSeit 1998.\t(Verein)")
        );
        let first = store.list_coach_changes(Some("t1".into())).await.unwrap()[0].clone();
        store.undo_coach_change(first.id).await.unwrap();
        assert!(store.get_player_profile().await.unwrap().fields.is_empty());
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
            .coach_save_background("t1".into(), BackgroundMode::Replace, "Seit 1998.".into())
            .await
            .unwrap();
        let shown = store.get_player_profile().await.unwrap();
        let loaded = EditBase::Loaded {
            updated_at: shown.fields[0].updated_at,
        };
        // The Coach appends while the player types (the test clock moves on with every write).
        store
            .coach_save_background("t2".into(), BackgroundMode::Append, "Ziel: 2000".into())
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
            Err(NotebookError::InvalidInput)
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
