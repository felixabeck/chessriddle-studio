//! The website's training sessions, called runs here: in Studio a "training session" is also the
//! puzzle state of a tab and the Coach's practice session. The server owns a run and its position;
//! this module only checks and renames what crosses the wire.

use super::{
    TrainingMode, TrainingSource, OPENING_MOVES, PIECES, PRE_MOVES, TRAINING_DIFFICULTIES,
};
use crate::chessriddle::AccountError;
use serde::{Deserialize, Serialize};
use specta::Type;

use super::coordinates::CoordinatesMode;

/// A run's template and its results, and a full plan list, outgrow the bound of the other answers.
pub(crate) const MAX_RUN_RESPONSE_BYTES: usize = 1024 * 1024;
/// The account's plans in one request; the server allows 30 plans and 100 entries on a page.
pub(crate) const RUN_PLANS_ROUTE: &str = "/training/plans?per_page=100";
pub(crate) const RUNS_ROUTE: &str = "/training/sessions";
pub(crate) const ACTIVE_RUN_ROUTE: &str = "/training/sessions/active";
// Mirror the server's bounds of a start, a result and the feedback.
const RUN_MINUTES: std::ops::RangeInclusive<u8> = 20..=90;
const RUN_MINUTES_STEP: u8 = 5;
const MIN_RESULT_SECONDS: f64 = 0.1;
const MAX_FEEDBACK_CHARS: usize = 2_000;
const MAX_SOLUTION_TOKENS: u8 = 12;
const DEFAULT_ROUND_SECONDS: u32 = 30;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum RunFocus {
    Tactics,
    Visualization,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum RunDifficulty {
    Easy,
    Normal,
    Difficult,
}

/// The Quickstart form. A motif counts only for easy tactics; the server drops any other.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Quickstart {
    pub minutes: u8,
    pub focus: RunFocus,
    pub difficulty: RunDifficulty,
    pub motif: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq, Type)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum RunStart {
    Quickstart {
        choice: Quickstart,
    },
    Plan {
        // Spelled out because the exported type does not follow `rename_all_fields`.
        #[serde(rename = "planId")]
        plan_id: String,
        minutes: u8,
    },
}

