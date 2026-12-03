//! The player's profile in their own words (step 18, A): a few fixed fields the player edits on the
//! Coach page and the Coach keeps current through `update_profile`. A Coach change is recorded in
//! `CoachChanges` (kind `profile`, the entry id is the field's name) in the same transaction and can
//! be undone until the player edits the field.

use std::sync::Arc;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use specta::Type;
use uuid::Uuid;

use super::{
    ensure_coach_turn_change_capacity, maybe_run_daily_backup, record_coach_change, validate_id,
    CoachChangeAction, CoachChangeKind, NewCoachChange, NotebookEntryWriter, NotebookError,
    NotebookStore, StoreOpError, StoredCoachChangeRow,
};
use crate::AppState;

/// Most characters of one profile field.
pub(crate) const MAX_PROFILE_FIELD_CHARS: usize = 600;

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
}

impl ProfileField {
    /// Every field, in the order the briefing and the Coach page show them.
    pub(crate) const ALL: [Self; 6] = [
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
        }
    }

    pub(crate) fn parse(value: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|field| field.as_str() == value)
    }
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

/// The player's profile: the fields that hold text, in [`ProfileField::ALL`] order.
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

/// A field's text: line ends made `\n`, trimmed, at most [`MAX_PROFILE_FIELD_CHARS`] characters,
/// no control character other than a line break or a tab. Empty clears the field.
pub(crate) fn validate_profile_text(raw: &str) -> Result<String, NotebookError> {
    let text = raw.replace("\r\n", "\n").replace('\r', "\n");
    let text = text.trim();
    if text.chars().count() > MAX_PROFILE_FIELD_CHARS
        || text
            .chars()
            .any(|c| c.is_control() && c != '\n' && c != '\t')
    {
        return Err(NotebookError::InvalidInput);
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
    fields.sort_by_key(|value| ProfileField::ALL.iter().position(|f| *f == value.field));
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
    /// Coach change before it can no longer be undone.
    pub(crate) async fn set_player_profile_field(
        self: &Arc<Self>,
        field: ProfileField,
        text: String,
    ) -> Result<PlayerProfile, NotebookError> {
        let text = validate_profile_text(&text)?;
        let now = self.now_ms();
        let today = self.local_now().date();
        self.run_db(
            "set_player_profile_field",
            move |open, _max_entries, cancel| {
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
        let text = validate_profile_text(&text)?;
        let change_id = Uuid::new_v4().to_string();
        let now = self.now_ms();
        let today = self.local_now().date();
        self.run_db("coach_update_profile", move |open, _max_entries, cancel| {
            ensure_coach_turn_change_capacity(&open.connection, &turn_id)?;
            let previous = read_field(&open.connection, field)?;
            maybe_run_daily_backup(open, today, cancel);
            let tx = open.connection.unchecked_transaction()?;
            write_field(&tx, field, &text, NotebookEntryWriter::Coach, now)?;
            record_coach_change(
                &tx,
                NewCoachChange {
                    change_id: &change_id,
                    changed_at: now,
                    turn_id: &turn_id,
                    action: CoachChangeAction::Changed,
                    entry_id: field.as_str(),
                    entry_kind: CoachChangeKind::Profile,
                    entry_title: field.label(),
                    previous_title: Some(field.label()),
                    previous_body: Some(previous.as_ref().map_or("", |p| p.text.as_str())),
                    previous_group: None,
                    previous_writer: previous.as_ref().map(|p| p.writer),
                },
                #[cfg(test)]
                false,
            )?;
            tx.commit()?;
            Ok(())
        })
        .await
    }
}

/// Reverts a Coach change of a profile field: the field gets its previous text and writer back, or
/// is cleared when it had none. Refused (`InvalidInput`) when the player has edited the field since,
/// or a later change of the field is not undone; `NotFound` when the field no longer exists.
pub(super) fn undo_profile_change(
    conn: &Connection,
    record: &StoredCoachChangeRow,
    now: i64,
) -> Result<(), StoreOpError<NotebookError>> {
    let field = ProfileField::parse(&record.entry_id)
        .ok_or(StoreOpError::Domain(NotebookError::Storage))?;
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
    let tx = conn.unchecked_transaction()?;
    match record.previous_writer {
        // The field existed before the change: it gets its text and writer back, an empty row the
        // Coach had cleared included.
        Some(writer) => write_field(&tx, field, previous_text, writer, now)?,
        None => {
            tx.execute(
                "DELETE FROM PlayerProfile WHERE Field = ?1",
                params![field.as_str()],
            )?;
        }
    }
    tx.execute(
        "UPDATE CoachChanges SET Undone = 1 WHERE Seq = ?1",
        params![record.seq],
    )?;
    tx.commit()?;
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
    state: tauri::State<'_, AppState>,
) -> Result<PlayerProfile, NotebookError> {
    state.notebook.set_player_profile_field(field, text).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::coach::notebook::tests::test_store;

    const TURN: &str = "turn-profile-1";

    #[tokio::test]
    async fn player_sets_and_clears_fields_in_field_order() {
        let (store, _dir) = test_store().await;
        store
            .set_player_profile_field(ProfileField::Weaknesses, " Endgames \n".into())
            .await
            .unwrap();
        let profile = store
            .set_player_profile_field(ProfileField::Style, "Aggressive".into())
            .await
            .unwrap();
        assert_eq!(
            profile.fields.iter().map(|f| f.field).collect::<Vec<_>>(),
            vec![ProfileField::Style, ProfileField::Weaknesses]
        );
        assert_eq!(profile.text_of(ProfileField::Weaknesses), Some("Endgames"));
        let profile = store
            .set_player_profile_field(ProfileField::Style, "  ".into())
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
                .set_player_profile_field(ProfileField::Other, long)
                .await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store
                .set_player_profile_field(ProfileField::Other, "a\u{7}b".into())
                .await,
            Err(NotebookError::InvalidInput)
        );
        assert!(store
            .set_player_profile_field(ProfileField::Other, "x".repeat(MAX_PROFILE_FIELD_CHARS))
            .await
            .is_ok());
    }

    #[tokio::test]
    async fn coach_change_is_listed_and_undo_restores_the_players_text() {
        let (store, _dir) = test_store().await;
        store
            .set_player_profile_field(ProfileField::TimeManagement, "Often short of time".into())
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
            .set_player_profile_field(ProfileField::Style, "Solid, but sharp in rapid".into())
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
            .set_player_profile_field(ProfileField::Style, "Solid".into())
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

    #[test]
    fn profile_text_keeps_tabs_and_normalises_line_ends() {
        assert_eq!(
            validate_profile_text("a\r\nb\rc\td ").unwrap(),
            "a\nb\nc\td"
        );
        assert_eq!(
            validate_profile_text("a\u{1}b"),
            Err(NotebookError::InvalidInput)
        );
    }

    #[tokio::test]
    async fn coach_profile_changes_count_in_the_turn_limit() {
        let (store, _dir) = test_store().await;
        for field in ProfileField::ALL {
            store
                .coach_update_profile(TURN.into(), field, "x".into())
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
