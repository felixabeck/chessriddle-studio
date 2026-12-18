//! What the Coach's record of a ChessRiddle training session keeps beside its attempts: the plan
//! and, once the session is over, how it went.
//!
//! A training session is called a run in code. All its exercises, puzzles and coordinates rounds
//! alike, are one practice session whose id names the run ([`is_run_session`]), so a run that is
//! paused and resumed goes on in the same record. `practice_sessions.rs` stores the [`PracticeRun`];
//! here it is checked on the way in and worded for the Coach.

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::chessriddle_training::{
    runs::{RunExercise, RunPhase, RunRatings, RunSection, RunSectionContent},
    CoordinatesMode, TrainingMode, TrainingSource, MAX_TRAINING_MOTIF_LENGTH,
};

/// What a run's record id starts with; the run's number follows. The other ids are UUIDs.
const RUN_SESSION_PREFIX: &str = "run-";
/// More than any session of at most 90 minutes holds.
const MAX_SECTIONS: usize = 200;
const MAX_EXERCISES: usize = 1000;
/// Warm-up, main part and cool-down.
const PHASES: usize = 3;
const SECONDS_PER_MINUTE: u32 = 60;
const MAX_RUN_MINUTES: u32 = 24 * 60;
/// The most bytes of the plan's text; a longer plan says that it was cut.
const MAX_PLAN_TEXT_BYTES: usize = 2 * 1024;

/// The right answers of one phase; a coordinates round and a skipped exercise have no verdict.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PracticeRunTally {
    pub phase: RunPhase,
    pub correct: u32,
    pub total: u32,
    pub skipped: u32,
}

/// A training session that is over, as its summary shows it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PracticeRun {
    /// False when the player ended it early.
    pub completed: bool,
    pub planned_minutes: u32,
    /// The time spent on exercises.
    pub seconds: u32,
    pub sections: Vec<RunSection>,
    pub tallies: Vec<PracticeRunTally>,
    pub ratings_before: Option<RunRatings>,
    pub ratings_after: Option<RunRatings>,
}

/// Whether `id` is the record of a training session.
pub(crate) fn is_run_session(id: &str) -> bool {
    id.strip_prefix(RUN_SESSION_PREFIX).is_some_and(|number| {
        !number.is_empty() && number.bytes().all(|digit| digit.is_ascii_digit())
    })
}

fn ratings(ratings: &RunRatings) -> [(&'static str, Option<f64>); 4] {
    [
        ("tactics", ratings.tactic),
        ("positional", ratings.positional),
        ("visualization", ratings.visualization),
        ("evaluation", ratings.evaluation),
    ]
}

pub(crate) fn valid_run(run: &PracticeRun) -> bool {
    let exercises = |section: &RunSection| match &section.content {
        RunSectionContent::Fixed { exercises } | RunSectionContent::Timer { exercises, .. } => {
            exercises.len()
        }
        RunSectionContent::Coordinates { .. } => 1,
    };
    let motif_ok = |exercise: &RunExercise| {
        exercise.motif.as_ref().is_none_or(|motif| {
            motif.len() <= MAX_TRAINING_MOTIF_LENGTH
                && motif.bytes().all(|byte| byte.is_ascii_graphic())
        })
    };
    let finite = |found: &Option<RunRatings>| {
        found.as_ref().is_none_or(|found| {
            ratings(found)
                .iter()
                .all(|(_, v)| v.is_none_or(f64::is_finite))
        })
    };
    run.planned_minutes <= MAX_RUN_MINUTES
        && run.sections.len() <= MAX_SECTIONS
        && run.sections.iter().map(exercises).sum::<usize>() <= MAX_EXERCISES
        && run.sections.iter().all(|section| match &section.content {
            RunSectionContent::Fixed { exercises } => exercises.iter().all(motif_ok),
            RunSectionContent::Timer { share, exercises } => {
                share.is_finite() && exercises.iter().all(motif_ok)
            }
            RunSectionContent::Coordinates { .. } => true,
        })
        && run.tallies.len() <= PHASES
        && run.tallies.iter().all(|tally| tally.correct <= tally.total)
        && finite(&run.ratings_before)
        && finite(&run.ratings_after)
}

fn phase_name(phase: RunPhase) -> &'static str {
    match phase {
        RunPhase::Warmup => "warm-up",
        RunPhase::Main => "main part",
        RunPhase::Cooldown => "cool-down",
    }
}

