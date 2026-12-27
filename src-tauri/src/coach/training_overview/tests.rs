use std::sync::Arc;

use chrono::{offset::LocalResult, FixedOffset, NaiveDateTime, Offset, Utc};
use serde_json::json;
use tokio_util::sync::CancellationToken;

use super::*;
use crate::chessriddle_training::history::{AccountPeriod, ArenaPeriod};
use crate::coach::{
    account_training::tests::attempt,
    backend::ToolCall,
    notebook::NotebookStore,
    practice_sessions::{
        append_session,
        tests::{
            changed, coordinates, estimate, finished_round, practice, puzzle, recorded, riddle,
            right, solved, store, too_short, tools,
        },
        PracticeAttemptInput, PracticeSessionStart, PracticeSessionStore, PracticeSessionTools,
        PracticeSurface, MAX_ATTEMPTS_PER_SESSION, MAX_SESSIONS,
    },
    puzzle_notes::{
        tests::{note, notebook},
        with_period_notes,
    },
};

const DAY: f64 = 86_400_000.0;
/// 2025-12-15, 00:00 UTC.
const MONDAY: f64 = 1_765_756_800_000.0;

/// The week from that Monday on, in UTC, beside the one before.
fn week(offset: u32) -> OverviewRequest {
    request(
        &json!({ "start_date": "2025-12-15", "end_date": "2025-12-21", "offset": offset })
            .to_string(),
        &Utc,
    )
    .unwrap()
}

fn stamp(ms: i64) -> String {
    format!("d{}", (ms - MONDAY as i64).div_euclid(DAY as i64))
}

async fn page(store: &PracticeSessionStore, offset: u32) -> (String, Option<String>) {
    page_with(store, &AccountHistory::NotConnected, offset).await
}

async fn page_with(
    store: &PracticeSessionStore,
    history: &AccountHistory,
    offset: u32,
) -> (String, Option<String>) {
    let request = week(offset);
    let records = store
        .period(request.before_from, request.to, &CancellationToken::new())
        .await
        .unwrap();
    overview(&request, &records, history, &stamp).unwrap()
}

async fn append(store: &PracticeSessionStore, id: &str, attempts: Vec<PracticeAttemptInput>) {
    for attempts in attempts.chunks(50) {
        append_session(store, riddle(id), attempts.to_vec())
            .await
            .unwrap();
    }
}

/// A page of the overview with the notes of `notebook`.
async fn noted_page(
    store: &PracticeSessionStore,
    notebook: &Arc<NotebookStore>,
    history: &AccountHistory,
    offset: u32,
) -> (String, Option<String>) {
    let request = week(offset);
    let cancel = CancellationToken::new();
    let period = (request.before_from, request.to);
    let mut records = store.period(period.0, period.1, &cancel).await.unwrap();
    with_period_notes(store, notebook, &mut records, period, "turn-1", &cancel)
        .await
        .unwrap();
    overview(&request, &records, history, &stamp).unwrap()
}

