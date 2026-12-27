use std::sync::Arc;

use serde_json::json;
use tokio_util::sync::CancellationToken;

use super::*;
#[cfg(unix)]
use crate::coach::sqlite_store::test_support::UnreadableFile;
use crate::{
    chessriddle_training::{
        CoordinatesMode, EvaluationVerdict, TrainingFeedback, TrainingPuzzleType, TrainingSide,
        TrainingTreeNode, TrainingVerdict,
    },
    coach::{
        backend::ToolCall,
        played_line::PracticeMistake,
        puzzle_notes::{recorded_puzzle, tests::notebook},
        puzzle_records::PracticeAnnounced,
    },
    endgame::EndgameThrownReason,
    infra::path_authority::AppDataDir,
};

const START: &str = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const AFTER_E4: &str = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
const T0: f64 = 1_765_620_000_000.0;

pub(crate) fn store() -> (Arc<PracticeSessionStore>, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let store = PracticeSessionStore::for_test(AppDataDir::for_test(dir.path()));
    (store, dir)
}

pub(crate) fn practice(id: &str) -> PracticeSessionStart {
    PracticeSessionStart {
        id: id.into(),
        surface: PracticeSurface::Practice,
        subject: "Sicilian.pgn, chapter 1, due cards".into(),
    }
}

pub(crate) fn riddle(id: &str) -> PracticeSessionStart {
    PracticeSessionStart {
        id: id.into(),
        surface: PracticeSurface::Chessriddle,
        subject: "ChessRiddle tactics, tactic mode".into(),
    }
}

pub(crate) fn right(at: f64) -> PracticeAttemptInput {
    PracticeAttemptInput {
        exercise: "file-key#0#start".into(),
        fen: START.into(),
        result: PracticeAttemptResult::Right,
        expected: Some("e4".into()),
        moves: vec!["e4".into()],
        retries: 0,
        hint: false,
        solution_shown: false,
        response_ms: 2100,
        at,
        verdict: None,
        puzzle: None,
        round: None,
        line: None,
    }
}

/// One wrong answer, then the solution shown, then a retry, then the answer.
fn wrong_reveal_retry(at: f64) -> PracticeAttemptInput {
    PracticeAttemptInput {
        exercise: "file-key#0#after-e4".into(),
        fen: AFTER_E4.into(),
        result: PracticeAttemptResult::Wrong,
        expected: Some("c5".into()),
        moves: vec!["e5".into(), "d5".into(), "c5".into()],
        retries: 1,
        hint: false,
        solution_shown: true,
        response_ms: 5300,
        at,
        verdict: None,
        puzzle: None,
        round: None,
        line: None,
    }
}

pub(crate) fn puzzle(at: f64) -> PracticeAttemptInput {
    PracticeAttemptInput {
        exercise: "tactics:12345".into(),
        fen: "4k3/8/8/8/8/8/8/4K2R w K - 0 1".into(),
        result: PracticeAttemptResult::Wrong,
        expected: None,
        moves: vec!["Rh8+".into(), "Kd7".into()],
        retries: 0,
        hint: true,
        solution_shown: true,
        response_ms: 41_000,
        at,
        verdict: Some(PracticeVerdict {
            correct: false,
            rating_change: Some(-8),
            shown_line: vec!["O-O".into(), "Kd7".into()],
            incorrect_move: Some("Rh8+".into()),
            correct_move: Some("O-O".into()),
        }),
        puzzle: None,
        round: None,
        line: None,
    }
}

fn time(ms: i64) -> String {
    format!("t{}", (ms - T0 as i64) / 1000)
}

fn call(arguments: serde_json::Value) -> ToolCall {
    ToolCall {
        id: "c1".into(),
        name: PRACTICE_SESSIONS.into(),
        arguments: arguments.to_string(),
        extra_content: None,
    }
}

async fn run_tool(tools: &PracticeSessionTools, arguments: serde_json::Value) -> String {
    let mut activities = Vec::new();
    let result = tools
        .execute(&call(arguments), &mut |activity| activities.push(activity))
        .await
        .expect("practice_sessions is this executor's tool")
        .expect("the tool answers");
    assert_eq!(activities.len(), 1);
    result
}

pub(crate) fn tools(
    store: &Arc<PracticeSessionStore>,
    dir: &tempfile::TempDir,
) -> PracticeSessionTools {
    PracticeSessionTools::new(
        Some(Arc::clone(store)),
        notebook(dir),
        None,
        "turn-1".into(),
        CancellationToken::new(),
    )
    .with_time(time)
}

#[tokio::test]
async fn an_append_creates_the_session_and_an_end_closes_it_once() {
    let (store, _dir) = store();
    let stored = append_session(&store, practice("s1"), vec![right(T0)])
        .await
        .unwrap();
    assert_eq!(
        stored,
        PracticeAppendResult {
            stored: 1,
            cut: false,
            last_number: Some(1)
        }
    );
    let stored = append_session(
        &store,
        practice("s1"),
        vec![wrong_reveal_retry(T0 + 9000.0)],
    )
    .await
    .unwrap();
    assert_eq!(stored.stored, 1);
    let (summary, attempts) = store
        .read("s1".into(), 0, 50, &CancellationToken::new())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(summary.attempts, 2);
    // The first exercise was shown 2.1 s before its answer.
    assert_eq!(summary.started_at, T0 as i64 - 2100);
    assert_eq!(summary.last_at, T0 as i64 + 9000);
    assert_eq!(summary.ended_at, None);
    assert_eq!((summary.right, summary.wrong, summary.solutions), (1, 1, 1));
    assert_eq!(summary.average_ms, Some(3700));
    assert_eq!(attempts[1].moves, ["e5", "d5", "c5"]);
    assert_eq!(attempts[1].retries, 1);

    assert!(end_session(&store, "s1".into(), T0 as i64 + 20_000)
        .await
        .unwrap());
    assert!(end_session(&store, "s1".into(), T0 as i64 + 99_000)
        .await
        .unwrap());
    let (summary, _) = store
        .read("s1".into(), 0, 50, &CancellationToken::new())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(summary.ended_at, Some(T0 as i64 + 20_000));
    assert!(!end_session(&store, "unknown".into(), T0 as i64)
        .await
        .unwrap());
}

#[tokio::test]
async fn a_later_append_renames_the_session() {
    let (store, _dir) = store();
    for (subject, at) in [("Sidelines", T0), ("White / Sidelines", T0 + 9000.0)] {
        let start = PracticeSessionStart {
            subject: subject.into(),
            ..practice("s1")
        };
        append_session(&store, start, vec![right(at)])
            .await
            .unwrap();
    }
    let (summary, _) = store
        .read("s1".into(), 0, 50, &CancellationToken::new())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(summary.subject, "White / Sidelines");
    assert_eq!(summary.attempts, 2);
}

#[tokio::test]
async fn an_ended_session_and_another_surface_refuse_an_append() {
    let (store, _dir) = store();
    append_session(&store, practice("s1"), vec![right(T0)])
        .await
        .unwrap();
    assert_eq!(
        append_session(&store, riddle("s1"), vec![puzzle(T0)]).await,
        Err(CoachError::InvalidInput)
    );
    end_session(&store, "s1".into(), T0 as i64).await.unwrap();
    assert_eq!(
        append_session(&store, practice("s1"), vec![right(T0)]).await,
        Err(CoachError::InvalidInput)
    );
    let (summary, _) = store
        .read("s1".into(), 0, 50, &CancellationToken::new())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(summary.attempts, 1);
}

