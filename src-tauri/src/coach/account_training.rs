//! The account's ChessRiddle puzzles in the Coach's look-ups: what the player solved on the
//! website, in the app or in Studio outside this computer's records, and their answers in finished
//! Arenas.
//!
//! `training_overview` adds the attempts this Studio has no record of to the ones it has, and
//! `account_puzzle` reads one of them in full. Nothing is stored here: the server holds the
//! attempts, and a turn keeps what it read for one period, so that the pages of an overview do
//! not shift.

use std::{
    collections::HashMap,
    sync::{Arc, OnceLock},
    time::Duration,
};

use serde::Deserialize;
use serde_json::json;
use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;

use super::{
    backend::ToolSpec,
    error::CoachError,
    personal_tools::{bound_tool_result, coded_error_result},
    practice_sessions::{
        puzzle_line, AttemptRow, PeriodAttempt, PracticeAttemptResult, PracticeSurface,
        PracticeVerdict,
    },
    puzzle_records::{puzzle_id, PracticeOpening, PracticePuzzle},
    tool_result::{coded_invalid_arguments, coded_tool_arguments},
};
use crate::{
    chessriddle::{AccountError, AccountOwner},
    chessriddle_training::{
        history::{
            AccountAttempt, AccountPeriod, AnswerMode, AttemptPlace, AttemptReview, StoredAnswer,
        },
        TrainingPuzzleType,
    },
};

pub(crate) const ACCOUNT_PUZZLE: &str = "account_puzzle";

/// The account's owner serves one request at a time, so another one can hold the answer back.
const ACCOUNT_WAIT: Duration = Duration::from_secs(15);
/// How far the two clocks may be apart for one attempt: a day, for a computer set wrong.
const SAME_ATTEMPT_MS: i64 = 24 * 60 * 60 * 1000;

pub(crate) fn tool_spec() -> ToolSpec {
    ToolSpec {
        name: ACCOUNT_PUZZLE,
        description: "One ChessRiddle puzzle the player solved elsewhere with the connected \
                      account (on the website, in the app or in Studio outside this computer's \
                      records) or answered in an Arena, in full: the position, every submitted \
                      move with its side lines or the estimate \
                      beside the engine's value, why it failed, the right move, the solution and \
                      the ratings. Use it for the few puzzles worth a closer look, with the \
                      number training_overview gives: either attempt or arena_answer, never both.",
        parameters: json!({
            "type": "object",
            "properties": {
                "attempt": { "type": "integer", "description": "The attempt number from training_overview." },
                "arena_answer": { "type": "integer", "description": "The Arena answer number from training_overview." }
            },
            "additionalProperties": false
        }),
    }
}

/// What the account says about a period.
#[derive(Debug, PartialEq)]
pub(crate) enum AccountHistory {
    NotConnected,
    /// Offline, an older server, a connection that ended, or no answer in time.
    Unreadable,
    Read(AccountPeriod),
}

/// The account's attempts for one personal turn.
pub(crate) struct AccountTraining {
    account: Option<Arc<OnceLock<AccountOwner>>>,
    turn_id: String,
    cancellation: CancellationToken,
    /// What was read, or that it could not be read, by the bounds of the period.
    periods: Mutex<HashMap<(i64, i64), Arc<AccountHistory>>>,
}

impl AccountTraining {
    pub(crate) fn new(
        account: Option<Arc<OnceLock<AccountOwner>>>,
        turn_id: String,
        cancellation: CancellationToken,
    ) -> Self {
        Self {
            account,
            turn_id,
            cancellation,
            periods: Mutex::default(),
        }
    }

    /// The account's attempts from `from` up to but without `to`, read once per turn.
    pub(crate) async fn history(
        &self,
        from: i64,
        to: i64,
    ) -> Result<Arc<AccountHistory>, CoachError> {
        let mut periods = self.periods.lock().await;
        if let Some(history) = periods.get(&(from, to)) {
            return Ok(Arc::clone(history));
        }
        let read = self
            .ask(&format!("period {from}..{to}"), |owner| async move {
                owner.attempts_of_period(from, to).await
            })
            .await?;
        let history = Arc::new(match read {
            Ok(period) => AccountHistory::Read(period),
            Err(AccountError::NotConnected) => AccountHistory::NotConnected,
            Err(_) => AccountHistory::Unreadable,
        });
        periods.insert((from, to), Arc::clone(&history));
        Ok(history)
    }