#[tokio::test]
async fn a_period_is_added_up_over_its_sessions_beside_the_one_before() {
    let (store, _dir) = store();
    // One session goes on over the end of the week before: each answer counts where it was given.
    append(
        &store,
        "early",
        vec![
            solved(MONDAY - 8.0 * DAY, 1),
            solved(MONDAY - 60_000.0, 2),
            recorded(MONDAY, 3),
        ],
    )
    .await;
    append(
        &store,
        "late",
        vec![
            too_short(MONDAY + DAY, 4),
            solved(MONDAY + DAY + 60_000.0, 4),
            solved(MONDAY + 7.0 * DAY - 1.0, 5),
            recorded(MONDAY + 7.0 * DAY, 6),
        ],
    )
    .await;
    append_session(&store, practice("cards"), vec![right(MONDAY + 2.0 * DAY)])
        .await
        .unwrap();
    append_session(
        &store,
        coordinates("squares"),
        vec![finished_round(MONDAY + 3.0 * DAY, 21)],
    )
    .await
    .unwrap();
    // The offline puzzles and the endgame trainer count on their own (d-20261220-20).
    for (surface, id, subject) in [
        (
            PracticeSurface::OfflinePuzzles,
            "offline",
            "Offline puzzles: Lichess",
        ),
        (PracticeSurface::Endgames, "endgames", "Endgame trainer"),
    ] {
        let start = PracticeSessionStart {
            id: id.into(),
            surface,
            subject: subject.into(),
        };
        append_session(&store, start, vec![right(MONDAY + 4.0 * DAY)])
            .await
            .unwrap();
    }
    let (text, tail) = page(&store, 0).await;
    assert_eq!(tail, None);
    for expected in [
        "Training from 2025-12-15 to 2025-12-21 (7 days), beside the 7 days from \
         2025-12-08 on.",
        // Three answers in two sessions; a break counts ten minutes at most.
        "ChessRiddle Training\n- This period: about 12 min in 2 sessions; 3 answered, 2 right, 1 \
         wrong.\n- Before: about 10 min in 1 sessions; 1 answered, 1 right, 0 wrong.",
        "Repertoire practice\n- This period: about 0 min in 1 sessions; 1 answered, 1 right, 0 \
         wrong.\n- Before: none.",
        "Coordinates rounds\n- This period: 30-second rounds of Find: 1, best score 21",
        "Offline puzzles\n- This period: about 0 min in 1 sessions; 1 answered, 1 right, 0 \
         wrong.\n- Before: none.",
        "Endgame trainer\n- This period: about 0 min in 1 sessions; 1 answered, 1 right, 0 \
         wrong.\n- Before: none.",
        "Puzzle type tactical\n- This period: 3 judged, 2 solved (67%), rating change -24 over 3 \
         rated ones. Puzzles: 1 right at the first submission, 1 right after one that was too \
         short; not right: 1 weak opponent defence; average puzzle rating 2010",
        "- Fewer than 20 puzzles in one of the periods",
        "\n\nPuzzles not solved, without a note, oldest first:\n- puzzle #3 [[puzzle:early:3]], \
         d0, tactical, rating 2010, not solved, reason: weak opponent defence (Bb5), wrong move \
         3.Bb5",
        "right move Bc4",
    ] {
        assert!(text.contains(expected), "missing {expected}\n\n{text}");
    }
    // Neither the week before nor the moment the week is over belongs to the list.
    for other in ["#1 ", "#2 ", "#6 "] {
        assert!(!text.contains(other), "{other} in {text}");
    }
    assert!(!text.contains("records begin at"), "{text}");
}

#[tokio::test]
async fn notes_come_first_also_on_a_solved_puzzle_and_their_kinds_are_counted() {
    let (store, dir) = store();
    let notebook = notebook(&dir);
    append(
        &store,
        "r1",
        vec![
            recorded(MONDAY, 1),
            recorded(MONDAY + 1000.0, 2),
            solved(MONDAY + 2000.0, 3),
            recorded(MONDAY + 3000.0, 4),
        ],
    )
    .await;
    note(
        &store,
        &notebook,
        "r1",
        2,
        Some("Missed reply"),
        "Did not see\n3.Bc4",
    )
    .await;
    note(&store, &notebook, "r1", 3, None, "Only a guess").await;
    note(&store, &notebook, "r1", 4, Some("Missed reply"), "").await;
    let (text, _) = noted_page(&store, &notebook, &AccountHistory::NotConnected, 0).await;
    assert!(
        text.contains("named in the notes\n- This period: Missed reply (2).\n- Before: none."),
        "{text}"
    );
    let places: Vec<usize> = [
        "with a note",
        "[[puzzle:r1:2]]",
        "; the player's own note: [Missed reply] Did not see 3.Bc4\n",
        "[[puzzle:r1:3]], d0, tactical, rating 2010, solved; the player's own note: Only a guess",
        "[[puzzle:r1:4]]",
        "without a note",
        "[[puzzle:r1:1]]",
    ]
    .iter()
    .map(|part| text.find(part).unwrap_or_else(|| panic!("{part}: {text}")))
    .collect();
    assert!(places.is_sorted(), "{places:?} {text}");
    // The records begin after the week before did, which is not the same as no training.
    assert!(
        text.contains("This Studio's records begin at d-1."),
        "{text}"
    );
}

#[tokio::test]
async fn enough_puzzles_in_both_periods_can_be_compared() {
    let (store, _dir) = store();
    for (id, from) in [("before", MONDAY - DAY), ("now", MONDAY)] {
        let attempts = (0..20)
            .map(|n| solved(from + f64::from(n), n + 1))
            .collect();
        append(&store, id, attempts).await;
    }
    let (text, _) = page(&store, 0).await;
    assert!(text.contains("20 judged, 20 solved (100%)"), "{text}");
    assert!(!text.contains("Fewer than"), "{text}");
}

