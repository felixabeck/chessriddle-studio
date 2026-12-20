//! The samples are answers of the ChessRiddle server's own serializers (2026-12-19, those of Arenas
//! 2026-12-20).

use serde_json::{json, Value};

use super::*;

pub(crate) const PERIOD: &str =
    include_str!("../../chessriddle_training_samples/attempts_of_period.json");
pub(crate) const TACTIC: &str =
    include_str!("../../chessriddle_training_samples/attempt_review_tactic.json");
pub(crate) const TACTIC_BARE: &str =
    include_str!("../../chessriddle_training_samples/attempt_review_tactic_bare.json");
pub(crate) const TACTIC_SHOWN: &str =
    include_str!("../../chessriddle_training_samples/attempt_review_tactic_shown.json");
pub(crate) const TACTIC_SHORT: &str =
    include_str!("../../chessriddle_training_samples/attempt_review_tactic_short.json");
pub(crate) const EVALUATION: &str =
    include_str!("../../chessriddle_training_samples/attempt_review_evaluation.json");
pub(crate) const OPENING: &str =
    include_str!("../../chessriddle_training_samples/attempt_review_opening.json");

pub(crate) const ARENA_TACTIC: &str =
    include_str!("../../chessriddle_training_samples/arena_answer_tactic.json");
pub(crate) const ARENA_EVALUATION: &str =
    include_str!("../../chessriddle_training_samples/arena_answer_evaluation.json");

/// `sample` after `change`.
pub(crate) fn changed(sample: &str, change: impl FnOnce(&mut Value)) -> String {
    let mut value = serde_json::from_str(sample).unwrap();
    change(&mut value);
    value.to_string()
}

fn read(sample: &str) -> AttemptReview {
    review(StoredAnswer::Attempt(7), sample.as_bytes()).unwrap()
}

fn read_arena(sample: &str) -> Result<AttemptReview, AccountError> {
    review(StoredAnswer::Arena(7), sample.as_bytes())
}

#[test]
fn a_period_is_read_oldest_first() {
    let period = period(PERIOD.as_bytes()).unwrap();
    assert!(!period.truncated);
    assert_eq!(period.skipped, 0);
    assert!(period.attempts.is_sorted_by_key(|attempt| attempt.at));
    let first = &period.attempts[0];
    assert_eq!(
        first,
        &AccountAttempt {
            id: first.id,
            puzzle: first.puzzle,
            kind: TrainingPuzzleType::Tactic,
            at: 1_765_792_800_000,
            correct: false,
            solution_shown: false,
            rating_change: Some(-8),
            time_ms: 15_000,
            puzzle_rating: Some(1712),
            reject_code: Some("player_move_not_best".into()),
            wrong_half_move: Some(3),
            place: AttemptPlace::App,
            mode: AnswerMode::Training,
        }
    );
    let modes: Vec<_> = period.attempts.iter().map(|attempt| attempt.mode).collect();
    assert_eq!(modes[..5], [AnswerMode::Training; 5]);
    assert_eq!(modes[5], AnswerMode::Duel);
    let places: Vec<_> = period
        .attempts
        .iter()
        .map(|attempt| attempt.place)
        .collect();
    assert_eq!(
        places,
        [
            AttemptPlace::App,
            AttemptPlace::Unknown,
            AttemptPlace::Website,
            AttemptPlace::Website,
            AttemptPlace::App,
            AttemptPlace::Website,
        ]
    );
    // Unrated, and rated but not settled yet.
    assert_eq!(period.attempts[1].rating_change, None);
    assert_eq!(period.attempts[3].rating_change, None);
}

#[test]
fn the_answers_in_arenas_stand_apart() {
    let arenas = period(PERIOD.as_bytes()).unwrap().arenas.unwrap();
    assert_eq!((arenas.truncated, arenas.skipped), (false, 0));
    let [solved, missed] = &arenas.answers[..] else {
        panic!("{arenas:?}")
    };
    assert!(solved.correct && solved.at < missed.at);
    assert_eq!(
        missed,
        &AccountAttempt {
            id: missed.id,
            puzzle: missed.puzzle,
            kind: TrainingPuzzleType::Tactic,
            at: 1_765_793_220_000,
            correct: false,
            solution_shown: false,
            rating_change: None,
            time_ms: 20_000,
            puzzle_rating: Some(1650),
            reject_code: Some("player_move_not_best".into()),
            wrong_half_move: Some(3),
            place: AttemptPlace::Unknown,
            mode: AnswerMode::Arena,
        }
    );

    let later = changed(PERIOD, |period| {
        period["arena_answers"][0]["puzzle_type"] = json!("ENDGAME");
        period["arena_answers"][1]["time_taken_ms"] = json!(-1);
        period["arena_answers"][1]["wrong_half_move"] = json!(0);
        period["arena_answers_truncated"] = json!(true);
    });
    let later = period(later.as_bytes()).unwrap();
    assert_eq!((later.skipped, later.truncated), (0, false));
    let arenas = later.arenas.unwrap();
    assert_eq!((arenas.answers.len(), arenas.skipped), (1, 1));
    assert!(arenas.truncated);
    let left = &arenas.answers[0];
    assert_eq!((left.time_ms, left.wrong_half_move), (0, None));
}