    /// `account_puzzle`.
    pub(crate) async fn run_puzzle(
        &self,
        arguments: &str,
        time: fn(i64) -> String,
    ) -> Result<String, CoachError> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Args {
            #[serde(default)]
            attempt: Option<i32>,
            #[serde(default)]
            arena_answer: Option<i32>,
        }
        const EXPECTED: &str = "expected { attempt: an attempt number } or { arena_answer: an \
                                Arena answer number }, both from training_overview.";
        let answer = match coded_tool_arguments::<Args>(arguments, EXPECTED) {
            Ok(Args {
                attempt: Some(id),
                arena_answer: None,
            }) if id > 0 => StoredAnswer::Attempt(id),
            Ok(Args {
                attempt: None,
                arena_answer: Some(id),
            }) if id > 0 => StoredAnswer::Arena(id),
            Ok(_) => return Ok(coded_invalid_arguments(EXPECTED)),
            Err(refusal) => return Ok(refusal),
        };
        let read = self
            .ask(&format!("{answer:?}"), |owner| async move {
                owner.answer_review(answer).await
            })
            .await?;
        Ok(match read {
            Ok(review) => {
                bound_tool_result("account_puzzle_result", &review_text(answer, review, &time))
            }
            Err(AccountError::NotFound) => coded_error_result(
                "notFound",
                "The account has no answer with this number that can be read.",
            ),
            Err(AccountError::NotConnected) => coded_error_result(
                "notConnected",
                "No ChessRiddle account is connected in Studio.",
            ),
            Err(_) => coded_error_result(
                "unavailable",
                "Studio could not read this answer from the ChessRiddle account just now.",
            ),
        })
    }

    /// Asks the account's owner and waits at most [`ACCOUNT_WAIT`]. Only a cancelled turn is an
    /// error of the turn; everything else is the account's answer. `what` names the read in the
    /// log.
    async fn ask<T, F>(
        &self,
        what: &str,
        request: impl FnOnce(AccountOwner) -> F,
    ) -> Result<Result<T, AccountError>, CoachError>
    where
        F: std::future::Future<Output = Result<T, AccountError>>,
    {
        let Some(owner) = self.account.as_ref().and_then(|owner| owner.get()) else {
            return Ok(Err(AccountError::Unavailable));
        };
        let answer = tokio::select! {
            biased;
            () = self.cancellation.cancelled() => return Err(CoachError::Cancelled),
            answer = tokio::time::timeout(ACCOUNT_WAIT, request(owner.clone())) => answer,
        };
        // Out of time, the owner is still busy with this request or an earlier one.
        let answer = answer.unwrap_or(Err(AccountError::Busy));
        if let Err(error) = &answer {
            if !matches!(error, AccountError::NotConnected | AccountError::NotFound) {
                log::warn!(
                    "personal_coach: {what} of the account not read (turn_id={}): {error:?}",
                    self.turn_id
                );
            }
        }
        Ok(answer)
    }
}

