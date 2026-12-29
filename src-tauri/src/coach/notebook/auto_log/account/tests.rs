//! Account training in the log, against a real notebook and an account whose server answers with
//! the attempts of each test.

use crate::coach::notebook::TrainingActivity;
use std::sync::atomic::{AtomicI64, Ordering};

use serde_json::{json, Value};

use super::super::tests::{entries, logged_minutes_of_day, task, task_now, DAY, DAY_START, MINUTE};
use super::super::{log_pending_sessions, PracticeSessionStore};
use super::*;
use crate::{
    coach::{
        account_training::tests::{connected, Server},
        notebook::{EditBase, NotebookStore, UpdateTrainingSessionNoteInput, MAX_ENTRIES},
        practice_sessions::{
            append_session,
            tests::{riddle, right},
        },
        training_options::tests::account_at,
    },
    credentials::MemoryCredentialStore,
    infra::path_authority::AppDataDir,
};

const HOUR: i64 = 60 * MINUTE;
const DAY_MS: i64 = 24 * HOUR;

/// A notebook in UTC whose clock the test sets, with automatic logging on since an hour before the
/// day, and account training logged since then too.
struct Fixture {
    store: Arc<NotebookStore>,
    now: Arc<AtomicI64>,
    _dir: tempfile::TempDir,
}

impl Fixture {
    async fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let now = Arc::new(AtomicI64::new(DAY_START - HOUR));
        let clock = Arc::clone(&now);
        let store = NotebookStore::for_test_in_zone(
            AppDataDir::for_test(dir.path()),
            true,
            MAX_ENTRIES,
            Arc::new(move || clock.load(Ordering::SeqCst)),
            chrono::FixedOffset::east_opt(0).unwrap(),
        );
        store.set_auto_log(false).await.unwrap();
        store.set_auto_log(true).await.unwrap();
        let fixture = Self {
            store,
            now,
            _dir: dir,
        };
        // The first pass sets the moment logging starts from; the server refuses an empty window.
        let (_, asked) = fixture.pass(DAY_START - HOUR, &[]).await;
        assert!(asked.is_empty(), "{asked:?}");
        fixture
    }

    /// One pass at `now` whose account answers `attempts`; what it wrote and what it asked for.
    async fn pass(&self, now: i64, attempts: &[Value]) -> (PassWritten, Vec<String>) {
        self.now.store(now, Ordering::SeqCst);
        let body = json!({ "attempts": attempts, "truncated": false }).to_string();
        let server = Server::answering(&body);
        let (owner, _running, _dir) = connected(&server).await;
        let written = log_account_training(Some(&owner), &self.store, "a test")
            .await
            .unwrap()
            .written;
        (written, server.asked())
    }
}

/// A judged tactic on `surface` at `at`, answered after `seconds`.
fn attempt(id: i64, at: i64, seconds: i64, surface: &str) -> Value {
    json!({
        "id": id, "puzzle_id": id, "puzzle_type": "TACTIC",
        "created_at": chrono::DateTime::from_timestamp_millis(at).unwrap().to_rfc3339(),
        "is_correct": true, "solution_shown": false, "is_rated": true, "rating_pending": false,
        "rating_change": 1, "time_taken_ms": seconds * 1000, "puzzle_rating": 1500,
        "reject_code": null, "wrong_half_move": null, "client_surface": surface,
    })
}

/// `count` website puzzles two minutes apart from `from`, the first answered after two minutes.
fn website(first_id: i64, from: i64, count: i64) -> Vec<Value> {
    (0..count)
        .map(|n| attempt(first_id + n, from + 2 * n * MINUTE, 120, "web"))
        .collect()
}

fn since(asked: &[String]) -> String {
    let url = asked.last().unwrap().replace("%3A", ":");
    url.split("since=")
        .nth(1)
        .unwrap()
        .split('&')
        .next()
        .unwrap()
        .to_owned()
}