#[tokio::test]
async fn every_listed_puzzle_is_on_exactly_one_page() {
    let (store, dir) = store();
    let notebook = notebook(&dir);
    let attempts = (0..200).map(|n| recorded(MONDAY + f64::from(n), n + 1));
    append(&store, "r1", attempts.collect()).await;
    for number in [5, 190] {
        note(&store, &notebook, "r1", number, None, &"ä".repeat(500)).await;
    }
    let mut offset = 0;
    let mut pages = 0;
    let mut seen = Vec::new();
    loop {
        let (text, tail) =
            noted_page(&store, &notebook, &AccountHistory::NotConnected, offset).await;
        assert!(text.len() <= MAX_TOOL_RESULT_BYTES - PAGE_RESERVE_BYTES);
        assert_eq!(text.contains("Puzzle type tactical"), offset == 0);
        for mark in text.split("[[puzzle:r1:").skip(1) {
            seen.push(mark.split(']').next().unwrap().parse::<u32>().unwrap());
        }
        pages += 1;
        let Some(tail) = tail else { break };
        let next = tail.split("offset: ").nth(1).unwrap();
        offset = next.split(' ').next().unwrap().parse().unwrap();
        assert_eq!(offset as usize, seen.len());
    }
    assert!(pages > 1);
    assert_eq!(seen[..2], [5, 190]);
    seen.sort_unstable();
    assert_eq!(seen, (1..=200).collect::<Vec<_>>());
    let request = week(200);
    let records = store
        .period(request.before_from, request.to, &CancellationToken::new())
        .await
        .unwrap();
    assert_eq!(
        overview(&request, &records, &AccountHistory::NotConnected, &stamp),
        Err(200)
    );
}

#[tokio::test]
async fn an_unfinished_rating_is_left_out_of_the_change() {
    let (store, _dir) = store();
    let pending = changed(MONDAY, 1, |_, puzzle| puzzle.verdict.rating_pending = true);
    append(&store, "r1", vec![pending, recorded(MONDAY + 1.0, 2)]).await;
    let (text, _) = page(&store, 0).await;
    assert!(
        text.contains("rating change -8 over 1 rated ones"),
        "{text}"
    );
}

#[tokio::test]
async fn what_is_no_plain_answer_is_named_for_what_it_is() {
    let (store, dir) = store();
    let notebook = notebook(&dir);
    let hinted = changed(MONDAY + 1.0, 2, |attempt, puzzle| {
        attempt.result = PracticeAttemptResult::Right;
        attempt.hint = true;
        puzzle.verdict.is_correct = true;
    });
    let introduced = PracticeAttemptInput {
        result: PracticeAttemptResult::Introduced,
        ..right(MONDAY)
    };
    // The first one is a record of an older Studio, without what was submitted.
    let attempts = vec![puzzle(MONDAY), hinted, estimate(MONDAY + 2.0, 3)];
    append(&store, "r1", attempts).await;
    note(&store, &notebook, "r1", 2, None, "Needed help").await;
    append_session(&store, practice("cards"), vec![introduced])
        .await
        .unwrap();
    let (text, _) = noted_page(&store, &notebook, &AccountHistory::NotConnected, 0).await;
    for expected in [
        "3 answered, 1 right, 2 wrong; 1 of them stored without details, so they are in no type and \
         no list below",
        "0 answered, 0 right, 0 wrong, 1 new cards shown first.",
        "solved with a hint; the player's own note: Needed help",
        "; estimated +0.5, Stockfish at depth 26 -1.2 (",
    ] {
        assert!(text.contains(expected), "missing {expected}\n\n{text}");
    }
}

#[tokio::test]
async fn a_session_that_outgrew_the_store_is_named() {
    let (store, _dir) = store();
    let count = MAX_ATTEMPTS_PER_SESSION as i32;
    let attempts = |range: std::ops::Range<i32>| {
        range
            .map(|n| solved(MONDAY + f64::from(n), n + 1))
            .collect()
    };
    append(&store, "r1", attempts(0..count)).await;
    assert!(!page(&store, 0).await.0.contains("longer than Studio"));
    append(&store, "r1", attempts(count..count + 1)).await;
    let (text, _) = page(&store, 0).await;
    assert!(
        text.contains("1 sessions were longer than Studio stores"),
        "{text}"
    );
}