/// The account's attempts this Studio has no record of, oldest first.
///
/// Studio's attempts reach the server from every computer alike, so one made here is recognised by
/// its record: the same puzzle, judged at nearly the same time. The closest pairs go first, so a
/// puzzle solved here in one week and on another computer in the next keeps both attempts.
pub(crate) fn solved_elsewhere<'a, 'b>(
    account: &'a [AccountAttempt],
    records: impl IntoIterator<Item = &'b PeriodAttempt>,
) -> Vec<&'a AccountAttempt> {
    let mut here: HashMap<i32, Vec<(usize, i64)>> = HashMap::new();
    let records: Vec<_> = records.into_iter().collect();
    for (index, record) in records.iter().enumerate() {
        let judged = matches!(
            record.row.result,
            PracticeAttemptResult::Right | PracticeAttemptResult::Wrong
        );
        if record.surface == PracticeSurface::Chessriddle && judged {
            if let Some(puzzle) = puzzle_id(&record.row.exercise) {
                here.entry(puzzle).or_default().push((index, record.row.at));
            }
        }
    }
    let mut pairs: Vec<(i64, usize, usize)> = Vec::new();
    for (index, attempt) in account.iter().enumerate() {
        if attempt.place != AttemptPlace::Studio {
            continue;
        }
        for (record, at) in here.get(&attempt.puzzle).into_iter().flatten() {
            let apart = (attempt.at - at).abs();
            if apart <= SAME_ATTEMPT_MS {
                pairs.push((apart, index, *record));
            }
        }
    }
    pairs.sort_unstable();
    let mut matched = vec![false; account.len()];
    let mut used = vec![false; records.len()];
    for (_, index, record) in pairs {
        if !matched[index] && !used[record] {
            matched[index] = true;
            used[record] = true;
        }
    }
    account
        .iter()
        .zip(matched)
        .filter_map(|(attempt, matched)| (!matched).then_some(attempt))
        .collect()
}

/// Where an attempt of [`solved_elsewhere`] was made. One from Studio may be from another computer,
/// or from here before Studio kept records or longer ago than it keeps them: nothing tells which.
pub(crate) fn place_text(place: AttemptPlace) -> &'static str {
    match place {
        AttemptPlace::Website => "on the website",
        AttemptPlace::App => "in the app",
        AttemptPlace::Studio => "in Studio outside this computer's records",
        AttemptPlace::Unknown => "place not known",
    }
}

/// One attempt or Arena answer in the words of a recorded attempt.
fn review_text(
    answer: StoredAnswer,
    review: AttemptReview,
    time: &dyn Fn(i64) -> String,
) -> String {
    let result = if review.verdict.is_correct {
        PracticeAttemptResult::Right
    } else {
        PracticeAttemptResult::Wrong
    };
    let name = match answer {
        StoredAnswer::Attempt(id) if review.mode == AnswerMode::Duel => {
            format!("Attempt {id}, in a rated Duel")
        }
        StoredAnswer::Attempt(id) => format!("Attempt {id}"),
        StoredAnswer::Arena(id) => format!("Arena answer {id}"),
    };
    let mut line = format!(
        "{name}, puzzle #{}, {} [{}]",
        review.puzzle,
        time(review.at),
        result.key()
    );
    // The engine's value of an old attempt may be gone; the estimate is still the player's.
    let lone_guess = review.guess.filter(|_| review.verdict.evaluation.is_none());
    let row = AttemptRow {
        number: 1,
        exercise: format!("account#{}", review.puzzle),
        fen: review.fen,
        result,
        expected: None,
        moves: Vec::new(),
        retries: 0,
        hint: false,
        solution_shown: review.solution_shown,
        response_ms: review.time_ms.unwrap_or(0),
        at: review.at,
        verdict: Some(PracticeVerdict {
            correct: review.verdict.is_correct,
            rating_change: review.rating_change,
            shown_line: review.solution,
            incorrect_move: review.wrong_move,
            correct_move: review.right_move,
        }),
        puzzle: None,
        note: None,
        round: None,
        line: None,
    };
    let puzzle = PracticePuzzle {
        kind: review.kind,
        classified_as: review.classified_as,
        difficulty: None,
        player_rating_before: review.player_rating_before,
        tree: review.tree,
        verdict: review.verdict,
        pre_moves: None,
        announced: None,
        revealed: false,
        opening: review
            .game
            .filter(|_| review.kind == TrainingPuzzleType::OpeningBlunder)
            .map(|game| PracticeOpening {
                game,
                selected_ply: review.selected_ply,
            }),
    };
    puzzle_line(&mut line, &row, &puzzle);
    if let Some(guess) = lone_guess {
        line.push_str(&format!(
            "; estimated {guess:+.1} (pawns, + is better for White); the engine's value of that \
             time is not stored"
        ));
    }
    line
}

#[cfg(test)]
pub(crate) mod tests;