/// What a run was started from. A plan's name is the one it had at the start.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum RunOrigin {
    Quickstart {
        choice: Quickstart,
    },
    Plan {
        #[serde(rename = "planId")]
        plan_id: String,
        name: String,
        minutes: u8,
    },
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum RunPhase {
    Warmup,
    Main,
    Cooldown,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum RunStatus {
    InProgress,
    Completed,
    Aborted,
}

/// One puzzle of a run, with its own filters. What is absent follows the account's settings.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RunExercise {
    pub source: TrainingSource,
    pub mode: TrainingMode,
    pub difficulty: i32,
    pub motif: Option<String>,
    /// The longest solution in the server's count, for the modes that take one.
    pub max_solution: Option<u8>,
    pub positional_percentage: Option<u8>,
    pub pre_moves: Option<u8>,
    pub pieces: Option<u8>,
    pub opening_moves: Option<u8>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum RunSectionContent {
    /// Every exercise once.
    Fixed { exercises: Vec<RunExercise> },
    /// As many exercises as the section's share of the time allows; the last one repeats.
    Timer {
        share: f64,
        exercises: Vec<RunExercise>,
    },
    Coordinates {
        mode: CoordinatesMode,
        seconds: u32,
        #[serde(rename = "showCoordinates")]
        show_coordinates: bool,
        #[serde(rename = "showPieces")]
        show_pieces: bool,
    },
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RunSection {
    pub phase: RunPhase,
    pub content: RunSectionContent,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RunResult {
    pub section_index: Option<u32>,
    pub phase: Option<RunPhase>,
    /// Null for a coordinates round and a skipped exercise.
    pub correct: Option<bool>,
    pub skipped: bool,
    pub seconds: f64,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Type)]
pub(crate) struct RunRatings {
    pub tactic: Option<f64>,
    pub positional: Option<f64>,
    pub visualization: Option<f64>,
    pub evaluation: Option<f64>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrainingRun {
    pub id: i32,
    pub status: RunStatus,
    pub origin: RunOrigin,
    pub sections: Vec<RunSection>,
    pub total_minutes: u32,
    /// Set for a run whose warm-up and cool-down end by time; null for one that plays every item.
    pub warmup_minutes: Option<f64>,
    pub cooldown_minutes: f64,
    pub section_index: u32,
    /// The server does not count the exercises of a timer section; it stays 0 there.
    pub exercise_index: u32,
    pub results: Vec<RunResult>,
    pub ratings_before: Option<RunRatings>,
    pub ratings_after: Option<RunRatings>,
    pub has_feedback: bool,
}

/// A saved plan as the list shows it. Plans are made and changed on the website.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RunPlan {
    pub id: String,
    pub name: String,
    pub minimum_minutes: u32,
    /// The plan has everything a start needs.
    pub is_complete: bool,
    pub last_used_at: Option<String>,
    /// The share of right answers in percent, over the plan's finished sessions.
    pub accuracy: Option<u8>,
}

/// What ends with a result: nothing, or the run jumps. The server allows one jump at most.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum RunJump {
    Main,
    Cooldown,
    End,
}

/// The result of one exercise. The same request, with the same key, is stored once.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct RunSubmission {
    pub run_id: i32,
    pub section_index: u32,
    pub exercise_index: u32,
    /// How many results the run had before this one; the server refuses any other number.
    pub expected_results: u32,
    pub item: RunItem,
    pub seconds: f64,
    pub section_complete: bool,
    pub jump: Option<RunJump>,
    pub idempotency_key: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Type)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum RunItem {
    Puzzle {
        source: TrainingSource,
        mode: TrainingMode,
        correct: bool,
    },
    /// There was no puzzle to solve.
    Skipped {
        source: TrainingSource,
        mode: TrainingMode,
    },
    Coordinates {
        score: u32,
    },
}

/// Where the run stands after a result.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RunPosition {
    pub section_index: u32,
    pub exercise_index: u32,
    pub results: u32,
    pub completed: bool,
}

/// One answer of the feedback form: below, at or above what the player would like.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum RunFeel {
    /// Too easy, too repetitive, too short.
    Low,
    Right,
    /// Too hard, too varied, too long.
    High,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct RunFeedback {
    pub difficulty: RunFeel,
    pub variety: RunFeel,
    pub warmup_length: RunFeel,
    pub main_length: RunFeel,
    pub cooldown_length: RunFeel,
    pub comment: String,
}

fn valid_minutes(minutes: u8) -> bool {
    RUN_MINUTES.contains(&minutes) && minutes.is_multiple_of(RUN_MINUTES_STEP)
}

pub(crate) fn run_route(run_id: i32, action: &str) -> Result<String, AccountError> {
    if run_id <= 0 {
        return Err(AccountError::InvalidRequest);
    }
    Ok(format!("{RUNS_ROUTE}/{run_id}{action}"))
}

/// A plan's id or an idempotency key, as it may stand in a URL, a request or a header.
pub(crate) fn wire_uuid(value: &str) -> Result<uuid::Uuid, AccountError> {
    uuid::Uuid::parse_str(value).map_err(|_| AccountError::InvalidRequest)
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(untagged)]
pub(crate) enum StartBody {
    Quickstart {
        duration_minutes: u8,
        focus: RunFocus,
        difficulty: RunDifficulty,
        motif: Option<String>,
        /// Asks for a run whose warm-up and cool-down end by time, as the website does.
        supports_phase_budgets: bool,
    },
    Plan {
        plan_id: uuid::Uuid,
        duration_minutes: u8,
    },
}