#[tokio::test]
async fn the_tool_answers_and_refuses_what_is_no_period() {
    let (store, dir) = store();
    let run = async |arguments: serde_json::Value| {
        let call = ToolCall {
            id: "c1".into(),
            name: TRAINING_OVERVIEW.into(),
            arguments: arguments.to_string(),
            extra_content: None,
        };
        tools(&store, &dir)
            .execute(&call, &mut |_| {})
            .await
            .expect("training_overview is this executor's tool")
            .unwrap()
    };
    let week = json!({ "start_date": "2025-12-15", "end_date": "2025-12-21" });
    let empty = run(week).await;
    assert!(empty.contains("<training_overview_result>"), "{empty}");
    assert!(
        empty.contains("No training is recorded in this Studio yet."),
        "{empty}"
    );
    for (refused, reason) in [
        (json!({}), "missing field `start_date`"),
        (
            json!({ "start_date": "2025-12-15" }),
            "missing field `end_date`",
        ),
        (
            json!({ "start_date": "2025-12-15", "end_date": "2025-12-21", "offset": "1" }),
            "offset: invalid type",
        ),
        (
            json!({ "start_date": "2025-12-21", "end_date": "2025-12-15" }),
            "on or after start_date",
        ),
        (
            json!({ "start_date": "2025-13-01", "end_date": "2025-13-02" }),
            "valid YYYY-MM-DD dates",
        ),
        (
            json!({ "start_date": "2025-01-01", "end_date": "2025-12-15" }),
            "at most 92 days",
        ),
        (
            json!({ "start_date": "2025-12-15", "end_date": "2025-12-21", "offset": 1 }),
            "offset must be below 0",
        ),
    ] {
        let text = run(refused).await;
        assert!(
            text.contains("invalidArguments") && text.contains(reason),
            "{reason}: {text}"
        );
    }
}

/// A zone whose clocks go from 00:00 to 01:00 on 2025-12-15, as some do at a change to summer time.
#[derive(Clone)]
struct SkipsMidnight;

impl TimeZone for SkipsMidnight {
    type Offset = FixedOffset;
    fn from_offset(_: &FixedOffset) -> Self {
        Self
    }
    fn offset_from_local_date(&self, _: &NaiveDate) -> LocalResult<FixedOffset> {
        unreachable!("the day is asked with its time")
    }
    fn offset_from_local_datetime(&self, local: &NaiveDateTime) -> LocalResult<FixedOffset> {
        let day = NaiveDate::from_ymd_opt(2025, 12, 15).unwrap();
        let skipped = day.and_hms_opt(0, 0, 0).unwrap();
        if *local >= skipped && *local < day.and_hms_opt(1, 0, 0).unwrap() {
            LocalResult::None
        } else if *local < skipped {
            LocalResult::Single(Utc.fix())
        } else {
            LocalResult::Single(FixedOffset::east_opt(3600).unwrap())
        }
    }
    fn offset_from_utc_date(&self, _: &NaiveDate) -> FixedOffset {
        Utc.fix()
    }
    fn offset_from_utc_datetime(&self, _: &NaiveDateTime) -> FixedOffset {
        Utc.fix()
    }
}

/// The whole way of a look-up: the account is asked for both periods, and what this Studio sent
/// there itself is not counted again.
#[tokio::test]
async fn the_tool_asks_for_both_periods_and_counts_its_own_puzzles_once() {
    use crate::{
        chessriddle_training::history::tests::{changed, PERIOD},
        coach::account_training::tests::{connected, Server},
    };
    let (store, dir) = store();
    let sent = changed(PERIOD, |period| {
        for attempt in period["attempts"].as_array_mut().unwrap() {
            attempt["client_surface"] = "desktop".into();
        }
        // The oldest one, which stands last, is recorded here.
        let last = period["attempts"]
            .as_array_mut()
            .unwrap()
            .last_mut()
            .unwrap();
        last["puzzle_id"] = 4711.into();
    });
    let sample: serde_json::Value = serde_json::from_str(&sent).unwrap();
    let own = sample["attempts"].as_array().unwrap().last().unwrap()["id"].clone();
    append(&store, "r1", vec![recorded(1_765_792_800_700.0, 4711)]).await;
    let server = Server::answering(&sent);
    let (account, _running, _account_dir) = connected(&server).await;
    let arguments = json!({ "start_date": "2025-12-15", "end_date": "2025-12-21" }).to_string();
    let call = ToolCall {
        id: "c1".into(),
        name: TRAINING_OVERVIEW.into(),
        arguments: arguments.clone(),
        extra_content: None,
    };
    let text = PracticeSessionTools::new(
        Some(store),
        notebook(&dir),
        Some(account),
        "turn-1".into(),
        CancellationToken::new(),
    )
    .execute(&call, &mut |_| {})
    .await
    .unwrap()
    .unwrap();
    assert!(text.contains("- This period: 5 judged"), "{text}");
    assert!(
        text.contains(
            "; 5 in Studio outside this computer's records; of these in rated Duels: 1 judged"
        ),
        "{text}"
    );
    assert!(!text.contains(&format!("(attempt {own})")), "{text}");
    let request = request(&arguments, &chrono::Local).unwrap();
    let query = reqwest::Url::parse_with_params(
        "http://studio.test/api/v1/users/me/attempts/period",
        crate::chessriddle_training::history::period_query(request.before_from, request.to)
            .unwrap(),
    )
    .unwrap();
    assert_eq!(
        server.asked(),
        [format!("{}?{}", query.path(), query.query().unwrap())]
    );
}