#[tokio::test]
async fn a_day_on_the_website_is_one_entry_that_ticks_its_task_and_grows() {
    let fx = Fixture::new().await;
    let planned = task(
        &fx.store,
        "Calculation",
        Some(10),
        Some(TrainingActivity::Chessriddle),
    )
    .await;
    let morning = website(1, DAY_START + 8 * HOUR, 3);
    let (written, _) = fx.pass(DAY_START + 9 * HOUR, &morning).await;
    assert_eq!((written.created, written.updated), (1, 0));
    let entry = entries(&fx.store).await.remove(0);
    assert_eq!((entry.date.as_str(), entry.minutes), (DAY, 6));
    assert_eq!(entry.exercises, Some(3));
    assert_eq!(entry.source, Some(TrainingActivity::Chessriddle));
    assert!(entry.solved_elsewhere);
    assert_eq!(entry.task_id.as_deref(), Some(planned.id.as_str()));
    assert!(!task_now(&fx.store, &planned.id).await.unwrap().done);

    // The same answer again changes nothing.
    let (again, _) = fx.pass(DAY_START + 9 * HOUR, &morning).await;
    assert_eq!(again, PassWritten::default());

    // Two more in the evening, in the app: the long break counts nothing.
    let mut day = morning;
    day.push(attempt(8, DAY_START + 20 * HOUR, 120, "app"));
    day.push(attempt(9, DAY_START + 20 * HOUR + 2 * MINUTE, 120, "app"));
    let (grown, _) = fx.pass(DAY_START + 21 * HOUR, &day).await;
    assert_eq!((grown.created, grown.updated), (0, 1));
    let logged = entries(&fx.store).await;
    assert_eq!(logged.len(), 1);
    assert_eq!((logged[0].minutes, logged[0].exercises), (10, Some(5)));
    assert!(task_now(&fx.store, &planned.id).await.unwrap().done);
    assert_eq!(logged_minutes_of_day(&fx.store).await, 10);
}

#[tokio::test]
async fn attempts_in_studio_duels_and_arenas_are_left_out() {
    let fx = Fixture::new().await;
    let at = DAY_START + 8 * HOUR;
    let mut duel = attempt(1, at, 300, "web");
    duel["origin"] = json!("duel_serve");
    let mut unknown = attempt(2, at + 5 * MINUTE, 300, "web");
    unknown["client_surface"] = Value::Null;
    let left_out = [duel, unknown, attempt(3, at + 10 * MINUTE, 300, "desktop")];
    let (written, _) = fx.pass(at + HOUR, &left_out).await;
    assert_eq!(written, PassWritten::default());

    // The next answer counts the time since the one left out, not since its own opening or the
    // last answer that counted.
    let mut all = vec![attempt(9, at - 5 * MINUTE, 180, "web")];
    all.extend(left_out);
    all.push(attempt(4, at + 14 * MINUTE, 60, "web"));
    fx.pass(at + HOUR, &all).await;
    let entry = entries(&fx.store).await.remove(0);
    assert_eq!((entry.minutes, entry.exercises), (3 + 4, Some(2)));

    // Arena answers come in a list of their own, which the pass does not read.
    let arena = json!({
        "attempts": [], "truncated": false,
        "arena_answers": [{
            "id": 1, "puzzle_id": 1, "puzzle_type": "TACTIC",
            "created_at": "2023-11-16T08:00:00Z", "is_correct": true, "time_taken_ms": 600_000,
            "puzzle_rating": 1500, "reject_code": null, "wrong_half_move": null,
        }],
        "arena_answers_truncated": false,
    });
    let (owner, _running, _dir) = connected(&Server::answering(&arena.to_string())).await;
    fx.now.store(DAY_START + 2 * DAY_MS, Ordering::SeqCst);
    let pass = log_account_training(Some(&owner), &fx.store, "a test")
        .await
        .unwrap();
    assert_eq!(pass, PassWritten::default().into());
}

#[tokio::test]
async fn a_puzzle_left_open_counts_no_time_and_a_long_one_ten_minutes() {
    let fx = Fixture::new().await;
    let at = DAY_START + 8 * HOUR;
    fx.pass(
        at + 6 * HOUR,
        &[
            attempt(1, at, 2 * 60 * 60, "web"),
            attempt(2, at + 3 * HOUR, 30 * 60, "web"),
        ],
    )
    .await;
    let entry = entries(&fx.store).await.remove(0);
    assert_eq!((entry.minutes, entry.exercises), (10, Some(2)));
}