#[test]
fn a_server_without_arenas_and_origins_is_still_read() {
    let old = changed(PERIOD, |period| {
        let period = period.as_object_mut().unwrap();
        period.remove("arena_answers");
        period.remove("arena_answers_truncated");
        for attempt in period["attempts"].as_array_mut().unwrap() {
            attempt.as_object_mut().unwrap().remove("origin");
        }
    });
    let old = period(old.as_bytes()).unwrap();
    assert_eq!((old.attempts.len(), old.skipped, old.arenas), (6, 0, None));
    assert!(old
        .attempts
        .iter()
        .all(|attempt| attempt.mode == AnswerMode::Training));
}

#[test]
fn an_answer_in_an_arena_reads_like_an_attempt() {
    let review = read_arena(ARENA_TACTIC).unwrap();
    assert_eq!(review.kind, TrainingPuzzleType::Tactic);
    assert_eq!(
        (review.at, review.time_ms),
        (1_765_793_220_000, Some(20_000))
    );
    assert_eq!(review.wrong_move.as_deref(), Some("Nxe4"));
    assert_eq!(review.right_move.as_deref(), Some("d5"));
    assert_eq!(review.solution, ["Nf6", "Ng5", "d5", "exd5", "Na5"]);
    assert_eq!(review.verdict.puzzle_rating, 1650.0);
    assert_eq!((review.rating_change, review.verdict.rated), (None, false));
    assert_eq!(review.mode, AnswerMode::Arena);
    assert!(!review.verdict.is_correct && !review.solution_shown);

    let review = read_arena(ARENA_EVALUATION).unwrap();
    assert!(review.verdict.is_correct);
    assert_eq!(review.guess, Some(1.5));
    assert_eq!(review.verdict.evaluation.unwrap().actual, 1.79);

    // Without a verdict there is nothing to tell, and the two answers are not each other's.
    for sample in [
        changed(ARENA_TACTIC, |review| review["result"] = json!(null)),
        changed(ARENA_TACTIC, |review| review["answered_at"] = json!(null)),
        TACTIC.to_owned(),
    ] {
        assert_eq!(read_arena(&sample), Err(AccountError::Server));
    }
}

#[test]
fn a_review_tells_a_rated_duel() {
    let duel = changed(TACTIC, |review| review["origin"] = json!("duel_serve"));
    assert_eq!(read(&duel).mode, AnswerMode::Duel);
    assert_eq!(read(TACTIC).mode, AnswerMode::Training);
}

#[test]
fn an_attempt_of_a_later_server_is_skipped_and_counted() {
    let sample = changed(PERIOD, |period| {
        period["later"] = json!(1);
        period["attempts"][0]["later"] = json!({});
        period["attempts"][1]["puzzle_type"] = json!("ENDGAME");
        period["attempts"][2]["created_at"] = json!(null);
        period["attempts"][3]["client_surface"] = json!("watch");
        period["attempts"][4]["client_surface"] = json!("desktop");
        period["truncated"] = json!(true);
    });
    let read = period(sample.as_bytes()).unwrap();
    // Oldest first: the untouched app, row 4 as "desktop", row 3 as "watch", and the untouched first.
    let places: Vec<_> = read.attempts.iter().map(|attempt| attempt.place).collect();
    assert_eq!(places[1..3], [AttemptPlace::Studio, AttemptPlace::Unknown]);
    assert_eq!((read.attempts.len(), read.skipped), (4, 2));
    assert!(read.truncated);
    assert!(period(b"[]").is_err());
}

#[test]
fn a_period_asks_in_utc() {
    assert_eq!(
        period_query(1_765_756_800_000, 1_765_756_800_001),
        Some([
            ("since", "2025-12-15T00:00:00.000Z".to_owned()),
            ("until", "2025-12-15T00:00:00.001Z".to_owned()),
        ])
    );
    assert_eq!(period_query(i64::MAX, 0), None);
}

