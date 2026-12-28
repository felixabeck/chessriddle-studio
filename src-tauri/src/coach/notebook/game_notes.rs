//! Game notes, takeaways, principle marks and mistake categories (G1–G4), with their types,
//! limits and commands.

use super::*;

/// Maximum number of stored game notes (G1).
pub(crate) const MAX_GAME_NOTES: usize = 5_000;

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

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_list_mistake_categories(
    default_names: Vec<String>,
    state: tauri::State<'_, StudioState>,
) -> Result<Vec<MistakeCategory>, NotebookError> {
    state.notebook.list_mistake_categories(default_names).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_create_mistake_category(
    name: String,
    state: tauri::State<'_, StudioState>,
) -> Result<MistakeCategory, NotebookError> {
    state.notebook.create_mistake_category(name).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_rename_mistake_category(
    id: String,
    name: String,
    state: tauri::State<'_, StudioState>,
) -> Result<MistakeCategory, NotebookError> {
    state.notebook.rename_mistake_category(id, name).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_reorder_mistake_categories(
    ids: Vec<String>,
    state: tauri::State<'_, StudioState>,
) -> Result<Vec<MistakeCategory>, NotebookError> {
    state.notebook.reorder_mistake_categories(ids).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_delete_mistake_category(
    id: String,
    state: tauri::State<'_, StudioState>,
) -> Result<(), NotebookError> {
    state.notebook.delete_mistake_category(id).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_get_game_note(
    analysis_key: String,
    state: tauri::State<'_, StudioState>,
) -> Result<Option<GameNote>, NotebookError> {
    state.notebook.get_game_note(analysis_key).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_game_notes_exist(
    analysis_keys: Vec<String>,
    state: tauri::State<'_, StudioState>,
) -> Result<Vec<bool>, NotebookError> {
    state.notebook.game_notes_exist(analysis_keys).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_save_game_notes(
    notes: Vec<SaveGameNoteInput>,
    state: tauri::State<'_, StudioState>,
) -> Result<GameNotesSaveResult, NotebookError> {
    state.notebook.save_game_notes(notes).await
}

/// Stores a tracking-sheet import: a note for a game without one, the sheet's content merged into
/// the note of a game that has one (O4).
#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_import_game_notes(
    notes: Vec<SaveGameNoteInput>,
    state: tauri::State<'_, StudioState>,
) -> Result<GameNotesImportResult, NotebookError> {
    state.notebook.import_game_notes(notes).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_save_game_note(
    input: SaveGameNoteInput,
    base: EditBase,
    state: tauri::State<'_, StudioState>,
) -> Result<GameNote, NotebookError> {
    state.notebook.save_game_note(input, base).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_delete_game_note(
    analysis_key: String,
    base: EditBase,
    state: tauri::State<'_, StudioState>,
) -> Result<(), NotebookError> {
    state.notebook.delete_game_note(analysis_key, base).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_list_game_notes(
    query: GameNoteListQuery,
    state: tauri::State<'_, StudioState>,
) -> Result<GameNoteListResult, NotebookError> {
    state.notebook.list_game_notes(query).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_mistake_tally(
    window: MistakeTallyWindow,
    time_classes: Vec<ReviewTimeClass>,
    state: tauri::State<'_, StudioState>,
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
    state: tauri::State<'_, StudioState>,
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

// The row changes of the kinds of mistake, for the player's commands and the Coach's.

pub(super) fn insert_mistake_category(
    conn: &Connection,
    id: &str,
    name: &str,
    sort_order: i64,
) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO MistakeCategories (Id, Name, NameLower, SortOrder) VALUES (?1, ?2, ?3, ?4)",
        params![id, name, name.to_lowercase(), sort_order],
    )?;
    Ok(())
}

pub(super) fn rename_mistake_category_row(
    conn: &Connection,
    id: &str,
    name: &str,
) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE MistakeCategories SET Name = ?1, NameLower = ?2 WHERE Id = ?3",
        params![name, name.to_lowercase(), id],
    )?;
    Ok(())
}

/// Numbers the kinds in the order of `ids`.
pub(super) fn write_mistake_category_order<'a>(
    conn: &Connection,
    ids: impl Iterator<Item = &'a str>,
) -> rusqlite::Result<()> {
    for (index, id) in ids.enumerate() {
        conn.execute(
            "UPDATE MistakeCategories SET SortOrder = ?1 WHERE Id = ?2",
            params![index as i64, id],
        )?;
    }
    Ok(())
}

/// Deletes a kind; its takeaways stay without one. Answers the number of rows deleted.
pub(super) fn delete_mistake_category_row(conn: &Connection, id: &str) -> rusqlite::Result<usize> {
    conn.execute(
        "UPDATE GameNoteTakeaways SET CategoryId = NULL WHERE CategoryId = ?1",
        [id],
    )?;
    conn.execute("DELETE FROM MistakeCategories WHERE Id = ?1", [id])
}

impl NotebookStore {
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
                        for (index, (name, _)) in validated_defaults.iter().enumerate() {
                            let id = Uuid::new_v4().to_string();
                            insert_mistake_category(&tx, &id, name, index as i64)?;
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
                insert_mistake_category(&tx, &id, &validated, next_order)?;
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
                rename_mistake_category_row(&tx, &id, &validated)?;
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
                write_mistake_category_order(&tx, ids.iter().map(String::as_str))?;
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
                if delete_mistake_category_row(&tx, &id)? == 0 {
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
                    Some(stored) => match merge_into_note(stored, note).write {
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
                     WHERE (?1 IS NULL OR search_text_matches(SearchText, ?1)) \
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
                     WHERE (?1 IS NULL OR search_text_matches(SearchText, ?1)) \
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
}

// ---------------------------------------------------------------------------
// Game notes and mistake categories helpers (G1–G3)
// ---------------------------------------------------------------------------

pub(super) fn validate_category_name(name: &str) -> Result<String, NotebookError> {
    validate_required_short(name, MAX_CATEGORY_NAME_CHARS)
}

pub(super) fn validate_default_category_names(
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

pub(super) fn validate_game_meta(value: &str) -> Result<String, NotebookError> {
    if value.chars().any(char::is_control) {
        return Err(NotebookError::InvalidInput);
    }
    let trimmed = value.trim();
    if trimmed.chars().count() > MAX_GAME_META_CHARS {
        return Err(NotebookError::InvalidInput);
    }
    Ok(trimmed.to_owned())
}

pub(super) fn validate_principle_mark_title(raw: &str) -> Result<String, NotebookError> {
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

pub(super) fn validate_position_fen_required(raw: &str) -> Result<String, NotebookError> {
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

pub(super) fn validate_san_move(raw: &str) -> Result<String, NotebookError> {
    if raw.is_empty()
        || raw.chars().count() > MAX_LINE_MOVE_CHARS
        || !raw.bytes().all(|b| (0x21..=0x7e).contains(&b))
    {
        return Err(NotebookError::InvalidInput);
    }
    Ok(raw.to_owned())
}

pub(super) fn validate_move_label(raw: &str) -> Result<String, NotebookError> {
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

pub(super) struct ValidatedTakeaway {
    /// The stored takeaway this one is; `None` finds it by its words ([`write_game_note`]).
    pub(super) id: Option<String>,
    pub(super) moves_before: Option<u32>,
    pub(super) position_fen: Option<String>,
    pub(super) move_san: Option<String>,
    pub(super) move_label: Option<String>,
    pub(super) category_id: Option<String>,
    pub(super) text: String,
}

pub(super) struct ValidatedGameNote {
    pub(super) analysis_key: String,
    pub(super) white: String,
    pub(super) black: String,
    pub(super) date: String,
    pub(super) date_key: Option<String>,
    pub(super) result: String,
    pub(super) event: String,
    pub(super) mainline_plies: u32,
    pub(super) start_fen: String,
    pub(super) orientation: BoardOrientation,
    pub(super) mainline_san: Vec<String>,
    pub(super) conclusion: String,
    pub(super) principle_marks: Vec<GameNotePrincipleMark>,
    pub(super) takeaways: Vec<ValidatedTakeaway>,
    pub(super) source_id: Option<String>,
    pub(super) content_id: Option<String>,
    pub(super) row_number_hint: Option<u32>,
    /// `None` keeps the stored class.
    pub(super) time_class: Option<ReviewTimeClass>,
}

pub(super) fn origin_omitted(note: &ValidatedGameNote) -> bool {
    note.source_id.is_none() && note.content_id.is_none() && note.row_number_hint.is_none()
}

pub(super) struct ExistingGameNoteRow {
    pub(super) created_at: i64,
    pub(super) updated_at: i64,
    pub(super) source_id: Option<String>,
    pub(super) content_id: Option<String>,
    pub(super) row_number_hint: Option<i64>,
}

pub(super) struct ValidatedNoteOrigin {
    pub(super) source_id: Option<String>,
    pub(super) content_id: Option<String>,
    pub(super) row_number_hint: Option<u32>,
}

pub(super) fn copy_origin_from_stored(note: &mut ValidatedGameNote, stored: &GameNote) {
    note.source_id = stored.source_id.clone();
    note.content_id = stored.content_id.clone();
    note.row_number_hint = stored.row_number_hint;
}

pub(super) fn validate_game_note_origin(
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
pub(super) struct GameNoteOwner<'a> {
    pub(super) writer: NotebookEntryWriter,
    pub(super) coach_change_id: Option<&'a str>,
}

impl GameNoteOwner<'static> {
    /// Every save of the player: the note is the player's and carries no Coach mark.
    pub(super) const PLAYER: Self = Self {
        writer: NotebookEntryWriter::User,
        coach_change_id: None,
    };
}

/// The id each takeaway of `note` is stored under. One that was there keeps its id, named or found
/// by its place and words, because the undo of a deleted kind of mistake names takeaways by id.
fn kept_takeaway_ids(conn: &Connection, note: &ValidatedGameNote) -> rusqlite::Result<Vec<String>> {
    let mut stored: Vec<(String, Option<i64>, String)> = conn
        .prepare(
            "SELECT Id, MovesBefore, Text FROM GameNoteTakeaways WHERE AnalysisKey = ?1 \
             ORDER BY SortIndex",
        )?
        .query_map([&note.analysis_key], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?))
        })?
        .collect::<rusqlite::Result<_>>()?;
    stored.retain(|(id, ..)| !note.takeaways.iter().any(|t| t.id.as_ref() == Some(id)));
    Ok(note
        .takeaways
        .iter()
        .map(|takeaway| {
            if let Some(id) = &takeaway.id {
                return id.clone();
            }
            let place = takeaway.moves_before.map(i64::from);
            stored
                .iter()
                .position(|(_, at, text)| *at == place && *text == takeaway.text)
                .map_or_else(
                    || Uuid::new_v4().to_string(),
                    |found| stored.remove(found).0,
                )
        })
        .collect())
}

/// Writes one validated game note with its takeaways and marks inside `tx`, as a note from the
/// board is stored (G2): the note row (replacing the row of the same analysis key), then its
/// takeaways and its marks in their order. Shared by the board's save, an import's save, the
/// Coach's write and an undo's restore; `owner` says whose note it is afterwards.
pub(super) fn write_game_note(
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

    let takeaway_ids = kept_takeaway_ids(tx, note)?;
    tx.execute(
        "DELETE FROM GameNoteTakeaways WHERE AnalysisKey = ?1",
        params![&note.analysis_key],
    )?;
    for (index, (takeaway, takeaway_id)) in note.takeaways.iter().zip(takeaway_ids).enumerate() {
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

/// Deletes a game note with its takeaways and marks. Returns the note rows deleted.
pub(super) fn delete_game_note_rows(
    tx: &Connection,
    analysis_key: &str,
) -> rusqlite::Result<usize> {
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

/// What of an incoming note did not fit into the stored one, with the room there was.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum GameNoteLeftOut {
    /// The bytes the conclusion could still take.
    Conclusion { room: usize },
    /// The bytes the takeaway of the move (`None` for the whole game) could still take.
    Takeaway {
        move_label: Option<String>,
        room: usize,
    },
    /// The note holds [`MAX_TAKEAWAYS_PER_NOTE`] takeaways.
    Takeaways,
    /// The note holds [`MAX_PRINCIPLE_MARKS_PER_NOTE`] marks.
    PrincipleMarks,
}

/// What a merge came to.
pub(super) struct MergedGameNote {
    /// The merged note with its creation time; `None` when the merge changes nothing.
    pub(super) write: Option<(ValidatedGameNote, i64)>,
    /// The first part of the incoming content that was cut or left out.
    pub(super) left_out: Option<GameNoteLeftOut>,
}

/// The bytes that still fit below `text` and a `separator`.
fn room_below(text: &str, separator: &str, max_bytes: usize) -> usize {
    let taken = if text.is_empty() {
        0
    } else {
        text.len() + separator.len()
    };
    max_bytes.saturating_sub(taken)
}

/// The stored note `stored` with an incoming note's content merged into it (O4): the
/// conclusion by [`merge_conclusion`]; each takeaway into the stored takeaway of the same move by
/// [`merge_takeaway_text`] (a whole-game takeaway only when no whole-game takeaway already
/// contains it), any other appended while the note has room; the stored marks, kinds of mistake,
/// game fields and creation time stay, an incoming kind of mistake fills a takeaway that has none,
/// and an incoming mark of a principle the note does not mark yet is added while the note has room.
/// What does not fit is cut or left out and named in `left_out`: a Coach write is then refused; the
/// import keeps the cut, which its review announced before the save (`entriesCutOnSave`).
pub(super) fn merge_into_note(stored: GameNote, incoming: ValidatedGameNote) -> MergedGameNote {
    let mut left_out = None;
    let merged = merge_conclusion(&stored.conclusion, &incoming.conclusion);
    if merged.cut {
        left_out.get_or_insert(GameNoteLeftOut::Conclusion {
            room: room_below(
                &stored.conclusion,
                PARAGRAPH_SEPARATOR,
                MAX_CONCLUSION_BYTES,
            ),
        });
    }
    let conclusion = merged.text;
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
            id: Some(takeaway.id),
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
            let existing = &mut takeaways[index];
            let merged = merge_takeaway_text(&existing.text, &takeaway.text);
            if merged.cut {
                left_out.get_or_insert(GameNoteLeftOut::Takeaway {
                    move_label: existing.move_label.clone(),
                    room: room_below(&existing.text, TAKEAWAY_SEPARATOR, MAX_TAKEAWAY_TEXT_BYTES),
                });
            }
            if merged.text != existing.text {
                existing.text = merged.text;
                changed = true;
            }
            if existing.category_id.is_none() && takeaway.category_id.is_some() {
                existing.category_id = takeaway.category_id;
                changed = true;
            }
        } else if takeaways.len() < MAX_TAKEAWAYS_PER_NOTE {
            takeaways.push(takeaway);
            changed = true;
        } else {
            left_out.get_or_insert(GameNoteLeftOut::Takeaways);
        }
    }
    let mut principle_marks = stored.principle_marks;
    for mark in incoming.principle_marks {
        if principle_marks
            .iter()
            .any(|existing| existing.principle_id == mark.principle_id)
        {
            continue;
        }
        if principle_marks.len() < MAX_PRINCIPLE_MARKS_PER_NOTE {
            principle_marks.push(mark);
            changed = true;
        } else {
            left_out.get_or_insert(GameNoteLeftOut::PrincipleMarks);
        }
    }
    if !changed {
        return MergedGameNote {
            write: None,
            left_out,
        };
    }
    let created_at = stored.created_at as i64;
    let write = Some((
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
    ));
    MergedGameNote { write, left_out }
}

pub(super) fn validate_game_note_input(
    input: SaveGameNoteInput,
) -> Result<ValidatedGameNote, NotebookError> {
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
            id: None,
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

pub(super) fn build_game_note_search_text(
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
pub(super) struct NoteClasses {
    /// Every class the notes count as, in display order.
    pub(super) present: Vec<ReviewTimeClass>,
    /// The notes that count as a chosen class, as a JSON array of analysis keys for `json_each`;
    /// `None` when the statistic counts every note.
    pub(super) chosen_keys: Option<String>,
}

/// Reads [`NoteClasses`]; an empty `chosen` is no filter. A note without a stored class counts by
/// its event's name, else as classical, as a database game without a time control does.
pub(super) fn note_classes(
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

pub(super) fn fetch_all_mistake_categories(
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

pub(super) fn fetch_game_note_by_key(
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
