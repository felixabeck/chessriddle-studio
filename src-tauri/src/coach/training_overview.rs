//! `training_overview`: what the player trained in Studio over a period, for a review.
//!
//! The Coach could read a period session by session with `practice_sessions`, but a turn has a
//! bounded number of look-ups, so a week with many sessions stayed incomplete. Here Studio adds up
//! every stored attempt of the period beside the same number of days before it, and lists all of
//! the player's notes and then the other puzzles not solved, in pages. Nothing is stored or
//! prepared ahead: the overview is made when the Coach asks.

use chrono::{Days, NaiveDate, TimeZone};
use serde::Deserialize;
use serde_json::json;

use super::{
    backend::ToolSpec,
    coordinates_rounds::{most_frequent, rounds_text},
    notebook::{parse_calendar_date, MAX_MISTAKE_CATEGORIES},
    personal_tools::{MAX_TOOL_RESULT_BYTES, MAX_TRAINING_LOG_DAYS},
    practice_sessions::{
        active_minutes, note_text, PeriodAttempt, PeriodRecords, PracticeAttemptResult,
        PracticeSurface, PAGE_RESERVE_BYTES,
    },
    puzzle_records::{
        evaluation_text, kind_text, puzzle_id, puzzle_totals, reason_text, PracticePuzzle,
        PuzzleRow, PUZZLE_MARK_PREFIX,
    },
};
use crate::chessriddle_training::TrainingPuzzleType;

pub(crate) const TRAINING_OVERVIEW: &str = "training_overview";
/// Below this many judged puzzles in either period a difference between them says nothing.
const MIN_COMPARED_PUZZLES: usize = 20;

pub(crate) const ARGUMENTS_EXPECTED: &str =
    "Invalid arguments: expected { start_date: 'YYYY-MM-DD', end_date: 'YYYY-MM-DD', offset?: \
     integer from 0 }, with end_date on or after start_date and at most 92 days apart.";

