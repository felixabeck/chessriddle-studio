//! Read-only queries the Coach and the notes import run over the notebook.

use super::*;

impl NotebookStore {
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

    pub(super) async fn list_kind_by_recency(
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
                           AND (?2 IS NULL OR search_text_matches(SearchText, ?2)) \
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
                         WHERE (?1 IS NULL OR search_text_matches(SearchText, ?1)) \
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
    /// [`ReviewCache::note_former_ids`]: super::super::review_cache::ReviewCache::note_former_ids
    pub(crate) async fn game_note_origin_ids(
        self: &Arc<Self>,
    ) -> Result<Vec<super::super::review_cache::FormerGameId>, NotebookError> {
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
                origins.push(super::super::review_cache::FormerGameId {
                    content_id: row.get(0)?,
                    source_id: row.get(1)?,
                    analysis_key: row.get(2)?,
                    players: super::super::personal_databases::lookup_game_players(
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