pub(crate) fn start_body(start: &RunStart) -> Result<StartBody, AccountError> {
    match start {
        RunStart::Quickstart { choice } => {
            let Quickstart {
                minutes,
                focus,
                difficulty,
                motif,
            } = choice;
            let themed = *focus == RunFocus::Tactics && *difficulty == RunDifficulty::Easy;
            let motif = motif.as_ref().filter(|_| themed);
            if !valid_minutes(*minutes) || motif.is_some_and(|motif| !super::valid_motif(motif)) {
                return Err(AccountError::InvalidRequest);
            }
            Ok(StartBody::Quickstart {
                duration_minutes: *minutes,
                focus: *focus,
                difficulty: *difficulty,
                motif: motif.cloned(),
                supports_phase_budgets: true,
            })
        }
        RunStart::Plan {
            plan_id: id,
            minutes,
        } => {
            if !valid_minutes(*minutes) {
                return Err(AccountError::InvalidRequest);
            }
            Ok(StartBody::Plan {
                plan_id: wire_uuid(id)?,
                duration_minutes: *minutes,
            })
        }
    }
}

/// The server's name of a puzzle item.
fn puzzle_type(source: TrainingSource, mode: TrainingMode) -> &'static str {
    if source == TrainingSource::Mistakes {
        return "PRACTICE_MISTAKES";
    }
    match mode {
        TrainingMode::Tactic => "TACTIC",
        TrainingMode::Positional => "POSITIONAL",
        TrainingMode::Mixed => "MIXED",
        TrainingMode::PreMoves => "PRE_MOVES",
        TrainingMode::Pieceless => "PIECELESS",
        TrainingMode::OpeningBlunder => "OPENING_BLUNDER",
        TrainingMode::Evaluation => "EVALUATION",
        TrainingMode::Conversion => "CONVERSION",
        TrainingMode::Resistance => "RESISTANCE",
    }
}

#[derive(Debug, PartialEq, Serialize)]
pub(crate) struct SubmissionBody {
    section_index: u32,
    puzzle_index: u32,
    expected_results_count: u32,
    puzzle_type: &'static str,
    correct: Option<bool>,
    skipped: bool,
    time_seconds: f64,
    section_complete: bool,
    skip_to_main: bool,
    skip_to_cooldown: bool,
    complete_session: bool,
    config: serde_json::Value,
}

pub(crate) fn submission_body(request: &RunSubmission) -> Result<SubmissionBody, AccountError> {
    if !request.seconds.is_finite() {
        return Err(AccountError::InvalidRequest);
    }
    let (puzzle_type, correct, skipped, config) = match request.item {
        RunItem::Puzzle {
            source,
            mode,
            correct,
        } => (
            puzzle_type(source, mode),
            Some(correct),
            false,
            serde_json::json!({}),
        ),
        RunItem::Skipped { source, mode } => {
            (puzzle_type(source, mode), None, true, serde_json::json!({}))
        }
        RunItem::Coordinates { score } => (
            "COORDINATES",
            None,
            false,
            serde_json::json!({ "score": score }),
        ),
    };
    Ok(SubmissionBody {
        section_index: request.section_index,
        puzzle_index: request.exercise_index,
        expected_results_count: request.expected_results,
        puzzle_type,
        correct,
        skipped,
        time_seconds: request.seconds.max(MIN_RESULT_SECONDS),
        section_complete: request.section_complete,
        skip_to_main: request.jump == Some(RunJump::Main),
        skip_to_cooldown: request.jump == Some(RunJump::Cooldown),
        complete_session: request.jump == Some(RunJump::End),
        config,
    })
}

#[derive(Debug, PartialEq, Serialize)]
pub(crate) struct FeedbackBody {
    difficulty_feel: &'static str,
    variety_feel: &'static str,
    warmup_length_feel: &'static str,
    main_length_feel: &'static str,
    cooldown_length_feel: &'static str,
    comment: Option<String>,
}