#[tokio::test]
async fn an_oversized_or_malformed_field_is_refused_and_nothing_is_stored() {
    let (store, _dir) = store();
    let cases: Vec<(PracticeSessionStart, PracticeAttemptInput)> = vec![
        (practice("bad id"), right(T0)),
        (practice(&"x".repeat(65)), right(T0)),
        (
            PracticeSessionStart {
                subject: "s".repeat(301),
                ..practice("s1")
            },
            right(T0),
        ),
        (
            practice("s1"),
            PracticeAttemptInput {
                fen: "not a fen".into(),
                ..right(T0)
            },
        ),
        (
            practice("s1"),
            PracticeAttemptInput {
                moves: vec!["e4".into(); 11],
                ..right(T0)
            },
        ),
        (
            practice("s1"),
            PracticeAttemptInput {
                expected: Some("Nf3xxxxxxxxx".into()),
                ..right(T0)
            },
        ),
        (
            practice("s1"),
            PracticeAttemptInput {
                exercise: "e".repeat(513),
                ..right(T0)
            },
        ),
        (
            practice("s1"),
            PracticeAttemptInput {
                at: f64::NAN,
                ..right(T0)
            },
        ),
        (
            riddle("s1"),
            PracticeAttemptInput {
                verdict: Some(PracticeVerdict {
                    shown_line: vec!["Kd7".into(); 41],
                    ..puzzle(T0).verdict.unwrap()
                }),
                ..puzzle(T0)
            },
        ),
    ];
    for (start, attempt) in cases {
        assert_eq!(
            append_session(&store, start, vec![attempt]).await,
            Err(CoachError::InvalidInput)
        );
    }
    assert_eq!(
        append_session(&store, practice("s1"), Vec::new()).await,
        Err(CoachError::InvalidInput)
    );
    assert!(store
        .list(0, 20, &CancellationToken::new())
        .await
        .unwrap()
        .0
        .is_empty());
}

#[tokio::test]
async fn attempts_past_the_bound_are_not_stored_and_the_session_says_it_was_cut() {
    let (store, dir) = store();
    for batch in 0..10 {
        let attempts = (0..50)
            .map(|index| right(T0 + f64::from(batch * 50 + index)))
            .collect();
        let stored = append_session(&store, practice("s1"), attempts)
            .await
            .unwrap();
        assert_eq!(
            stored,
            PracticeAppendResult {
                stored: 50,
                cut: false,
                last_number: Some(batch as u32 * 50 + 50)
            }
        );
    }
    let stored = append_session(&store, practice("s1"), vec![right(T0 + 999.0)])
        .await
        .unwrap();
    assert_eq!(
        stored,
        PracticeAppendResult {
            stored: 0,
            cut: true,
            last_number: None
        }
    );
    let (summary, _) = store
        .read("s1".into(), 0, 1, &CancellationToken::new())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(summary.attempts, MAX_ATTEMPTS_PER_SESSION);
    assert!(summary.cut);
    let text = run_tool(&tools(&store, &dir), json!({ "session": "s1" })).await;
    assert!(
        text.contains("Attempts after 500 were not stored."),
        "{text}"
    );
}

