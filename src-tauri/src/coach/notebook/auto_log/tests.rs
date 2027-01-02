//! The automatic training log (#21): the pass, the ledger, task progress and the links an entry
//! keeps, each against a real notebook and, where the two stores meet, a real practice store.

use std::sync::{
    atomic::{AtomicI64, Ordering},
    Arc,
};

use rusqlite::Connection;

use super::super::{
    calendar::{CreateTrainingTasksInput, TrainingTask, UpdateTrainingTaskInput},
    ClockFn, CoachChangeKind, CreateTrainingSessionNoteInput, EditBase, NotebookError,
    NotebookStore, TrainingSessionNote, UpdateTrainingSessionNoteInput, MAX_ENTRIES,
    NOTEBOOK_FILE_NAME,
};
use super::*;
use crate::{
    coach::practice_sessions::{
        append_session, end_and_log, end_session,
        tests::{practice, riddle, right},
        PracticeSessionStart, PracticeSessionStore,
    },
    infra::path_authority::AppDataDir,
};

/// 2023-11-15 00:00:00 UTC: the day every session below starts on.
pub(super) const DAY_START: i64 = 1_700_006_400_000;
pub(super) const DAY: &str = "2023-11-15";
pub(super) const MINUTE: i64 = 60_000;

fn clock(start: i64) -> ClockFn {
    let counter = Arc::new(AtomicI64::new(start));
    Arc::new(move || counter.fetch_add(1_000, Ordering::SeqCst))
}

/// A notebook in UTC whose clock starts before the sessions, with automatic logging switched on
/// from that moment.
pub(super) async fn notebook(dir: &tempfile::TempDir) -> Arc<NotebookStore> {
    let store = NotebookStore::for_test_with_zone(
        AppDataDir::for_test(dir.path()),
        true,
        MAX_ENTRIES,
        clock(DAY_START - 60 * MINUTE),
        // The player's today is the day of the sessions.
        Arc::new(|| {
            chrono::NaiveDate::from_ymd_opt(2023, 11, 15)
                .and_then(|day| day.and_hms_opt(12, 0, 0))
                .unwrap()
        }),
        chrono::FixedOffset::east_opt(0).unwrap(),
    );
    // The migration switched logging on at the wall clock; start it at the test clock instead.
    store.set_auto_log(false).await.unwrap();
    assert!(store.set_auto_log(true).await.unwrap());
    store
}

pub(super) fn practice_store(dir: &tempfile::TempDir) -> Arc<PracticeSessionStore> {
    PracticeSessionStore::for_test(AppDataDir::for_test(dir.path()))
}

/// A session of `answers` answers one minute apart from `start`, ended at its last answer.
pub(super) async fn session(
    practice_store: &PracticeSessionStore,
    start: PracticeSessionStart,
    from: i64,
    answers: i64,
) {
    let attempts = (0..answers)
        .map(|n| right((from + n * MINUTE) as f64))
        .collect();
    append_session(practice_store, start, attempts)
        .await
        .unwrap();
}

async fn end(practice_store: &PracticeSessionStore, notebook: &Arc<NotebookStore>, id: &str) {
    assert!(end_and_log(practice_store, notebook, id.into(), DAY_START)
        .await
        .unwrap());
}

pub(super) async fn entries(store: &Arc<NotebookStore>) -> Vec<TrainingSessionNote> {
    store
        .list_session_notes(super::super::TrainingSessionNoteListQuery {
            start_date: None,
            end_date: None,
            limit: 100,
            offset: 0,
        })
        .await
        .unwrap()
        .notes
}

pub(super) async fn task(
    store: &Arc<NotebookStore>,
    title: &str,
    minutes: Option<u32>,
    activity: Option<TrainingActivity>,
) -> TrainingTask {
    store
        .create_tasks(CreateTrainingTasksInput {
            games: None,
            date: DAY.into(),
            title: title.into(),
            minutes,
            area_id: None,
            material_id: None,
            repeat: None,
            activity,
        })
        .await
        .unwrap()
        .remove(0)
}

pub(super) async fn task_now(store: &Arc<NotebookStore>, id: &str) -> Option<TrainingTask> {
    store
        .list_calendar(super::super::calendar::CalendarRangeQuery {
            start_date: "2023-11-01".into(),
            end_date: "2023-11-30".into(),
        })
        .await
        .unwrap()
        .tasks
        .into_iter()
        .find(|task| task.id == id)
}

pub(super) async fn logged_minutes_of_day(store: &Arc<NotebookStore>) -> u32 {
    store
        .training_minutes_summary(super::super::TrainingMinutesSummaryQuery {
            start_date: DAY.into(),
            end_date: DAY.into(),
        })
        .await
        .unwrap()
        .total_minutes
}

#[tokio::test]
async fn a_finished_session_is_logged_once_with_its_active_minutes_and_exercises() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let sessions = practice_store(&dir);
    // Six answers a minute apart: about five minutes, six exercises.
    session(&sessions, practice("s-1"), DAY_START + MINUTE, 6).await;
    end(&sessions, &store, "s-1").await;

    let logged = entries(&store).await;
    assert_eq!(logged.len(), 1);
    assert_eq!(logged[0].date, DAY);
    assert_eq!(logged[0].minutes, 5);
    assert_eq!(logged[0].exercises, Some(6));
    assert_eq!(logged[0].source, Some(TrainingActivity::Practice));
    assert_eq!(logged[0].task_id, None);

    // Another pass (the Training page opening, a Coach turn) writes nothing more.
    let again = log_pending_sessions(&sessions, &store, "a test")
        .await
        .unwrap();
    assert_eq!(again, PassWritten::default());
    assert_eq!(entries(&store).await.len(), 1);
}

#[tokio::test]
async fn a_short_session_is_not_logged_until_its_run_grows_past_two_minutes() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let sessions = practice_store(&dir);
    // A training session (`run-<n>`) of two answers: about one minute.
    session(&sessions, riddle("run-7"), DAY_START + MINUTE, 2).await;
    end(&sessions, &store, "run-7").await;
    assert!(entries(&store).await.is_empty());

    // It is resumed and goes on for four more minutes, then ends again.
    session(&sessions, riddle("run-7"), DAY_START + 3 * MINUTE, 4).await;
    end(&sessions, &store, "run-7").await;
    let logged = entries(&store).await;
    assert_eq!(logged.len(), 1);
    assert!(logged[0].minutes >= 4, "{logged:?}");
}

#[tokio::test]
async fn a_deleted_entry_is_never_written_again() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let sessions = practice_store(&dir);
    session(&sessions, practice("s-1"), DAY_START + MINUTE, 6).await;
    end(&sessions, &store, "s-1").await;
    let id = entries(&store).await.remove(0).id;
    store.delete_session_note(id).await.unwrap();

    log_pending_sessions(&sessions, &store, "a test")
        .await
        .unwrap();
    assert!(entries(&store).await.is_empty());
}

#[tokio::test]
async fn a_resumed_run_updates_its_entry_only_while_the_player_has_not_changed_it() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let sessions = practice_store(&dir);
    session(&sessions, riddle("run-1"), DAY_START + MINUTE, 4).await;
    end(&sessions, &store, "run-1").await;
    let first = entries(&store).await.remove(0);
    assert_eq!(first.exercises, Some(4));

    // Untouched: the resumed run's entry follows.
    session(&sessions, riddle("run-1"), DAY_START + 5 * MINUTE, 2).await;
    end(&sessions, &store, "run-1").await;
    let second = entries(&store).await.remove(0);
    assert_eq!(second.exercises, Some(6));
    assert!(second.minutes > first.minutes);

    // The player changes it; the next resume leaves it alone.
    store
        .update_session_note(
            UpdateTrainingSessionNoteInput {
                id: second.id.clone(),
                date: DAY.into(),
                minutes: 3,
                area_id: None,
                material_id: None,
                text: "Mine".into(),
                task_id: None,
            },
            EditBase::Loaded {
                updated_at: second.updated_at,
            },
        )
        .await
        .unwrap();
    session(&sessions, riddle("run-1"), DAY_START + 8 * MINUTE, 3).await;
    end(&sessions, &store, "run-1").await;
    let third = entries(&store).await.remove(0);
    assert_eq!(third.minutes, 3);
    assert_eq!(third.text, "Mine");
    // The player's edit keeps what Studio wrote about the run: its trainer and its exercises.
    assert_eq!(third.source, first.source);
    assert!(third.source.is_some());
    assert_eq!(third.exercises, Some(6));
}