fn account(attempts: Vec<AccountAttempt>) -> AccountHistory {
    account_with_arenas(attempts, Vec::new())
}

fn account_with_arenas(
    attempts: Vec<AccountAttempt>,
    answers: Vec<AccountAttempt>,
) -> AccountHistory {
    AccountHistory::Read(AccountPeriod {
        attempts,
        arenas: Some(ArenaPeriod {
            answers,
            ..ArenaPeriod::default()
        }),
        ..AccountPeriod::default()
    })
}

#[tokio::test]
async fn puzzles_solved_elsewhere_stand_beside_this_studios() {
    let (store, _dir) = store();
    append(
        &store,
        "r1",
        vec![solved(MONDAY, 1), recorded(MONDAY + 1.0, 2)],
    )
    .await;
    let now = MONDAY as i64;
    let history = account(vec![
        attempt(90, 7, now - DAY as i64, AttemptPlace::Website),
        // This Studio's own two, as the account holds them.
        attempt(91, 1, now + 400, AttemptPlace::Studio),
        attempt(92, 2, now + 500, AttemptPlace::Studio),
        AccountAttempt {
            correct: true,
            rating_change: Some(5),
            ..attempt(93, 8, now + 1000, AttemptPlace::App)
        },
        AccountAttempt {
            wrong_half_move: Some(3),
            // Long breaks count ten minutes at most.
            time_ms: 80_000_000,
            ..attempt(94, 9, now + 2000, AttemptPlace::App)
        },
        AccountAttempt {
            kind: TrainingPuzzleType::Evaluation,
            rating_change: None,
            puzzle_rating: None,
            ..attempt(95, 10, now + 3000, AttemptPlace::Unknown)
        },
    ]);
    let (text, tail) = page_with(&store, &history, 0).await;
    assert_eq!(tail, None);
    for expected in [
        "Puzzles solved elsewhere with the player's ChessRiddle account (on the website, in the \
         app or in Studio outside this computer's records) are in it, apart from this Studio's own \
         records. Those from Studio may have been solved on another computer, or here before \
         Studio kept records or longer ago than it keeps them: do not say which.",
        "\n\nChessRiddle puzzles solved elsewhere with the account\n- This period: 3 judged, 1 \
         solved (33%), rating change -3 over 2 rated ones, about 12 min; 2 in the app, 1 place not \
         known.\n- Before: 1 judged, 0 solved (0%), rating change -8 over 1 rated ones, about 1 \
         min; 1 on the website.",
        "\n\nPuzzle type tactical, solved elsewhere\n- This period: 2 judged, 1 solved (50%), \
         rating change -3 over 2 rated ones; not right: 1 own later move wrong; average puzzle \
         rating 1700.\n- Before: 1 judged",
        // Two here and two elsewhere; nothing was trained here the week before.
        "\n\nPuzzle type tactical, this Studio and elsewhere together\n- This period: 4 judged, 2 \
         solved (50%), rating change -19 over 4 rated ones.\n- Before: 1 judged, 0 solved (0%), \
         rating change -8 over 1 rated ones.\n- Fewer than 20 puzzles",
        "not right: 1 estimate outside the accepted range.\n- Before: none.\n- Fewer than 20",
        "read one in full with account_puzzle:\n- puzzle #9 (attempt 94), d0, in the app, \
         tactical, rating 1700, not solved, reason: own later move wrong\n- puzzle #10 (attempt \
         95), d0, place not known, evaluation (estimate the engine's evaluation), not solved, \
         reason: estimate outside the accepted range",
    ] {
        assert!(text.contains(expected), "missing {expected}\n\n{text}");
    }
    // Solved, of the week before, or recorded here.
    for other in [
        "(attempt 90)",
        "(attempt 91)",
        "(attempt 92)",
        "(attempt 93)",
    ] {
        assert!(!text.contains(other), "{other} in {text}");
    }
    // An evaluation was never trained here, so there is nothing to add up.
    assert_eq!(text.matches("elsewhere together").count(), 1, "{text}");
    assert!(
        text.find("[[puzzle:r1:2]]") < text.find("(attempt 94)"),
        "{text}"
    );
}

