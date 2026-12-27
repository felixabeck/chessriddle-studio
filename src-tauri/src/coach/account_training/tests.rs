use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Mutex as StdMutex,
};

use axum::{
    extract::State,
    http::{HeaderMap, StatusCode, Uri},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};

use super::*;
use crate::{
    chessriddle_training::history::tests::{
        changed, ARENA_TACTIC, EVALUATION, OPENING, PERIOD, TACTIC, TACTIC_BARE, TACTIC_SHORT,
        TACTIC_SHOWN,
    },
    coach::{
        practice_sessions::tests::{recorded, riddle, store},
        test_server::{serve, TestServer},
        training_options::tests::{account, account_at},
    },
    credentials::MemoryCredentialStore,
};

/// What the account's server answers to a read of attempts, and what it was asked.
pub(crate) struct Server {
    pub status: StatusCode,
    pub body: String,
    /// How many requests are never answered.
    pub stalled: AtomicUsize,
    asked: StdMutex<Vec<String>>,
}

impl Server {
    pub(crate) fn answering(body: &str) -> Arc<Self> {
        Self::with_status(StatusCode::OK, body)
    }

    fn with_status(status: StatusCode, body: &str) -> Arc<Self> {
        Arc::new(Self {
            status,
            body: body.to_owned(),
            stalled: AtomicUsize::new(0),
            asked: StdMutex::default(),
        })
    }

    pub(crate) fn asked(&self) -> Vec<String> {
        self.asked.lock().unwrap().clone()
    }
}

async fn attempts(State(server): State<Arc<Server>>, uri: Uri, headers: HeaderMap) -> Response {
    assert_eq!(headers["Authorization"], "Bearer access");
    assert_eq!(headers["X-Puzzle-Payload-Protocol-Max"], "2");
    server.asked.lock().unwrap().push(uri.to_string());
    let stalled = &server.stalled;
    if stalled
        .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |left| {
            left.checked_sub(1)
        })
        .is_ok()
    {
        std::future::pending::<()>().await;
    }
    (server.status, server.body.clone()).into_response()
}

async fn token() -> Json<serde_json::Value> {
    Json(serde_json::json!({
        "access_token": "access", "refresh_token": "next-refresh",
        "token_type": "bearer", "expires_in": 900,
    }))
}

/// A connected account whose server is `server`, kept alive by the other two values.
pub(crate) async fn connected(
    server: &Arc<Server>,
) -> (Arc<OnceLock<AccountOwner>>, TestServer, tempfile::TempDir) {
    let running = serve(
        Router::new()
            .route("/api/v1/desktop-auth/token", post(token))
            .route("/api/v1/users/me/attempts/period", get(attempts))
            .route("/api/v1/users/me/attempts/:attempt/review", get(attempts))
            .route(
                "/api/v1/users/me/arena-answers/:answer/review",
                get(attempts),
            )
            .with_state(Arc::clone(server)),
    );
    let origin = running.url("");
    let (dir, owner) = account_at(&origin, Arc::new(MemoryCredentialStore::default()), true).await;
    (owner, running, dir)
}

fn training(account: Option<Arc<OnceLock<AccountOwner>>>) -> AccountTraining {
    AccountTraining::new(account, "turn-1".into(), CancellationToken::new())
}

fn stamp(ms: i64) -> String {
    format!("t{}", ms / 1000)
}

