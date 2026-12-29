//! Markdown export of the whole notebook (N5) and its command.
//!
//! Left out on purpose: the text of a material's file (D9) and an entry's picture, which are not in
//! the notebook's file; reviews the player skipped; and Studio's own records, which are the log of
//! the Coach's changes, the review schedule of lessons, the list of sessions logged on their own and
//! the repertoire moves kept on purpose, which only a ChessDB check reads.

use super::*;

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_export_markdown(
    app: tauri::AppHandle,
    state: tauri::State<'_, StudioState>,
) -> Result<(), NotebookError> {
    let files = summaries_or_unavailable(&state.material_files, &state.notebook, None).await?;
    let markdown =
        markdown_with_old_notes(&state.practice_sessions, &state.notebook, files).await?;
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

/// The export once the notes on puzzles from before schema 21 are in the notebook. It fails when
/// they cannot be copied, so that no export leaves a note out without a word.
pub(crate) async fn markdown_with_old_notes(
    practice: &PracticeSessionStore,
    notebook: &Arc<NotebookStore>,
    files: Option<HashMap<String, MaterialFileInfo>>,
) -> Result<String, NotebookError> {
    copy_old_notes(practice, notebook).await?;
    notebook.export_markdown_with_files(files).await
}

/// The player's profile, the chess background first. Each text is a block of its own list item, so
/// headings, lists and blank lines in it never become a part of the export's own structure.
fn append_markdown_profile(
    out: &mut String,
    profile: &PlayerProfile,
    local_day: &dyn Fn(f64) -> Option<NaiveDate>,
) {
    if profile.fields.is_empty() {
        return;
    }
    out.push_str("## Player profile\n\n");
    for value in &profile.fields {
        out.push_str(&format!(
            "- **{}** · written by {} · {}\n\n  {}\n\n",
            value.field.label(),
            match value.writer {
                NotebookEntryWriter::User => "the player",
                NotebookEntryWriter::Coach => "the Coach",
            },
            format_local_date(local_day, value.updated_at),
            indent_list_item_text(value.text.trim())
        ));
    }
}

/// The notes on puzzles, newest first.
fn append_markdown_puzzle_notes(
    out: &mut String,
    notes: &[PuzzleNote],
    local_day: &dyn Fn(f64) -> Option<NaiveDate>,
) {
    if notes.is_empty() {
        return;
    }
    out.push_str("## Notes on puzzles\n\n");
    for PuzzleNote { attempt, .. } in notes {
        let day = local_day(attempt.at as f64).map(calendar::format_date);
        out.push_str("- **");
        out.push_str(&escape_markdown_inline(&format!(
            "{}Puzzle {}",
            day.map_or_else(String::new, |day| format!("{day}, ")),
            puzzle_label(&attempt.exercise)
        )));
        out.push_str("**");
        if let Some(puzzle) = &attempt.puzzle {
            out.push_str(" · ");
            out.push_str(&escape_markdown_inline(&listed_puzzle_text(
                attempt, puzzle,
            )));
        }
        out.push_str(&format!(" · FEN `{}`", attempt.fen));
        if let Some(note) = &attempt.note {
            if let Some(category) = &note.category {
                out.push_str(" · Kind of mistake: ");
                out.push_str(&escape_markdown_inline(category));
            }
            if note.writer == NotebookEntryWriter::Coach {
                out.push_str(" · written by the Coach");
            }
            if !note.text.trim().is_empty() {
                out.push_str(": ");
                out.push_str(&indent_list_item_text(note.text.trim()));
            }
        }
        out.push('\n');
    }
    out.push('\n');
}

impl NotebookStore {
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
            let profile = profile::read_profile(&open.connection)?;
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
                let mut stmt = open.connection.prepare(&format!(
                    "{SESSION_NOTE_SELECT} ORDER BY s.Date DESC, s.CreatedAt DESC, s.Id ASC"
                ))?;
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
                &profile,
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
            let notes = puzzle_notes::all_notes(&open.connection, cancel)?;
            append_markdown_puzzle_notes(&mut markdown, &notes, local_day.as_ref());
            Ok(markdown)
        })
        .await
    }

    /// Dialog-free export seam (CR-1): reads the notebook first (surfacing the store's own error
    /// code on failure), then invokes `write_markdown` and maps any write/durability/cancel error
    /// through [`map_native_export_error`].
    #[cfg(test)]
    pub(super) async fn export_markdown_with_writer<F>(
        self: &Arc<Self>,
        write_markdown: F,
    ) -> Result<(), NotebookError>
    where
        F: FnOnce(String) -> Result<(), Error>,
    {
        let markdown = self.export_markdown().await?;
        write_markdown(markdown).map_err(|error| map_native_export_error("markdown", error))
    }
}

// ---------------------------------------------------------------------------
// Markdown export builder (N5)
// ---------------------------------------------------------------------------