/// The note outlives its session (f-20261224-44): the puzzle is listed once with its link, its kind
/// of mistake counts, and the account goes on counting the puzzle.
#[tokio::test]
async fn a_noted_puzzle_whose_session_is_gone_is_listed_and_in_no_total_of_this_studio() {
    let (store, dir) = store();
    let notebook = notebook(&dir);
    append(
        &store,
        "old",
        vec![recorded(MONDAY, 1), recorded(MONDAY + 1.0, 2)],
    )
    .await;
    note(
        &store,
        &notebook,
        "old",
        1,
        Some("Missed reply"),
        "Not seen",
    )
    .await;
    for index in 0..MAX_SESSIONS {
        append(
            &store,
            &format!("s{index}"),
            vec![solved(MONDAY + 1.5 * DAY + index as f64, 3)],
        )
        .await;
    }
    let now = MONDAY as i64;
    let history = account(vec![
        attempt(91, 1, now + 400, AttemptPlace::Studio),
        attempt(92, 2, now + 500, AttemptPlace::Studio),
    ]);
    let (text, _) = noted_page(&store, &notebook, &history, 0).await;
    for expected in [
        "\nThis Studio's records begin at d1.",
        "\n1 of the puzzles with a note are from sessions this Studio no longer keeps.",
        "named in the notes\n- This period: Missed reply (1).",
        "\n\nPuzzle type tactical\n- This period: 200 judged, 200 solved",
        "solved elsewhere with the account\n- This period: 2 judged",
        "\n\nPuzzles with a note, oldest first:\n- puzzle #1 [[puzzle:old:1]], d0, tactical, ",
        "; the player's own note: [Missed reply] Not seen",
        "\n- puzzle #2 (attempt 92)",
    ] {
        assert!(text.contains(expected), "missing {expected}\n\n{text}");
    }
    assert!(!text.contains("(attempt 91)"), "{text}");
    let unusable = Arc::new(NotebookStore::new());
    for offset in [0, 1] {
        let (text, _) = noted_page(&store, &unusable, &history, offset).await;
        assert!(
            text.contains("The notes on the puzzles could not be read"),
            "{text}"
        );
    }
}

/// A player without an account trains with these two only (f-20261224-76): what was not solved in
/// the period is named after the ChessRiddle puzzles, each once over the pages; what was solved,
/// what is older and a repertoire card are not.
#[tokio::test]
async fn offline_puzzles_and_endgames_not_solved_are_named_with_their_session() {
    let (store, _dir) = store();
    let missed = |at: f64, exercise: &str| PracticeAttemptInput {
        exercise: exercise.into(),
        result: PracticeAttemptResult::Wrong,
        moves: vec!["d4".into()],
        ..right(at)
    };
    let mut offline = vec![right(MONDAY)];
    offline.extend((1..200).map(|n| missed(MONDAY + f64::from(n), &format!("#{n}, rating 1500"))));
    for (id, surface, attempts) in [
        (
            "before",
            PracticeSurface::OfflinePuzzles,
            vec![missed(MONDAY - DAY, "last week's")],
        ),
        ("offline", PracticeSurface::OfflinePuzzles, offline),
        (
            "endgame",
            PracticeSurface::Endgames,
            vec![missed(MONDAY + DAY, "Lucena position, White, level 2")],
        ),
        (
            "cards",
            PracticeSurface::Practice,
            vec![missed(MONDAY + DAY, "a repertoire card")],
        ),
    ] {
        for attempts in attempts.chunks(50) {
            let start = PracticeSessionStart {
                id: id.into(),
                surface,
                subject: id.into(),
            };
            append_session(&store, start, attempts.to_vec())
                .await
                .unwrap();
        }
    }
    append(&store, "r1", vec![recorded(MONDAY + 2.0 * DAY, 1)]).await;
    let history = account(vec![attempt(
        94,
        9,
        (MONDAY + DAY) as i64,
        AttemptPlace::Website,
    )]);
    let (mut all, mut offset, mut pages) = (String::new(), 0, 0);
    loop {
        let (text, tail) = page_with(&store, &history, offset).await;
        all.push_str(&text);
        pages += 1;
        let listed = all.matches("\n- session ").count() + all.matches("\n- puzzle #").count();
        let Some(tail) = tail else {
            assert_eq!(listed, 202);
            break;
        };
        let next = tail.split("offset: ").nth(1).unwrap();
        offset = next.split(' ').next().unwrap().parse().unwrap();
        assert_eq!(offset as usize, listed);
    }
    assert!(pages > 1);
    let places = [
        "\n- puzzle #1 [[puzzle:r1:1]]",
        "\n\nOffline puzzles and endgames not solved, oldest first. They have no link; name the \
         exercise and its position in words:\n- session offline, d0: 2. [wrong] #1, rating 1500; \
         FEN ",
        "; expected e4; played d4",
        "\n- session endgame, d1: 1. [wrong] Lucena position, White, level 2; FEN ",
        "\n- puzzle #9 (attempt 94)",
    ]
    .map(|expected| {
        all.find(expected)
            .unwrap_or_else(|| panic!("missing {expected}\n\n{all}"))
    });
    assert!(places.is_sorted(), "{places:?}");
    for n in 1..200 {
        assert_eq!(all.matches(&format!("] #{n}, rating")).count(), 1, "{n}");
    }
    for other in ["[right]", "last week's"] {
        assert!(!all.contains(other), "{other} in {all}");
    }
}

