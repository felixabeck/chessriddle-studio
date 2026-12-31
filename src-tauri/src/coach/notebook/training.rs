//! Training plan, materials, session notes and training reviews (T1–T4), with their types,
//! limits and commands.

use super::{coach_training::BrokenRule, *};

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

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrainingArea {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) weekly_target_minutes: Option<u32>,
    /// What Studio logs into this area by itself; an activity belongs to at most one area.
    pub(crate) activities: Vec<TrainingActivity>,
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
    pub(crate) activities: Vec<TrainingActivity>,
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
    /// The activity of an entry Studio wrote by itself (#21); `None` for one logged by hand.
    pub(crate) source: Option<TrainingActivity>,
    /// What an automatic entry was about: the two players of a game.
    pub(crate) subject: Option<String>,
    /// An automatic entry of ChessRiddle puzzles solved on the website or in the app.
    pub(crate) solved_elsewhere: bool,
    /// How many exercises an automatic entry's session asked; a game has none.
    pub(crate) exercises: Option<u32>,
    /// The task of the same day this entry counts toward.
    pub(crate) task_id: Option<String>,
    pub(crate) task_title: Option<String>,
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
    /// A task of the same date (#21); `None` counts toward no task.
    #[serde(default)]
    #[specta(optional)]
    pub(crate) task_id: Option<String>,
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
    /// A task of the same date (#21); `None` counts toward no task. Required: an edit sends the
    /// task it keeps, so an omitted field never detaches the session.
    pub(crate) task_id: Option<String>,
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
    /// Session notes in the range; ticked tasks are counted apart, so a week with only a
    /// ticked task never reads as "1 session" beside an empty session list.
    pub(crate) session_count: u32,
    /// Ticked tasks with minutes in the range and no session note attached, which count toward
    /// the minutes like a session (a task with an attached session counts through the session).
    pub(crate) done_task_count: u32,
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

    pub(super) fn from_db(raw: &str) -> rusqlite::Result<Self> {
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

/// The tables that name a material in their `MaterialId`.
pub(super) const MATERIAL_LINK_TABLES: [&str; 2] = ["TrainingTasks", "TrainingSessionNotes"];

/// The tables that name a training area in their `AreaId`.
pub(super) const AREA_LINK_TABLES: [&str; 3] =
    ["TrainingTasks", "TrainingSessionNotes", "TrainingMaterials"];

/// Deletes a material's row and the links to it.
pub(super) fn delete_material_row(conn: &Connection, id: &str) -> rusqlite::Result<()> {
    for table in MATERIAL_LINK_TABLES {
        conn.execute(
            &format!("UPDATE {table} SET MaterialId = NULL WHERE MaterialId = ?1"),
            [id],
        )?;
    }
    conn.execute("DELETE FROM TrainingMaterials WHERE Id = ?1", [id])?;
    Ok(())
}

impl NotebookStore {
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
    /// none ([`ensure_edit_base`]). With [`EditBase::Replace`] an area the replaced change removed
    /// comes back as a new one ([`link_stored_areas`]); otherwise an unknown area id is refused.
    pub(crate) async fn save_training_plan(
        self: &Arc<Self>,
        input: SaveTrainingPlanInput,
        base: EditBase,
    ) -> Result<TrainingPlan, NotebookError> {
        let mut validated = validate_training_plan_input(input)?;
        let now = self.now_ms();
        let today = self.local_now().date();

        self.run_db("save_training_plan", move |open, _max_entries, cancel| {
            let stored = fetch_training_plan(&open.connection, cancel)?;
            ensure_edit_base(base, stored.as_ref().map(|plan| plan.updated_at))?;
            if base == EditBase::Replace {
                let stored_areas = stored.as_ref().map_or(&[][..], |plan| &plan.areas);
                link_stored_areas(
                    validated
                        .areas
                        .iter_mut()
                        .map(|area| (&mut area.id, area.name.as_str())),
                    stored_areas,
                );
            }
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
            delete_material_row(&tx, &id)?;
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

            let mut stmt = conn.prepare(&format!(
                "{SESSION_NOTE_SELECT} \
                 WHERE (?1 IS NULL OR s.Date >= ?1) \
                   AND (?2 IS NULL OR s.Date <= ?2) \
                 ORDER BY s.Date DESC, s.CreatedAt DESC, s.Id ASC \
                 LIMIT ?3 OFFSET ?4"
            ))?;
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
            &input.task_id,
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
            &input.task_id,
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
        let now = self.now_ms();

        self.run_db("delete_session_note", move |open, _max_entries, cancel| {
            if fetch_session_note_by_id(&open.connection, &id)?.is_none() {
                return Err(StoreOpError::Domain(NotebookError::NotFound));
            }

            maybe_run_daily_backup(open, today, cancel);

            let tx = open.connection.unchecked_transaction()?;
            delete_session_note_tx(&tx, &id, now)?;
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
                let total_minutes: i64 = conn.query_row(
                    "SELECT COALESCE(SUM(Minutes), 0) \
                     FROM TrainingLoggedMinutes \
                     WHERE Date >= ?1 AND Date <= ?2",
                    params![&start_date, &end_date],
                    |row| row.get(0),
                )?;
                // The rows of TrainingLoggedMinutes counted by where they come from: every session
                // note is a row, so the rest are the ticked tasks the view counts. Read in one
                // statement, so both counts see the same rows; the view alone says which ticked
                // tasks count (auto_log.rs).
                let (session_count, logged_rows): (i64, i64) = conn.query_row(
                    "SELECT \
                       (SELECT COUNT(*) FROM TrainingSessionNotes \
                        WHERE Date >= ?1 AND Date <= ?2), \
                       (SELECT COUNT(*) FROM TrainingLoggedMinutes \
                        WHERE Date >= ?1 AND Date <= ?2)",
                    params![&start_date, &end_date],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )?;
                let done_task_count = logged_rows - session_count;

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
                    done_task_count: u32::try_from(done_task_count.max(0)).unwrap_or(u32::MAX),
                })
            },
        )
        .await
    }

    /// What decides whether the week and the month asked about are offered for a review. The newest
    /// review is the newest of an ended period: the Coach may save one of a period that still runs,
    /// which says nothing about the one before it.
    pub(crate) async fn training_review_offer_facts(
        self: &Arc<Self>,
        query: TrainingReviewOfferFactsQuery,
    ) -> Result<TrainingReviewOfferFacts, NotebookError> {
        let (week_start, week_end) =
            validate_calendar_date_range(&query.week_start_date, &query.week_end_date)?;
        let (month_start, month_end) =
            validate_calendar_date_range(&query.month_start_date, &query.month_end_date)?;

        let today = super::calendar::format_date(self.local_now().date());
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

                let newest_ended = |kind: TrainingReviewPeriodKind| {
                    conn.query_row(
                        "SELECT MAX(EndDate) FROM TrainingReviews \
                         WHERE PeriodKind = ?1 AND EndDate < ?2",
                        params![kind.as_db(), &today],
                        |row| row.get::<_, Option<String>>(0),
                    )
                };
                let newest_weekly_end_date = newest_ended(TrainingReviewPeriodKind::Week)?;
                let newest_monthly_end_date = newest_ended(TrainingReviewPeriodKind::Month)?;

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

    /// Stores the player's review of a period. `base` is what the dialog knows of a stored review
    /// of that period: [`EditBase::Nothing`] is refused when one was written meanwhile, by the
    /// Coach for example, and [`EditBase::Replace`] puts this one in its place. A period stored as
    /// skipped has no review, so its row becomes the review.
    pub(crate) async fn create_training_review(
        self: &Arc<Self>,
        input: CreateTrainingReviewInput,
        base: EditBase,
    ) -> Result<TrainingReview, NotebookError> {
        let (start_date, end_date) =
            validate_calendar_date_range(&input.start_date, &input.end_date)?;
        let answers =
            validate_review_answers(&input.answers).map_err(|_| NotebookError::InvalidInput)?;
        let ratings = validate_review_ratings(&input.ratings)?;
        let facts_json = validate_review_facts_json(input.facts_json)?;
        let answers_json =
            serde_json::to_string(&answers).map_err(|_| NotebookError::InvalidInput)?;
        let ratings_json =
            serde_json::to_string(&ratings).map_err(|_| NotebookError::InvalidInput)?;

        let period_kind = input.period_kind;
        let now = self.now_ms();
        let today = self.local_now().date();
        let max_reviews = self.max_reviews;

        self.run_db("create_training_review", move |open, _max_entries, cancel| {
            let stored = stored_review_of_period(&open.connection, period_kind, &start_date)?;
            ensure_edit_base(
                base,
                stored
                    .as_ref()
                    .filter(|stored| !stored.skipped)
                    .map(|stored| stored.updated_at),
            )?;
            if stored.is_none() {
                ensure_room_for_review(&open.connection, max_reviews)?;
            }
            maybe_run_daily_backup(open, today, cancel);

            let tx = open.connection.unchecked_transaction()?;
            let id = match stored {
                Some(StoredPeriodReview { id, .. }) => {
                    tx.execute(
                        "UPDATE TrainingReviews \
                         SET EndDate = ?2, Skipped = 0, AnswersJson = ?3, RatingsJson = ?4, \
                             FactsJson = ?5, UpdatedAt = ?6 \
                         WHERE Id = ?1",
                        params![
                            &id,
                            &end_date,
                            &answers_json,
                            &ratings_json,
                            facts_json.as_deref(),
                            now,
                        ],
                    )?;
                    coach_training::mark_player_write(
                        &tx,
                        coach_training::OwnedTable::Reviews,
                        &id,
                    )?;
                    id
                }
                None => {
                    let id = uuid::Uuid::new_v4().to_string();
                    tx.execute(
                        "INSERT INTO TrainingReviews \
                         (Id, PeriodKind, StartDate, EndDate, Skipped, AnswersJson, RatingsJson, FactsJson, CreatedAt, UpdatedAt) \
                         VALUES (?1, ?2, ?3, ?4, 0, ?5, ?6, ?7, ?8, ?8)",
                        params![
                            &id,
                            period_kind.as_db(),
                            &start_date,
                            &end_date,
                            &answers_json,
                            &ratings_json,
                            facts_json.as_deref(),
                            now,
                        ],
                    )?;
                    id
                }
            };
            let review = fetch_training_review_by_id(&tx, &id)?
                .ok_or(StoreOpError::Domain(NotebookError::Storage))?;
            tx.commit()?;
            Ok(review)
        })
        .await
    }

    /// Marks a period as skipped. One that already has a row, a review or a skip, is refused with
    /// [`NotebookError::Conflict`]: skipping never replaces a review.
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
            if stored_review_of_period(&open.connection, period_kind, &start_date)?.is_some() {
                return Err(StoreOpError::Domain(NotebookError::Conflict));
            }
            ensure_room_for_review(&open.connection, max_reviews)?;
            maybe_run_daily_backup(open, today, cancel);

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
    /// its writer and mark stay. `false` when the review already had facts or is gone, or while its
    /// period still runs: its figures are not final, and what is stored once stays.
    pub(crate) async fn fill_training_review_facts(
        self: &Arc<Self>,
        id: String,
        facts_json: String,
    ) -> Result<bool, NotebookError> {
        validate_id(&id)?;
        let facts_json =
            validate_review_facts_json(Some(facts_json))?.ok_or(NotebookError::InvalidInput)?;
        let today = super::calendar::format_date(self.local_now().date());
        self.run_db(
            "fill_training_review_facts",
            move |open, _max_entries, _cancel| {
                let stored = open.connection.execute(
                    "UPDATE TrainingReviews SET FactsJson = ?2 \
                     WHERE Id = ?1 AND FactsJson IS NULL AND Skipped = 0 AND EndDate < ?3",
                    params![&id, &facts_json, &today],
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
        let answers =
            validate_review_answers(&input.answers).map_err(|_| NotebookError::InvalidInput)?;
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

pub(super) fn validate_calendar_date(raw: &str) -> Result<String, NotebookError> {
    parse_calendar_date(raw)
        .map(|_| raw.to_owned())
        .ok_or(NotebookError::InvalidInput)
}

pub(super) fn validate_bounded_text(value: &str, max_bytes: usize) -> Result<(), NotebookError> {
    if value.len() > max_bytes || value.contains('\0') {
        return Err(NotebookError::InvalidInput);
    }
    Ok(())
}

pub(super) struct ValidatedTrainingArea {
    pub(super) id: Option<String>,
    pub(super) name: String,
    pub(super) weekly_target_minutes: Option<u32>,
    pub(super) activities: Vec<TrainingActivity>,
}

pub(super) struct ValidatedTrainingPlan {
    pub(super) goal: String,
    pub(super) note: String,
    pub(super) first_weekday: u8,
    pub(super) areas: Vec<ValidatedTrainingArea>,
    pub(super) weekly_questions: Vec<String>,
    pub(super) monthly_questions: Vec<String>,
}

/// Links the areas (id and name) of a plan written over a stored one to the stored areas, so the
/// tasks, sessions and materials of an area stay with it. An id the stored plan does not have is
/// dropped, then an area without an id takes that of the unclaimed stored area of its name (case
/// ignored).
pub(super) fn link_stored_areas<'a>(
    areas: impl Iterator<Item = (&'a mut Option<String>, &'a str)>,
    stored: &[TrainingArea],
) {
    let mut unclaimed: Vec<&TrainingArea> = stored.iter().collect();
    let mut without_id = Vec::new();
    for (id, name) in areas {
        match unclaimed
            .iter()
            .position(|one| Some(&one.id) == id.as_ref())
        {
            Some(index) => {
                unclaimed.swap_remove(index);
            }
            None => {
                *id = None;
                without_id.push((id, name.trim().to_lowercase()));
            }
        }
    }
    for (id, lower) in without_id {
        if let Some(index) = unclaimed
            .iter()
            .position(|one| one.name.trim().to_lowercase() == lower)
        {
            *id = Some(unclaimed.swap_remove(index).id.clone());
        }
    }
}

/// Writes the whole plan inside the caller's transaction (the player's save and the Coach's
/// write share it): areas kept by id, removed areas cleared from session notes, materials and
/// tasks, questions replaced, the plan row created or updated.
pub(super) fn write_training_plan_tx(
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

    // Remove missing areas and clear their references in tasks, session notes and materials.
    for old_id in existing_ids {
        if !kept_ids.contains(&old_id) {
            for table in AREA_LINK_TABLES {
                tx.execute(
                    &format!("UPDATE {table} SET AreaId = NULL WHERE AreaId = ?1"),
                    [&old_id],
                )?;
            }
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
        let activities = activities_to_column(&area.activities);
        if let Some(id) = &area.id {
            tx.execute(
                "UPDATE TrainingAreas \
                 SET Name = ?1, NameLower = ?2, WeeklyTargetMinutes = ?3, SortOrder = ?4, \
                     Activities = ?6 \
                 WHERE Id = ?5",
                params![&area.name, &name_lower, target, sort_order, id, activities],
            )?;
        } else {
            let new_id = Uuid::new_v4().to_string();
            tx.execute(
                "INSERT INTO TrainingAreas \
                    (Id, Name, NameLower, WeeklyTargetMinutes, SortOrder, Activities) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    &new_id,
                    &area.name,
                    &name_lower,
                    target,
                    sort_order,
                    activities
                ],
            )?;
        }
    }

    auto_log::give_entries_their_area(tx)?;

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

pub(super) fn validate_training_plan_input(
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
            activities: area.activities,
        });
    }
    if names_an_activity_twice(areas.iter().map(|area| area.activities.as_slice())) {
        return Err(NotebookError::InvalidInput);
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
pub(super) struct MaterialFields {
    pub(super) title: String,
    pub(super) kind: Option<String>,
    pub(super) area_id: Option<String>,
    pub(super) location: Option<String>,
    pub(super) note: String,
    pub(super) source: Option<String>,
    pub(super) series: Option<String>,
    pub(super) status: Option<TrainingMaterialStatus>,
}

pub(super) struct ValidatedMaterialFields(pub(super) MaterialFields);

pub(super) fn validate_optional_id(raw: &Option<String>) -> Result<Option<String>, NotebookError> {
    match raw.as_deref() {
        None | Some("") => Ok(None),
        Some(value) => {
            validate_id(value)?;
            Ok(Some(value.to_owned()))
        }
    }
}

pub(super) fn validate_material_fields(
    raw: MaterialFields,
) -> Result<ValidatedMaterialFields, NotebookError> {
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

pub(super) fn fetch_all_training_areas(
    conn: &Connection,
    cancel: &CancellationToken,
) -> Result<Vec<TrainingArea>, StoreOpError<NotebookError>> {
    let mut stmt = conn.prepare(
        "SELECT Id, Name, WeeklyTargetMinutes, SortOrder, Activities \
         FROM TrainingAreas \
         ORDER BY SortOrder ASC, Id ASC",
    )?;
    let rows = stmt.query_map([], |row| {
        let target: Option<i64> = row.get(2)?;
        let sort_order: i64 = row.get(3)?;
        let id: String = row.get(0)?;
        let activities: String = row.get(4)?;
        Ok(TrainingArea {
            activities: activities_from_column(&activities, &id),
            id,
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

pub(super) fn fetch_training_review_questions(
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

pub(super) fn fetch_training_plan(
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
pub(super) enum TrainingRefTable {
    Areas,
    Materials,
}

/// Whether the training area or material `id` exists.
pub(super) fn training_row_exists(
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

pub(super) fn ensure_training_row_exists(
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
pub(super) const MATERIAL_COLUMNS: &str =
    "Id, Title, Kind, AreaId, Location, Note, Source, Series, Status, CreatedAt, UpdatedAt";
/// Active materials first, then those without a status, the library and the completed ones; inside
/// each the newest change first.
pub(super) const MATERIAL_ORDER: &str = "CASE Status WHEN 'active' THEN 0 WHEN 'library' THEN 2 \
     WHEN 'completed' THEN 3 ELSE 1 END ASC, UpdatedAt DESC, Id ASC";

pub(super) fn row_to_material(row: &rusqlite::Row<'_>) -> rusqlite::Result<TrainingMaterial> {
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

pub(super) fn fetch_material_by_id(
    conn: &Connection,
    id: &str,
) -> rusqlite::Result<Option<TrainingMaterial>> {
    conn.query_row(
        &format!("SELECT {MATERIAL_COLUMNS} FROM TrainingMaterials WHERE Id = ?1"),
        [id],
        row_to_material,
    )
    .optional()
}

/// One page of the materials with the total, the kinds in use and the plan's areas; the attached
/// files are filled by the caller.
pub(super) fn read_materials(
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
pub(super) fn insert_material_tx(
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
pub(super) fn update_material_tx(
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

pub(super) struct ValidatedSessionNoteFields {
    pub(super) date: String,
    pub(super) minutes: u32,
    pub(super) area_id: Option<String>,
    pub(super) material_id: Option<String>,
    pub(super) text: String,
    pub(super) task_id: Option<String>,
    /// Set only by the automatic log (#21): the activity, the exercises and the subject of its
    /// session.
    pub(super) source: Option<TrainingActivity>,
    pub(super) exercises: Option<u32>,
    pub(super) subject: Option<String>,
}

pub(super) fn validate_session_note_fields(
    date: &str,
    minutes: u32,
    area_id: &Option<String>,
    material_id: &Option<String>,
    text: &str,
    task_id: &Option<String>,
) -> Result<ValidatedSessionNoteFields, NotebookError> {
    let date = validate_calendar_date(date)?;
    if !(MIN_SESSION_MINUTES..=MAX_SESSION_MINUTES).contains(&minutes) {
        return Err(NotebookError::InvalidInput);
    }
    let area_id = validate_optional_id(area_id)?;
    let material_id = validate_optional_id(material_id)?;
    let task_id = validate_optional_id(task_id)?;
    validate_bounded_text(text, MAX_SESSION_TEXT_BYTES)?;
    Ok(ValidatedSessionNoteFields {
        date,
        minutes,
        area_id,
        material_id,
        text: text.to_owned(),
        task_id,
        source: None,
        exercises: None,
        subject: None,
    })
}

/// Checks a session note's area and material exist (`InvalidInput` otherwise).
pub(super) fn ensure_session_note_refs(
    conn: &Connection,
    validated: &ValidatedSessionNoteFields,
) -> Result<(), StoreOpError<NotebookError>> {
    if let Some(area_id) = &validated.area_id {
        ensure_training_row_exists(conn, TrainingRefTable::Areas, area_id)?;
    }
    if let Some(material_id) = &validated.material_id {
        ensure_training_row_exists(conn, TrainingRefTable::Materials, material_id)?;
    }
    // A session counts toward a task of its own day only (#21).
    if let Some(task_id) = &validated.task_id {
        if !auto_log::task_is_on(conn, task_id, &validated.date)? {
            return Err(StoreOpError::Domain(NotebookError::InvalidInput));
        }
    }
    Ok(())
}

/// Logs a session inside the caller's transaction (the player's and the Coach's share it):
/// `Full` past `max_session_notes`. One that counts toward a task takes the task's area and material
/// where it names none.
pub(super) fn insert_session_note_tx(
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
            Id, Date, Minutes, AreaId, MaterialId, Text, CreatedAt, UpdatedAt, TaskId, Source, \
            Exercises, Subject \
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
        params![
            id,
            &validated.date,
            i64::from(validated.minutes),
            validated.area_id.as_deref(),
            validated.material_id.as_deref(),
            &validated.text,
            now,
            now,
            validated.task_id.as_deref(),
            validated.source.map(TrainingActivity::key),
            validated.exercises,
            validated.subject.as_deref(),
        ],
    )?;
    if let Some(task_id) = validated.task_id.as_deref() {
        auto_log::take_task_refs(conn, id)?;
        auto_log::refresh_task_progress(conn, [task_id], now)?;
    }
    fetch_session_note_by_id(conn, id)?.ok_or(StoreOpError::Domain(NotebookError::NotFound))
}

/// Changes a logged session inside the caller's transaction. One that now counts toward another task
/// takes that task's area and material where it names none; a later change can clear them again.
pub(super) fn update_session_note_tx(
    conn: &Connection,
    id: &str,
    validated: &ValidatedSessionNoteFields,
    now: i64,
) -> Result<TrainingSessionNote, StoreOpError<NotebookError>> {
    let Some(previous) = fetch_session_note_by_id(conn, id)? else {
        return Err(StoreOpError::Domain(NotebookError::NotFound));
    };
    ensure_session_note_refs(conn, validated)?;
    // The area Studio gave an entry is not the player's choice: a task the entry is linked to
    // replaces it.
    let takes_task_area = auto_log::is_untouched(conn, id)?
        && validated.area_id == previous.area_id
        && validated.material_id == previous.material_id;
    conn.execute(
        "UPDATE TrainingSessionNotes \
         SET Date = ?1, Minutes = ?2, AreaId = ?3, MaterialId = ?4, Text = ?5, UpdatedAt = ?6, \
             TaskId = ?8 \
         WHERE Id = ?7",
        params![
            &validated.date,
            i64::from(validated.minutes),
            validated.area_id.as_deref(),
            validated.material_id.as_deref(),
            &validated.text,
            now,
            id,
            validated.task_id.as_deref(),
        ],
    )?;
    if validated.task_id != previous.task_id {
        if takes_task_area {
            auto_log::replace_task_refs(conn, id)?;
        } else {
            auto_log::take_task_refs(conn, id)?;
        }
    }
    auto_log::refresh_task_progress(
        conn,
        previous
            .task_id
            .as_deref()
            .into_iter()
            .chain(validated.task_id.as_deref()),
        now,
    )?;
    fetch_session_note_by_id(conn, id)?.ok_or(StoreOpError::Domain(NotebookError::NotFound))
}

/// The columns [`row_to_session_note`] reads, with the area, material and task they name. Every
/// read of a session note starts here, so a new column reaches each of them.
pub(super) const SESSION_NOTE_SELECT: &str = "SELECT s.Id, s.Date, s.Minutes, s.AreaId, a.Name, \
        s.MaterialId, m.Title, s.Text, s.CreatedAt, s.UpdatedAt, s.Writer, s.Source, s.Exercises, \
        s.TaskId, t.Title, \
        EXISTS (SELECT 1 FROM AutoLoggedSessions l \
            WHERE l.NoteId = s.Id AND l.PracticeSessionId GLOB 'account-*'), s.Subject \
     FROM TrainingSessionNotes s \
     LEFT JOIN TrainingAreas a ON a.Id = s.AreaId \
     LEFT JOIN TrainingMaterials m ON m.Id = s.MaterialId \
     LEFT JOIN TrainingTasks t ON t.Id = s.TaskId";

pub(super) fn row_to_session_note(
    row: &rusqlite::Row<'_>,
) -> rusqlite::Result<TrainingSessionNote> {
    let minutes: i64 = row.get(2)?;
    let created_at: i64 = row.get(8)?;
    let updated_at: i64 = row.get(9)?;
    let writer: String = row.get(10)?;
    let id: String = row.get(0)?;
    let exercises: Option<i64> = row.get(12)?;
    Ok(TrainingSessionNote {
        source: activity_column(row.get(11)?, "session note", &id),
        exercises: exercises.and_then(|count| u32::try_from(count).ok()),
        task_id: row.get(13)?,
        task_title: row.get(14)?,
        solved_elsewhere: row.get(15)?,
        subject: row.get(16)?,
        id,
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

/// Deletes a logged session inside the caller's transaction and unticks the task it completed by
/// itself. The automatic log's ledger forgets the entry through its foreign key, so the session is
/// not logged again.
pub(super) fn delete_session_note_tx(
    conn: &Connection,
    id: &str,
    now: i64,
) -> rusqlite::Result<()> {
    let task_id: Option<String> = conn
        .query_row(
            "SELECT TaskId FROM TrainingSessionNotes WHERE Id = ?1",
            [id],
            |row| row.get(0),
        )
        .optional()?
        .flatten();
    conn.execute("DELETE FROM TrainingSessionNotes WHERE Id = ?1", [id])?;
    auto_log::refresh_task_progress(conn, task_id.as_deref(), now)
}

pub(super) fn fetch_session_note_by_id(
    conn: &Connection,
    id: &str,
) -> rusqlite::Result<Option<TrainingSessionNote>> {
    conn.query_row(
        &format!("{SESSION_NOTE_SELECT} WHERE s.Id = ?1"),
        [id],
        row_to_session_note,
    )
    .optional()
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_get_training_plan(
    state: tauri::State<'_, StudioState>,
) -> Result<TrainingPlanState, NotebookError> {
    state.notebook.get_training_plan().await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_dismiss_training_setup(
    state: tauri::State<'_, StudioState>,
) -> Result<(), NotebookError> {
    state.notebook.dismiss_training_setup().await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_save_training_plan(
    input: SaveTrainingPlanInput,
    base: EditBase,
    state: tauri::State<'_, StudioState>,
) -> Result<TrainingPlan, NotebookError> {
    state.notebook.save_training_plan(input, base).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_list_materials(
    query: TrainingMaterialListQuery,
    state: tauri::State<'_, StudioState>,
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

pub(super) async fn with_material_files(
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
    state: tauri::State<'_, StudioState>,
) -> Result<TrainingMaterial, NotebookError> {
    state.notebook.create_material(input).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_update_material(
    input: UpdateTrainingMaterialInput,
    base: EditBase,
    state: tauri::State<'_, StudioState>,
) -> Result<TrainingMaterial, NotebookError> {
    state.notebook.update_material(input, base).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_set_material_status(
    id: String,
    status: Option<TrainingMaterialStatus>,
    state: tauri::State<'_, StudioState>,
) -> Result<TrainingMaterial, NotebookError> {
    state.notebook.set_material_status(id, status).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_delete_material(
    id: String,
    state: tauri::State<'_, StudioState>,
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
    state: tauri::State<'_, StudioState>,
) -> Result<TrainingSessionNoteListResult, NotebookError> {
    state.notebook.list_session_notes(query).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_create_session_note(
    input: CreateTrainingSessionNoteInput,
    state: tauri::State<'_, StudioState>,
) -> Result<TrainingSessionNote, NotebookError> {
    state.notebook.create_session_note(input).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_update_session_note(
    input: UpdateTrainingSessionNoteInput,
    base: EditBase,
    state: tauri::State<'_, StudioState>,
) -> Result<TrainingSessionNote, NotebookError> {
    state.notebook.update_session_note(input, base).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_delete_session_note(
    id: String,
    state: tauri::State<'_, StudioState>,
) -> Result<(), NotebookError> {
    state.notebook.delete_session_note(id).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_training_minutes_summary(
    query: TrainingMinutesSummaryQuery,
    state: tauri::State<'_, StudioState>,
) -> Result<TrainingMinutesSummary, NotebookError> {
    state.notebook.training_minutes_summary(query).await
}

const RULE_ANSWERS: BrokenRule =
    "A review holds at most 8 answers: add to one it has with mode 'add'.";
const RULE_QUESTION: BrokenRule = "question is one line of at most 200 characters.";
const RULE_ANSWER: BrokenRule = "answer is at most 4 KiB.";

pub(super) fn validate_review_answers(
    answers: &[TrainingReviewAnswer],
) -> Result<Vec<TrainingReviewAnswer>, BrokenRule> {
    if answers.len() > MAX_REVIEW_QUESTIONS_PER_PERIOD {
        return Err(RULE_ANSWERS);
    }
    let mut out = Vec::with_capacity(answers.len());
    for item in answers {
        let trimmed_q = item.question.trim();
        if trimmed_q.chars().count() > MAX_REVIEW_QUESTION_CHARS
            || trimmed_q.chars().any(char::is_control)
        {
            return Err(RULE_QUESTION);
        }
        validate_bounded_text(&item.answer, MAX_REVIEW_ANSWER_BYTES).map_err(|_| RULE_ANSWER)?;
        out.push(TrainingReviewAnswer {
            question: trimmed_q.to_string(),
            answer: item.answer.clone(),
            writer: item.writer,
        });
    }
    Ok(out)
}

pub(super) fn validate_review_ratings(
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

pub(super) fn validate_review_facts_json(
    raw: Option<String>,
) -> Result<Option<String>, NotebookError> {
    let Some(text) = raw else {
        return Ok(None);
    };
    validate_bounded_text(&text, MAX_REVIEW_FACTS_BYTES)?;
    Ok(Some(text))
}

pub(super) fn validate_full_date_key(raw: &str) -> Result<String, NotebookError> {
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

pub(super) fn validate_calendar_date_range(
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

/// The row a period already has: a review, or the mark that the player skipped it.
struct StoredPeriodReview {
    id: String,
    skipped: bool,
    updated_at: f64,
}

fn stored_review_of_period(
    conn: &Connection,
    period_kind: TrainingReviewPeriodKind,
    start_date: &str,
) -> rusqlite::Result<Option<StoredPeriodReview>> {
    conn.query_row(
        "SELECT Id, Skipped, UpdatedAt FROM TrainingReviews \
         WHERE PeriodKind = ?1 AND StartDate = ?2",
        params![period_kind.as_db(), start_date],
        |row| {
            Ok(StoredPeriodReview {
                id: row.get(0)?,
                skipped: row.get::<_, i64>(1)? != 0,
                updated_at: row.get::<_, i64>(2)? as f64,
            })
        },
    )
    .optional()
}

fn ensure_room_for_review(
    conn: &Connection,
    max_reviews: usize,
) -> Result<(), StoreOpError<NotebookError>> {
    let count: i64 =
        conn.query_row("SELECT COUNT(*) FROM TrainingReviews", [], |row| row.get(0))?;
    if usize::try_from(count).unwrap_or(usize::MAX) >= max_reviews {
        return Err(StoreOpError::Domain(NotebookError::Full));
    }
    Ok(())
}

pub(super) fn row_to_training_review(row: &rusqlite::Row<'_>) -> rusqlite::Result<TrainingReview> {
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

pub(super) fn fetch_training_review_by_id(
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
    state: tauri::State<'_, StudioState>,
) -> Result<TrainingReviewOfferFacts, NotebookError> {
    state.notebook.training_review_offer_facts(query).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_create_training_review(
    input: CreateTrainingReviewInput,
    base: EditBase,
    state: tauri::State<'_, StudioState>,
) -> Result<TrainingReview, NotebookError> {
    state.notebook.create_training_review(input, base).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_skip_training_review(
    input: SkipTrainingReviewInput,
    state: tauri::State<'_, StudioState>,
) -> Result<(), NotebookError> {
    state.notebook.skip_training_review(input).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_update_training_review(
    input: UpdateTrainingReviewInput,
    base: EditBase,
    state: tauri::State<'_, StudioState>,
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
    state: tauri::State<'_, StudioState>,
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
    state: tauri::State<'_, StudioState>,
) -> Result<(), NotebookError> {
    state.notebook.delete_training_review(id).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_list_training_reviews(
    query: TrainingReviewListQuery,
    state: tauri::State<'_, StudioState>,
) -> Result<TrainingReviewListResult, NotebookError> {
    state.notebook.list_training_reviews(query).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_get_training_review(
    id: String,
    state: tauri::State<'_, StudioState>,
) -> Result<TrainingReview, NotebookError> {
    state.notebook.get_training_review(id).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn notebook_earlier_monthly_ratings(
    before_start_date: String,
    state: tauri::State<'_, StudioState>,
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
    state: tauri::State<'_, StudioState>,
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
    state: tauri::State<'_, StudioState>,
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
    state: tauri::State<'_, StudioState>,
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
    super::super::game_comments::undo_one_everywhere(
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
pub(super) fn validate_undo_selection(selection: &CoachUndoSelection) -> Result<(), NotebookError> {
    match selection {
        CoachUndoSelection::Turn(turn_id) => validate_id(turn_id),
        CoachUndoSelection::LastAnswer { current_turn_id } => validate_id(current_turn_id),
        CoachUndoSelection::Ids(ids) => validate_undo_ids(ids),
        CoachUndoSelection::Job { job, .. } => validate_id(job),
    }
}

pub(super) fn validate_undo_ids(ids: &[String]) -> Result<(), NotebookError> {
    if ids.is_empty() || ids.len() > MAX_COACH_UNDO_IDS {
        return Err(NotebookError::InvalidInput);
    }
    ids.iter().try_for_each(|id| validate_id(id))
}

/// A Databases-folder move that failed before an undo could restore a game; a shutdown cancels.
pub(super) fn migration_failed(error: crate::error::Error) -> NotebookError {
    if matches!(error, crate::error::Error::Cancellation) {
        return NotebookError::Cancelled;
    }
    log::warn!(
        "notebook: undo waited for a Databases move and failed: {}",
        error.diagnostic()
    );
    NotebookError::GameNotRestored
}

/// Undoes a set of Coach changes of the notebook (area 1) and then removes the files of the
/// Coach-created materials it removed, like [`undo_coach_change_with_file`].
pub(crate) async fn undo_coach_changes_with_files(
    notebook: &Arc<NotebookStore>,
    files: &MaterialFileStore,
    ids: Vec<String>,
) -> Result<CoachUndoOutcome, NotebookError> {
    let outcome = notebook.undo_coach_changes(ids).await?;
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
    state: tauri::State<'_, StudioState>,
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
    let outcome = super::super::game_comments::undo_everywhere(
        &state.notebook,
        &state.material_files,
        games.as_deref(),
        &sources,
        CoachUndoSelection::Turn(turn_id),
        &CancellationToken::new(),
    )
    .await?;
    outcome.turn_result()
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
pub(super) enum Swap {
    Done,
    NothingKept,
    Failed,
}

/// What the undo of a Coach text replacement came to (area 3, D-files).
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum MaterialTextUndo {
    Undone,
    /// The change can no longer be undone; nothing changed.
    Skipped(CoachUndoReason),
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
    if let Some(reason) = notebook.coach_change_refusal(change_id.clone()).await? {
        return Ok(MaterialTextUndo::Skipped(reason));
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
        Swap::NothingKept => return Ok(MaterialTextUndo::Skipped(CoachUndoReason::NoLongerKept)),
        // The store failed: the change stays and can be tried again.
        Swap::Failed => return Ok(MaterialTextUndo::Failed),
    }
    match notebook.try_undo_coach_change(change_id.clone()).await {
        Ok(Ok(_)) => {
            if let Err(error) = files.drop_kept(key).await {
                log::warn!(
                    "notebook: a kept material text stays after its undo (change={change_id}): {}",
                    error.category()
                );
            }
            Ok(MaterialTextUndo::Undone)
        }
        Ok(Err(refused)) => {
            // Something overtook the change between the check and the undo: put it back.
            match swap("rollback").await {
                Ok(Swap::Done) => Ok(MaterialTextUndo::Skipped(refused)),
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
    use super::*;

    /// The rules are written out for the model; their numbers are the checks' own.
    #[test]
    fn the_rules_of_a_review_name_the_bounds_that_are_checked() {
        assert!(RULE_ANSWERS.contains(&format!("at most {MAX_REVIEW_QUESTIONS_PER_PERIOD} ")));
        assert!(RULE_QUESTION.contains(&format!("at most {MAX_REVIEW_QUESTION_CHARS} ")));
        assert!(RULE_ANSWER.contains(&format!("at most {} KiB", MAX_REVIEW_ANSWER_BYTES / 1024)));
    }
}