pub(crate) fn tool_spec() -> ToolSpec {
    ToolSpec {
        name: TRAINING_OVERVIEW,
        description: "The player's training in Studio over a period (ChessRiddle puzzles, \
                      repertoire Practice, coordinates), added up over all stored sessions beside \
                      the same number of days before it: time, results by type of puzzle with the \
                      rating change and the reasons for failures, then every note the player wrote \
                      about a puzzle and every other puzzle not solved, each with its link. Use it \
                      first for a review of a week or any other period. Read a single attempt in \
                      full with practice_sessions.",
        parameters: json!({
            "type": "object",
            "properties": {
                "start_date": { "type": "string", "description": "First day, YYYY-MM-DD." },
                "end_date": { "type": "string", "description": "Last day, YYYY-MM-DD, at most 92 days after start_date." },
                "offset": { "type": "integer", "description": "The first listed puzzle, from 0, when a read said that more follow." }
            },
            "required": ["start_date", "end_date"],
            "additionalProperties": false
        }),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OverviewArgs {
    start_date: String,
    end_date: String,
    #[serde(default)]
    offset: Option<u32>,
}

/// A period and the equally long one before it: the days for the text, and their bounds in
/// milliseconds since the epoch, each end outside its period.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct OverviewRequest {
    start: NaiveDate,
    end: NaiveDate,
    before_start: NaiveDate,
    pub(crate) before_from: i64,
    from: i64,
    pub(crate) to: i64,
    offset: usize,
}

/// The first moment of `day` in `zone`; where a clock change skips midnight, the first one after.
fn day_start<Z: TimeZone>(zone: &Z, day: NaiveDate) -> Option<i64> {
    [(0, 0), (0, 30), (1, 0), (1, 30), (2, 0)]
        .into_iter()
        .filter_map(|(hour, minute)| day.and_hms_opt(hour, minute, 0))
        .find_map(|time| zone.from_local_datetime(&time).earliest())
        .map(|time| time.timestamp_millis())
}

/// Reads the tool's arguments; `None` when they are not what [`ARGUMENTS_EXPECTED`] says.
pub(crate) fn request<Z: TimeZone>(arguments: &str, zone: &Z) -> Option<OverviewRequest> {
    let args: OverviewArgs = serde_json::from_str(arguments).ok()?;
    let start = parse_calendar_date(&args.start_date)?;
    let end = parse_calendar_date(&args.end_date)?;
    let span = (end - start).num_days();
    if !(0..=MAX_TRAINING_LOG_DAYS).contains(&span) {
        return None;
    }
    let before_start = start.checked_sub_days(Days::new(span as u64 + 1))?;
    Some(OverviewRequest {
        start,
        end,
        before_start,
        before_from: day_start(zone, before_start)?,
        from: day_start(zone, start)?,
        to: day_start(zone, end.succ_opt()?)?,
        offset: args.offset.unwrap_or(0) as usize,
    })
}

/// One page of the overview, with a tail naming the offset to go on from when more puzzles follow.
/// The first page starts with the totals. `Err` holds how many puzzles there are when the offset is
/// past them.
pub(crate) fn overview(
    request: &OverviewRequest,
    records: &PeriodRecords,
    time: &dyn Fn(i64) -> String,
) -> Result<(String, Option<String>), u32> {
    let split = records
        .attempts
        .partition_point(|attempt| attempt.row.at < request.from);
    let (before, now) = records.attempts.split_at(split);
    let puzzles = listed_puzzles(now);
    if request.offset > 0 && request.offset >= puzzles.len() {
        return Err(puzzles.len() as u32);
    }
    let mut text = if request.offset == 0 {
        totals_text(request, records, before, now, time)
    } else {
        format!(
            "Training from {} to {}, the listed puzzles from offset {}:",
            request.start, request.end, request.offset
        )
    };
    let max_bytes = MAX_TOOL_RESULT_BYTES - PAGE_RESERVE_BYTES;
    let mut shown = request.offset;
    let mut heading = None;
    for (attempt, puzzle) in &puzzles[request.offset..] {
        let noted = attempt.row.note.is_some();
        let mut part = String::new();
        if heading != Some(noted) {
            part.push_str(if noted {
                "\n\nPuzzles with a note of the player, oldest first:"
            } else {
                "\n\nPuzzles not solved, without a note, oldest first:"
            });
        }
        part.push('\n');
        part.push_str(&puzzle_line(attempt, puzzle, time));
        if shown > request.offset && text.len() + part.len() > max_bytes {
            break;
        }
        text.push_str(&part);
        heading = Some(noted);
        shown += 1;
    }
    let tail = (shown < puzzles.len()).then(|| {
        format!(
            "({} more puzzles follow; read them with training_overview {{ start_date: \"{}\", \
             end_date: \"{}\", offset: {shown} }}.)",
            puzzles.len() - shown,
            request.start,
            request.end
        )
    });
    Ok((text, tail))
}

/// The puzzles the overview names one by one: those with a note, solved or not, then the others
/// not solved.
fn listed_puzzles(now: &[PeriodAttempt]) -> Vec<(&PeriodAttempt, &PracticePuzzle)> {
    let recorded = || {
        now.iter()
            .filter_map(|attempt| Some((attempt, attempt.row.puzzle.as_ref()?)))
    };
    recorded()
        .filter(|(attempt, _)| attempt.row.note.is_some())
        .chain(recorded().filter(|(attempt, _)| {
            attempt.row.note.is_none() && attempt.row.result == PracticeAttemptResult::Wrong
        }))
        .collect()
}

fn puzzle_line(
    attempt: &PeriodAttempt,
    puzzle: &PracticePuzzle,
    time: &dyn Fn(i64) -> String,
) -> String {
    let row = &attempt.row;
    let number = puzzle_id(&row.exercise).map_or_else(String::new, |id| format!(" #{id}"));
    let mut line = format!(
        "- puzzle{number} [[{PUZZLE_MARK_PREFIX}{}:{}]], {}, {}, rating {}, ",
        attempt.session,
        row.number,
        time(row.at),
        kind_text(puzzle.kind),
        puzzle.verdict.puzzle_rating.round(),
    );
    let verdict = row.verdict.as_ref();
    if row.result == PracticeAttemptResult::Right {
        line.push_str("solved");
        if row.hint {
            line.push_str(" with a hint");
        }
    } else {
        line.push_str(&format!(
            "not solved, {}",
            reason_text(
                &row.fen,
                puzzle,
                row.solution_shown,
                verdict.and_then(|verdict| verdict.incorrect_move.as_deref()),
            )
        ));
        if let Some(correct) = verdict.and_then(|verdict| verdict.correct_move.as_deref()) {
            line.push_str(&format!(", right move {correct}"));
        }
    }
    if let Some(evaluation) = &puzzle.verdict.evaluation {
        line.push_str(&format!("; {}", evaluation_text(evaluation)));
    }
    if let Some(note) = &row.note {
        line.push_str(&format!("; {}", note_text(note)));
    }
    line
}

/// The totals of the period beside the one before it.
fn totals_text(
    request: &OverviewRequest,
    records: &PeriodRecords,
    before: &[PeriodAttempt],
    now: &[PeriodAttempt],
    time: &dyn Fn(i64) -> String,
) -> String {
    let days = (request.end - request.start).num_days() + 1;
    let mut text = format!(
        "Training in Studio from {} to {} ({days} days), beside the {days} days from {} on. Not in \
         it: offline puzzles, endgames, and puzzles solved on the website or another computer.",
        request.start, request.end, request.before_start
    );
    match records.first_record {
        None => text.push_str("\nNo training is recorded yet."),
        Some(first) if first > request.before_from => text.push_str(&format!(
            "\nThe stored records begin at {}. What the player trained before that is not known, so \
             do not read it as no training.",
            time(first)
        )),
        Some(_) => {}
    }
    if records.cut_sessions > 0 {
        text.push_str(&format!(
            "\n{} sessions were longer than Studio stores; their last attempts are missing.",
            records.cut_sessions
        ));
    }
    for (surface, name) in [
        (PracticeSurface::Chessriddle, "ChessRiddle Training"),
        (PracticeSurface::Practice, "Repertoire practice"),
        (PracticeSurface::Coordinates, "Coordinates trainer"),
    ] {
        if let Some(line) = both(before, now, |part| surface_text(surface, part)) {
            text.push_str(&format!("\n\n{name}{line}"));
        }
    }
    if let Some(line) = both(before, now, |part| {
        let rounds: Vec<_> = part
            .iter()
            .filter_map(|attempt| attempt.row.round.clone())
            .collect();
        rounds_text(&rounds)
    }) {
        text.push_str(&format!("\n\nCoordinates rounds{line}"));
    }
    let mut kinds: Vec<TrainingPuzzleType> = Vec::new();
    for puzzle in records
        .attempts
        .iter()
        .filter_map(|attempt| attempt.row.puzzle.as_ref())
    {
        if !kinds.contains(&puzzle.kind) {
            kinds.push(puzzle.kind);
        }
    }
    for kind in kinds {
        if let Some(line) = both(before, now, |part| kind_totals(kind, part)) {
            text.push_str(&format!("\n\nPuzzle type {}{line}", kind_text(kind)));
            if judged(kind, before).count().min(judged(kind, now).count()) < MIN_COMPARED_PUZZLES {
                text.push_str(&format!(
                    "\n- Fewer than {MIN_COMPARED_PUZZLES} puzzles in one of the periods: too few to \
                     call a difference an improvement or a decline."
                ));
            }
        }
    }
    if let Some(line) = both(before, now, named_mistakes) {
        text.push_str(&format!(
            "\n\nKinds of mistakes the player named in the notes{line}"
        ));
    }
    text
}

/// What `part` says about both periods; `None` when it says nothing about either.
fn both(
    before: &[PeriodAttempt],
    now: &[PeriodAttempt],
    part: impl Fn(&[PeriodAttempt]) -> Option<String>,
) -> Option<String> {
    let (now, before) = (part(now), part(before));
    if now.is_none() && before.is_none() {
        return None;
    }
    let or_none = |text: Option<String>| text.unwrap_or_else(|| "none.".to_owned());
    Some(format!(
        "\n- This period: {}\n- Before: {}",
        or_none(now),
        or_none(before)
    ))
}

/// Sessions, time and plain counts on one surface.
fn surface_text(surface: PracticeSurface, part: &[PeriodAttempt]) -> Option<String> {
    let mut sessions: Vec<&str> = Vec::new();
    let mut active_ms = 0;
    let (mut right, mut wrong, mut introduced, mut unrecorded) = (0, 0, 0, 0);
    for attempt in part.iter().filter(|attempt| attempt.surface == surface) {
        if !sessions.contains(&attempt.session.as_str()) {
            sessions.push(&attempt.session);
        }
        active_ms += attempt.active_ms;
        match attempt.row.result {
            PracticeAttemptResult::Right => right += 1,
            PracticeAttemptResult::Wrong => wrong += 1,
            PracticeAttemptResult::Introduced => introduced += 1,
            PracticeAttemptResult::TooShort | PracticeAttemptResult::Finished => continue,
        }
        unrecorded += u32::from(attempt.row.puzzle.is_none());
    }
    if sessions.is_empty() {
        return None;
    }
    let mut text = format!(
        "about {} min in {} sessions",
        active_minutes(active_ms),
        sessions.len()
    );
    if surface != PracticeSurface::Coordinates {
        text.push_str(&format!(
            "; {} answered, {right} right, {wrong} wrong",
            right + wrong
        ));
    }
    if introduced > 0 {
        text.push_str(&format!(", {introduced} new cards shown first"));
    }
    if surface == PracticeSurface::Chessriddle && unrecorded > 0 {
        text.push_str(&format!(
            "; {unrecorded} of them stored without details, so they are in no type below"
        ));
    }
    text.push('.');
    Some(text)
}

/// The puzzles of `kind` that were solved or not, without the submissions that were too short.
fn judged(
    kind: TrainingPuzzleType,
    part: &[PeriodAttempt],
) -> impl Iterator<Item = (&PeriodAttempt, &PracticePuzzle)> {
    part.iter()
        .filter(|attempt| {
            matches!(
                attempt.row.result,
                PracticeAttemptResult::Right | PracticeAttemptResult::Wrong
            )
        })
        .filter_map(move |attempt| {
            let puzzle = attempt.row.puzzle.as_ref()?;
            (puzzle.kind == kind).then_some((attempt, puzzle))
        })
}

fn kind_totals(kind: TrainingPuzzleType, part: &[PeriodAttempt]) -> Option<String> {
    let rows: Vec<PuzzleRow> = part
        .iter()
        .filter_map(|attempt| {
            let puzzle = attempt.row.puzzle.as_ref()?;
            (puzzle.kind == kind).then(|| PuzzleRow {
                exercise: attempt.row.exercise.clone(),
                result: attempt.row.result,
                solution_shown: attempt.row.solution_shown,
                puzzle: puzzle.clone(),
            })
        })
        .collect();
    let totals = puzzle_totals(&rows)?;
    let count = judged(kind, part).count();
    if count == 0 {
        return None;
    }
    let right = judged(kind, part)
        .filter(|(attempt, _)| attempt.row.result == PracticeAttemptResult::Right)
        .count();
    let settled: Vec<f64> = judged(kind, part)
        .filter(|(_, puzzle)| puzzle.verdict.rated && !puzzle.verdict.rating_pending)
        .map(|(_, puzzle)| puzzle.verdict.rating_change)
        .collect();
    let mut text = format!(
        "{count} judged, {right} solved ({}%)",
        (right * 100 + count / 2) / count
    );
    if !settled.is_empty() {
        text.push_str(&format!(
            ", rating change {:+.0} over {} rated ones",
            settled.iter().sum::<f64>(),
            settled.len()
        ));
    }
    Some(format!("{text}. {}", totals.text()))
}

/// How often the notes name each kind of mistake, the most frequent first.
fn named_mistakes(part: &[PeriodAttempt]) -> Option<String> {
    let named = part
        .iter()
        .filter_map(|attempt| attempt.row.note.as_ref()?.category.as_deref());
    most_frequent(named, MAX_MISTAKE_CATEGORIES).map(|names| format!("{names}."))
}

#[cfg(test)]
mod tests;