pub(crate) fn feedback_body(feedback: &RunFeedback) -> Result<FeedbackBody, AccountError> {
    let word = |feel: RunFeel, low: &'static str, high: &'static str| match feel {
        RunFeel::Low => low,
        RunFeel::Right => "right",
        RunFeel::High => high,
    };
    let length = |feel| word(feel, "shorter", "longer");
    let comment = feedback.comment.trim();
    if comment.chars().count() > MAX_FEEDBACK_CHARS {
        return Err(AccountError::InvalidRequest);
    }
    Ok(FeedbackBody {
        difficulty_feel: word(feedback.difficulty, "easier", "harder"),
        variety_feel: word(feedback.variety, "less", "more"),
        warmup_length_feel: length(feedback.warmup_length),
        main_length_feel: length(feedback.main_length),
        cooldown_length_feel: length(feedback.cooldown_length),
        comment: (!comment.is_empty()).then(|| comment.to_owned()),
    })
}

#[derive(Deserialize)]
struct SpecWire {
    puzzle_type: String,
    #[serde(default)]
    difficulty_offset: i32,
    #[serde(default)]
    config: serde_json::Map<String, serde_json::Value>,
}

/// An item this build cannot play stops the whole run: leaving it out would break the positions.
fn exercise(wire: &SpecWire) -> Result<RunExercise, AccountError> {
    use TrainingMode::*;
    let (source, mode) = match wire.puzzle_type.as_str() {
        "PRACTICE_MISTAKES" => (TrainingSource::Mistakes, Tactic),
        "TACTIC" => (TrainingSource::Tactics, Tactic),
        "POSITIONAL" => (TrainingSource::Tactics, Positional),
        "MIXED" => (TrainingSource::Tactics, Mixed),
        "PRE_MOVES" => (TrainingSource::Tactics, PreMoves),
        "PIECELESS" => (TrainingSource::Tactics, Pieceless),
        "OPENING_BLUNDER" => (TrainingSource::Tactics, OpeningBlunder),
        "EVALUATION" => (TrainingSource::Tactics, Evaluation),
        "CONVERSION" => (TrainingSource::Tactics, Conversion),
        "RESISTANCE" => (TrainingSource::Tactics, Resistance),
        _ => return Err(AccountError::UpdateRequired),
    };
    if !TRAINING_DIFFICULTIES.contains(&wire.difficulty_offset) {
        return Err(AccountError::UpdateRequired);
    }
    let of = |name: &str, wanted: TrainingMode| {
        wire.config
            .get(name)
            .filter(|value| mode == wanted && value.is_i64())
    };
    Ok(RunExercise {
        source,
        mode,
        difficulty: wire.difficulty_offset,
        motif: wire
            .config
            .get("motif")
            .and_then(serde_json::Value::as_str)
            .filter(|motif| mode == Tactic && super::valid_motif(motif))
            .map(str::to_owned),
        max_solution: wire
            .config
            .get("max_pv_length")
            .and_then(serde_json::Value::as_u64)
            .and_then(|tokens| u8::try_from(tokens).ok())
            .filter(|tokens| {
                source == TrainingSource::Tactics
                    && takes_max_solution(mode)
                    && valid_max_solution(*tokens)
            }),
        positional_percentage: of("positional_percentage", Mixed)
            .and_then(serde_json::Value::as_u64)
            .and_then(|share| u8::try_from(share).ok())
            .filter(|share| super::valid_positional_percentage(*share)),
        pre_moves: of("num_pre_moves", PreMoves).map(|value| PRE_MOVES.read(value)),
        pieces: of("pieceless_pieces", Pieceless).map(|value| PIECES.read(value)),
        opening_moves: of("opening_blunder_max_moves", OpeningBlunder)
            .map(|value| OPENING_MOVES.read(value)),
    })
}