#[tokio::test]
async fn the_training_pages_pass_counts_an_entry_a_resumed_run_updated() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let sessions = practice_store(&dir);
    session(&sessions, riddle("run-1"), DAY_START + MINUTE, 4).await;
    end_session(&sessions, "run-1".into(), DAY_START + 3 * MINUTE)
        .await
        .unwrap();
    assert_eq!(log_for_training_page(&sessions, &store).await, logged(1));

    // The run is resumed and ends again: the page's pass updates its entry and says so.
    session(&sessions, riddle("run-1"), DAY_START + 5 * MINUTE, 2).await;
    end_session(&sessions, "run-1".into(), DAY_START + 7 * MINUTE)
        .await
        .unwrap();
    assert_eq!(log_for_training_page(&sessions, &store).await, logged(1));
    assert_eq!(entries(&store).await.remove(0).exercises, Some(6));
    assert_eq!(log_for_training_page(&sessions, &store).await, logged(0));
}

#[tokio::test]
async fn switched_off_nothing_is_logged() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let sessions = practice_store(&dir);
    assert!(!store.set_auto_log(false).await.unwrap());
    assert!(!store.auto_log_on().await.unwrap());
    session(&sessions, practice("s-1"), DAY_START + MINUTE, 6).await;
    end(&sessions, &store, "s-1").await;
    assert!(entries(&store).await.is_empty());
}

#[tokio::test]
async fn a_session_that_ended_before_logging_was_switched_on_is_never_logged() {
    let dir = tempfile::tempdir().unwrap();
    // Switched on an hour before DAY_START; this session ended three hours before.
    let store = notebook(&dir).await;
    let sessions = practice_store(&dir);
    session(&sessions, practice("old"), DAY_START - 180 * MINUTE, 6).await;
    assert!(
        end_session(&sessions, "old".into(), DAY_START - 170 * MINUTE)
            .await
            .unwrap()
    );
    log_pending_sessions(&sessions, &store, "a test")
        .await
        .unwrap();
    assert!(entries(&store).await.is_empty());
}

#[tokio::test]
async fn an_entry_attaches_to_the_days_task_of_its_trainer_and_ticks_it_at_its_minutes() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let sessions = practice_store(&dir);
    let other = task(&store, "Read a book", Some(30), None).await;
    let tactics = task(
        &store,
        "Tactics",
        Some(8),
        Some(TrainingActivity::Chessriddle),
    )
    .await;

    // Five minutes of ChessRiddle: attached, not yet complete.
    session(&sessions, riddle("t-1"), DAY_START + MINUTE, 6).await;
    end(&sessions, &store, "t-1").await;
    let now = task_now(&store, &tactics.id).await.unwrap();
    assert_eq!(now.logged_minutes, Some(5));
    assert!(!now.done);
    assert_eq!(
        entries(&store).await[0].task_id.as_deref(),
        Some(tactics.id.as_str())
    );
    assert_eq!(
        task_now(&store, &other.id).await.unwrap().logged_minutes,
        None
    );

    // Five more: ten of eight, ticked by itself.
    session(&sessions, riddle("t-2"), DAY_START + 10 * MINUTE, 6).await;
    end(&sessions, &store, "t-2").await;
    let now = task_now(&store, &tactics.id).await.unwrap();
    assert_eq!(now.logged_minutes, Some(10));
    assert!(now.done);

    // A repertoire session names no task of its trainer: it stays on its own.
    session(&sessions, practice("p-1"), DAY_START + 20 * MINUTE, 6).await;
    end(&sessions, &store, "p-1").await;
    let unattached: Vec<_> = entries(&store)
        .await
        .into_iter()
        .filter(|entry| entry.source == Some(TrainingActivity::Practice))
        .collect();
    assert_eq!(unattached[0].task_id, None);
}

#[tokio::test]
async fn a_task_with_entries_counts_their_minutes_never_its_planned_ones_too() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let sessions = practice_store(&dir);
    let tactics = task(
        &store,
        "Tactics",
        Some(5),
        Some(TrainingActivity::Chessriddle),
    )
    .await;
    // Ticked by hand before any session: its planned five minutes count.
    store
        .set_task_done(tactics.id.clone(), true, None)
        .await
        .unwrap();
    assert_eq!(logged_minutes_of_day(&store).await, 5);

    // Then a session of seven minutes attaches: seven count, not twelve.
    session(&sessions, riddle("t-1"), DAY_START + MINUTE, 8).await;
    end(&sessions, &store, "t-1").await;
    assert_eq!(logged_minutes_of_day(&store).await, 7);
}

#[tokio::test]
async fn deleting_the_only_entry_unticks_a_task_ticked_by_itself_but_not_one_ticked_by_hand() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let sessions = practice_store(&dir);
    let tactics = task(
        &store,
        "Tactics",
        Some(5),
        Some(TrainingActivity::Chessriddle),
    )
    .await;
    session(&sessions, riddle("t-1"), DAY_START + MINUTE, 7).await;
    end(&sessions, &store, "t-1").await;
    assert!(task_now(&store, &tactics.id).await.unwrap().done);

    let entry = entries(&store).await.remove(0);
    store.delete_session_note(entry.id).await.unwrap();
    let now = task_now(&store, &tactics.id).await.unwrap();
    assert!(!now.done);
    assert_eq!(now.logged_minutes, None);
    assert_eq!(logged_minutes_of_day(&store).await, 0);

    // Ticked by hand, it stays ticked when an entry goes.
    let manual = task(
        &store,
        "Coordinates",
        Some(2),
        Some(TrainingActivity::Coordinates),
    )
    .await;
    store
        .set_task_done(manual.id.clone(), true, None)
        .await
        .unwrap();
    let note = store
        .create_session_note(CreateTrainingSessionNoteInput {
            date: DAY.into(),
            minutes: 3,
            area_id: None,
            material_id: None,
            text: String::new(),
            task_id: Some(manual.id.clone()),
        })
        .await
        .unwrap();
    store.delete_session_note(note.id).await.unwrap();
    assert!(task_now(&store, &manual.id).await.unwrap().done);
}

#[tokio::test]
async fn an_entry_counts_toward_a_task_of_its_own_day_only() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let tactics = task(
        &store,
        "Tactics",
        Some(20),
        Some(TrainingActivity::Chessriddle),
    )
    .await;
    let refused = store
        .create_session_note(CreateTrainingSessionNoteInput {
            date: "2023-11-16".into(),
            minutes: 10,
            area_id: None,
            material_id: None,
            text: String::new(),
            task_id: Some(tactics.id.clone()),
        })
        .await;
    assert_eq!(refused.unwrap_err(), NotebookError::InvalidInput);

    // Attached on its day, then the task moves on: the entry stays behind, unattached.
    let note = store
        .create_session_note(CreateTrainingSessionNoteInput {
            date: DAY.into(),
            minutes: 10,
            area_id: None,
            material_id: None,
            text: String::new(),
            task_id: Some(tactics.id.clone()),
        })
        .await
        .unwrap();
    assert_eq!(
        task_now(&store, &tactics.id).await.unwrap().logged_minutes,
        Some(10)
    );
    store
        .update_task(
            UpdateTrainingTaskInput {
                games: None,
                id: tactics.id.clone(),
                date: "2023-11-16".into(),
                title: "Tactics".into(),
                minutes: Some(20),
                area_id: None,
                material_id: None,
                activity: Some(TrainingActivity::Chessriddle),
            },
            EditBase::Replace,
        )
        .await
        .unwrap();
    let moved = task_now(&store, &tactics.id).await.unwrap();
    assert_eq!(moved.logged_minutes, None);
    let kept = entries(&store)
        .await
        .into_iter()
        .find(|e| e.id == note.id)
        .unwrap();
    assert_eq!(kept.task_id, None);
}