#[tokio::test]
async fn the_newest_sessions_stay_and_the_oldest_go_with_their_attempts() {
    let (store, dir) = store();
    for index in 0..=MAX_SESSIONS {
        append_session(&store, practice(&format!("s{index}")), vec![right(T0)])
            .await
            .unwrap();
    }
    let cancel = CancellationToken::new();
    assert!(store
        .read("s0".into(), 0, 1, &cancel)
        .await
        .unwrap()
        .is_none());
    assert!(store
        .read("s1".into(), 0, 1, &cancel)
        .await
        .unwrap()
        .is_some());
    let (listed, total) = store.list(0, 20, &cancel).await.unwrap();
    assert_eq!(i64::from(total), MAX_SESSIONS);
    assert_eq!(listed.len(), 20);
    assert_eq!(listed[0].id, format!("s{MAX_SESSIONS}"));
    store.shutdown().await;
    let connection =
        rusqlite::Connection::open(dir.path().join("coach").join(STORE_FILE_NAME)).unwrap();
    let (sessions, attempts): (i64, i64) = connection
        .query_row(
            "SELECT (SELECT COUNT(*) FROM PracticeSessions), (SELECT COUNT(*) FROM PracticeAttempts)",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!((sessions, attempts), (MAX_SESSIONS, MAX_SESSIONS));
}

#[tokio::test]
async fn a_session_left_open_by_an_earlier_run_ends_at_its_last_attempt_when_the_store_opens() {
    let dir = tempfile::tempdir().unwrap();
    let first = PracticeSessionStore::for_test(AppDataDir::for_test(dir.path()));
    append_session(&first, practice("s1"), vec![right(T0), right(T0 + 4000.0)])
        .await
        .unwrap();
    first.shutdown().await;

    let second = PracticeSessionStore::for_test(AppDataDir::for_test(dir.path()));
    let (summary, _) = second
        .read("s1".into(), 0, 1, &CancellationToken::new())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(summary.ended_at, Some(T0 as i64 + 4000));
}

#[tokio::test]
async fn the_tool_lists_sessions_and_reads_a_practice_session_exactly() {
    let (store, dir) = store();
    let tools = tools(&store, &dir);
    assert_eq!(
        run_tool(&tools, json!({})).await,
        "<practice_sessions_result>\nNo practice sessions are stored yet.\n</practice_sessions_result>"
    );
    append_session(
        &store,
        practice("s1"),
        vec![right(T0), wrong_reveal_retry(T0 + 9000.0)],
    )
    .await
    .unwrap();
    end_session(&store, "s1".into(), T0 as i64 + 20_000)
        .await
        .unwrap();
    let head = "Session s1 (repertoire practice): Sicilian.pgn, chapter 1, due cards\n\
                Started t-2, ended t20.\n\
                2 attempts: 1 right, 1 wrong, 0 new shown first; 0 with a hint, 1 with the \
                solution shown; about 0 min spent; average response 3.7 s.";
    assert_eq!(
        run_tool(&tools, json!({})).await,
        format!(
            "<practice_sessions_result>\nThe newest 1 practice sessions, newest first:\n\n{head}\n\
             </practice_sessions_result>"
        )
    );
    assert_eq!(
        run_tool(&tools, json!({ "session": "s1" })).await,
        format!(
            "<practice_sessions_result>\n{head}\nAttempts:\n\
             1. [right] FEN {START}; expected e4; played e4; response 2.1 s\n\
             2. [wrong] FEN {AFTER_E4}; expected c5; played e5 d5 c5; 1 retry; solution shown; \
             response 5.3 s\n\
             </practice_sessions_result>"
        )
    );
}

#[tokio::test]
async fn the_tool_reads_a_chessriddle_session_with_its_verdict() {
    let (store, dir) = store();
    append_session(&store, riddle("r1"), vec![puzzle(T0)])
        .await
        .unwrap();
    let text = run_tool(&tools(&store, &dir), json!({ "session": "r1" })).await;
    assert!(
        text.contains("Session r1 (ChessRiddle Training): ChessRiddle tactics, tactic mode\n"),
        "{text}"
    );
    assert!(
        text.contains("no end recorded, last attempt at t0"),
        "{text}"
    );
    assert!(
        text.contains(
            "1. [wrong] puzzle tactics:12345, FEN 4k3/8/8/8/8/8/8/4K2R w K - 0 1; played Rh8+ \
             Kd7; hint used; solution shown; response 41.0 s; verdict wrong, rating -8, wrong \
             move Rh8+, right move O-O, shown line O-O Kd7"
        ),
        "{text}"
    );
}

#[tokio::test]
async fn a_long_session_is_read_in_pages_that_name_the_next_offset() {
    let (store, dir) = store();
    let long = |at: f64| PracticeAttemptInput {
        exercise: "x".repeat(400),
        moves: vec!["Nf3".into(); 10],
        ..right(at)
    };
    for batch in 0..4 {
        let attempts = (0..50)
            .map(|index| long(T0 + f64::from(batch * 50 + index)))
            .collect();
        append_session(&store, practice("s1"), attempts)
            .await
            .unwrap();
    }
    let tools = tools(&store, &dir);
    let first = run_tool(&tools, json!({ "session": "s1" })).await;
    assert!(first.len() <= MAX_TOOL_RESULT_BYTES);
    let shown = first
        .lines()
        .filter(|line| line.contains("[right]"))
        .count();
    assert!(shown > 0 && shown < 200, "{shown}");
    assert!(
        first.contains(&format!(
            "read them with practice_sessions {{ session: \"s1\", offset: {shown} }}"
        )),
        "{first}"
    );
    let next = run_tool(&tools, json!({ "session": "s1", "offset": shown })).await;
    assert!(
        next.contains(&format!("\n{}. [right]", shown + 1)),
        "{next}"
    );
}

#[tokio::test]
async fn the_tool_answers_coded_errors() {
    let (store, dir) = store();
    append_session(&store, practice("s1"), vec![right(T0)])
        .await
        .unwrap();
    let tools = tools(&store, &dir);
    for (arguments, reason) in [
        (json!({ "session": 3 }), "session: invalid type"),
        (json!({ "other": true }), "unknown field `other`"),
        (json!({ "offset": 1 }), "offset must be below 1"),
        (json!({ "session": "bad id" }), "expected { session?"),
    ] {
        let text = run_tool(&tools, arguments).await;
        assert!(
            text.contains("\"code\":\"invalidArguments\"") && text.contains(reason),
            "{reason}: {text}"
        );
    }
    let text = run_tool(&tools, json!({ "session": "s1", "offset": 1 })).await;
    assert!(text.contains("\"code\":\"invalidArguments\""), "{text}");
    assert!(text.contains("offset must be below 1"), "{text}");
    let text = run_tool(&tools, json!({ "session": "missing" })).await;
    assert!(text.contains("\"code\":\"notFound\""), "{text}");

    let without = PracticeSessionTools::new(
        None,
        notebook(&dir),
        None,
        "turn-1".into(),
        CancellationToken::new(),
    );
    let text = run_tool(&without, json!({})).await;
    assert!(text.contains("\"code\":\"unavailable\""), "{text}");
    let unconfigured = PracticeSessionTools::new(
        Some(Arc::new(PracticeSessionStore::new())),
        notebook(&dir),
        None,
        "turn-1".into(),
        CancellationToken::new(),
    );
    let text = run_tool(&unconfigured, json!({ "session": "s1" })).await;
    assert!(text.contains("\"code\":\"unavailable\""), "{text}");

    let other = ToolCall {
        id: "c2".into(),
        name: "practice_results".into(),
        arguments: "{}".into(),
        extra_content: None,
    };
    assert!(tools.execute(&other, &mut |_| {}).await.is_none());
}

#[tokio::test]
async fn a_feedback_packet_is_the_first_page_and_an_unreadable_session_has_none() {
    let (store, dir) = store();
    let cancel = CancellationToken::new();
    assert_eq!(
        feedback_packet(Some(&store), &notebook(&dir), "s1", "turn-1", &cancel).await,
        Err(PacketFailure::Unreadable)
    );
    assert_eq!(
        feedback_packet(None, &notebook(&dir), "s1", "turn-1", &cancel).await,
        Err(PacketFailure::Unreadable)
    );
    append_session(&store, practice("s1"), vec![wrong_reveal_retry(T0)])
        .await
        .unwrap();
    let packet = feedback_packet(Some(&store), &notebook(&dir), "s1", "turn-1", &cancel)
        .await
        .unwrap();
    assert!(packet.starts_with(
        "The practice session to give feedback on:\n<practice_session>\nSession s1 (repertoire \
         practice)"
    ));
    assert!(packet.contains("played e5 d5 c5; 1 retry; solution shown; response 5.3 s"));
    assert!(packet.ends_with("</practice_session>"));
    let cancelled = CancellationToken::new();
    cancelled.cancel();
    assert_eq!(
        feedback_packet(Some(&store), &notebook(&dir), "s1", "turn-1", &cancelled).await,
        Err(PacketFailure::Cancelled)
    );
}

fn store_path(dir: &tempfile::TempDir) -> std::path::PathBuf {
    dir.path().join("coach").join(STORE_FILE_NAME)
}

fn write_db(path: &std::path::Path, version: i32) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let connection = rusqlite::Connection::open(path).unwrap();
    connection
        .execute_batch(&format!(
            "CREATE TABLE PracticeSessions (Id TEXT); CREATE TABLE PracticeAttempts (X TEXT); \
             PRAGMA user_version = {version};"
        ))
        .unwrap();
}

#[tokio::test]
async fn a_newer_store_is_left_untouched_and_answered_unavailable() {
    let dir = tempfile::tempdir().unwrap();
    let path = store_path(&dir);
    write_db(&path, SCHEMA_VERSION + 1);
    let before = std::fs::read(&path).unwrap();
    let store = PracticeSessionStore::for_test(AppDataDir::for_test(dir.path()));
    assert_eq!(
        append_session(&store, practice("s1"), vec![right(T0)]).await,
        Err(CoachError::Unavailable)
    );
    assert_eq!(
        recorded_puzzle(&store, &notebook(&dir), "s1".into(), 1).await,
        Err(CoachError::Unavailable)
    );
    assert_eq!(std::fs::read(&path).unwrap(), before);
}

#[cfg(unix)]
#[tokio::test]
async fn a_store_that_cannot_be_read_is_left_untouched_and_read_again_later() {
    let dir = tempfile::tempdir().unwrap();
    let path = store_path(&dir);
    let store = PracticeSessionStore::for_test(AppDataDir::for_test(dir.path()));
    append_session(&store, practice("s1"), vec![right(T0)])
        .await
        .unwrap();
    store.shutdown().await;
    let before = std::fs::read(&path).unwrap();
    let Some(unreadable) = UnreadableFile::new(&path) else {
        return;
    };

    let store = PracticeSessionStore::for_test(AppDataDir::for_test(dir.path()));
    assert_eq!(
        append_session(&store, practice("s2"), vec![right(T0)]).await,
        Err(CoachError::Unavailable)
    );

    drop(unreadable);
    assert_eq!(std::fs::read(&path).unwrap(), before);
    let store = PracticeSessionStore::for_test(AppDataDir::for_test(dir.path()));
    assert!(store
        .read("s1".into(), 0, 1, &CancellationToken::new())
        .await
        .unwrap()
        .is_some());
}