async fn puzzle(server: &Arc<Server>) -> String {
    let (owner, _running, _dir) = connected(server).await;
    training(Some(owner))
        .run_puzzle(r#"{"attempt":7}"#, stamp)
        .await
        .unwrap()
}

#[tokio::test]
async fn a_period_is_asked_for_once_per_turn_and_another_one_by_itself() {
    let server = Server::answering(PERIOD);
    let (owner, _running, _dir) = connected(&server).await;
    let training = training(Some(owner));
    let first = training.history(0, 1000).await.unwrap();
    let AccountHistory::Read(period) = &*first else {
        panic!("{first:?}")
    };
    assert_eq!(period.attempts.len(), 6);
    assert!(Arc::ptr_eq(
        &first,
        &training.history(0, 1000).await.unwrap()
    ));
    training.history(0, 2000).await.unwrap();
    let path = "/api/v1/users/me/attempts/period?since=1970-01-01T00%3A00%3A00.000Z";
    assert_eq!(
        server.asked(),
        [
            format!("{path}&until=1970-01-01T00%3A00%3A01.000Z"),
            format!("{path}&until=1970-01-01T00%3A00%3A02.000Z"),
        ]
    );
}

/// Both answers may be longer than the 64 KiB that bound the account's other answers.
#[tokio::test]
async fn long_answers_are_read_whole() {
    let pad = |sample: &str, kib: usize| {
        changed(sample, |answer| {
            answer["later"] = "x".repeat(kib * 1024).into()
        })
    };
    // Two full lists of attempts and of Arena answers.
    let full = pad(PERIOD, 3 * 1024);
    let (owner, _running, _dir) = connected(&Server::answering(&full)).await;
    let history = training(Some(owner)).history(0, 1000).await.unwrap();
    assert!(matches!(*history, AccountHistory::Read(_)));
    let text = puzzle(&Server::answering(&pad(TACTIC, 300))).await;
    assert!(text.contains("Attempt 7"), "{text}");
}

#[tokio::test]
async fn a_failed_read_is_kept_for_the_turn_too() {
    let forbidden =
        r#"{"error":{"code":"FORBIDDEN","details":{"reason":"desktop_route_forbidden"}}}"#;
    for (status, body) in [
        (StatusCode::FORBIDDEN, forbidden),
        (StatusCode::NOT_FOUND, r#"{"error":{"code":"NOT_FOUND"}}"#),
        (StatusCode::INTERNAL_SERVER_ERROR, ""),
        (StatusCode::OK, "no json"),
    ] {
        let server = Server::with_status(status, body);
        let (owner, _running, _dir) = connected(&server).await;
        let training = training(Some(owner));
        for _ in 0..2 {
            let history = training.history(0, 1000).await.unwrap();
            assert_eq!(*history, AccountHistory::Unreadable, "{status}");
        }
        assert_eq!(server.asked().len(), 1);
    }
}

#[tokio::test]
async fn no_account_is_told_from_an_account_that_cannot_be_read() {
    let credentials = Arc::new(MemoryCredentialStore::default());
    let (_dir, none) = account(credentials, false).await;
    let history = training(Some(none)).history(0, 1000).await.unwrap();
    assert_eq!(*history, AccountHistory::NotConnected);
    // Nothing listens at this account's server.
    let (_dir, offline) = account(Arc::new(MemoryCredentialStore::default()), true).await;
    for owner in [None, Some(Arc::new(OnceLock::new())), Some(offline)] {
        let history = training(owner).history(0, 1000).await.unwrap();
        assert_eq!(*history, AccountHistory::Unreadable);
    }
}

/// Without its own limit the read would hold the account for the 30 seconds of the client.
#[tokio::test]
async fn a_stalled_read_gives_the_account_back() {
    let server = Server::answering(PERIOD);
    server.stalled.store(1, Ordering::SeqCst);
    let (owner, _running, _dir) = connected(&server).await;
    let started = std::time::Instant::now();
    let stalled = training(Some(Arc::clone(&owner))).history(0, 1000).await;
    assert_eq!(*stalled.unwrap(), AccountHistory::Unreadable);
    let next = training(Some(owner)).history(0, 1000).await.unwrap();
    assert!(matches!(*next, AccountHistory::Read(_)));
    assert!(started.elapsed() < Duration::from_secs(10));
}

#[tokio::test]
async fn a_cancelled_turn_ends_as_cancelled() {
    let server = Server::answering(PERIOD);
    server.stalled.store(1, Ordering::SeqCst);
    let (owner, _running, _dir) = connected(&server).await;
    let cancellation = CancellationToken::new();
    let training = AccountTraining::new(Some(owner), "turn-1".into(), cancellation.clone());
    let (history, ()) = tokio::join!(training.history(0, 1000), async {
        while server.asked().is_empty() {
            tokio::task::yield_now().await;
        }
        cancellation.cancel();
    });
    assert_eq!(history.unwrap_err(), CoachError::Cancelled);
    let puzzle = training.run_puzzle(r#"{"attempt":7}"#, stamp).await;
    assert_eq!(puzzle, Err(CoachError::Cancelled));
}

#[tokio::test]
async fn a_puzzle_reads_in_full() {
    let server = Server::answering(TACTIC);
    let text = puzzle(&server).await;
    assert_eq!(server.asked(), ["/api/v1/users/me/attempts/7/review"]);
    let id: serde_json::Value = serde_json::from_str(TACTIC).unwrap();
    let number = &id["puzzle"]["id"];
    for expected in [
        "<account_puzzle_result>".to_owned(),
        format!("Attempt 7, puzzle #{number}, t1765792800 [wrong] tactical, puzzle rating 1712"),
        "player's rating before 1500, rated, FEN r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/\
         RNBQK2R b KQkq - 3 3"
            .to_owned(),
        "; submitted 3...Nf6 4.Ng5 (4.d3) 4...Nxe4; submitted after 15".to_owned(),
        "reason: own later move wrong, wrong move 4...Nxe4 (half-move 3, Black, played for the \
         player), right move d5; solution Nf6 Ng5 d5 exd5 Na5; rating -8"
            .to_owned(),
    ] {
        assert!(text.contains(&expected), "missing {expected}\n\n{text}");
    }
}

#[tokio::test]
async fn an_arena_answer_and_a_duel_are_named() {
    let server = Server::answering(ARENA_TACTIC);
    let (owner, _running, _dir) = connected(&server).await;
    let text = training(Some(owner))
        .run_puzzle(r#"{"arena_answer":7}"#, stamp)
        .await
        .unwrap();
    assert_eq!(server.asked(), ["/api/v1/users/me/arena-answers/7/review"]);
    for expected in [
        "Arena answer 7, puzzle #",
        "t1765793220 [wrong] tactical, puzzle rating 1650",
        "submitted after 20",
        "reason: own later move wrong, wrong move 4...Nxe4",
        "right move d5; solution Nf6 Ng5 d5 exd5 Na5",
    ] {
        assert!(text.contains(expected), "missing {expected}\n\n{text}");
    }
    assert!(!text.contains("; rating "), "{text}");

    let duel = changed(TACTIC, |review| review["origin"] = "duel_serve".into());
    let text = puzzle(&Server::answering(&duel)).await;
    assert!(
        text.contains("Attempt 7, in a rated Duel, puzzle #"),
        "{text}"
    );
}

#[tokio::test]
async fn an_answer_without_moves_is_told_for_what_it_is() {
    for (sample, expected, other) in [
        (
            TACTIC_BARE,
            "the submitted moves are not stored",
            "nothing submitted",
        ),
        (TACTIC_SHOWN, "nothing submitted", "not stored"),
        (TACTIC_SHORT, "reason: line too short", "stayed open"),
    ] {
        let text = puzzle(&Server::answering(sample)).await;
        assert!(text.contains(expected), "missing {expected}\n\n{text}");
        assert!(!text.contains(other), "{other} in {text}");
    }
}

#[tokio::test]
async fn an_estimate_and_an_opening_read_in_their_own_words() {
    let text = puzzle(&Server::answering(EVALUATION)).await;
    assert!(
        text.contains("; estimated +4.5, Stockfish at depth 26 -1.2 ("),
        "{text}"
    );
    let old = changed(EVALUATION, |review| {
        review["result"]["actual_eval"] = serde_json::Value::Null;
    });
    let text = puzzle(&Server::answering(&old)).await;
    assert!(text.contains("; estimated +4.5 (pawns"), "{text}");
    assert!(text.contains("value of that time is not stored"), "{text}");
    assert!(!text.contains("submitted moves"), "{text}");

    let text = puzzle(&Server::answering(OPENING)).await;
    for expected in [
        "opening 1.e4 e5 2.Bc4 Nc6 3.Qh5 g6",
        "; submitted 2.Nf3;",
        "(named 1...e5, the blunder was 3...g6)",
        "; solution Qf3 Nf6",
    ] {
        assert!(text.contains(expected), "missing {expected}\n\n{text}");
    }
}

#[tokio::test]
async fn every_failure_of_a_puzzle_is_an_answer_of_the_tool() {
    for (status, body, code) in [
        (404, r#"{"error":{"code":"NOT_FOUND"}}"#, "notFound"),
        // A server without the route.
        (404, r#"{"detail":"Not Found"}"#, "unavailable"),
        (
            409,
            r#"{"error":{"code":"CLIENT_UPDATE_REQUIRED"}}"#,
            "unavailable",
        ),
        (429, "", "unavailable"),
        (200, "{}", "unavailable"),
    ] {
        let status = StatusCode::from_u16(status).unwrap();
        let text = puzzle(&Server::with_status(status, body)).await;
        assert!(
            text.contains(&format!("\"code\":\"{code}\"")),
            "{status} {text}"
        );
    }
    let (_dir, none) = account(Arc::new(MemoryCredentialStore::default()), false).await;
    let training = training(Some(none));
    let text = training
        .run_puzzle(r#"{"attempt":7}"#, stamp)
        .await
        .unwrap();
    assert!(text.contains("\"code\":\"notConnected\""), "{text}");
    for (arguments, reason) in [
        ("", "EOF"),
        ("{}", "expected { attempt"),
        (r#"{"attempt":0}"#, "expected { attempt"),
        (r#"{"attempt":"7"}"#, "attempt: invalid type"),
        (r#"{"attempt":7,"x":1}"#, "unknown field `x`"),
        (r#"{"arena_answer":0}"#, "expected { attempt"),
        (r#"{"attempt":7,"arena_answer":7}"#, "expected { attempt"),
    ] {
        let text = training.run_puzzle(arguments, stamp).await.unwrap();
        assert!(
            text.contains("\"code\":\"invalidArguments\"") && text.contains(reason),
            "{arguments} {text}"
        );
    }
}

// ---------------------------------------------------------------------------------------------
// Which attempts were made elsewhere
// ---------------------------------------------------------------------------------------------

const DAY: i64 = 86_400_000;
const START: i64 = 1_765_756_800_000;

/// An attempt of `puzzle` the account holds.
pub(crate) fn attempt(id: i32, puzzle: i32, at: i64, place: AttemptPlace) -> AccountAttempt {
    AccountAttempt {
        id,
        puzzle,
        kind: TrainingPuzzleType::Tactic,
        at,
        correct: false,
        solution_shown: false,
        rating_change: Some(-8),
        time_ms: 60_000,
        puzzle_rating: Some(1700),
        reject_code: None,
        wrong_half_move: Some(1),
        place,
        mode: AnswerMode::Training,
    }
}

/// The ids of the attempts made elsewhere when this Studio recorded `(puzzle, at)`.
async fn elsewhere(account: &[AccountAttempt], here: &[(i32, i64)]) -> Vec<i32> {
    let (store, _dir) = store();
    let attempts = here
        .iter()
        .map(|(puzzle, at)| recorded(*at as f64, *puzzle))
        .collect();
    crate::coach::practice_sessions::append_session(&store, riddle("r1"), attempts)
        .await
        .unwrap();
    let records = store
        .period(
            START - 30 * DAY,
            START + 30 * DAY,
            &CancellationToken::new(),
        )
        .await
        .unwrap();
    solved_elsewhere(account, &records.attempts)
        .iter()
        .map(|attempt| attempt.id)
        .collect()
}

#[tokio::test]
async fn an_attempt_recorded_here_is_not_counted_twice() {
    use AttemptPlace::{App, Studio, Website};
    let account = [
        attempt(1, 10, START, Studio),
        // The same puzzle on the website and in the app is another attempt.
        attempt(2, 10, START + 1, Website),
        attempt(3, 10, START + 2, App),
        // Another computer.
        attempt(4, 11, START + 3, Studio),
    ];
    assert_eq!(elsewhere(&account, &[(10, START + 900)]).await, [2, 3, 4]);
}

#[tokio::test]
async fn a_puzzle_solved_here_and_on_another_computer_keeps_the_other_attempt() {
    let account = [
        attempt(1, 10, START, AttemptPlace::Studio),
        attempt(2, 10, START + 7 * DAY, AttemptPlace::Studio),
        attempt(3, 10, START + 7 * DAY + 60_000, AttemptPlace::Studio),
    ];
    assert_eq!(elsewhere(&account, &[(10, START + 500)]).await, [2, 3]);
    assert_eq!(elsewhere(&account, &[(10, START + 7 * DAY)]).await, [1, 3]);
    // The nearest one, not the first or the last one.
    let near = START + 7 * DAY + 59_000;
    assert_eq!(elsewhere(&account, &[(10, near)]).await, [1, 2]);
    let both = [(10, START), (10, near)];
    assert_eq!(elsewhere(&account, &both).await, [2]);
}

#[tokio::test]
async fn a_wrong_clock_is_bridged_for_a_day() {
    let account = [attempt(1, 10, START, AttemptPlace::Studio)];
    assert!(elsewhere(&account, &[(10, START + DAY)]).await.is_empty());
    assert_eq!(elsewhere(&account, &[(10, START + DAY + 1)]).await, [1]);
}