#[tokio::test]
async fn deleting_a_task_or_an_entry_clears_the_links_through_the_foreign_keys() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let sessions = practice_store(&dir);
    let tactics = task(
        &store,
        "Tactics",
        Some(30),
        Some(TrainingActivity::Chessriddle),
    )
    .await;
    session(&sessions, riddle("t-1"), DAY_START + MINUTE, 6).await;
    end(&sessions, &store, "t-1").await;
    store
        .delete_task(
            tactics.id.clone(),
            super::super::calendar::TaskDeleteScope::One,
        )
        .await
        .unwrap();
    let entry = entries(&store).await.remove(0);
    assert_eq!(entry.task_id, None);

    // The real bundled SQLite enforces the keys: the ledger forgets a deleted entry.
    store.delete_session_note(entry.id.clone()).await.unwrap();
    let db = Connection::open(dir.path().join("coach").join(NOTEBOOK_FILE_NAME)).unwrap();
    let note_id: Option<String> = db
        .query_row(
            "SELECT NoteId FROM AutoLoggedSessions WHERE PracticeSessionId = 't-1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(note_id, None);
}

#[tokio::test]
async fn undoing_the_coachs_session_unticks_its_task_and_undoing_a_task_delete_relinks_it() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let tactics = task(
        &store,
        "Tactics",
        Some(10),
        Some(TrainingActivity::Chessriddle),
    )
    .await;

    // The Coach logs ten minutes toward the task: ticked by itself.
    let logged = store
        .coach_log_session(
            "turn-1".into(),
            DAY.into(),
            10,
            None,
            None,
            String::new(),
            Some(tactics.id.clone()),
        )
        .await
        .unwrap()
        .unwrap();
    assert!(task_now(&store, &tactics.id).await.unwrap().done);
    store.undo_coach_change(logged.change_id).await.unwrap();
    assert!(!task_now(&store, &tactics.id).await.unwrap().done);

    // An entry of the player's on the task; the Coach deletes the task, the player undoes it.
    let note = store
        .create_session_note(CreateTrainingSessionNoteInput {
            date: DAY.into(),
            minutes: 4,
            area_id: None,
            material_id: None,
            text: String::new(),
            task_id: Some(tactics.id.clone()),
        })
        .await
        .unwrap();
    let deleted = store
        .coach_delete_item(
            "turn-2".into(),
            CoachChangeKind::Task,
            tactics.id.clone(),
            true,
        )
        .await
        .unwrap()
        .unwrap();
    assert!(task_now(&store, &tactics.id).await.is_none());
    store.undo_coach_change(deleted.change_id).await.unwrap();
    let back = task_now(&store, &tactics.id).await.unwrap();
    assert_eq!(back.logged_minutes, Some(4));
    let relinked = entries(&store)
        .await
        .into_iter()
        .find(|e| e.id == note.id)
        .unwrap();
    assert_eq!(relinked.task_id.as_deref(), Some(tactics.id.as_str()));
}

#[tokio::test]
async fn undoing_the_coachs_move_of_a_task_leaves_entries_of_the_other_day_behind() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let tactics = task(
        &store,
        "Tactics",
        Some(30),
        Some(TrainingActivity::Chessriddle),
    )
    .await;
    let moved = store
        .coach_change_task(
            "turn-1".into(),
            tactics.id.clone(),
            super::super::coach_training::CoachTaskPatch {
                date: Some("2023-11-16".into()),
                ..Default::default()
            },
            true,
        )
        .await
        .unwrap()
        .unwrap();
    // On the new day an entry of its full thirty minutes attaches: ticked by itself.
    store
        .create_session_note(CreateTrainingSessionNoteInput {
            date: "2023-11-16".into(),
            minutes: 30,
            area_id: None,
            material_id: None,
            text: String::new(),
            task_id: Some(tactics.id.clone()),
        })
        .await
        .unwrap();
    assert!(task_now(&store, &tactics.id).await.unwrap().done);
    store.undo_coach_change(moved.change_id).await.unwrap();
    let back = task_now(&store, &tactics.id).await.unwrap();
    assert_eq!(back.date, DAY);
    assert_eq!(back.logged_minutes, None);
    assert!(
        !back.done,
        "its progress is recomputed without the entry it left behind"
    );
}

#[tokio::test]
async fn undoing_a_move_recomputes_the_tick_of_the_task_it_puts_back() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let tactics = task(
        &store,
        "Tactics",
        Some(30),
        Some(TrainingActivity::Chessriddle),
    )
    .await;
    // Its full thirty minutes on its day: ticked by itself before the Coach moves it.
    let note = store
        .create_session_note(CreateTrainingSessionNoteInput {
            date: DAY.into(),
            minutes: 30,
            area_id: None,
            material_id: None,
            text: String::new(),
            task_id: Some(tactics.id.clone()),
        })
        .await
        .unwrap();
    assert!(task_now(&store, &tactics.id).await.unwrap().done);
    let moved = store
        .coach_change_task(
            "turn-1".into(),
            tactics.id.clone(),
            super::super::coach_training::CoachTaskPatch {
                date: Some("2023-11-16".into()),
                ..Default::default()
            },
            true,
        )
        .await
        .unwrap()
        .unwrap();
    // The entry is deleted meanwhile: the snapshot's tick no longer holds.
    store.delete_session_note(note.id).await.unwrap();
    store.undo_coach_change(moved.change_id).await.unwrap();
    let back = task_now(&store, &tactics.id).await.unwrap();
    assert_eq!(back.date, DAY);
    assert!(
        !back.done,
        "restored ticked, then recomputed without its entry"
    );
}

#[tokio::test]
async fn a_switch_value_that_is_no_time_reads_off_and_is_replaced_when_switched_on() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let db = Connection::open(dir.path().join("coach").join(NOTEBOOK_FILE_NAME)).unwrap();
    db.execute(
        "UPDATE NotebookMeta SET Value = 'soon' WHERE Key = 'auto_log_since'",
        [],
    )
    .unwrap();
    drop(db);
    assert!(!store.auto_log_on().await.unwrap());
    assert!(store.set_auto_log(true).await.unwrap());
    assert!(store.auto_log_on().await.unwrap());
}

#[tokio::test]
async fn the_session_still_ends_when_the_notebook_is_unavailable_and_a_later_pass_logs_it() {
    let dir = tempfile::tempdir().unwrap();
    let sessions = practice_store(&dir);
    // Switch logging on in a working notebook first, then end the session with a closed one.
    let store = notebook(&dir).await;
    store.shutdown().await;
    let closed = NotebookStore::for_test_in_zone(
        AppDataDir::for_test(dir.path()),
        false,
        MAX_ENTRIES,
        clock(DAY_START),
        chrono::FixedOffset::east_opt(0).unwrap(),
    );
    session(&sessions, practice("s-1"), DAY_START + MINUTE, 6).await;
    assert!(end_and_log(&sessions, &closed, "s-1".into(), DAY_START)
        .await
        .unwrap());

    let open = NotebookStore::for_test_in_zone(
        AppDataDir::for_test(dir.path()),
        true,
        MAX_ENTRIES,
        clock(DAY_START + 30 * MINUTE),
        chrono::FixedOffset::east_opt(0).unwrap(),
    );
    assert!(entries(&open).await.is_empty());
    let written = log_pending_sessions(&sessions, &open, "a test")
        .await
        .unwrap();
    assert_eq!(written.created, 1);
    assert_eq!(entries(&open).await.len(), 1);
}