/// The modes whose next-puzzle route takes a longest solution.
pub(super) fn takes_max_solution(mode: TrainingMode) -> bool {
    matches!(
        mode,
        TrainingMode::Tactic
            | TrainingMode::PreMoves
            | TrainingMode::Pieceless
            | TrainingMode::OpeningBlunder
    )
}

pub(super) fn valid_max_solution(tokens: u8) -> bool {
    (1..=MAX_SOLUTION_TOKENS).contains(&tokens)
}

#[derive(Deserialize)]
struct SectionWire {
    section_type: String,
    phase: RunPhase,
    #[serde(default)]
    puzzles: Vec<SpecWire>,
    #[serde(default)]
    difficulty_profile: Vec<SpecWire>,
    #[serde(default)]
    time_budget_percent: f64,
    mode: Option<CoordinatesMode>,
    duration_seconds: Option<u32>,
    show_coordinates: Option<bool>,
    show_pieces: Option<bool>,
}

fn section(wire: SectionWire) -> Result<RunSection, AccountError> {
    let exercises = |specs: &[SpecWire]| {
        if specs.is_empty() {
            return Err(AccountError::Server);
        }
        specs.iter().map(exercise).collect::<Result<Vec<_>, _>>()
    };
    let content = match wire.section_type.as_str() {
        "fixed" => RunSectionContent::Fixed {
            exercises: exercises(&wire.puzzles)?,
        },
        "timer" => RunSectionContent::Timer {
            share: wire.time_budget_percent,
            exercises: exercises(&wire.difficulty_profile)?,
        },
        // The server's defaults of an absent field.
        "coordinates" => RunSectionContent::Coordinates {
            mode: wire.mode.unwrap_or(CoordinatesMode::FindSquare),
            seconds: wire
                .duration_seconds
                .filter(|seconds| *seconds > 0)
                .unwrap_or(DEFAULT_ROUND_SECONDS),
            show_coordinates: wire.show_coordinates.unwrap_or(true),
            show_pieces: wire.show_pieces.unwrap_or(true),
        },
        _ => return Err(AccountError::UpdateRequired),
    };
    Ok(RunSection {
        phase: wire.phase,
        content,
    })
}

/// A start from the Quickstart form or from a plan; the two share only the duration.
#[derive(Deserialize)]
struct ConfigWire {
    duration_minutes: u8,
    focus: Option<RunFocus>,
    difficulty: Option<RunDifficulty>,
    motif: Option<String>,
    plan_id: Option<uuid::Uuid>,
    plan_name: Option<String>,
}

impl ConfigWire {
    fn quickstart(self) -> Option<Quickstart> {
        Some(Quickstart {
            minutes: self.duration_minutes,
            focus: self.focus?,
            difficulty: self.difficulty?,
            motif: self.motif.filter(|motif| super::valid_motif(motif)),
        })
    }

    fn origin(mut self) -> Option<RunOrigin> {
        match (self.plan_id, self.plan_name.take()) {
            (Some(id), Some(name)) => Some(RunOrigin::Plan {
                plan_id: id.to_string(),
                name,
                minutes: self.duration_minutes,
            }),
            _ => self
                .quickstart()
                .map(|choice| RunOrigin::Quickstart { choice }),
        }
    }
}

/// The account's last Quickstart choice. An older account may hold a plan there, and nothing in it
/// is worth failing the settings for.
pub(super) fn last_quickstart(value: &serde_json::Value) -> Option<Quickstart> {
    ConfigWire::deserialize(value)
        .ok()
        .filter(|config| config.plan_id.is_none() && valid_minutes(config.duration_minutes))
        .and_then(ConfigWire::quickstart)
}