#[tokio::test]
async fn a_damaged_or_older_store_is_created_again_empty() {
    let dir = tempfile::tempdir().unwrap();
    let path = store_path(&dir);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, b"this is not a database at all, only some bytes").unwrap();
    let store = PracticeSessionStore::for_test(AppDataDir::for_test(dir.path()));
    append_session(&store, practice("s1"), vec![right(T0)])
        .await
        .unwrap();
    assert!(store
        .read("s1".into(), 0, 1, &CancellationToken::new())
        .await
        .unwrap()
        .is_some());

    let dir = tempfile::tempdir().unwrap();
    write_db(&store_path(&dir), 0);
    let store = PracticeSessionStore::for_test(AppDataDir::for_test(dir.path()));
    assert!(store
        .list(0, 20, &CancellationToken::new())
        .await
        .unwrap()
        .0
        .is_empty());
}

#[tokio::test]
async fn an_append_of_more_than_fifty_attempts_is_refused() {
    let (store, _dir) = store();
    let attempts = (0..=MAX_ATTEMPTS_PER_APPEND)
        .map(|index| right(T0 + index as f64))
        .collect();
    assert_eq!(
        append_session(&store, practice("s1"), attempts).await,
        Err(CoachError::InvalidInput)
    );
    assert!(store
        .read("s1".into(), 0, 1, &CancellationToken::new())
        .await
        .unwrap()
        .is_none());
}

#[tokio::test]
async fn a_new_card_shown_first_is_counted_apart_and_read_without_a_response_time() {
    let (store, dir) = store();
    let introduced = PracticeAttemptInput {
        result: PracticeAttemptResult::Introduced,
        response_ms: 900,
        ..right(T0)
    };
    append_session(&store, practice("s1"), vec![introduced, right(T0 + 5000.0)])
        .await
        .unwrap();
    let text = run_tool(&tools(&store, &dir), json!({ "session": "s1" })).await;
    assert!(
        text.contains("2 attempts: 1 right, 0 wrong, 1 new shown first;"),
        "{text}"
    );
    // The new card's time is no answer time: the average is the asked card's alone.
    assert!(text.contains("average response 2.1 s."), "{text}");
    assert!(
        text.contains(&format!(
            "\n1. [introduced] FEN {START}; expected e4; played e4\n"
        )),
        "{text}"
    );
}

const BLACK_TO_MOVE: &str = "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2";

fn node(uci: &str, children: Vec<TrainingTreeNode>) -> TrainingTreeNode {
    TrainingTreeNode {
        r#move: uci.into(),
        children,
    }
}

pub(crate) fn recorded(at: f64, number: i32) -> PracticeAttemptInput {
    PracticeAttemptInput {
        exercise: format!("tactics#{number}"),
        fen: BLACK_TO_MOVE.into(),
        result: PracticeAttemptResult::Wrong,
        expected: None,
        moves: vec!["Nc6".into(), "Bb5".into(), "a6".into()],
        retries: 0,
        hint: false,
        solution_shown: false,
        response_ms: 41_000,
        at,
        verdict: Some(PracticeVerdict {
            correct: false,
            rating_change: Some(-8),
            shown_line: vec!["Nc6".into(), "Bc4".into()],
            incorrect_move: Some("Bb5".into()),
            correct_move: Some("Bc4".into()),
        }),
        puzzle: Some(PracticePuzzle {
            kind: TrainingPuzzleType::Tactic,
            classified_as: None,
            difficulty: Some(250),
            player_rating_before: Some(1850.4),
            tree: node(
                "b8c6",
                vec![
                    node("f1b5", vec![node("a7a6", vec![])]),
                    node("f1c4", vec![node("g8f6", vec![])]),
                ],
            ),
            verdict: TrainingVerdict {
                is_correct: false,
                too_short: false,
                rating_change: -8.0,
                player_rating: Some(1842.4),
                puzzle_rating: 2010.0,
                rated: true,
                rating_pending: false,
                feedback: TrainingFeedback::OpponentDefenseWeak {
                    sans: vec!["Bb5".into()],
                },
                correct_variation: vec!["b8c6".into(), "f1c4".into()],
                incorrect_move: Some("f1b5".into()),
                correct_move: Some("f1c4".into()),
                incorrect_move_path: Some(vec![0]),
                evaluation: None,
                explanation: None,
            },
            pre_moves: None,
            announced: None,
            revealed: false,
            opening: None,
        }),
        round: None,
        line: None,
    }
}

pub(crate) fn changed(
    at: f64,
    number: i32,
    change: impl FnOnce(&mut PracticeAttemptInput, &mut PracticePuzzle),
) -> PracticeAttemptInput {
    let mut attempt = recorded(at, number);
    let mut puzzle = attempt.puzzle.take().unwrap();
    change(&mut attempt, &mut puzzle);
    attempt.puzzle = Some(puzzle);
    attempt
}

pub(crate) fn too_short(at: f64, number: i32) -> PracticeAttemptInput {
    changed(at, number, |attempt, puzzle| {
        attempt.result = PracticeAttemptResult::TooShort;
        attempt.verdict = None;
        attempt.response_ms = 5_000;
        puzzle.tree = node("b8c6", vec![]);
        puzzle.verdict.too_short = true;
        puzzle.verdict.feedback = TrainingFeedback::LineTooShort;
        puzzle.verdict.correct_variation = Vec::new();
        puzzle.verdict.incorrect_move_path = None;
    })
}

pub(crate) fn solved(at: f64, number: i32) -> PracticeAttemptInput {
    changed(at, number, |attempt, puzzle| {
        attempt.result = PracticeAttemptResult::Right;
        attempt.verdict = None;
        puzzle.verdict.is_correct = true;
        puzzle.verdict.feedback = TrainingFeedback::Correct;
        puzzle.verdict.incorrect_move_path = None;
    })
}

#[tokio::test]
async fn a_recorded_puzzle_reads_with_every_branch_its_ratings_and_its_reason() {
    let (store, dir) = store();
    append_session(&store, riddle("r1"), vec![recorded(T0, 770261)])
        .await
        .unwrap();
    let text = run_tool(&tools(&store, &dir), json!({ "session": "r1" })).await;
    assert!(
        text.contains(&format!(
            "1. [wrong] puzzle tactics#770261, tactical, puzzle rating 2010, player's rating \
             before 1850, requested difficulty +250, rated, FEN {BLACK_TO_MOVE}; submitted \
             2...Nc6 3.Bb5 (3.Bc4 Nf6) 3...a6; submitted after 41.0 s; reason: weak opponent \
             defence (Bb5), wrong move 3.Bb5 (half-move 2, White, played for the opponent), right \
             move Bc4; solution Nc6 Bc4; rating -8\n"
        )),
        "{text}"
    );
    assert!(
        text.contains(
            "\nPuzzles: 0 right at the first submission, 0 right after one that was too short; \
             not right: 1 weak opponent defence; average puzzle rating 2010 (+160 against the \
             player's rating before).\n"
        ),
        "{text}"
    );
}