#[tokio::test]
async fn arenas_are_in_no_total_of_the_training() {
    let (store, _dir) = store();
    append(&store, "r1", vec![solved(MONDAY, 1)]).await;
    let now = MONDAY as i64;
    let arena = |id, puzzle, at| AccountAttempt {
        rating_change: None,
        mode: AnswerMode::Arena,
        ..attempt(id, puzzle, at, AttemptPlace::Unknown)
    };
    let training = vec![attempt(90, 7, now + 1000, AttemptPlace::Website)];
    let history = account_with_arenas(
        training.clone(),
        vec![
            arena(1, 30, now - DAY as i64),
            AccountAttempt {
                correct: true,
                ..arena(2, 31, now)
            },
            // The number of an attempt as well, which is another answer.
            arena(90, 32, now + 60_000),
        ],
    );
    let (text, tail) = page_with(&store, &history, 0).await;
    assert_eq!(tail, None);
    for expected in [
        "Riddle Streak, unrated Duels, and Arenas that are not over yet.",
        "answers in finished Arenas stand apart from all training.",
        "\n\nArenas, the timed competitions of chessriddle.com (unrated, and in none of the totals \
         above)\n- This period: 2 judged, 1 solved (50%), about 2 min.\n- Before: 1 judged, 0 solved \
         (0%), about 1 min.",
        "\n\nPuzzle type tactical, in Arenas\n- This period: 2 judged, 1 solved (50%); not right: 1 \
         own first move wrong; average puzzle rating 1700.\n- Before: 1 judged, 0 solved (0%); not \
         right: 1 own first move wrong; average puzzle rating 1700.\n- Fewer than 20 puzzles",
        "account_puzzle and its arena_answer number:\n- puzzle #32 (arena answer 90), d0, in an \
         Arena, tactical, rating 1700, not solved, reason: own first move wrong",
    ] {
        assert!(text.contains(expected), "missing {expected}\n\n{text}");
    }
    assert!(!text.contains("(arena answer 1)"), "{text}");
    assert!(
        text.find("(attempt 90)") < text.find("(arena answer 90)"),
        "{text}"
    );
    // Without the Arenas every other total is the same.
    let (plain, _) = page_with(&store, &account(training), 0).await;
    let start = text.find("\n\nArenas, the timed").unwrap();
    let end = text.find("\n\nPuzzles solved elsewhere with").unwrap();
    let missed = text.find("\n\nPuzzles not solved in Arenas").unwrap();
    assert_eq!(format!("{}{}", &text[..start], &text[end..missed]), plain);
}

#[tokio::test]
async fn rated_duels_count_as_training_and_are_named() {
    let (store, _dir) = store();
    let now = MONDAY as i64;
    let duel = |id, correct| AccountAttempt {
        mode: AnswerMode::Duel,
        correct,
        ..attempt(id, id, now + i64::from(id), AttemptPlace::Website)
    };
    let history = account(vec![
        duel(1, true),
        duel(2, false),
        attempt(3, 3, now + 3, AttemptPlace::App),
    ]);
    let (text, _) = page_with(&store, &history, 0).await;
    for expected in [
        "- This period: 3 judged, 1 solved (33%), rating change -24 over 3 rated ones, about 3 min; \
         2 on the website, 1 in the app; of these in rated Duels: 2 judged, 1 solved (50%), rating \
         change -16 over 2 rated ones.",
        "(attempt 2), d0, on the website in a rated Duel, tactical",
        "(attempt 3), d0, in the app, tactical",
    ] {
        assert!(text.contains(expected), "missing {expected}\n\n{text}");
    }
    assert!(!text.contains("Arenas, the timed"), "{text}");
}