#[tokio::test]
async fn an_unreadable_practice_store_stops_the_pass_without_writing() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    // Never configured: the practice store answers unavailable.
    let unconfigured = PracticeSessionStore::new();
    let failure = log_pending_sessions(&unconfigured, &store, "a test")
        .await
        .unwrap_err();
    assert!(matches!(failure, PassFailure::Practice(_)), "{failure:?}");
    assert!(entries(&store).await.is_empty());
}

#[tokio::test]
async fn the_coach_reads_the_trainer_progress_and_source_of_the_new_fields() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let sessions = practice_store(&dir);
    let tactics = task(
        &store,
        "Tactics",
        Some(20),
        Some(TrainingActivity::Chessriddle),
    )
    .await;
    session(&sessions, riddle("t-1"), DAY_START + MINUTE, 9).await;
    end(&sessions, &store, "t-1").await;

    let task = task_now(&store, &tactics.id).await.unwrap();
    let line = super::super::calendar::format_task_line(&task, 200);
    assert!(line.contains("activity: ChessRiddle Training"), "{line}");
    assert!(line.contains("8 of 20 min logged"), "{line}");

    let entry = entries(&store).await.remove(0);
    let line = crate::coach::personal_briefing::format_session_note_line(&entry, "no area", 200);
    assert!(
        line.contains("logged by Studio: ChessRiddle Training, 9 exercises"),
        "{line}"
    );
    assert!(line.contains("for the task \"Tactics\""), "{line}");
}

#[tokio::test]
async fn a_v19_notebook_migrates_with_logging_switched_on_from_that_moment() {
    let dir = tempfile::tempdir().unwrap();
    let coach_dir = dir.path().join("coach");
    std::fs::create_dir_all(&coach_dir).unwrap();
    let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(&super::super::schema::notebook_schema_sql(19))
            .unwrap();
        conn.execute_batch(
            "INSERT INTO TrainingTasks (Id, Date, Title, Minutes, Done, SortOrder, CreatedAt, \
                 UpdatedAt) VALUES ('t-old', '2023-11-15', 'Old', 30, 1, 0, 1, 1);",
        )
        .unwrap();
    }
    let store = NotebookStore::for_test_in_zone(
        AppDataDir::for_test(dir.path()),
        true,
        MAX_ENTRIES,
        clock(DAY_START),
        chrono::FixedOffset::east_opt(0).unwrap(),
    );
    assert!(store.auto_log_on().await.unwrap());
    // The old ticked task still counts its planned minutes.
    assert_eq!(logged_minutes_of_day(&store).await, 30);
    let db = Connection::open(&db_path).unwrap();
    let since: String = db
        .query_row(
            "SELECT Value FROM NotebookMeta WHERE Key = 'auto_log_since'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    // The migration's own moment, not the epoch: no session of before is logged.
    assert!(since.parse::<i64>().unwrap() > 1_700_000_000_000);
    let version: i32 = db
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .unwrap();
    assert_eq!(version, super::super::schema::SCHEMA_VERSION);
}

#[tokio::test]
async fn an_ended_session_with_no_end_stamp_reaches_the_log_through_end_session_too() {
    // `end_session` alone ends; the log is written by the next pass.
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let sessions = practice_store(&dir);
    session(&sessions, practice("s-9"), DAY_START + MINUTE, 6).await;
    assert!(end_session(&sessions, "s-9".into(), DAY_START)
        .await
        .unwrap());
    assert!(entries(&store).await.is_empty());
    log_pending_sessions(&sessions, &store, "a test")
        .await
        .unwrap();
    assert_eq!(entries(&store).await.len(), 1);
}

#[tokio::test]
async fn an_entry_goes_to_the_first_task_of_its_trainer_not_yet_complete() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let sessions = practice_store(&dir);
    let first = task(
        &store,
        "Morning tactics",
        Some(10),
        Some(TrainingActivity::Chessriddle),
    )
    .await;
    let second = task(
        &store,
        "Evening tactics",
        Some(10),
        Some(TrainingActivity::Chessriddle),
    )
    .await;
    store
        .set_task_done(first.id.clone(), true, None)
        .await
        .unwrap();
    session(&sessions, riddle("t-1"), DAY_START + MINUTE, 6).await;
    end(&sessions, &store, "t-1").await;
    assert_eq!(
        entries(&store).await[0].task_id.as_deref(),
        Some(second.id.as_str())
    );
}

#[tokio::test]
async fn a_task_without_planned_minutes_is_complete_with_its_first_entry() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let sessions = practice_store(&dir);
    let any = task(
        &store,
        "Some endgames",
        None,
        Some(TrainingActivity::Endgames),
    )
    .await;
    let endgames = PracticeSessionStart {
        id: "e-1".into(),
        surface: crate::coach::practice_sessions::PracticeSurface::Endgames,
        subject: "Rook endings".into(),
    };
    session(&sessions, endgames, DAY_START + MINUTE, 4).await;
    end(&sessions, &store, "e-1").await;
    let now = task_now(&store, &any.id).await.unwrap();
    assert!(now.done);
    assert_eq!(now.logged_minutes, Some(3));
}

#[tokio::test]
async fn a_task_the_player_unticked_is_not_ticked_again_by_itself() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let sessions = practice_store(&dir);
    let tactics = task(
        &store,
        "Tactics",
        Some(5),
        Some(TrainingActivity::Chessriddle),
    )
    .await;
    session(&sessions, riddle("t-1"), DAY_START + MINUTE, 7).await;
    end(&sessions, &store, "t-1").await;
    assert!(task_now(&store, &tactics.id).await.unwrap().done);

    store
        .set_task_done(tactics.id.clone(), false, None)
        .await
        .unwrap();
    // A later edit of the task and a further session leave the player's untick alone.
    let current = task_now(&store, &tactics.id).await.unwrap();
    store
        .update_task(
            UpdateTrainingTaskInput {
                games: None,
                id: tactics.id.clone(),
                date: DAY.into(),
                title: "Tactics, renamed".into(),
                minutes: Some(5),
                area_id: None,
                material_id: None,
                activity: Some(TrainingActivity::Chessriddle),
            },
            EditBase::Loaded {
                updated_at: current.updated_at,
            },
        )
        .await
        .unwrap();
    session(&sessions, riddle("t-2"), DAY_START + 20 * MINUTE, 4).await;
    end(&sessions, &store, "t-2").await;
    assert!(!task_now(&store, &tactics.id).await.unwrap().done);

    // Ticked by hand again, it stays ticked.
    store
        .set_task_done(tactics.id.clone(), true, None)
        .await
        .unwrap();
    assert!(task_now(&store, &tactics.id).await.unwrap().done);
}

#[tokio::test]
async fn a_session_the_coach_moves_to_another_day_leaves_its_task() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let tactics = task(
        &store,
        "Tactics",
        Some(30),
        Some(TrainingActivity::Chessriddle),
    )
    .await;
    let logged = store
        .coach_log_session(
            "turn-1".into(),
            DAY.into(),
            10,
            None,
            None,
            String::new(),
            Some(tactics.id.clone()),
        )
        .await
        .unwrap()
        .unwrap();
    let moved = store
        .coach_change_session(
            "turn-1".into(),
            logged.item.id.clone(),
            super::super::coach_training::CoachSessionPatch {
                date: Some("2023-11-16".into()),
                ..Default::default()
            },
            true,
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(moved.item.task_id, None);
    assert_eq!(
        task_now(&store, &tactics.id).await.unwrap().logged_minutes,
        None
    );

    // Naming a task of another day is refused with its own reason.
    let refused = store
        .coach_change_session(
            "turn-1".into(),
            logged.item.id,
            super::super::coach_training::CoachSessionPatch {
                task_id: Some(Some(tactics.id.clone())),
                ..Default::default()
            },
            true,
        )
        .await
        .unwrap();
    assert_eq!(
        refused.unwrap_err(),
        super::super::coach_training::CoachTrainingRefusal::TaskNotOnDay
    );
}

