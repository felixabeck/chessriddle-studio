//! `training_overview`: what the player trained over a period, for a review.
//!
//! The Coach could read a period session by session with `practice_sessions`, but a turn has a
//! bounded number of look-ups, so a week with many sessions stayed incomplete. Here Studio adds up
//! every stored attempt of the period beside the same number of days before it, and lists all of
//! the notes and then the other puzzles not solved, in pages. A note outlives the session it was
//! written in, so a noted puzzle can be listed without being in the totals. The ChessRiddle puzzles the
//! player solved elsewhere with the connected account follow from `account_training.rs`, and their
//! answers in finished Arenas apart from all training. Nothing is stored or prepared ahead: the
//! overview is made when the Coach asks.

use chrono::{Days, NaiveDate, TimeZone};
use serde::Deserialize;
use serde_json::json;

use super::{
    account_training::{place_text, solved_elsewhere, AccountHistory},
    backend::ToolSpec,
    coordinates_rounds::{most_frequent, rounds_text},
    notebook::{parse_calendar_date, MAX_MISTAKE_CATEGORIES},
    personal_tools::{MAX_TOOL_RESULT_BYTES, MAX_TRAINING_LOG_DAYS},
    practice_sessions::{
        active_minutes, attempt_line, note_text, AttemptRow, PeriodAttempt, PeriodRecords,
        PracticeAttemptResult, PracticeSurface, MAX_ACTIVE_GAP_MS, NOTES_MISSING,
        PAGE_RESERVE_BYTES,
    },
    puzzle_records::{
        evaluation_text, kind_text, puzzle_id, puzzle_totals, reason_counts, reason_text,
        PracticePuzzle, PuzzleReason, PuzzleRow, PUZZLE_MARK_PREFIX,
    },
    tool_result::{coded_invalid_arguments, coded_tool_arguments},
};
use crate::chessriddle_training::{
    history::{AccountAttempt, AccountPeriod, AnswerMode, AttemptPlace},
    TrainingPuzzleType,
};

pub(crate) const TRAINING_OVERVIEW: &str = "training_overview";
/// Below this many judged puzzles in either period a difference between them says nothing.
const MIN_COMPARED_PUZZLES: usize = 20;

const ARGUMENTS_EXPECTED: &str =
    "expected { start_date: 'YYYY-MM-DD', end_date: 'YYYY-MM-DD', offset?: \
     integer from 0 }, with end_date on or after start_date and at most 92 days apart.";