#[tokio::test]
async fn what_the_account_cannot_tell_is_said() {
    let (store, _dir) = store();
    let period = AccountPeriod {
        attempts: vec![attempt(1, 7, MONDAY as i64, AttemptPlace::App)],
        truncated: true,
        skipped: 3,
        arenas: Some(ArenaPeriod {
            truncated: true,
            skipped: 2,
            ..ArenaPeriod::default()
        }),
    };
    let without_arenas = AccountPeriod::default();
    for (history, expected) in [
        (
            AccountHistory::NotConnected,
            "on the website, in the app, in Arenas or in Studio outside this computer's records are not in it.",
        ),
        (
            AccountHistory::Unreadable,
            "in Arenas or in Studio outside this computer's records are therefore missing: tell the player so",
        ),
        (
            AccountHistory::Read(period.clone()),
            "than one read holds: those before d0 are missing. 3 attempts of the account are of a \
             kind",
        ),
        (
            AccountHistory::Read(without_arenas),
            "The player's answers in Arenas could not be read and are missing",
        ),
    ] {
        let (text, _) = page_with(&store, &history, 0).await;
        assert!(text.contains(expected), "missing {expected}\n\n{text}");
    }
    let (text, _) = page_with(&store, &AccountHistory::Read(period), 0).await;
    assert!(
        text.contains(
            "more Arena answers than one read holds: those before 2025-12-08 are missing. 2 Arena \
             answers of the account are of a kind"
        ),
        "{text}"
    );
    let (text, _) = page_with(&store, &account(Vec::new()), 0).await;
    assert!(!text.contains("missing"), "{text}");
    assert!(
        !text.contains("puzzles solved elsewhere with the account\n"),
        "{text}"
    );
}

#[tokio::test]
async fn puzzles_from_elsewhere_go_on_over_the_pages() {
    let (store, _dir) = store();
    let here = (0..60).map(|n| recorded(MONDAY + f64::from(n), n + 1));
    append(&store, "r1", here.collect()).await;
    let answers = |mode, place| {
        let answer = |n| AccountAttempt {
            mode,
            ..attempt(n + 1, n + 1000, MONDAY as i64 + i64::from(n), place)
        };
        (0..300).map(answer).collect()
    };
    let history = account_with_arenas(
        answers(AnswerMode::Training, AttemptPlace::App),
        answers(AnswerMode::Arena, AttemptPlace::Unknown),
    );
    let (mut offset, mut pages, mut seen) = (0, 0, Vec::new());
    let mut arenas = Vec::new();
    let mut here = Vec::new();
    loop {
        let (text, tail) = page_with(&store, &history, offset).await;
        assert!(text.len() <= MAX_TOOL_RESULT_BYTES - PAGE_RESERVE_BYTES);
        for mark in text.split("[[puzzle:r1:").skip(1) {
            here.push(mark.split(']').next().unwrap().parse::<u32>().unwrap());
        }
        for (name, seen) in [("(attempt ", &mut seen), ("(arena answer ", &mut arenas)] {
            for line in text.split(name).skip(1) {
                seen.push(line.split(')').next().unwrap().parse::<u32>().unwrap());
            }
        }
        pages += 1;
        let Some(tail) = tail else { break };
        offset = tail
            .split("offset: ")
            .nth(1)
            .and_then(|rest| rest.split(' ').next())
            .unwrap()
            .parse()
            .unwrap();
        assert!(pages < 20);
    }
    assert!(pages > 1);
    assert_eq!(here, (1..=60).collect::<Vec<_>>());
    assert_eq!(seen, (1..=300).collect::<Vec<_>>());
    assert_eq!(arenas, seen);
}

#[test]
fn a_day_begins_at_local_midnight_or_right_after_a_skipped_one() {
    let day = NaiveDate::from_ymd_opt(2025, 12, 15).unwrap();
    let east = FixedOffset::east_opt(2 * 3600).unwrap();
    assert_eq!(day_start(&east, day), Some(MONDAY as i64 - 7_200_000));
    assert_eq!(day_start(&SkipsMidnight, day), Some(MONDAY as i64));
}
