use std::sync::Arc;

use serde_json::json;
use tokio_util::sync::CancellationToken;

use super::*;
use crate::{coach::backend::ToolCall, infra::path_authority::AppDataDir};

const START: &str = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const AFTER_E4: &str = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
const T0: f64 = 1_765_620_000_000.0;

fn store() -> (Arc<PracticeSessionStore>, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let store = PracticeSessionStore::for_test(AppDataDir::for_test(dir.path()));
    (store, dir)
}

fn practice(id: &str) -> PracticeSessionStart {
    PracticeSessionStart {
        id: id.into(),
        surface: PracticeSurface::Practice,
        subject: "Sicilian.pgn, chapter 1, due cards".into(),
    }
}

fn riddle(id: &str) -> PracticeSessionStart {
    PracticeSessionStart {
        id: id.into(),
        surface: PracticeSurface::Chessriddle,
        subject: "ChessRiddle tactics, tactic mode".into(),
    }
}

fn right(at: f64) -> PracticeAttemptInput {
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
    }
}

fn puzzle(at: f64) -> PracticeAttemptInput {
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

fn tools(store: &Arc<PracticeSessionStore>) -> PracticeSessionTools {
    PracticeSessionTools::new(
        Some(Arc::clone(store)),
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
            cut: false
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
    assert_eq!(summary.started_at, T0 as i64);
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
        .list(20, &CancellationToken::new())
        .await
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn attempts_past_the_bound_are_not_stored_and_the_session_says_it_was_cut() {
    let (store, _dir) = store();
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
                cut: false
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
            cut: true
        }
    );
    let (summary, _) = store
        .read("s1".into(), 0, 1, &CancellationToken::new())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(summary.attempts, MAX_ATTEMPTS_PER_SESSION);
    assert!(summary.cut);
    let text = run_tool(&tools(&store), json!({ "session": "s1" })).await;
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
    let listed = store.list(20, &cancel).await.unwrap();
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
    let (store, _dir) = store();
    let tools = tools(&store);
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
                Started t0, ended t20.\n\
                2 attempts: 1 right, 1 wrong, 0 new shown first; 0 with a hint, 1 with the \
                solution shown; average response 3.7 s.";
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
    let (store, _dir) = store();
    append_session(&store, riddle("r1"), vec![puzzle(T0)])
        .await
        .unwrap();
    let text = run_tool(&tools(&store), json!({ "session": "r1" })).await;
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
    let (store, _dir) = store();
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
    let tools = tools(&store);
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
    let (store, _dir) = store();
    append_session(&store, practice("s1"), vec![right(T0)])
        .await
        .unwrap();
    let tools = tools(&store);
    for arguments in [
        json!({ "session": 3 }),
        json!({ "other": true }),
        json!({ "offset": 1 }),
        json!({ "session": "bad id" }),
    ] {
        let text = run_tool(&tools, arguments).await;
        assert!(text.contains("\"code\":\"invalidArguments\""), "{text}");
    }
    let text = run_tool(&tools, json!({ "session": "s1", "offset": 1 })).await;
    assert!(text.contains("\"code\":\"invalidArguments\""), "{text}");
    assert!(text.contains("offset must be below 1"), "{text}");
    let text = run_tool(&tools, json!({ "session": "missing" })).await;
    assert!(text.contains("\"code\":\"notFound\""), "{text}");

    let without = PracticeSessionTools::new(None, "turn-1".into(), CancellationToken::new());
    let text = run_tool(&without, json!({})).await;
    assert!(text.contains("\"code\":\"unavailable\""), "{text}");
    let unconfigured = PracticeSessionTools::new(
        Some(Arc::new(PracticeSessionStore::new())),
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
    let (store, _dir) = store();
    let cancel = CancellationToken::new();
    assert_eq!(
        feedback_packet(Some(&store), "s1", "turn-1", &cancel).await,
        Err(PacketFailure::Unreadable)
    );
    assert_eq!(
        feedback_packet(None, "s1", "turn-1", &cancel).await,
        Err(PacketFailure::Unreadable)
    );
    append_session(&store, practice("s1"), vec![wrong_reveal_retry(T0)])
        .await
        .unwrap();
    let packet = feedback_packet(Some(&store), "s1", "turn-1", &cancel)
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
        feedback_packet(Some(&store), "s1", "turn-1", &cancelled).await,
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
    assert_eq!(std::fs::read(&path).unwrap(), before);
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
        .list(20, &CancellationToken::new())
        .await
        .unwrap()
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
    let (store, _dir) = store();
    let introduced = PracticeAttemptInput {
        result: PracticeAttemptResult::Introduced,
        response_ms: 900,
        ..right(T0)
    };
    append_session(&store, practice("s1"), vec![introduced, right(T0 + 5000.0)])
        .await
        .unwrap();
    let text = run_tool(&tools(&store), json!({ "session": "s1" })).await;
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