#[tokio::test]
async fn a_too_short_submission_is_its_own_row_and_counted_apart() {
    let (store, dir) = store();
    let stored = append_session(&store, riddle("r1"), vec![too_short(T0, 7)])
        .await
        .unwrap();
    assert_eq!(stored.last_number, Some(1));
    append_session(
        &store,
        riddle("r1"),
        vec![solved(T0 + 9.0, 7), solved(T0 + 10.0, 8)],
    )
    .await
    .unwrap();
    let text = run_tool(&tools(&store, &dir), json!({ "session": "r1" })).await;
    for expected in [
        "2 attempts: 2 right, 0 wrong, 0 new shown first;",
        // The short submission's 5 s are no answer time.
        "average response 41.0 s; 1 more submissions were correct but too short.",
        "Puzzles: 1 right at the first submission, 1 right after one that was too short; average",
        "\n1. [tooShort] puzzle tactics#7,",
        "submitted 2...Nc6; submitted after 5.0 s; correct but too short, the puzzle stayed open\n",
        "\n2. [right] puzzle tactics#7,",
    ] {
        assert!(text.contains(expected), "{expected}: {text}");
    }
    // The totals cover the whole session on a later page too.
    let page = run_tool(
        &tools(&store, &dir),
        json!({ "session": "r1", "offset": 2 }),
    )
    .await;
    assert!(page.contains("1 right after one"), "{page}");
    assert!(!page.contains("\n2. [right]"), "{page}");
}

pub(crate) fn estimate(at: f64, number: i32) -> PracticeAttemptInput {
    changed(at, number, |attempt, puzzle| {
        attempt.moves = Vec::new();
        attempt.verdict = None;
        puzzle.kind = TrainingPuzzleType::Evaluation;
        puzzle.tree = node("", vec![]);
        puzzle.verdict.feedback = TrainingFeedback::Incorrect;
        puzzle.verdict.correct_variation = Vec::new();
        puzzle.verdict.incorrect_move = None;
        puzzle.verdict.correct_move = None;
        puzzle.verdict.incorrect_move_path = None;
        puzzle.verdict.evaluation = Some(EvaluationVerdict {
            guess: Some(0.5),
            actual: -1.2,
            uncapped: None,
            lower: -1.9,
            upper: -0.5,
            depth: Some(26),
        });
    })
}

#[tokio::test]
async fn an_estimate_reaches_the_coach_as_a_comparison() {
    let (store, dir) = store();
    append_session(&store, riddle("r1"), vec![estimate(T0, 7)])
        .await
        .unwrap();
    let text = run_tool(&tools(&store, &dir), json!({ "session": "r1" })).await;
    for expected in [
        "; estimated +0.5, Stockfish at depth 26 -1.2 (",
        "reason: position estimated too good for White",
        "1 positions estimated, on average 1.70 pawns off",
    ] {
        assert!(text.contains(expected), "{expected}: {text}");
    }
    assert!(!text.contains("nothing submitted"), "{text}");
}

#[tokio::test]
async fn a_record_that_does_not_hold_together_is_refused() {
    let (store, dir) = store();
    let cases = [
        changed(T0, 7, |_, puzzle| puzzle.tree = node("b8b6", vec![])),
        changed(T0, 7, |_, puzzle| puzzle.tree = node("", vec![])),
        changed(T0, 7, |_, puzzle| {
            puzzle.verdict.correct_variation = vec!["b8c6".into(); MAX_SHOWN_PLIES + 1];
        }),
        changed(T0, 7, |_, puzzle| {
            puzzle.verdict.feedback = TrainingFeedback::IllegalMove {
                san: "x".repeat(400),
            };
        }),
        changed(T0, 7, |attempt, _| attempt.exercise = "no number".into()),
        PracticeAttemptInput {
            puzzle: None,
            round: None,
            ..too_short(T0, 7)
        },
    ];
    for attempt in cases {
        assert_eq!(
            append_session(&store, riddle("r1"), vec![attempt]).await,
            Err(CoachError::InvalidInput)
        );
    }
    // Repertoire Practice has no puzzles.
    assert_eq!(
        append_session(&store, practice("p1"), vec![recorded(T0, 7)]).await,
        Err(CoachError::InvalidInput)
    );
    // With the solution shown, nothing has to be entered.
    let shown = changed(T0, 7, |attempt, puzzle| {
        attempt.solution_shown = true;
        puzzle.tree = node("", vec![]);
        puzzle.verdict.incorrect_move_path = None;
    });
    append_session(&store, riddle("r1"), vec![shown])
        .await
        .unwrap();
    let text = run_tool(&tools(&store, &dir), json!({ "session": "r1" })).await;
    assert!(
        text.contains("; nothing submitted; submitted after 41.0 s; reason: solution shown"),
        "{text}"
    );
}

#[tokio::test]
async fn a_store_from_before_the_records_keeps_its_sessions_and_takes_new_ones() {
    let dir = tempfile::tempdir().unwrap();
    {
        let store = PracticeSessionStore::for_test(AppDataDir::for_test(dir.path()));
        append_session(&store, riddle("old"), vec![puzzle(T0)])
            .await
            .unwrap();
        store.shutdown().await;
    }
    let connection = rusqlite::Connection::open(store_path(&dir)).unwrap();
    connection
        .execute_batch(
            "ALTER TABLE PracticeAttempts DROP COLUMN Puzzle; \
             ALTER TABLE PracticeAttempts DROP COLUMN Note; \
             ALTER TABLE PracticeAttempts DROP COLUMN Line;",
        )
        .unwrap();
    drop(connection);

    let store = PracticeSessionStore::for_test(AppDataDir::for_test(dir.path()));
    append_session(&store, riddle("new"), vec![recorded(T0, 7)])
        .await
        .unwrap();
    let old = run_tool(&tools(&store, &dir), json!({ "session": "old" })).await;
    assert!(old.contains("played Rh8+ Kd7; hint used"), "{old}");
    assert!(!old.contains("Puzzles:"), "{old}");
    let new = run_tool(&tools(&store, &dir), json!({ "session": "new" })).await;
    assert!(new.contains("(3.Bc4 Nf6)"), "{new}");
    // An old attempt holds no record to open.
    assert_eq!(
        recorded_puzzle(&store, &notebook(&dir), "old".into(), 1).await,
        Err(CoachError::NotFound)
    );
}

#[tokio::test]
async fn a_recorded_puzzle_opens_and_its_failures_have_their_codes() {
    let (store, dir) = store();
    append_session(&store, riddle("r1"), vec![recorded(T0, 770261)])
        .await
        .unwrap();
    let record = recorded_puzzle(&store, &notebook(&dir), "r1".into(), 1)
        .await
        .unwrap();
    assert_eq!(record.puzzle_id, 770261);
    assert_eq!(record.fen, BLACK_TO_MOVE);
    assert_eq!(Some(record.puzzle), recorded(T0, 770261).puzzle);
    for (session, attempt, code) in [
        ("r1", 2, CoachError::NotFound),
        ("gone", 1, CoachError::NotFound),
        ("r1", 0, CoachError::InvalidInput),
        ("bad id", 1, CoachError::InvalidInput),
    ] {
        assert_eq!(
            recorded_puzzle(&store, &notebook(&dir), session.into(), attempt).await,
            Err(code)
        );
    }
    let connection = rusqlite::Connection::open(store_path(&dir)).unwrap();
    connection
        .execute("UPDATE PracticeAttempts SET Puzzle = '{}'", [])
        .unwrap();
    assert_eq!(
        recorded_puzzle(&store, &notebook(&dir), "r1".into(), 1).await,
        Err(CoachError::Storage)
    );
    // The session itself still reads, as one without the record.
    let text = run_tool(&tools(&store, &dir), json!({ "session": "r1" })).await;
    assert!(text.contains("; played Nc6 Bb5 a6;"), "{text}");
}