#[tokio::test]
async fn a_later_pass_reads_two_days_back_and_never_shrinks_the_day_it_cuts() {
    let fx = Fixture::new().await;
    // The first read starts where logging did.
    let morning = website(1, DAY_START + 8 * HOUR, 5);
    let (_, asked) = fx.pass(DAY_START + 12 * HOUR, &morning).await;
    assert_eq!(since(&asked), "2023-11-14T23:00:00.000Z");

    // Three days later it reads from 48 hours before the last one.
    fx.pass(DAY_START + 3 * DAY_MS, &[]).await;
    // Of the cut day the server sends only the last answer, here one that took nine minutes.
    let rest = [
        attempt(20, DAY_START + DAY_MS + HOUR, 540, "web"),
        attempt(21, DAY_START + 2 * DAY_MS, 540, "web"),
    ];
    let (written, asked) = fx.pass(DAY_START + 3 * DAY_MS + HOUR, &rest).await;
    assert_eq!(since(&asked), "2023-11-16T00:00:00.000Z");
    assert_eq!((written.created, written.updated), (1, 0));
    let mut dates: Vec<_> = entries(&fx.store)
        .await
        .into_iter()
        .map(|entry| (entry.date, entry.minutes))
        .collect();
    dates.sort();
    assert_eq!(dates, [("2023-11-15".into(), 10), ("2023-11-17".into(), 9)]);
}

#[tokio::test]
async fn minutes_the_player_set_stay_and_a_deleted_day_stays_deleted() {
    let fx = Fixture::new().await;
    fx.pass(DAY_START + 9 * HOUR, &website(1, DAY_START + 8 * HOUR, 3))
        .await;
    let entry = entries(&fx.store).await.remove(0);
    fx.store
        .update_session_note(
            UpdateTrainingSessionNoteInput {
                id: entry.id.clone(),
                date: DAY.into(),
                minutes: 4,
                area_id: None,
                material_id: None,
                text: String::new(),
                task_id: None,
            },
            EditBase::Loaded {
                updated_at: entry.updated_at,
            },
        )
        .await
        .unwrap();
    let (written, _) = fx
        .pass(DAY_START + 10 * HOUR, &website(1, DAY_START + 8 * HOUR, 6))
        .await;
    assert_eq!(written, PassWritten::default());
    assert_eq!(entries(&fx.store).await[0].minutes, 4);

    fx.store.delete_session_note(entry.id).await.unwrap();
    let (written, _) = fx
        .pass(DAY_START + 10 * HOUR, &website(1, DAY_START + 8 * HOUR, 9))
        .await;
    assert_eq!(written, PassWritten::default());
    assert!(entries(&fx.store).await.is_empty());
}

#[tokio::test]
async fn switched_off_the_account_is_not_asked_and_nothing_older_is_logged_later() {
    let fx = Fixture::new().await;
    fx.store.set_auto_log(false).await.unwrap();
    let (written, asked) = fx
        .pass(DAY_START + 9 * HOUR, &website(1, DAY_START + 8 * HOUR, 5))
        .await;
    assert_eq!(written, PassWritten::default());
    assert!(asked.is_empty(), "{asked:?}");

    fx.store.set_auto_log(true).await.unwrap();
    let (_, asked) = fx.pass(DAY_START + 10 * HOUR, &[]).await;
    assert_eq!(since(&asked), "2023-11-15T09:00:00.000Z");
}

#[tokio::test]
async fn without_a_connected_account_logging_starts_when_one_is_connected() {
    let fx = Fixture::new().await;
    let (_dir, owner) = account_at(
        "http://127.0.0.1:9",
        Arc::new(MemoryCredentialStore::default()),
        false,
    )
    .await;
    fx.now.store(DAY_START + 9 * HOUR, Ordering::SeqCst);
    let pass = log_account_training(Some(&owner), &fx.store, "a test")
        .await
        .unwrap();
    assert_eq!(pass, PassWritten::default().into());
    let (_, asked) = fx.pass(DAY_START + 10 * HOUR, &[]).await;
    assert_eq!(since(&asked), "2023-11-15T09:00:00.000Z");
}