pub(crate) fn tool_spec() -> ToolSpec {
    ToolSpec {
        name: TRAINING_OVERVIEW,
        description: "The player's training over a period, beside the same number of days before \
                      it. From Studio's own sessions (ChessRiddle puzzles, repertoire Practice, \
                      offline puzzles, endgames, coordinates): time, results by type of puzzle with the rating change and the \
                      reasons for failures, every note about a puzzle and every \
                      other ChessRiddle puzzle not solved, with their links, then every offline puzzle and endgame \
                      not solved, with its session. With a connected ChessRiddle \
                      account also the puzzles solved elsewhere: on the website, in the app or in \
                      Studio outside this computer's records, and apart from them the answers in finished \
                      Arenas. Use it first for a review of a week or any \
                      other period. Read a single attempt in full with practice_sessions, one \
                      made elsewhere with account_puzzle.",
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

/// Reads the tool's arguments; an error result when they are not what [`ARGUMENTS_EXPECTED`] says.
pub(crate) fn request<Z: TimeZone>(arguments: &str, zone: &Z) -> Result<OverviewRequest, String> {
    let args: OverviewArgs = coded_tool_arguments(arguments, ARGUMENTS_EXPECTED)?;
    let (Some(start), Some(end)) = (
        parse_calendar_date(&args.start_date),
        parse_calendar_date(&args.end_date),
    ) else {
        return Err(coded_invalid_arguments(
            "start_date and end_date must be valid YYYY-MM-DD dates.",
        ));
    };
    let span = (end - start).num_days();
    if !(0..=MAX_TRAINING_LOG_DAYS).contains(&span) {
        return Err(coded_invalid_arguments(&format!(
            "end_date must be on or after start_date and at most {MAX_TRAINING_LOG_DAYS} days \
             after it."
        )));
    }
    period(start, end, args.offset.unwrap_or(0) as usize, zone)
        .ok_or_else(|| coded_invalid_arguments("the calendar has no such days."))
}

/// The period from `start` to `end` with the equally long one before it, or `None` when one of
/// their days is outside the calendar.
fn period<Z: TimeZone>(
    start: NaiveDate,
    end: NaiveDate,
    offset: usize,
    zone: &Z,
) -> Option<OverviewRequest> {
    let days = (end - start).num_days() as u64;
    let before_start = start.checked_sub_days(Days::new(days + 1))?;
    Some(OverviewRequest {
        start,
        end,
        before_start,
        before_from: day_start(zone, before_start)?,
        from: day_start(zone, start)?,
        to: day_start(zone, end.succ_opt()?)?,
        offset,
    })
}

/// One page of the overview, with a tail naming the offset to go on from when more puzzles follow.
/// The first page starts with the totals. `Err` holds how many puzzles there are when the offset is
/// past them.
pub(crate) fn overview(
    request: &OverviewRequest,
    records: &PeriodRecords,
    history: &AccountHistory,
    time: &dyn Fn(i64) -> String,
) -> Result<(String, Option<String>), u32> {
    let split = records
        .attempts
        .partition_point(|attempt| attempt.row.at < request.from);
    let (before, now) = records.attempts.split_at(split);
    let kept = &records.kept_notes;
    let kept = kept.split_at(kept.partition_point(|attempt| attempt.row.at < request.from));
    let elsewhere = match history {
        AccountHistory::Read(period) => solved_elsewhere(&period.attempts, &records.attempts),
        AccountHistory::NotConnected | AccountHistory::Unreadable => Vec::new(),
    };
    // The totals count what this Studio no longer holds as solved elsewhere, the list names a
    // noted puzzle once.
    let elsewhere_unnoted = match history {
        AccountHistory::Read(period) => solved_elsewhere(
            &period.attempts,
            records.attempts.iter().chain(&records.kept_notes),
        ),
        AccountHistory::NotConnected | AccountHistory::Unreadable => Vec::new(),
    };
    let arenas: Vec<&AccountAttempt> = match history {
        AccountHistory::Read(AccountPeriod {
            arenas: Some(arenas),
            ..
        }) => arenas.answers.iter().collect(),
        _ => Vec::new(),
    };
    let now_begins = |attempts: &[&AccountAttempt]| {
        attempts.partition_point(|attempt| attempt.at < request.from)
    };
    let elsewhere_unnoted = &elsewhere_unnoted[now_begins(&elsewhere_unnoted)..];
    let elsewhere = elsewhere.split_at(now_begins(&elsewhere));
    let arenas = arenas.split_at(now_begins(&arenas));
    let puzzles = listed_puzzles(now, kept.1, elsewhere_unnoted, arenas.1);
    if request.offset > 0 && request.offset >= puzzles.len() {
        return Err(puzzles.len() as u32);
    }
    let missing = if records.notes_missing {
        format!("\n{NOTES_MISSING}")
    } else {
        String::new()
    };
    let mut text = if request.offset == 0 {
        let mut text = totals_text(
            request,
            records,
            history,
            (before, kept.0),
            (now, kept.1),
            time,
        );
        text.push_str(&elsewhere_totals(elsewhere, before, now));
        text.push_str(&arena_totals(arenas));
        text.push_str(&missing);
        text
    } else {
        format!(
            "Training from {} to {}, the listed puzzles from offset {}:{missing}",
            request.start, request.end, request.offset
        )
    };
    let max_bytes = MAX_TOOL_RESULT_BYTES - PAGE_RESERVE_BYTES;
    let mut shown = request.offset;
    let mut heading = None;
    for puzzle in &puzzles[request.offset..] {
        let mut part = String::new();
        if heading != Some(puzzle.heading()) {
            part.push_str(&format!("\n\n{}", puzzle.heading()));
        }
        part.push('\n');
        part.push_str(&match puzzle {
            ListedPuzzle::Noted(attempt, puzzle) | ListedPuzzle::Failed(attempt, puzzle) => {
                puzzle_line(attempt, puzzle, time)
            }
            ListedPuzzle::Trainer(attempt) => format!(
                "- session {}, {}: {}",
                attempt.session,
                time(attempt.row.at),
                attempt_line(attempt.surface, &attempt.row)
            ),
            ListedPuzzle::Elsewhere(attempt) | ListedPuzzle::Arena(attempt) => {
                elsewhere_line(attempt, time)
            }
        });
        if shown > request.offset && text.len() + part.len() > max_bytes {
            break;
        }
        text.push_str(&part);
        heading = Some(puzzle.heading());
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

/// A puzzle the overview names by itself.
enum ListedPuzzle<'a> {
    /// With a note, solved or not.
    Noted(&'a PeriodAttempt, &'a PracticePuzzle),
    /// Not solved, without a note.
    Failed(&'a PeriodAttempt, &'a PracticePuzzle),
    /// An offline puzzle or an endgame that was not solved; a mark names ChessRiddle puzzles only.
    Trainer(&'a PeriodAttempt),
    /// Not solved, and not among Studio's records.
    Elsewhere(&'a AccountAttempt),
    /// Not solved in an Arena.
    Arena(&'a AccountAttempt),
}

impl ListedPuzzle<'_> {
    fn heading(&self) -> &'static str {
        match self {
            Self::Noted(..) => "Puzzles with a note, oldest first:",
            Self::Failed(..) => "Puzzles not solved, without a note, oldest first:",
            Self::Trainer(_) => {
                "Offline puzzles and endgames not solved, oldest first. They have no link; name the \
                 exercise and its position in words:"
            }
            Self::Elsewhere(_) => {
                "Puzzles solved elsewhere with the account and not solved right, oldest first. \
                 They have no link and no note; read one in full with account_puzzle:"
            }
            Self::Arena(_) => {
                "Puzzles not solved in Arenas, oldest first. They have no link and no note; read \
                 one in full with account_puzzle and its arena_answer number:"
            }
        }
    }
}

/// The puzzles the overview names one by one: those with a note, then the others not solved, then
/// the offline puzzles and endgames not solved, then those not solved elsewhere and in Arenas.
fn listed_puzzles<'a>(
    now: &'a [PeriodAttempt],
    kept: &'a [PeriodAttempt],
    elsewhere: &[&'a AccountAttempt],
    arenas: &[&'a AccountAttempt],
) -> Vec<ListedPuzzle<'a>> {
    fn missed<'a, 'b>(
        attempts: &'b [&'a AccountAttempt],
    ) -> impl Iterator<Item = &'a AccountAttempt> + use<'a, 'b> {
        attempts.iter().copied().filter(|attempt| !attempt.correct)
    }
    fn recorded(
        attempts: &[PeriodAttempt],
    ) -> impl Iterator<Item = (&PeriodAttempt, &PracticePuzzle)> {
        attempts
            .iter()
            .filter_map(|attempt| Some((attempt, attempt.row.puzzle.as_ref()?)))
    }
    let mut noted: Vec<_> = recorded(now)
        .filter(|(attempt, _)| attempt.row.note.is_some())
        .chain(recorded(kept))
        .collect();
    noted.sort_by_key(|(attempt, _)| attempt.row.at);
    noted
        .into_iter()
        .map(|(attempt, puzzle)| ListedPuzzle::Noted(attempt, puzzle))
        .chain(
            recorded(now)
                .filter(|(attempt, _)| {
                    attempt.row.note.is_none() && attempt.row.result == PracticeAttemptResult::Wrong
                })
                .map(|(attempt, puzzle)| ListedPuzzle::Failed(attempt, puzzle)),
        )
        .chain(
            now.iter()
                .filter(|attempt| {
                    matches!(
                        attempt.surface,
                        PracticeSurface::OfflinePuzzles | PracticeSurface::Endgames
                    ) && attempt.row.result == PracticeAttemptResult::Wrong
                })
                .map(ListedPuzzle::Trainer),
        )
        .chain(missed(elsewhere).map(ListedPuzzle::Elsewhere))
        .chain(missed(arenas).map(ListedPuzzle::Arena))
        .collect()
}

fn elsewhere_line(attempt: &AccountAttempt, time: &dyn Fn(i64) -> String) -> String {
    let rating = attempt
        .puzzle_rating
        .map_or_else(String::new, |rating| format!(", rating {rating}"));
    let place = place_text(attempt.place);
    let (name, setting) = match attempt.mode {
        AnswerMode::Training => ("attempt", place.to_owned()),
        AnswerMode::Duel => ("attempt", format!("{place} in a rated Duel")),
        AnswerMode::Arena => ("arena answer", "in an Arena".to_owned()),
    };
    format!(
        "- puzzle #{} ({name} {}), {}, {setting}, {}{rating}, not solved, reason: {}",
        attempt.puzzle,
        attempt.id,
        time(attempt.at),
        kind_text(attempt.kind),
        PuzzleReason::of_account(attempt).label()
    )
}

fn puzzle_line(
    attempt: &PeriodAttempt,
    puzzle: &PracticePuzzle,
    time: &dyn Fn(i64) -> String,
) -> String {
    let row = &attempt.row;
    let number = puzzle_id(&row.exercise).map_or_else(String::new, |id| format!(" #{id}"));
    let link = if attempt.linked {
        format!(
            " [[{PUZZLE_MARK_PREFIX}{}:{}]]",
            attempt.session, row.number
        )
    } else {
        String::new()
    };
    let mut line = format!(
        "- puzzle{number}{link}, {}, {}",
        time(row.at),
        listed_puzzle_text(row, puzzle)
    );
    if let Some(note) = &row.note {
        line.push_str(&format!("; {}", note_text(note)));
    }
    line
}

/// What a listed puzzle was and how it went: its type and rating, the result with its reason, the
/// right move and the estimate.
pub(crate) fn listed_puzzle_text(row: &AttemptRow, puzzle: &PracticePuzzle) -> String {
    let mut text = format!(
        "{}, rating {}, ",
        kind_text(puzzle.kind),
        puzzle.verdict.puzzle_rating.round(),
    );
    let verdict = row.verdict.as_ref();
    if row.result == PracticeAttemptResult::Right {
        text.push_str("solved");
        if row.hint {
            text.push_str(" with a hint");
        }
    } else {
        text.push_str(&format!(
            "not solved, {}",
            reason_text(
                &row.fen,
                puzzle,
                row.solution_shown,
                verdict.and_then(|verdict| verdict.incorrect_move.as_deref()),
            )
        ));
        if let Some(correct) = verdict.and_then(|verdict| verdict.correct_move.as_deref()) {
            text.push_str(&format!(", right move {correct}"));
        }
    }
    if let Some(evaluation) = &puzzle.verdict.evaluation {
        text.push_str(&format!("; {}", evaluation_text(evaluation)));
    }
    text
}

/// The totals of the period beside the one before it.
fn totals_text(
    request: &OverviewRequest,
    records: &PeriodRecords,
    history: &AccountHistory,
    (before, kept_before): (&[PeriodAttempt], &[PeriodAttempt]),
    (now, kept_now): (&[PeriodAttempt], &[PeriodAttempt]),
    time: &dyn Fn(i64) -> String,
) -> String {
    let days = (request.end - request.start).num_days() + 1;
    let mut text = format!(
        "Training from {} to {} ({days} days), beside the {days} days from {} on. Not in it: \
         offline puzzles and endgames from before Studio kept them, coordinates rounds played \
         outside this Studio, Riddle Streak, unrated Duels, and Arenas that are not over yet.\n{}",
        request.start,
        request.end,
        request.before_start,
        history_text(history, request, time)
    );
    match records.first_record {
        None => text.push_str("\nNo training is recorded in this Studio yet."),
        Some(first) if first > request.before_from => text.push_str(&format!(
            "\nThis Studio's records begin at {}. What the player trained in it before that is not \
             known, so do not read it as no training.",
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
    let kept = kept_before.len() + kept_now.len();
    if kept > 0 {
        text.push_str(&format!(
            "\n{kept} of the puzzles with a note are from sessions this Studio no longer keeps. \
             Their notes and kinds of mistakes are here, but they are in none of this Studio's \
             totals.",
        ));
    }
    for (surface, name) in [
        (PracticeSurface::Chessriddle, "ChessRiddle Training"),
        (PracticeSurface::Practice, "Repertoire practice"),
        (PracticeSurface::Coordinates, "Coordinates trainer"),
        (PracticeSurface::OfflinePuzzles, "Offline puzzles"),
        (PracticeSurface::Endgames, "Endgame trainer"),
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
    let recorded = records
        .attempts
        .iter()
        .filter_map(|attempt| Some(attempt.row.puzzle.as_ref()?.kind));
    for kind in kinds_of(recorded) {
        if let Some(line) = both(before, now, |part| kind_totals(kind, part)) {
            text.push_str(&format!("\n\nPuzzle type {}{line}", kind_text(kind)));
            let count = |part| judged(kind, part).count();
            text.push_str(&too_few(count(before), count(now)).unwrap_or_default());
        }
    }
    let mistakes = [(now, kept_now), (before, kept_before)]
        .map(|(stored, kept)| named_mistakes(stored.iter().chain(kept)));
    if let Some(line) = beside(mistakes) {
        text.push_str(&format!("\n\nKinds of mistakes named in the notes{line}"));
    }
    text
}

/// What the account adds to the overview, and what is missing without it.
fn history_text(
    history: &AccountHistory,
    request: &OverviewRequest,
    time: &dyn Fn(i64) -> String,
) -> String {
    let period = match history {
        AccountHistory::NotConnected => {
            return "No ChessRiddle account is connected, so puzzles solved on the website, in the \
                    app, in Arenas or in Studio outside this computer's records are not in it."
                .to_owned()
        }
        AccountHistory::Unreadable => {
            return "The player's ChessRiddle account could not be read just now. Puzzles solved on \
                    the website, in the app, in Arenas or in Studio outside this computer's \
                    records are therefore missing: \
                    tell the player so, and do not read these figures as their whole training."
                .to_owned()
        }
        AccountHistory::Read(period) => period,
    };
    let mut text =
        "Puzzles solved elsewhere with the player's ChessRiddle account (on the website, \
                    in the app or in Studio outside this computer's records) are in it, apart from \
                    this Studio's own records. Those from Studio may have been solved on another \
                    computer, or here before Studio kept records or longer ago than it keeps \
                    them: do not say which."
            .to_owned();
    let mut missing = |name: &str, read: &[AccountAttempt], truncated: bool, skipped: usize| {
        if truncated {
            let from = read.first().map_or_else(
                || request.before_start.to_string(),
                |attempt| time(attempt.at),
            );
            text.push_str(&format!(
                " The account has more {name} than one read holds: those before {from} are missing."
            ));
        }
        if skipped > 0 {
            text.push_str(&format!(
                " {skipped} {name} of the account are of a kind this version of Studio cannot read \
                 and are missing."
            ));
        }
    };
    missing(
        "attempts",
        &period.attempts,
        period.truncated,
        period.skipped,
    );
    match &period.arenas {
        Some(arenas) => {
            missing(
                "Arena answers",
                &arenas.answers,
                arenas.truncated,
                arenas.skipped,
            );
            text.push_str(
                " The player's answers in finished Arenas stand apart from all training.",
            );
        }
        None => text.push_str(
            " The player's answers in Arenas could not be read and are missing: say so when they \
             matter for the answer.",
        ),
    }
    text
}

/// Judged puzzles in plain numbers, from whichever side they are known.
#[derive(Clone, Copy, Default)]
struct Judged {
    count: usize,
    right: usize,
    /// The settled rated ones and what they changed.
    rated: usize,
    change: f64,
}

impl Judged {
    fn add(mut self, right: bool, change: Option<f64>) -> Self {
        self.count += 1;
        self.right += usize::from(right);
        if let Some(change) = change {
            self.rated += 1;
            self.change += change;
        }
        self
    }

    fn here(kind: TrainingPuzzleType, part: &[PeriodAttempt]) -> Self {
        judged(kind, part).fold(Self::default(), |sum, (attempt, puzzle)| {
            let verdict = &puzzle.verdict;
            sum.add(
                attempt.row.result == PracticeAttemptResult::Right,
                (verdict.rated && !verdict.rating_pending).then_some(verdict.rating_change),
            )
        })
    }

    fn elsewhere<'a>(attempts: impl IntoIterator<Item = &'a AccountAttempt>) -> Self {
        attempts.into_iter().fold(Self::default(), |sum, attempt| {
            sum.add(attempt.correct, attempt.rating_change.map(f64::from))
        })
    }

    fn with(self, other: Self) -> Self {
        Self {
            count: self.count + other.count,
            right: self.right + other.right,
            rated: self.rated + other.rated,
            change: self.change + other.change,
        }
    }

    /// `None` without a judged puzzle.
    fn text(self) -> Option<String> {
        if self.count == 0 {
            return None;
        }
        let mut text = format!(
            "{} judged, {} solved ({}%)",
            self.count,
            self.right,
            (self.right * 100 + self.count / 2) / self.count
        );
        if self.rated > 0 {
            text.push_str(&format!(
                ", rating change {:+.0} over {} rated ones",
                self.change, self.rated
            ));
        }
        Some(text)
    }
}

/// The note under a comparison of two periods that is built on too few puzzles.
fn too_few(before: usize, now: usize) -> Option<String> {
    (before.min(now) < MIN_COMPARED_PUZZLES).then(|| {
        format!(
            "\n- Fewer than {MIN_COMPARED_PUZZLES} puzzles in one of the periods: too few to call a \
             difference an improvement or a decline."
        )
    })
}

/// The totals of the puzzles solved elsewhere, and per type together with this Studio's; empty
/// when there are none.
fn elsewhere_totals(
    (before, now): (&[&AccountAttempt], &[&AccountAttempt]),
    here_before: &[PeriodAttempt],
    here_now: &[PeriodAttempt],
) -> String {
    let Some(all) = both(before, now, places_text) else {
        return String::new();
    };
    let mut text = format!("\n\nChessRiddle puzzles solved elsewhere with the account{all}");
    for kind in kinds_of(before.iter().chain(now).map(|attempt| attempt.kind)) {
        let of_kind = |part: &[&AccountAttempt]| {
            Judged::elsewhere(part.iter().copied().filter(|attempt| attempt.kind == kind))
        };
        let name = kind_text(kind);
        if let Some(line) = both(before, now, |part| elsewhere_kind(kind, part)) {
            text.push_str(&format!("\n\nPuzzle type {name}, solved elsewhere{line}"));
        }
        let (here_before, here_now) = (
            Judged::here(kind, here_before),
            Judged::here(kind, here_now),
        );
        let (all_before, all_now) = (
            here_before.with(of_kind(before)),
            here_now.with(of_kind(now)),
        );
        if here_before.count + here_now.count > 0 {
            let period = |sum: Judged| sum.text().unwrap_or_else(|| "none".to_owned());
            text.push_str(&format!(
                "\n\nPuzzle type {name}, this Studio and elsewhere together\n- This period: {}.\n- \
                 Before: {}.",
                period(all_now),
                period(all_before)
            ));
        }
        text.push_str(&too_few(all_before.count, all_now.count).unwrap_or_default());
    }
    text
}

/// The totals of the Arenas, which are in no other total: a competition against the clock says
/// something else than training. Empty when there are none.
fn arena_totals((before, now): (&[&AccountAttempt], &[&AccountAttempt])) -> String {
    let Some(all) = both(before, now, |part| Some(format!("{}.", timed_text(part)?))) else {
        return String::new();
    };
    let mut text = format!(
        "\n\nArenas, the timed competitions of chessriddle.com (unrated, and in none of the totals \
         above){all}"
    );
    for kind in kinds_of(before.iter().chain(now).map(|attempt| attempt.kind)) {
        let name = kind_text(kind);
        if let Some(line) = both(before, now, |part| elsewhere_kind(kind, part)) {
            text.push_str(&format!("\n\nPuzzle type {name}, in Arenas{line}"));
        }
        let count =
            |part: &[&AccountAttempt]| part.iter().filter(|attempt| attempt.kind == kind).count();
        text.push_str(&too_few(count(before), count(now)).unwrap_or_default());
    }
    text
}

/// Each type of puzzle once, in the order they come up.
fn kinds_of(all: impl IntoIterator<Item = TrainingPuzzleType>) -> Vec<TrainingPuzzleType> {
    let mut kinds = Vec::new();
    for kind in all {
        if !kinds.contains(&kind) {
            kinds.push(kind);
        }
    }
    kinds
}

/// What was solved, and in what time.
fn timed_text(part: &[&AccountAttempt]) -> Option<String> {
    let sum = Judged::elsewhere(part.iter().copied()).text()?;
    let active_ms = part
        .iter()
        .map(|attempt| attempt.time_ms.min(MAX_ACTIVE_GAP_MS))
        .sum();
    Some(format!("{sum}, about {} min", active_minutes(active_ms)))
}

/// How many puzzles were solved where, and in what time, and how many of them in Duels.
fn places_text(part: &[&AccountAttempt]) -> Option<String> {
    let timed = timed_text(part)?;
    let places: Vec<String> = [
        AttemptPlace::Website,
        AttemptPlace::App,
        AttemptPlace::Studio,
        AttemptPlace::Unknown,
    ]
    .into_iter()
    .filter_map(|place| {
        let count = part.iter().filter(|attempt| attempt.place == place).count();
        (count > 0).then(|| format!("{count} {}", place_text(place)))
    })
    .collect();
    let duels = Judged::elsewhere(
        part.iter()
            .copied()
            .filter(|attempt| attempt.mode == AnswerMode::Duel),
    )
    .text()
    .map_or_else(String::new, |duels| {
        format!("; of these in rated Duels: {duels}")
    });
    Some(format!("{timed}; {}{duels}.", places.join(", ")))
}

/// One type of puzzle solved elsewhere, with the reasons and the average rating.
fn elsewhere_kind(kind: TrainingPuzzleType, part: &[&AccountAttempt]) -> Option<String> {
    let of_kind = || {
        part.iter()
            .copied()
            .filter(move |attempt| attempt.kind == kind)
    };
    let mut text = Judged::elsewhere(of_kind()).text()?;
    let reasons = reason_counts(
        of_kind()
            .filter(|attempt| !attempt.correct)
            .map(PuzzleReason::of_account),
    );
    if let Some(reasons) = reasons {
        text.push_str(&format!("; not right: {reasons}"));
    }
    let ratings: Vec<i64> = of_kind()
        .filter_map(|attempt| attempt.puzzle_rating.map(i64::from))
        .collect();
    if !ratings.is_empty() {
        text.push_str(&format!(
            "; average puzzle rating {}",
            ratings.iter().sum::<i64>() / ratings.len() as i64
        ));
    }
    Some(format!("{text}."))
}

/// What `part` says about both periods; `None` when it says nothing about either.
fn both<T>(before: &[T], now: &[T], part: impl Fn(&[T]) -> Option<String>) -> Option<String> {
    beside([part(now), part(before)])
}

/// The period's part and the one of the period before it; `None` without either.
fn beside([now, before]: [Option<String>; 2]) -> Option<String> {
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
            "; {unrecorded} of them stored without details, so they are in no type and no \
             list below"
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
    let text = Judged::here(kind, part).text()?;
    Some(format!("{text}. {}", totals.text()))
}

/// How often the notes name each kind of mistake, the most frequent first.
fn named_mistakes<'a>(part: impl Iterator<Item = &'a PeriodAttempt>) -> Option<String> {
    let named = part.filter_map(|attempt| attempt.row.note.as_ref()?.category.as_deref());
    most_frequent(named, MAX_MISTAKE_CATEGORIES).map(|names| format!("{names}."))
}

#[cfg(test)]
mod tests;