#[tokio::test]
async fn a_session_starts_when_its_first_exercise_is_shown_and_counts_no_breaks() {
    let (store, _dir) = store();
    let start = riddle("active");
    let minute = 60_000.0;
    let answered = |at: f64, response_ms| PracticeAttemptInput {
        response_ms,
        ..right(at)
    };
    // Two minutes on the first exercise, three to the second answer, then an hour away.
    let attempts = [
        answered(T0, 120_000),
        answered(T0 + 3.0 * minute, 30_000),
        answered(T0 + 63.0 * minute, 20_000),
    ];
    append_session(&store, start, attempts.to_vec())
        .await
        .unwrap();
    let (sessions, _) = store.list(0, 20, &CancellationToken::new()).await.unwrap();
    assert_eq!(sessions[0].started_at, T0 as i64 - 120_000);
    assert_eq!(sessions[0].active_ms, (2 + 3 + 10) * 60_000);
    let (text, _) = format_list(&sessions, 0, 1, &time, 4096);
    assert!(text.contains("; about 15 min spent;"), "{text}");
}

/// The next puzzle stays on the board of a tab left open over night.
#[tokio::test]
async fn an_exercise_left_open_starts_its_session_at_the_answer_and_counts_no_time() {
    let (store, _dir) = store();
    let answered = |at: f64, response_ms| PracticeAttemptInput {
        response_ms,
        ..right(at)
    };
    let minute = 60_000.0;
    append_session(
        &store,
        riddle("overnight"),
        vec![
            answered(T0, 9 * 3_600_000),
            answered(T0 + 3.0 * minute, 30_000),
        ],
    )
    .await
    .unwrap();
    // An hour of thought is still a response, counted up to the ten minutes of any gap.
    append_session(&store, riddle("long"), vec![answered(T0, 3_600_000)])
        .await
        .unwrap();
    let (sessions, _) = store.list(0, 20, &CancellationToken::new()).await.unwrap();
    assert_eq!(
        (sessions[1].started_at, sessions[1].active_ms),
        (T0 as i64, 3 * 60_000)
    );
    assert_eq!(
        (sessions[0].started_at, sessions[0].active_ms),
        (T0 as i64 - 3_600_000, 10 * 60_000)
    );
}

#[tokio::test]
async fn every_stored_session_can_be_listed() {
    let (store, dir) = store();
    for index in 1..=45 {
        append_session(
            &store,
            riddle(&format!("s{index}")),
            vec![recorded(T0, index)],
        )
        .await
        .unwrap();
    }
    let tools = tools(&store, &dir);
    let mut offset = 0;
    let mut seen = Vec::new();
    loop {
        let page = run_tool(&tools, json!({ "offset": offset })).await;
        assert!(page.len() <= MAX_TOOL_RESULT_BYTES);
        assert!(page.contains("not right: 1 weak opponent defence"));
        let before = seen.len();
        seen.extend(
            page.lines()
                .filter_map(|line| line.strip_prefix("Session "))
                .map(|line| line.split(' ').next().unwrap().to_owned()),
        );
        assert!(seen.len() > before && seen.len() <= before + 20);
        offset = seen.len();
        if !page.contains(&format!("practice_sessions {{ offset: {offset} }}")) {
            break;
        }
    }
    let expected: Vec<String> = (1..=45).rev().map(|index| format!("s{index}")).collect();
    assert_eq!(seen, expected);
    let past = run_tool(&tools, json!({ "offset": 45 })).await;
    assert!(
        past.contains("invalidArguments") && past.contains("below 45"),
        "{past}"
    );
}

#[test]
fn a_list_page_stops_before_a_session_that_does_not_fit() {
    let session = |id: &str| SessionSummary {
        id: id.into(),
        surface: PracticeSurface::Practice,
        subject: "x".repeat(200),
        started_at: T0 as i64,
        last_at: T0 as i64,
        ended_at: None,
        attempts: 1,
        cut: false,
        right: 1,
        wrong: 0,
        introduced: 0,
        too_short: 0,
        hints: 0,
        solutions: 0,
        average_ms: None,
        active_ms: 0,
        puzzles: None,
        rounds: None,
        finished: 0,
        run: None,
    };
    let sessions = [session("a"), session("b"), session("c")];
    let (text, tail) = format_list(&sessions, 5, 8, &time, 900);
    assert!(
        text.starts_with("Practice sessions 6 to 7 of 8, newest first:\n\nSession a "),
        "{text}"
    );
    assert!(!text.contains("Session c "), "{text}");
    assert_eq!(
        tail.as_deref(),
        Some("(1 older sessions follow; list them with practice_sessions { offset: 7 }.)")
    );
}

pub(crate) fn coordinates(id: &str) -> PracticeSessionStart {
    PracticeSessionStart {
        id: id.into(),
        surface: PracticeSurface::Coordinates,
        subject: "Coordinates".into(),
    }
}

pub(crate) fn finished_round(at: f64, score: u32) -> PracticeAttemptInput {
    PracticeAttemptInput {
        exercise: "findSquare".into(),
        fen: START.into(),
        result: PracticeAttemptResult::Finished,
        expected: None,
        moves: vec![],
        retries: 0,
        hint: false,
        solution_shown: false,
        response_ms: 30_000,
        at,
        verdict: None,
        puzzle: None,
        round: Some(PracticeCoordinatesRound {
            mode: CoordinatesMode::FindSquare,
            side: TrainingSide::White,
            seconds: Some(30),
            show_coordinates: false,
            show_pieces: true,
            score,
            mistakes: 1,
            missed: vec!["f6".into()],
        }),
        line: None,
    }
}

#[tokio::test]
async fn coordinates_rounds_are_kept_and_read_as_rounds() {
    let (store, _dir) = store();
    append_session(
        &store,
        coordinates("c1"),
        vec![
            finished_round(T0 + 30_000.0, 18),
            finished_round(T0 + 70_000.0, 21),
        ],
    )
    .await
    .unwrap();
    let cancel = CancellationToken::new();
    let (summary, attempts) = store
        .read("c1".into(), 0, 10, &cancel)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(summary.started_at, T0 as i64);
    let (text, tail) = format_session(&summary, &attempts, 0, &|_| "T".into(), 10_000);
    assert_eq!(
        text,
        "Session c1 (coordinates trainer): Coordinates\nStarted T, no end recorded, last attempt \
         at T.\n2 rounds played to the end; about 1 min spent.\n30-second rounds of Find: 2, best \
         score 21, average 19.5. Squares missed in most rounds: f6 (2).\nAttempts:\n1. Find (the \
         name is given, the player clicks the square), 30 s, from White's side, coordinates \
         hidden, pieces shown: 18 right, 1 wrong answers; missed f6\n2. Find (the name is given, \
         the player clicks the square), 30 s, from White's side, coordinates hidden, pieces shown: \
         21 right, 1 wrong answers; missed f6"
    );
    assert_eq!(tail, None);
    let (listed, total) = store.list(0, 20, &cancel).await.unwrap();
    assert_eq!((listed.len(), total), (1, 1));
    assert!(listed[0].rounds.is_some());
}

#[tokio::test]
async fn a_round_belongs_to_the_coordinates_trainer_and_to_nothing_else() {
    let (store, _dir) = store();
    let without = PracticeAttemptInput {
        round: None,
        ..finished_round(T0, 3)
    };
    let as_answer = PracticeAttemptInput {
        result: PracticeAttemptResult::Right,
        ..finished_round(T0, 3)
    };
    let mut off_board = finished_round(T0, 3);
    off_board.round.as_mut().unwrap().missed = vec!["z9".into()];
    for (session, attempt) in [
        (practice("p"), finished_round(T0, 3)),
        (riddle("r"), finished_round(T0, 3)),
        (practice("p"), without.clone()),
        (coordinates("c"), without),
        (coordinates("c"), right(T0)),
        (coordinates("c"), as_answer),
        (coordinates("c"), off_board),
    ] {
        assert_eq!(
            append_session(&store, session, vec![attempt]).await,
            Err(CoachError::InvalidInput)
        );
    }
}