#[test]
fn a_wrong_move_is_named_where_it_was_played() {
    let review = read(TACTIC);
    assert_eq!(review.kind, TrainingPuzzleType::Tactic);
    // After the opponent's entrance move.
    assert_eq!(
        review.fen,
        "r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3"
    );
    assert_eq!(review.tree.children.len(), 2);
    assert_eq!(review.wrong_move.as_deref(), Some("Nxe4"));
    assert_eq!(review.right_move.as_deref(), Some("d5"));
    assert_eq!(review.solution, ["Nf6", "Ng5", "d5", "exd5", "Na5"]);
    assert_eq!(review.rating_change, Some(-8));
    assert_eq!(review.player_rating_before, Some(1500.0));
    assert_eq!(review.verdict.puzzle_rating, 1712.0);
    assert_eq!(
        review.verdict.feedback,
        TrainingFeedback::PlayerMoveNotBest { san: "Nxe4".into() }
    );

    let first = read(&changed(TACTIC, |review| {
        review["result"]["incorrect_move_path"] = json!([-1]);
        review["result"]["correct_move_uci"] = json!("f8c5");
    }));
    assert_eq!(first.wrong_move.as_deref(), Some("Nf6"));
    assert_eq!(first.right_move.as_deref(), Some("Bc5"));

    // A path that leads nowhere names no move.
    for path in [json!([]), json!([7]), json!([0, 0, 0]), json!("x")] {
        let review = read(&changed(TACTIC, |review| {
            review["result"]["incorrect_move_path"] = path;
        }));
        assert_eq!((review.wrong_move, review.right_move), (None, None));
    }
}

#[test]
fn what_an_old_attempt_does_not_hold_stays_absent() {
    let bare = read(TACTIC_BARE);
    assert!(bare.tree.r#move.is_empty());
    assert_eq!(bare.rating_change, None);
    assert_eq!(bare.player_rating_before, None);
    assert_eq!(bare.verdict.feedback, TrainingFeedback::Incorrect);

    // The answer itself may be missing, or single numbers of it.
    let none = read(&changed(TACTIC, |review| {
        review["result"] = json!(null);
        review["submission"] = json!(null);
    }));
    assert_eq!(none.time_ms, None);
    assert_eq!(none.solution, ["Nf6", "Ng5", "d5", "exd5", "Na5"]);
    let nulls = read(&changed(TACTIC, |review| {
        for field in [
            "correct_variation",
            "rating_change",
            "rating_pending",
            "puzzle_rating",
        ] {
            review["result"][field] = json!(null);
        }
    }));
    // The attempt's own change and the solution's own line.
    assert_eq!(nulls.rating_change, Some(-8));
    assert_eq!(nulls.solution.len(), 5);
    assert!(nulls.verdict.puzzle_rating > 0.0);
}

#[test]
fn a_stored_attempt_is_always_final() {
    let short = read(TACTIC_SHORT);
    assert!(!short.verdict.too_short);
    assert_eq!(short.verdict.feedback, TrainingFeedback::LineTooShort);
    // Its rating is not settled in the sample.
    assert!(short.verdict.rating_pending);
    assert_eq!(short.rating_change, None);
    assert!(read(TACTIC_SHOWN).solution_shown);
}

#[test]
fn an_estimate_stands_beside_the_value_when_the_server_has_one() {
    let review = read(EVALUATION);
    assert_eq!(review.guess, Some(4.5));
    let evaluation = review.verdict.evaluation.unwrap();
    assert_eq!(
        (evaluation.guess, evaluation.actual, evaluation.depth),
        (Some(4.5), -1.2, Some(26))
    );
    assert_eq!(
        (evaluation.lower, evaluation.upper),
        accepted_evaluations(-1.2)
    );

    let old = read(&changed(EVALUATION, |review| {
        review["result"]["actual_eval"] = json!(null);
    }));
    assert_eq!((old.guess, old.verdict.evaluation), (Some(4.5), None));
    // With the solution shown the number is only where the slider stood.
    let shown = read(&changed(EVALUATION, |review| {
        review["solution_shown"] = json!(true);
    }));
    assert_eq!(shown.guess, None);
    assert_eq!(shown.verdict.evaluation.unwrap().guess, None);
}

#[test]
fn an_opening_is_answered_after_the_move_the_player_named() {
    let review = read(OPENING);
    assert_eq!(review.selected_ply, Some(2));
    assert_eq!(
        review.fen,
        "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2"
    );
    assert_eq!(review.game.as_ref().unwrap().ply, 6);
    // The solution starts at the real blunder.
    assert_eq!(review.solution, ["Qf3", "Nf6"]);
    assert!(matches!(
        review.verdict.feedback,
        TrainingFeedback::WrongPosition {
            actual: 3,
            selected: 1,
            ..
        }
    ));
}

#[test]
fn an_unknown_type_is_no_review() {
    for change in [json!("ENDGAME"), json!("MIXED")] {
        let sample = changed(TACTIC, |review| review["puzzle"]["puzzle_type"] = change);
        let answer = review(StoredAnswer::Attempt(7), sample.as_bytes());
        assert_eq!(answer.unwrap_err(), AccountError::Server);
    }
}