/// How the session went, for its head: one line of results and, when it changed, one of ratings.
pub(crate) fn run_text(run: &PracticeRun) -> String {
    let results: Vec<String> = run
        .tallies
        .iter()
        .map(|tally| {
            let mut text = format!(
                "{} {} of {} right",
                phase_name(tally.phase),
                tally.correct,
                tally.total
            );
            if tally.skipped > 0 {
                text.push_str(&format!(", {} skipped", tally.skipped));
            }
            text
        })
        .collect();
    let mut text = format!(
        "Training session {}: {} min planned, {} min spent on its exercises. Results of the whole \
         session, also of exercises solved outside this computer's Studio: {}.",
        if run.completed {
            "completed"
        } else {
            "ended early"
        },
        run.planned_minutes,
        (run.seconds.saturating_add(SECONDS_PER_MINUTE / 2)) / SECONDS_PER_MINUTE,
        results.join("; ")
    );
    if let (Some(before), Some(after)) = (&run.ratings_before, &run.ratings_after) {
        let changes: Vec<String> = ratings(before)
            .into_iter()
            .zip(ratings(after))
            .filter_map(|((name, before), (_, after))| {
                let (before, after) = (before?.round(), after?.round());
                (before != after)
                    .then(|| format!("{name} {before} to {after} ({:+})", after - before))
            })
            .collect();
        if !changes.is_empty() {
            text.push_str(&format!(
                "\nRatings over the session: {}.",
                changes.join(", ")
            ));
        }
    }
    text
}

fn exercise_text(exercise: &RunExercise) -> String {
    let mut text = match exercise.mode {
        TrainingMode::Tactic => "tactical",
        TrainingMode::Positional => "positional",
        TrainingMode::Mixed => "mixed",
        TrainingMode::PreMoves => "pre-moves",
        TrainingMode::Pieceless => "pieceless",
        TrainingMode::OpeningBlunder => "opening blunder",
        TrainingMode::Evaluation => "evaluation",
        TrainingMode::Conversion => "conversion",
        TrainingMode::Resistance => "resistance",
    }
    .to_owned();
    if exercise.source == TrainingSource::Mistakes {
        text.push_str(" from the player's mistakes");
    }
    if let Some(motif) = &exercise.motif {
        text.push_str(&format!(" ({motif})"));
    }
    text
}

/// Exercises in their order, equal neighbours counted together.
fn exercises_text(exercises: &[RunExercise]) -> String {
    let mut groups: Vec<(String, usize)> = Vec::new();
    for text in exercises.iter().map(exercise_text) {
        match groups.last_mut() {
            Some((last, count)) if *last == text => *count += 1,
            _ => groups.push((text, 1)),
        }
    }
    groups
        .into_iter()
        .map(|(text, count)| format!("{count} {text}"))
        .collect::<Vec<_>>()
        .join(", ")
}

/// The session's plan in its order. A time limit can end a part before all of it was played.
pub(crate) fn plan_text(run: &PracticeRun) -> String {
    let mut text = "Plan of the session:".to_owned();
    for (index, section) in run.sections.iter().enumerate() {
        let content = match &section.content {
            RunSectionContent::Fixed { exercises } => exercises_text(exercises),
            RunSectionContent::Timer { exercises, .. } => format!(
                "{}, the last one repeated until the part's time is over",
                exercises_text(exercises)
            ),
            RunSectionContent::Coordinates { mode, seconds, .. } => format!(
                "a coordinates round of {seconds} s ({})",
                match mode {
                    CoordinatesMode::FindSquare => "Find",
                    CoordinatesMode::NameSquare => "Name",
                }
            ),
        };
        let separator = if index == 0 { " " } else { "; " };
        let part = format!("{separator}{}: {content}", phase_name(section.phase));
        if text.len() + part.len() > MAX_PLAN_TEXT_BYTES {
            text.push_str(" … (the plan is longer and was cut here)");
            return text;
        }
        text.push_str(&part);
    }
    text.push('.');
    text
}

#[cfg(test)]
pub(crate) mod tests;