#[tokio::test]
async fn a_store_from_before_the_rounds_takes_them_and_keeps_its_sessions() {
    let dir = tempfile::tempdir().unwrap();
    let app_data = || AppDataDir::for_test(dir.path());
    let before = PracticeSessionStore::for_test(app_data());
    append_session(&before, practice("old"), vec![right(T0)])
        .await
        .unwrap();
    before.shutdown().await;
    let file = dir.path().join("coach").join(STORE_FILE_NAME);
    Connection::open(&file)
        .unwrap()
        .execute_batch("ALTER TABLE PracticeAttempts DROP COLUMN Round")
        .unwrap();
    let after = PracticeSessionStore::for_test(app_data());
    append_session(&after, coordinates("new"), vec![finished_round(T0, 5)])
        .await
        .unwrap();
    let (listed, _) = after.list(0, 20, &CancellationToken::new()).await.unwrap();
    let ids: Vec<&str> = listed.iter().map(|session| session.id.as_str()).collect();
    assert_eq!(ids, ["new", "old"]);
}

fn training_session(id: &str) -> PracticeSessionStart {
    PracticeSessionStart {
        id: id.into(),
        surface: PracticeSurface::Chessriddle,
        subject: "ChessRiddle training session, saved plan".into(),
    }
}

#[tokio::test]
async fn a_training_session_reads_as_one_with_its_rounds_its_results_and_its_plan() {
    let (store, dir) = store();
    let run = crate::coach::run_records::tests::finished_run();
    assert_eq!(
        describe_run(&store, "run-7".into(), run.clone()).await,
        Ok(false),
        "nothing of the session is stored yet"
    );
    append_session(
        &store,
        training_session("run-7"),
        vec![
            solved(T0, 1),
            finished_round(T0 + 40_000.0, 18),
            recorded(T0 + 90_000.0, 2),
        ],
    )
    .await
    .unwrap();
    assert_eq!(describe_run(&store, "run-7".into(), run).await, Ok(true));
    let cancel = CancellationToken::new();
    let (summary, attempts) = store
        .read("run-7".into(), 0, 10, &cancel)
        .await
        .unwrap()
        .unwrap();
    // The round's 30 seconds are no response time.
    assert_eq!(summary.average_ms, Some(41_000));
    let (text, _) = format_session(&summary, &attempts, 0, &|_| "T".into(), 20_000);
    for part in [
        "2 attempts: 1 right, 1 wrong",
        "; 1 coordinates rounds besides.",
        "best score 18",
        "warm-up 2 of 3 right",
        "tactics 2244 to 2251 (+7)",
        "Plan of the session: warm-up: 2 tactical (fork)",
        "\n2. Find (the name is given",
        "\n3. [wrong] puzzle tactics#2",
    ] {
        assert!(text.contains(part), "{part} in {text}");
    }
    let listed = run_tool(&tools(&store, &dir), json!({})).await;
    assert!(listed.contains("warm-up 2 of 3 right"));
    assert!(
        !listed.contains("Plan of the session"),
        "the list stays short"
    );
}

#[tokio::test]
async fn a_resumed_training_session_goes_on_in_its_record_and_is_the_newest_again() {
    let (store, _dir) = store();
    let append = |start, at| append_session(&store, start, vec![solved(at, 1)]);
    append(training_session("run-7"), T0).await.unwrap();
    end_session(&store, "run-7".into(), T0 as i64 + 1000)
        .await
        .unwrap();
    append(riddle("other"), T0 + 5000.0).await.unwrap();
    let resumed = append(training_session("run-7"), T0 + 9000.0)
        .await
        .unwrap();
    assert_eq!(resumed.last_number, Some(2));
    let (listed, total) = store.list(0, 20, &CancellationToken::new()).await.unwrap();
    let ids: Vec<&str> = listed.iter().map(|session| session.id.as_str()).collect();
    assert_eq!((ids, total), (vec!["run-7", "other"], 2));
    assert_eq!(listed[0].ended_at, None);
}

#[tokio::test]
async fn the_gap_a_resumed_training_session_leaves_costs_no_stored_session() {
    let (store, _dir) = store();
    // Two older sessions first: the gap must lie above the one that has to go.
    for id in ["s0", "s1"] {
        append_session(&store, practice(id), vec![right(T0)])
            .await
            .unwrap();
    }
    append_session(&store, training_session("run-1"), vec![solved(T0, 1)])
        .await
        .unwrap();
    for index in 3..MAX_SESSIONS {
        append_session(&store, practice(&format!("s{index}")), vec![right(T0)])
            .await
            .unwrap();
    }
    end_session(&store, "run-1".into(), T0 as i64)
        .await
        .unwrap();
    append_session(&store, training_session("run-1"), vec![solved(T0, 2)])
        .await
        .unwrap();
    append_session(&store, practice("new"), vec![right(T0)])
        .await
        .unwrap();
    let cancel = CancellationToken::new();
    let (_, total) = store.list(0, 1, &cancel).await.unwrap();
    assert_eq!(i64::from(total), MAX_SESSIONS);
    let read = |id: &str| store.read(id.into(), 0, 10, &cancel);
    assert!(read("s0").await.unwrap().is_none(), "the oldest one went");
    assert!(read("s1").await.unwrap().is_some(), "and only that one");
    let (_, kept) = read("run-1").await.unwrap().unwrap();
    assert_eq!(kept.len(), 2);
}

#[tokio::test]
async fn results_belong_to_a_training_session_only() {
    let (store, _dir) = store();
    let run = crate::coach::run_records::tests::finished_run();
    append_session(&store, riddle("r"), vec![solved(T0, 1)])
        .await
        .unwrap();
    assert_eq!(
        describe_run(&store, "r".into(), run.clone()).await,
        Err(CoachError::InvalidInput)
    );
    let mut bad = run;
    bad.planned_minutes = u32::MAX;
    assert_eq!(
        describe_run(&store, "run-7".into(), bad).await,
        Err(CoachError::InvalidInput)
    );
    let elsewhere = PracticeSessionStart {
        surface: PracticeSurface::Coordinates,
        ..training_session("run-7")
    };
    assert_eq!(
        append_session(&store, elsewhere, vec![finished_round(T0, 3)]).await,
        Err(CoachError::InvalidInput)
    );
}

#[tokio::test]
async fn a_store_from_before_the_training_sessions_keeps_its_sessions_and_takes_results() {
    let dir = tempfile::tempdir().unwrap();
    let app_data = || AppDataDir::for_test(dir.path());
    let before = PracticeSessionStore::for_test(app_data());
    append_session(&before, training_session("run-7"), vec![solved(T0, 1)])
        .await
        .unwrap();
    before.shutdown().await;
    Connection::open(dir.path().join("coach").join(STORE_FILE_NAME))
        .unwrap()
        .execute_batch("ALTER TABLE PracticeSessions DROP COLUMN Run")
        .unwrap();
    let after = PracticeSessionStore::for_test(app_data());
    let run = crate::coach::run_records::tests::finished_run();
    assert_eq!(describe_run(&after, "run-7".into(), run).await, Ok(true));
}