#[tokio::test]
async fn an_account_that_cannot_be_read_is_read_from_the_same_moment_later() {
    let fx = Fixture::new().await;
    fx.now.store(DAY_START + 9 * HOUR, Ordering::SeqCst);
    let (owner, _running, _dir) = connected(&Server::answering("no answer")).await;
    let pass = log_account_training(Some(&owner), &fx.store, "a test")
        .await
        .unwrap();
    assert_eq!(pass.written, PassWritten::default());
    assert!(!pass.complete);
    let (written, asked) = fx
        .pass(DAY_START + 10 * HOUR, &website(1, DAY_START + 8 * HOUR, 3))
        .await;
    assert_eq!(since(&asked), "2023-11-14T23:00:00.000Z");
    assert_eq!(written.created, 1);
}

#[tokio::test]
async fn studios_own_session_of_the_day_keeps_an_entry_of_its_own() {
    let fx = Fixture::new().await;
    let practice_dir = tempfile::tempdir().unwrap();
    let practice = PracticeSessionStore::for_test(AppDataDir::for_test(practice_dir.path()));
    let from = DAY_START + 12 * HOUR;
    append_session(
        &practice,
        riddle("s-1"),
        (0..6).map(|n| right((from + n * MINUTE) as f64)).collect(),
    )
    .await
    .unwrap();
    log_pending_sessions(&practice, &fx.store, "a test")
        .await
        .unwrap();
    fx.pass(DAY_START + 13 * HOUR, &website(1, DAY_START + 8 * HOUR, 3))
        .await;
    let mut logged: Vec<_> = entries(&fx.store)
        .await
        .into_iter()
        .map(|entry| (entry.solved_elsewhere, entry.minutes))
        .collect();
    logged.sort();
    assert_eq!(logged, [(false, 5), (true, 6)]);
    let texts: Vec<_> = entries(&fx.store)
        .await
        .iter()
        .filter_map(super::super::entry_source_text)
        .collect();
    assert!(
        texts.contains(
            &"logged by Studio: ChessRiddle puzzles on the website or in the app, 3 exercises"
                .to_owned()
        ),
        "{texts:?}"
    );
}

#[tokio::test]
async fn a_switch_changed_while_the_account_answers_writes_nothing() {
    let fx = Fixture::new().await;
    fx.now.store(DAY_START + 9 * HOUR, Ordering::SeqCst);
    let window = fx.store.account_log_window().await.unwrap().unwrap();
    let day = vec![LoggableSession {
        id: format!("{ACCOUNT_DAY_PREFIX}{DAY}"),
        surface: PracticeSurface::Chessriddle,
        open: false,
        started_at: DAY_START + 8 * HOUR,
        ended_at: DAY_START + 8 * HOUR,
        active_ms: 5 * MINUTE,
        exercises: 3,
    }];
    fx.store.set_auto_log(false).await.unwrap();
    for on_again in [false, true] {
        if on_again {
            fx.store.set_auto_log(true).await.unwrap();
        }
        let written = fx
            .store
            .write_account_log(window, day.clone())
            .await
            .unwrap();
        assert_eq!(written, PassWritten::default(), "{on_again}");
    }
}

#[tokio::test]
async fn a_pass_that_answers_late_does_not_take_the_mark_back() {
    let fx = Fixture::new().await;
    fx.now.store(DAY_START + DAY_MS, Ordering::SeqCst);
    let early = fx.store.account_log_window().await.unwrap().unwrap();
    fx.pass(DAY_START + 5 * DAY_MS, &[]).await;
    fx.store.write_account_log(early, Vec::new()).await.unwrap();
    let (_, asked) = fx.pass(DAY_START + 6 * DAY_MS, &[]).await;
    assert_eq!(since(&asked), "2023-11-18T00:00:00.000Z");
}