/// The server's answer to every request that returns a run.
pub(crate) fn run(body: &[u8]) -> Result<TrainingRun, AccountError> {
    #[derive(Deserialize)]
    struct Template {
        sections: Vec<SectionWire>,
        total_duration_minutes: u32,
        warmup_budget_minutes: Option<f64>,
        cooldown_budget_minutes: f64,
    }
    #[derive(Deserialize)]
    struct ResultWire {
        section_index: Option<u32>,
        phase: Option<RunPhase>,
        correct: Option<bool>,
        #[serde(default)]
        skipped: bool,
        time_seconds: f64,
    }
    #[derive(Deserialize)]
    struct Wire {
        id: i32,
        status: String,
        config: ConfigWire,
        template: Template,
        current_section_index: u32,
        current_puzzle_index: u32,
        results: Vec<ResultWire>,
        rating_snapshot: Option<RunRatings>,
        rating_snapshot_end: Option<RunRatings>,
        feedback: Option<serde_json::Value>,
    }
    let wire: Wire = serde_json::from_slice(body).map_err(|_| AccountError::Server)?;
    let status = match wire.status.as_str() {
        "in_progress" => RunStatus::InProgress,
        "completed" => RunStatus::Completed,
        "aborted" => RunStatus::Aborted,
        _ => return Err(AccountError::Server),
    };
    let sections = wire
        .template
        .sections
        .into_iter()
        .map(section)
        .collect::<Result<Vec<_>, _>>()?;
    // A running run always stands on one of its exercises.
    if status == RunStatus::InProgress {
        let current = sections
            .get(wire.current_section_index as usize)
            .ok_or(AccountError::Server)?;
        if let RunSectionContent::Fixed { exercises } = &current.content {
            if wire.current_puzzle_index as usize >= exercises.len() {
                return Err(AccountError::Server);
            }
        }
    }
    Ok(TrainingRun {
        id: wire.id,
        status,
        origin: wire.config.origin().ok_or(AccountError::Server)?,
        sections,
        total_minutes: wire.template.total_duration_minutes,
        warmup_minutes: wire.template.warmup_budget_minutes,
        cooldown_minutes: wire.template.cooldown_budget_minutes,
        section_index: wire.current_section_index,
        exercise_index: wire.current_puzzle_index,
        results: wire
            .results
            .into_iter()
            .map(|result| RunResult {
                section_index: result.section_index,
                phase: result.phase,
                correct: result.correct,
                skipped: result.skipped,
                seconds: result.time_seconds,
            })
            .collect(),
        ratings_before: wire.rating_snapshot,
        ratings_after: wire.rating_snapshot_end,
        has_feedback: wire.feedback.is_some(),
    })
}

pub(crate) fn run_position(body: &[u8]) -> Result<RunPosition, AccountError> {
    #[derive(Deserialize)]
    struct Wire {
        current_section_index: u32,
        current_puzzle_index: u32,
        results_count: u32,
        session_completed: bool,
    }
    serde_json::from_slice::<Wire>(body)
        .map(|wire| RunPosition {
            section_index: wire.current_section_index,
            exercise_index: wire.current_puzzle_index,
            results: wire.results_count,
            completed: wire.session_completed,
        })
        .map_err(|_| AccountError::Server)
}

pub(crate) fn plans(body: &[u8]) -> Result<Vec<RunPlan>, AccountError> {
    #[derive(Deserialize)]
    struct PlanWire {
        id: uuid::Uuid,
        name: String,
        minimum_duration_minutes: u32,
        is_valid: bool,
        last_used_at: Option<String>,
        average_accuracy: Option<u8>,
    }
    #[derive(Deserialize)]
    struct Wire {
        plans: Vec<PlanWire>,
    }
    let wire: Wire = serde_json::from_slice(body).map_err(|_| AccountError::Server)?;
    Ok(wire
        .plans
        .into_iter()
        .map(|plan| RunPlan {
            id: plan.id.to_string(),
            name: plan.name,
            minimum_minutes: plan.minimum_duration_minutes,
            is_complete: plan.is_valid,
            last_used_at: plan.last_used_at,
            accuracy: plan.average_accuracy,
        })
        .collect())
}

#[cfg(test)]
pub(crate) mod tests;