#[tokio::test]
async fn announced_moves_are_kept_when_they_lead_to_the_puzzle() {
    let (store, _dir) = store();
    let with = |moves: &[&str], count| {
        changed(T0, 5, |_, puzzle| {
            puzzle.kind = TrainingPuzzleType::PreMoves;
            puzzle.pre_moves = Some(count);
            puzzle.announced = Some(PracticeAnnounced {
                from: AFTER_E4.into(),
                moves: moves.iter().map(|san| (*san).into()).collect(),
            });
        })
    };
    append_session(&store, riddle("r"), vec![with(&["e5", "Nf3"], 2)])
        .await
        .unwrap();
    let (summary, attempts) = store
        .read("r".into(), 0, 10, &CancellationToken::new())
        .await
        .unwrap()
        .unwrap();
    let (text, _) = format_session(&summary, &attempts, 0, &|_| "T".into(), 20_000);
    assert!(
        text.contains(&format!(
            "2 half-moves announced: 1...e5 2.Nf3 from the shown FEN {AFTER_E4}"
        )),
        "{text}"
    );
    for refused in [
        with(&["e5", "Nc3"], 2),
        with(&["e5", "Ke3"], 2),
        with(&["e5", "Nf3"], 3),
        changed(T0, 5, |_, puzzle| {
            puzzle.announced = Some(PracticeAnnounced {
                from: BLACK_TO_MOVE.into(),
                moves: vec![],
            });
        }),
    ] {
        assert_eq!(
            append_session(&store, riddle("r"), vec![refused]).await,
            Err(CoachError::InvalidInput)
        );
    }
}

#[test]
fn every_surface_is_stored_and_read_back_by_its_key() {
    for surface in [
        PracticeSurface::Practice,
        PracticeSurface::Chessriddle,
        PracticeSurface::Coordinates,
        PracticeSurface::OfflinePuzzles,
        PracticeSurface::Endgames,
    ] {
        assert_eq!(PracticeSurface::from_key(surface.key()), Some(surface));
        // A surface the list query leaves out would be stored and never read.
        assert!(
            KNOWN_SURFACE.contains(&format!("'{}'", surface.key())),
            "{surface:?}"
        );
    }
}

#[tokio::test]
async fn a_time_nobody_measured_is_neither_printed_nor_averaged() {
    // f-20261225-22: with Track Time off an offline puzzle is stored with 0 ms.
    let (store, _dir) = store();
    let start = PracticeSessionStart {
        id: "o1".into(),
        surface: PracticeSurface::OfflinePuzzles,
        subject: "Offline puzzles: Lichess".into(),
    };
    let timed = |response_ms, at| PracticeAttemptInput {
        response_ms,
        ..right(at)
    };
    append_session(
        &store,
        start,
        vec![timed(0, T0), timed(9000, T0 + 10_000.0)],
    )
    .await
    .unwrap();
    let (summary, attempts) = store
        .read("o1".into(), 0, 10, &CancellationToken::new())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(summary.average_ms, Some(9000));
    let line = |index: usize| attempt_line(PracticeSurface::OfflinePuzzles, &attempts[index]);
    assert!(line(0).ends_with("; played e4"), "{}", line(0));
    assert!(
        line(1).ends_with("; played e4; response 9.0 s"),
        "{}",
        line(1)
    );
}

#[tokio::test]
async fn an_offline_puzzle_and_an_endgame_read_back_with_their_exercise() {
    let (store, _dir) = store();
    let cancel = CancellationToken::new();
    for (id, surface, subject, exercise, label) in [
        (
            "o1",
            PracticeSurface::OfflinePuzzles,
            "Offline puzzles: Lichess",
            "puzzle 42, rating 1512",
            "offline puzzles",
        ),
        (
            "e1",
            PracticeSurface::Endgames,
            "Endgame trainer",
            "kingPawnKing, defender, opposition, level 2",
            "endgame trainer",
        ),
    ] {
        let start = PracticeSessionStart {
            id: id.into(),
            surface,
            subject: subject.into(),
        };
        let attempt = PracticeAttemptInput {
            exercise: exercise.into(),
            ..right(T0)
        };
        append_session(&store, start, vec![attempt]).await.unwrap();
        let (summary, attempts) = store
            .read(id.into(), 0, 10, &cancel)
            .await
            .unwrap()
            .unwrap();
        let (text, _) = format_session(&summary, &attempts, 0, &|_| "T".into(), 10_000);
        assert!(
            text.starts_with(&format!("Session {id} ({label}): {subject}\n")),
            "{text}"
        );
        assert!(
            text.contains(&format!(
                "1. [right] {exercise}; FEN {START}; expected e4; played e4"
            )),
            "{text}"
        );
    }
}

/// f-20261225-36: the wrong moves of an endgame, which the line on the board no longer holds, and a
/// line longer than the kept moves.
#[tokio::test]
async fn an_endgame_reads_back_with_its_wrong_moves_and_what_was_cut() {
    let (store, dir) = store();
    let start = PracticeSessionStart {
        id: "e1".into(),
        surface: PracticeSurface::Endgames,
        subject: "Endgame trainer".into(),
    };
    let mistake = |played: &str, correct: Option<&str>| PracticeMistake {
        fen: START.into(),
        played: played.into(),
        correct: correct.map(Into::into),
        reason: EndgameThrownReason::WinLost,
    };
    let solved = PracticeAttemptInput {
        expected: None,
        retries: 2,
        line: Some(PracticePlayedLine {
            own_moves: 1,
            mistakes: vec![mistake("f3", Some("e4")), mistake("g4", None)],
        }),
        ..right(T0)
    };
    // The twelfth own move threw the win; only the first ten are kept.
    let long = PracticeAttemptInput {
        expected: None,
        result: PracticeAttemptResult::Wrong,
        moves: vec!["Kd2".into(); MAX_MOVES_PLAYED],
        retries: 1,
        line: Some(PracticePlayedLine {
            own_moves: 12,
            mistakes: vec![mistake("Kc3", Some("Kd3"))],
        }),
        ..right(T0 + 1000.0)
    };
    // As before the record: a first-try solve has none.
    let first_try = PracticeAttemptInput {
        expected: None,
        ..right(T0 + 2000.0)
    };
    append_session(&store, start.clone(), vec![solved, long, first_try])
        .await
        .unwrap();
    let text = run_tool(&tools(&store, &dir), json!({ "session": "e1" })).await;
    assert!(
        text.contains(&format!(
            "; played e4; 2 wrong moves: f3 in FEN {START} gave up the win (e4 was correct), then \
             g4 in FEN {START} gave up the win; response"
        )),
        "{text}"
    );
    assert!(
        text.contains(&format!(
            " Kd2 (the first 10 of 12 own moves); 1 wrong move: Kc3 in FEN {START} gave up the win \
             (Kd3 was correct); response"
        )),
        "{text}"
    );
    assert!(text.contains("; played e4; response"), "{text}");
    // A record that does not hold together with its attempt is refused.
    let uncounted = PracticeAttemptInput {
        line: Some(PracticePlayedLine {
            own_moves: 1,
            mistakes: vec![mistake("f3", None)],
        }),
        ..right(T0 + 3000.0)
    };
    assert_eq!(
        append_session(&store, start, vec![uncounted]).await,
        Err(CoachError::InvalidInput)
    );
}