pub(super) fn escape_markdown_inline(text: &str) -> String {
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
pub(super) fn format_local_date(
    local_day: &dyn Fn(f64) -> Option<NaiveDate>,
    timestamp_ms: f64,
) -> String {
    local_day(timestamp_ms)
        .map(|date| date.format("%Y-%m-%d").to_string())
        .unwrap_or_else(|| "1970-01-01".to_owned())
}

/// A free text placed after a list marker, with every line after the first indented by two
/// spaces so the whole text stays inside the list item: a blank line or a `## ` line in a note is
/// then content, not a new paragraph or section of the export (f-20261211-07). Blank lines stay
/// empty. A bare `\r` counts as a line break, as in CommonMark (the store keeps it).
pub(super) fn indent_list_item_text(text: &str) -> String {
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
pub(super) fn format_lesson_line_san(position_fen: &str, line_san: &[String]) -> String {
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

pub(super) fn append_markdown_entry(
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

pub(super) fn append_markdown_game_note(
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
pub(super) struct ExportReviewFactsDocument {
    pub(super) version: u32,
    pub(super) training: ExportTrainingFactsBlock,
    pub(super) own_games: ExportOwnGamesFactsBlock,
    pub(super) game_notes: ExportGameNotesFactsBlock,
}

#[derive(Deserialize)]
#[serde(tag = "status", rename_all = "camelCase", deny_unknown_fields)]
pub(super) enum ExportTrainingFactsBlock {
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
pub(super) struct ExportTrainingAreaFact {
    pub(super) name: String,
    pub(super) minutes: u32,
    pub(super) target_minutes: Option<u32>,
}

#[derive(Deserialize)]
#[serde(tag = "status", rename_all = "camelCase", deny_unknown_fields)]
pub(super) enum ExportOwnGamesFactsBlock {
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
pub(super) struct ExportMistakesByKind {
    pub(super) allows_mate: u32,
    pub(super) misses_mate: u32,
    pub(super) loses_material: u32,
    pub(super) misses_material: u32,
    pub(super) misses_win: u32,
    pub(super) decisive: u32,
    pub(super) other: u32,
}

#[derive(Deserialize)]
#[serde(tag = "status", rename_all = "camelCase", deny_unknown_fields)]
pub(super) enum ExportGameNotesFactsBlock {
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
pub(super) struct ExportTakeawayCategoryFact {
    pub(super) category_name: Option<String>,
    pub(super) count: u32,
}

pub(super) const EXPORT_REVIEW_FACTS_VERSION: u32 = 1;

pub(super) struct ExportTrainingReview {
    pub(super) period_kind: TrainingReviewPeriodKind,
    pub(super) start_date: String,
    pub(super) end_date: String,
    pub(super) answers: Option<Vec<TrainingReviewAnswer>>,
    pub(super) ratings: Option<Vec<TrainingReviewRatingLine>>,
    pub(super) facts_json: Option<String>,
}

pub(super) fn row_to_export_training_review(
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

pub(super) fn parse_export_review_facts(raw: Option<&str>) -> Option<ExportReviewFactsDocument> {
    let text = raw?;
    let doc: ExportReviewFactsDocument = serde_json::from_str(text).ok()?;
    if doc.version != EXPORT_REVIEW_FACTS_VERSION {
        return None;
    }
    Some(doc)
}

pub(super) fn export_weekday_name(weekday: u8) -> &'static str {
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

pub(super) fn append_markdown_training_plan(out: &mut String, plan: &TrainingPlan) {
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

pub(super) fn append_markdown_training_materials(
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

pub(super) fn append_markdown_session_notes(
    out: &mut String,
    session_notes: &[TrainingSessionNote],
) {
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
        if let Some(task) = note.task_title.as_deref().filter(|s| !s.is_empty()) {
            out.push_str(" · task: ");
            out.push_str(&escape_markdown_inline(task));
        }
        if let Some(source) = auto_log::entry_source_text(note) {
            out.push_str(" · ");
            out.push_str(&escape_markdown_inline(&source));
        }
        if !note.text.trim().is_empty() {
            out.push_str(": ");
            out.push_str(&indent_list_item_text(note.text.trim()));
        }
        out.push('\n');
    }
    out.push('\n');
}

pub(super) fn append_markdown_training_review(out: &mut String, review: &ExportTrainingReview) {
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

/// Builds a single Markdown document containing the player's profile and all active entries grouped
/// by kind and group, followed by an appendix for archived entries (N5), all game notes (G5), and
/// the Training plan, materials, session notes by month, and written reviews (T7).
#[allow(clippy::too_many_arguments)]
pub(super) fn build_notebook_markdown(
    profile: &PlayerProfile,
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

    append_markdown_profile(&mut out, profile, local_day);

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