#[tokio::test]
async fn a_full_notebook_stops_the_pass_with_nothing_half_written() {
    let dir = tempfile::tempdir().unwrap();
    // A notebook that takes one session note.
    let store = NotebookStore::for_test_in_zone(
        AppDataDir::for_test(dir.path()),
        true,
        1,
        clock(DAY_START - 60 * MINUTE),
        chrono::FixedOffset::east_opt(0).unwrap(),
    );
    store.set_auto_log(false).await.unwrap();
    store.set_auto_log(true).await.unwrap();
    let sessions = practice_store(&dir);
    session(&sessions, practice("s-1"), DAY_START + MINUTE, 6).await;
    end_session(&sessions, "s-1".into(), DAY_START)
        .await
        .unwrap();
    session(&sessions, practice("s-2"), DAY_START + 20 * MINUTE, 6).await;
    end_session(&sessions, "s-2".into(), DAY_START)
        .await
        .unwrap();

    let failure = log_pending_sessions(&sessions, &store, "a test")
        .await
        .unwrap_err();
    assert_eq!(failure, PassFailure::Notebook(NotebookError::Full));
    assert!(
        entries(&store).await.is_empty(),
        "the first session's entry was rolled back"
    );
}

#[tokio::test]
async fn the_export_names_an_entrys_trainer_exercises_and_task() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let sessions = practice_store(&dir);
    task(
        &store,
        "Tactics",
        Some(20),
        Some(TrainingActivity::Chessriddle),
    )
    .await;
    session(&sessions, riddle("t-1"), DAY_START + MINUTE, 6).await;
    end(&sessions, &store, "t-1").await;
    let mut out = String::new();
    super::super::export::append_markdown_session_notes(&mut out, &entries(&store).await);
    assert!(out.contains("task: Tactics"), "{out}");
    assert!(
        out.contains("logged by Studio: ChessRiddle Training, 6 exercises"),
        "{out}"
    );
}

#[tokio::test]
async fn the_training_pages_pass_fails_open_on_the_practice_store_and_reports_the_notebook() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let sessions = practice_store(&dir);
    session(&sessions, practice("s-1"), DAY_START + MINUTE, 6).await;
    end_session(&sessions, "s-1".into(), DAY_START)
        .await
        .unwrap();
    // A finished session no pass logged yet reaches the log when the page opens.
    assert_eq!(log_for_training_page(&sessions, &store).await, logged(1));
    assert_eq!(log_for_training_page(&sessions, &store).await, logged(0));

    // The practice records cannot be read: the page reads on.
    let unconfigured = PracticeSessionStore::new();
    assert_eq!(
        log_for_training_page(&unconfigured, &store).await,
        Ok(TrainingLogged {
            written: 0,
            complete: false
        })
    );

    // The notebook cannot be read: the page is told.
    let closed = NotebookStore::for_test_in_zone(
        AppDataDir::for_test(dir.path()),
        false,
        MAX_ENTRIES,
        clock(DAY_START),
        chrono::FixedOffset::east_opt(0).unwrap(),
    );
    assert_eq!(
        log_for_training_page(&sessions, &closed).await,
        Err(NotebookError::Unavailable)
    );

    // A notebook shutting down cancels the pass: the page is told, never "0 written".
    store.shutdown().await;
    assert_eq!(
        log_for_training_page(&sessions, &store).await,
        Err(NotebookError::Cancelled)
    );
}

/// What a pass that read its source answers.
fn logged(written: u32) -> Result<TrainingLogged, NotebookError> {
    Ok(TrainingLogged {
        written,
        complete: true,
    })
}

/// The one entry, whose session or task may have changed since.
async fn only_entry(store: &Arc<NotebookStore>) -> TrainingSessionNote {
    let mut all = entries(store).await;
    assert_eq!(all.len(), 1, "{all:?}");
    all.remove(0)
}

/// What the player's dialog sends for `note` as it is stored.
fn unchanged(note: &TrainingSessionNote) -> UpdateTrainingSessionNoteInput {
    UpdateTrainingSessionNoteInput {
        id: note.id.clone(),
        date: note.date.clone(),
        minutes: note.minutes,
        area_id: note.area_id.clone(),
        material_id: note.material_id.clone(),
        text: note.text.clone(),
        task_id: note.task_id.clone(),
    }
}

async fn save(
    store: &Arc<NotebookStore>,
    input: UpdateTrainingSessionNoteInput,
) -> TrainingSessionNote {
    store
        .update_session_note(input, EditBase::Replace)
        .await
        .unwrap()
}

/// The id of a new plan area.
async fn area(store: &Arc<NotebookStore>) -> String {
    store
        .save_training_plan(
            super::super::SaveTrainingPlanInput {
                goal: "Improve".into(),
                note: String::new(),
                first_weekday: 1,
                areas: vec![super::super::SaveTrainingAreaInput {
                    id: None,
                    name: "Calculation".into(),
                    weekly_target_minutes: None,
                    activities: Vec::new(),
                }],
                weekly_questions: vec![],
                monthly_questions: vec![],
            },
            EditBase::Nothing,
        )
        .await
        .unwrap()
        .areas
        .remove(0)
        .id
}

/// Four minutes the player logs toward a task, without an area or a material.
async fn four_minutes_by_hand(store: &Arc<NotebookStore>, task_id: &str) -> TrainingSessionNote {
    store
        .create_session_note(CreateTrainingSessionNoteInput {
            date: DAY.into(),
            minutes: 4,
            area_id: None,
            material_id: None,
            text: String::new(),
            task_id: Some(task_id.into()),
        })
        .await
        .unwrap()
}

/// The id of a new material.
async fn material(store: &Arc<NotebookStore>) -> String {
    store
        .create_material(super::super::CreateTrainingMaterialInput {
            title: "Tactics book".into(),
            kind: None,
            area_id: None,
            location: None,
            note: String::new(),
            source: None,
            series: None,
            status: None,
        })
        .await
        .unwrap()
        .id
}

/// Changes the trainer of `planned` as the player's dialog does, everything else kept.
async fn set_trainer(
    store: &Arc<NotebookStore>,
    planned: &TrainingTask,
    activity: Option<TrainingActivity>,
) -> TrainingTask {
    store
        .update_task(
            UpdateTrainingTaskInput {
                games: None,
                id: planned.id.clone(),
                date: planned.date.clone(),
                title: planned.title.clone(),
                minutes: planned.minutes,
                area_id: planned.area_id.clone(),
                material_id: planned.material_id.clone(),
                activity,
            },
            EditBase::Replace,
        )
        .await
        .unwrap()
}

#[tokio::test]
async fn an_open_session_is_logged_up_to_its_last_answer_and_its_entry_grows() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let sessions = practice_store(&dir);
    session(&sessions, riddle("tab"), DAY_START + MINUTE, 6).await;
    assert_eq!(log_for_training_page(&sessions, &store).await, logged(1));
    let first = only_entry(&store).await;
    assert_eq!((first.minutes, first.exercises), (5, Some(6)));

    session(&sessions, riddle("tab"), DAY_START + 7 * MINUTE, 2).await;
    assert_eq!(log_for_training_page(&sessions, &store).await, logged(1));
    let grown = only_entry(&store).await;
    assert_eq!(grown.id, first.id);
    assert_eq!((grown.minutes, grown.exercises), (7, Some(8)));

    // Its end adds nothing, and a deleted entry of a session that goes on stays deleted.
    end(&sessions, &store, "tab").await;
    assert_eq!(only_entry(&store).await, grown);
    session(&sessions, practice("open"), DAY_START + 60 * MINUTE, 6).await;
    assert_eq!(log_for_training_page(&sessions, &store).await, logged(1));
    let open = entries(&store)
        .await
        .into_iter()
        .find(|entry| entry.id != first.id)
        .unwrap();
    store.delete_session_note(open.id).await.unwrap();
    session(&sessions, practice("open"), DAY_START + 66 * MINUTE, 6).await;
    assert_eq!(log_for_training_page(&sessions, &store).await, logged(0));
    assert_eq!(only_entry(&store).await.id, first.id);
}

#[tokio::test]
async fn a_practice_session_over_midnight_is_one_entry_on_its_first_day() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let sessions = practice_store(&dir);
    let before_midnight = DAY_START + (24 * 60 - 3) * MINUTE;
    session(&sessions, practice("late"), before_midnight, 6).await;
    log_for_training_page(&sessions, &store).await.unwrap();
    session(&sessions, practice("late"), before_midnight + 6 * MINUTE, 2).await;
    end(&sessions, &store, "late").await;
    let entry = only_entry(&store).await;
    assert_eq!((entry.date.as_str(), entry.minutes), (DAY, 7));
}

#[tokio::test]
async fn a_pass_that_read_the_session_earlier_takes_no_answers_back() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let sessions = practice_store(&dir);
    session(&sessions, riddle("tab"), DAY_START + MINUTE, 4).await;
    let earlier = sessions.loggable_since(0).await.unwrap();
    session(&sessions, riddle("tab"), DAY_START + 5 * MINUTE, 4).await;
    log_for_training_page(&sessions, &store).await.unwrap();
    let written = store.write_auto_log(earlier).await.unwrap();
    assert_eq!(written, PassWritten::default());
    assert_eq!(only_entry(&store).await.minutes, 7);
}

#[tokio::test]
async fn an_entry_grows_after_an_edit_that_keeps_its_minutes_and_not_after_one_that_sets_them() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let sessions = practice_store(&dir);
    session(&sessions, riddle("tab"), DAY_START + MINUTE, 6).await;
    log_for_training_page(&sessions, &store).await.unwrap();
    let mut input = unchanged(&only_entry(&store).await);
    input.text = "Forks".into();
    save(&store, input).await;

    session(&sessions, riddle("tab"), DAY_START + 7 * MINUTE, 2).await;
    log_for_training_page(&sessions, &store).await.unwrap();
    let grown = only_entry(&store).await;
    assert_eq!((grown.minutes, grown.text.as_str()), (7, "Forks"));

    let mut input = unchanged(&grown);
    input.minutes = 6;
    save(&store, input).await;
    session(&sessions, riddle("tab"), DAY_START + 9 * MINUTE, 4).await;
    assert_eq!(log_for_training_page(&sessions, &store).await, logged(0));
    assert_eq!(only_entry(&store).await.minutes, 6);
}

#[tokio::test]
async fn a_task_that_comes_after_the_entry_takes_it_and_the_training_counts_once() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let sessions = practice_store(&dir);
    let area = area(&store).await;
    let material = material(&store).await;
    session(&sessions, riddle("tab"), DAY_START + MINUTE, 6).await;
    log_for_training_page(&sessions, &store).await.unwrap();
    // A task of another trainer takes nothing.
    task(&store, "Rooks", Some(9), Some(TrainingActivity::Endgames)).await;
    assert_eq!(only_entry(&store).await.task_id, None);

    let created = store
        .create_tasks(CreateTrainingTasksInput {
            games: None,
            date: DAY.into(),
            title: "Tactics".into(),
            minutes: Some(30),
            area_id: Some(area.clone()),
            material_id: Some(material.clone()),
            repeat: None,
            activity: Some(TrainingActivity::Chessriddle),
        })
        .await
        .unwrap()
        .remove(0);
    assert_eq!(created.logged_minutes, Some(5));
    let entry = only_entry(&store).await;
    assert_eq!(entry.task_id.as_deref(), Some(created.id.as_str()));
    assert_eq!(entry.area_id, Some(area));
    assert_eq!(entry.material_id, Some(material));
    store
        .set_task_done(created.id.clone(), true, None)
        .await
        .unwrap();
    assert_eq!(logged_minutes_of_day(&store).await, 5);

    // It is still followed, and the task with it.
    session(&sessions, riddle("tab"), DAY_START + 7 * MINUTE, 2).await;
    log_for_training_page(&sessions, &store).await.unwrap();
    assert_eq!(logged_minutes_of_day(&store).await, 7);
}

#[tokio::test]
async fn a_task_given_a_trainer_or_moved_to_the_day_takes_the_entry() {
    for moved in [false, true] {
        let dir = tempfile::tempdir().unwrap();
        let store = notebook(&dir).await;
        let sessions = practice_store(&dir);
        session(&sessions, riddle("tab"), DAY_START + MINUTE, 6).await;
        log_for_training_page(&sessions, &store).await.unwrap();
        let (day, trainer) = if moved {
            ("2023-11-16", Some(TrainingActivity::Chessriddle))
        } else {
            (DAY, None)
        };
        let planned = store
            .create_tasks(CreateTrainingTasksInput {
                games: None,
                date: day.into(),
                title: "Tactics".into(),
                minutes: Some(5),
                area_id: None,
                material_id: None,
                repeat: None,
                activity: trainer,
            })
            .await
            .unwrap()
            .remove(0);
        assert_eq!(only_entry(&store).await.task_id, None);
        let changed = store
            .update_task(
                UpdateTrainingTaskInput {
                    games: None,
                    id: planned.id.clone(),
                    date: DAY.into(),
                    title: "Tactics".into(),
                    minutes: Some(5),
                    area_id: None,
                    material_id: None,
                    activity: Some(TrainingActivity::Chessriddle),
                },
                EditBase::Replace,
            )
            .await
            .unwrap();
        assert_eq!(changed.logged_minutes, Some(5), "moved: {moved}");
        assert!(changed.done);
        assert_eq!(only_entry(&store).await.task_id, Some(planned.id));
    }
}

#[tokio::test]
async fn an_entry_detached_by_hand_is_not_attached_again() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let sessions = practice_store(&dir);
    let tactics = Some(TrainingActivity::Chessriddle);
    task(&store, "Tactics", Some(30), tactics).await;
    session(&sessions, riddle("tab"), DAY_START + MINUTE, 6).await;
    log_for_training_page(&sessions, &store).await.unwrap();
    let mut input = unchanged(&only_entry(&store).await);
    assert!(input.task_id.take().is_some());
    save(&store, input).await;

    // Neither the next pass, nor one that lets it grow, nor another task of the trainer.
    log_for_training_page(&sessions, &store).await.unwrap();
    session(&sessions, riddle("tab"), DAY_START + 7 * MINUTE, 2).await;
    log_for_training_page(&sessions, &store).await.unwrap();
    task(&store, "More tactics", Some(30), tactics).await;
    log_for_training_page(&sessions, &store).await.unwrap();
    let entry = only_entry(&store).await;
    assert_eq!((entry.task_id, entry.minutes), (None, 7));
}

#[tokio::test]
async fn linking_an_entry_gives_it_the_tasks_area_and_the_sum_is_the_sessions() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let sessions = practice_store(&dir);
    let area = area(&store).await;
    let material = material(&store).await;
    session(&sessions, riddle("tab"), DAY_START + MINUTE, 6).await;
    log_for_training_page(&sessions, &store).await.unwrap();
    // Planned without a trainer, ticked by hand: Studio cannot tell, so both count.
    let planned = store
        .create_tasks(CreateTrainingTasksInput {
            games: None,
            date: DAY.into(),
            title: "Tactics".into(),
            minutes: Some(25),
            area_id: Some(area.clone()),
            material_id: Some(material.clone()),
            repeat: None,
            activity: None,
        })
        .await
        .unwrap()
        .remove(0);
    store
        .set_task_done(planned.id.clone(), true, None)
        .await
        .unwrap();
    assert_eq!(logged_minutes_of_day(&store).await, 30);

    let mut input = unchanged(&only_entry(&store).await);
    input.task_id = Some(planned.id.clone());
    let linked = save(&store, input).await;
    assert_eq!(linked.area_id, Some(area));
    assert_eq!(linked.material_id, Some(material));
    assert_eq!(logged_minutes_of_day(&store).await, 5);
    assert!(task_now(&store, &planned.id).await.unwrap().done);

    // A hand-logged session takes them the same way.
    let by_hand = four_minutes_by_hand(&store, &planned.id).await;
    assert_eq!(
        (by_hand.area_id, by_hand.material_id),
        (linked.area_id.clone(), linked.material_id.clone())
    );
    store.delete_session_note(by_hand.id).await.unwrap();

    // The player may take the area away again without losing the link.
    let mut input = unchanged(&linked);
    input.area_id = None;
    let cleared = save(&store, input).await;
    assert_eq!((cleared.area_id, cleared.task_id), (None, Some(planned.id)));
}

#[tokio::test]
async fn undoing_the_trainer_the_coach_set_detaches_what_it_attached() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let sessions = practice_store(&dir);
    let planned = task(&store, "Tactics", Some(5), None).await;
    session(&sessions, riddle("tab"), DAY_START + MINUTE, 6).await;
    log_for_training_page(&sessions, &store).await.unwrap();
    let changed = store
        .coach_change_task(
            "turn-1".into(),
            planned.id.clone(),
            super::super::coach_training::CoachTaskPatch {
                activity: Some(Some(TrainingActivity::Chessriddle)),
                ..Default::default()
            },
            true,
        )
        .await
        .unwrap()
        .unwrap();
    assert!(changed.item.done);
    store.undo_coach_change(changed.change_id).await.unwrap();
    let back = task_now(&store, &planned.id).await.unwrap();
    assert_eq!(
        (back.activity, back.logged_minutes, back.done),
        (None, None, false)
    );
    assert_eq!(only_entry(&store).await.task_id, None);
}

#[tokio::test]
async fn undoing_the_coachs_link_keeps_the_minutes_trained_since() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let sessions = practice_store(&dir);
    let planned = task(&store, "Tactics", Some(30), None).await;
    session(&sessions, riddle("tab"), DAY_START + MINUTE, 6).await;
    log_for_training_page(&sessions, &store).await.unwrap();
    let change = |patch| {
        let store = store.clone();
        async move {
            let id = only_entry(&store).await.id;
            store
                .coach_change_session("turn-1".into(), id, patch, true)
                .await
                .unwrap()
                .unwrap()
                .change_id
        }
    };
    let link = change(super::super::coach_training::CoachSessionPatch {
        task_id: Some(Some(planned.id.clone())),
        ..Default::default()
    })
    .await;
    session(&sessions, riddle("tab"), DAY_START + 7 * MINUTE, 2).await;
    log_for_training_page(&sessions, &store).await.unwrap();
    store.undo_coach_change(link).await.unwrap();
    let entry = only_entry(&store).await;
    assert_eq!(
        (entry.task_id, entry.minutes, entry.exercises),
        (None, 7, Some(8))
    );

    // Minutes the Coach itself set are taken back.
    let minutes = change(super::super::coach_training::CoachSessionPatch {
        minutes: Some(50),
        ..Default::default()
    })
    .await;
    store.undo_coach_change(minutes).await.unwrap();
    assert_eq!(only_entry(&store).await.minutes, 7);
}

#[tokio::test]
async fn a_v21_notebook_follows_its_untouched_entries_and_leaves_changed_ones() {
    let dir = tempfile::tempdir().unwrap();
    let coach_dir = dir.path().join("coach");
    std::fs::create_dir_all(&coach_dir).unwrap();
    let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
    Connection::open(&db_path)
        .unwrap()
        .execute_batch(&format!(
            "{} INSERT INTO TrainingSessionNotes (Id, Date, Minutes, Text, CreatedAt, UpdatedAt) \
                 VALUES ('same', '{DAY}', 5, '', 1, 1), ('changed', '{DAY}', 9, '', 1, 2); \
             INSERT INTO AutoLoggedSessions (PracticeSessionId, NoteId, NoteUpdatedAt, LoggedAt) \
                 VALUES ('a', 'same', 1, 1), ('b', 'changed', 1, 1), ('c', NULL, 1, 1);",
            super::super::schema::notebook_schema_sql(21)
        ))
        .unwrap();
    let store = NotebookStore::for_test_in_zone(
        AppDataDir::for_test(dir.path()),
        true,
        MAX_ENTRIES,
        clock(DAY_START),
        chrono::FixedOffset::east_opt(0).unwrap(),
    );
    assert_eq!(entries(&store).await.len(), 2);
    let db = Connection::open(&db_path).unwrap();
    let minutes: Vec<Option<i64>> = db
        .prepare("SELECT Minutes FROM AutoLoggedSessions ORDER BY PracticeSessionId")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap();
    assert_eq!(minutes, [Some(5), None, None]);
}

#[tokio::test]
async fn a_task_whose_trainer_is_corrected_lets_go_of_the_other_trainers_entries_only() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let sessions = practice_store(&dir);
    session(&sessions, riddle("tab"), DAY_START + MINUTE, 6).await;
    log_for_training_page(&sessions, &store).await.unwrap();
    let tactics = Some(TrainingActivity::Chessriddle);
    // The wrong trainer by mistake: the entry attached itself, one by hand is the player's.
    let mut rooks = task(&store, "Rooks", Some(5), None).await;
    rooks.area_id = Some(area(&store).await);
    rooks.material_id = Some(material(&store).await);
    let rooks = set_trainer(&store, &rooks, tactics).await;
    assert_eq!(only_entry(&store).await.area_id, rooks.area_id);
    let by_hand = four_minutes_by_hand(&store, &rooks.id).await;
    assert_eq!(
        task_now(&store, &rooks.id).await.unwrap().logged_minutes,
        Some(9)
    );
    let corrected = set_trainer(&store, &rooks, Some(TrainingActivity::Endgames)).await;
    assert_eq!((corrected.logged_minutes, corrected.done), (Some(4), false));

    // The training is free for the task it belongs to, without the area and material of the other.
    let right_one = task(&store, "Tactics", Some(5), tactics).await;
    assert_eq!(right_one.logged_minutes, Some(5));
    let trained = entries(&store)
        .await
        .into_iter()
        .find(|entry| entry.id != by_hand.id)
        .unwrap();
    assert_eq!((trained.area_id, trained.material_id), (None, None));
    // Without any trainer it lets go too.
    let removed = set_trainer(&store, &right_one, None).await;
    assert_eq!(removed.logged_minutes, None);
    let still = entries(&store)
        .await
        .into_iter()
        .find(|entry| entry.id == by_hand.id)
        .unwrap();
    assert_eq!(still.task_id, Some(rooks.id));
}

#[tokio::test]
async fn the_pass_attaches_an_entry_that_lost_its_task_to_another_of_its_trainer() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let sessions = practice_store(&dir);
    let tactics = Some(TrainingActivity::Chessriddle);
    let first = task(&store, "Tactics", Some(30), tactics).await;
    let second = task(&store, "More tactics", Some(30), tactics).await;
    session(&sessions, riddle("tab"), DAY_START + MINUTE, 6).await;
    log_for_training_page(&sessions, &store).await.unwrap();
    assert_eq!(only_entry(&store).await.task_id, Some(first.id.clone()));
    store
        .delete_task(first.id, super::super::calendar::TaskDeleteScope::One)
        .await
        .unwrap();
    assert_eq!(only_entry(&store).await.task_id, None);
    assert_eq!(log_for_training_page(&sessions, &store).await, logged(1));
    assert_eq!(only_entry(&store).await.task_id, Some(second.id));
    assert_eq!(log_for_training_page(&sessions, &store).await, logged(0));
}

#[tokio::test]
async fn undoing_the_removal_of_a_trainer_counts_what_was_trained_meanwhile() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let sessions = practice_store(&dir);
    let tactics = Some(TrainingActivity::Chessriddle);
    let planned = task(&store, "Tactics", Some(30), tactics).await;
    let changed = store
        .coach_change_task(
            "turn-1".into(),
            planned.id.clone(),
            super::super::coach_training::CoachTaskPatch {
                activity: Some(None),
                ..Default::default()
            },
            true,
        )
        .await
        .unwrap()
        .unwrap();
    // Meanwhile the automatic entry finds no task, and the player logs one toward it by hand.
    session(&sessions, riddle("tab"), DAY_START + MINUTE, 6).await;
    log_for_training_page(&sessions, &store).await.unwrap();
    assert_eq!(only_entry(&store).await.task_id, None);
    four_minutes_by_hand(&store, &planned.id).await;
    store.undo_coach_change(changed.change_id).await.unwrap();
    let back = task_now(&store, &planned.id).await.unwrap();
    assert_eq!((back.activity, back.logged_minutes), (tactics, Some(9)));
}

#[tokio::test]
async fn an_entry_whose_deletion_is_undone_grows_with_its_session_again() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let sessions = practice_store(&dir);
    session(&sessions, riddle("tab"), DAY_START + MINUTE, 6).await;
    log_for_training_page(&sessions, &store).await.unwrap();
    let id = only_entry(&store).await.id;
    let deleted = store
        .coach_delete_item(
            "turn-1".into(),
            CoachChangeKind::SessionNote,
            id.clone(),
            true,
        )
        .await
        .unwrap()
        .unwrap();
    assert!(entries(&store).await.is_empty());
    store.undo_coach_change(deleted.change_id).await.unwrap();
    session(&sessions, riddle("tab"), DAY_START + 7 * MINUTE, 2).await;
    assert_eq!(log_for_training_page(&sessions, &store).await, logged(1));
    let back = only_entry(&store).await;
    assert_eq!((back.id, back.minutes), (id, 7));
}

#[tokio::test]
async fn undoing_a_deleted_task_or_a_removed_trainer_gives_the_area_back_unless_it_was_cleared() {
    for cleared in [false, true] {
        let dir = tempfile::tempdir().unwrap();
        let store = notebook(&dir).await;
        let sessions = practice_store(&dir);
        let mut planned = task(&store, "Tactics", Some(30), None).await;
        planned.area_id = Some(area(&store).await);
        let planned = set_trainer(&store, &planned, Some(TrainingActivity::Chessriddle)).await;
        session(&sessions, riddle("tab"), DAY_START + MINUTE, 6).await;
        log_for_training_page(&sessions, &store).await.unwrap();
        if cleared {
            let mut input = unchanged(&only_entry(&store).await);
            input.area_id = None;
            save(&store, input).await;
        }
        let changed = store
            .coach_delete_item(
                "turn-1".into(),
                CoachChangeKind::Task,
                planned.id.clone(),
                true,
            )
            .await
            .unwrap()
            .unwrap();
        store.undo_coach_change(changed.change_id).await.unwrap();
        let back = only_entry(&store).await;
        assert_eq!(back.task_id, Some(planned.id.clone()));
        assert_eq!(back.area_id.is_none(), cleared);

        let changed = store
            .coach_change_task(
                "turn-2".into(),
                planned.id.clone(),
                super::super::coach_training::CoachTaskPatch {
                    activity: Some(None),
                    ..Default::default()
                },
                true,
            )
            .await
            .unwrap()
            .unwrap();
        let freed = only_entry(&store).await;
        assert_eq!(freed.task_id.is_some(), cleared);
        assert_eq!(freed.area_id, None);
        store.undo_coach_change(changed.change_id).await.unwrap();
        let back = only_entry(&store).await;
        assert_eq!(back.task_id, Some(planned.id));
        assert_eq!(back.area_id.is_none(), cleared);
    }
}

#[tokio::test]
async fn a_wrong_tasks_area_and_material_never_outlive_the_correction() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let sessions = practice_store(&dir);
    let tactics = Some(TrainingActivity::Chessriddle);
    let wrong_area = area(&store).await;
    let wrong_material = material(&store).await;
    session(&sessions, riddle("tab"), DAY_START + MINUTE, 6).await;
    log_for_training_page(&sessions, &store).await.unwrap();
    // The Coach adds a task with the wrong trainer; undoing it puts the entry back as it was.
    let added = store
        .coach_add_task(
            "turn-1".into(),
            DAY.into(),
            "Rooks".into(),
            Some(30),
            Some(wrong_area.clone()),
            Some(wrong_material.clone()),
            tactics,
            None,
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(only_entry(&store).await.area_id, Some(wrong_area.clone()));
    store.undo_coach_change(added.change_id).await.unwrap();
    let back = only_entry(&store).await;
    assert_eq!(
        (back.task_id, back.area_id, back.material_id),
        (None, None, None)
    );

    // One save gives the task another day and the right trainer.
    let mut moved = task(&store, "Rooks", Some(30), tactics).await;
    moved.area_id = Some(wrong_area.clone());
    let mut moved = set_trainer(&store, &moved, None).await;
    moved = set_trainer(&store, &moved, tactics).await;
    assert_eq!(only_entry(&store).await.area_id, Some(wrong_area));
    moved.date = "2023-11-16".into();
    set_trainer(&store, &moved, Some(TrainingActivity::Endgames)).await;
    let entry = only_entry(&store).await;
    assert_eq!((entry.task_id, entry.area_id), (None, None));

    // A deleted task leaves its area behind, and the next task's replace it, here none.
    let mut deleted = task(&store, "Tactics", Some(30), None).await;
    deleted.area_id = moved.area_id;
    let deleted = set_trainer(&store, &deleted, tactics).await;
    store
        .delete_task(deleted.id, super::super::calendar::TaskDeleteScope::One)
        .await
        .unwrap();
    let entry = only_entry(&store).await;
    assert_eq!((entry.task_id, entry.area_id), (None, deleted.area_id));
    let next = task(&store, "More tactics", Some(30), tactics).await;
    let entry = only_entry(&store).await;
    assert_eq!((entry.task_id, entry.area_id), (Some(next.id), None));
}

#[tokio::test]
async fn an_undone_deletion_gives_the_entry_its_own_tasks_area_not_that_of_a_task_in_between() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let sessions = practice_store(&dir);
    let tactics = Some(TrainingActivity::Chessriddle);
    let other_area = area(&store).await;
    let first = task(&store, "Tactics", Some(30), tactics).await;
    session(&sessions, riddle("tab"), DAY_START + MINUTE, 6).await;
    log_for_training_page(&sessions, &store).await.unwrap();
    let deleted = store
        .coach_delete_item(
            "turn-1".into(),
            CoachChangeKind::Task,
            first.id.clone(),
            true,
        )
        .await
        .unwrap()
        .unwrap();
    let mut between = task(&store, "Rooks", Some(30), None).await;
    between.area_id = Some(other_area.clone());
    set_trainer(&store, &between, tactics).await;
    assert_eq!(only_entry(&store).await.area_id, Some(other_area));
    store
        .delete_task(between.id, super::super::calendar::TaskDeleteScope::One)
        .await
        .unwrap();
    store.undo_coach_change(deleted.change_id).await.unwrap();
    let entry = only_entry(&store).await;
    assert_eq!((entry.task_id, entry.area_id), (Some(first.id), None));
}
