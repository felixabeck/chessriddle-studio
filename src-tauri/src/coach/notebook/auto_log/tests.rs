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
        PracticeSessionStart, PracticeSessionStore, PracticeSurface,
    },
    infra::path_authority::AppDataDir,
};

/// 2023-11-15 00:00:00 UTC: the day every session below starts on.
const DAY_START: i64 = 1_700_006_400_000;
const DAY: &str = "2023-11-15";
const MINUTE: i64 = 60_000;

fn clock(start: i64) -> ClockFn {
    let counter = Arc::new(AtomicI64::new(start));
    Arc::new(move || counter.fetch_add(1_000, Ordering::SeqCst))
}

/// A notebook in UTC whose clock starts before the sessions, with automatic logging switched on
/// from that moment.
async fn notebook(dir: &tempfile::TempDir) -> Arc<NotebookStore> {
    let store = NotebookStore::for_test_in_zone(
        AppDataDir::for_test(dir.path()),
        true,
        MAX_ENTRIES,
        clock(DAY_START - 60 * MINUTE),
        chrono::FixedOffset::east_opt(0).unwrap(),
    );
    // The migration switched logging on at the wall clock; start it at the test clock instead.
    store.set_auto_log(false).await.unwrap();
    assert!(store.set_auto_log(true).await.unwrap());
    store
}

fn practice_store(dir: &tempfile::TempDir) -> Arc<PracticeSessionStore> {
    PracticeSessionStore::for_test(AppDataDir::for_test(dir.path()))
}

/// A session of `answers` answers one minute apart from `start`, ended at its last answer.
async fn session(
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

async fn entries(store: &Arc<NotebookStore>) -> Vec<TrainingSessionNote> {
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

async fn task(
    store: &Arc<NotebookStore>,
    title: &str,
    minutes: Option<u32>,
    activity: Option<PracticeSurface>,
) -> TrainingTask {
    store
        .create_tasks(CreateTrainingTasksInput {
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

async fn task_now(store: &Arc<NotebookStore>, id: &str) -> Option<TrainingTask> {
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

async fn logged_minutes_of_day(store: &Arc<NotebookStore>) -> u32 {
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
    assert_eq!(logged[0].source, Some(PracticeSurface::Practice));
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
    assert_eq!(log_for_training_page(&sessions, &store).await, Ok(1));

    // The run is resumed and ends again: the page's pass updates its entry and says so.
    session(&sessions, riddle("run-1"), DAY_START + 5 * MINUTE, 2).await;
    end_session(&sessions, "run-1".into(), DAY_START + 7 * MINUTE)
        .await
        .unwrap();
    assert_eq!(log_for_training_page(&sessions, &store).await, Ok(1));
    assert_eq!(entries(&store).await.remove(0).exercises, Some(6));
    assert_eq!(log_for_training_page(&sessions, &store).await, Ok(0));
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
        Some(PracticeSurface::Chessriddle),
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
        .filter(|entry| entry.source == Some(PracticeSurface::Practice))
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
        Some(PracticeSurface::Chessriddle),
    )
    .await;
    // Ticked by hand before any session: its planned five minutes count.
    store.set_task_done(tactics.id.clone(), true).await.unwrap();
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
        Some(PracticeSurface::Chessriddle),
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
        Some(PracticeSurface::Coordinates),
    )
    .await;
    store.set_task_done(manual.id.clone(), true).await.unwrap();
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
        Some(PracticeSurface::Chessriddle),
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
                id: tactics.id.clone(),
                date: "2023-11-16".into(),
                title: "Tactics".into(),
                minutes: Some(20),
                area_id: None,
                material_id: None,
                activity: Some(PracticeSurface::Chessriddle),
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
        Some(PracticeSurface::Chessriddle),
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
        Some(PracticeSurface::Chessriddle),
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
        Some(PracticeSurface::Chessriddle),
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
        Some(PracticeSurface::Chessriddle),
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
        Some(PracticeSurface::Chessriddle),
    )
    .await;
    session(&sessions, riddle("t-1"), DAY_START + MINUTE, 9).await;
    end(&sessions, &store, "t-1").await;

    let task = task_now(&store, &tactics.id).await.unwrap();
    let line = super::super::calendar::format_task_line(&task, 200);
    assert!(line.contains("trainer: ChessRiddle Training"), "{line}");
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
        conn.execute_batch(&super::super::schema::notebook_v19_schema_sql())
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
        Some(PracticeSurface::Chessriddle),
    )
    .await;
    let second = task(
        &store,
        "Evening tactics",
        Some(10),
        Some(PracticeSurface::Chessriddle),
    )
    .await;
    store.set_task_done(first.id.clone(), true).await.unwrap();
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
        Some(PracticeSurface::Endgames),
    )
    .await;
    let endgames = PracticeSessionStart {
        id: "e-1".into(),
        surface: PracticeSurface::Endgames,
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
        Some(PracticeSurface::Chessriddle),
    )
    .await;
    session(&sessions, riddle("t-1"), DAY_START + MINUTE, 7).await;
    end(&sessions, &store, "t-1").await;
    assert!(task_now(&store, &tactics.id).await.unwrap().done);

    store
        .set_task_done(tactics.id.clone(), false)
        .await
        .unwrap();
    // A later edit of the task and a further session leave the player's untick alone.
    let current = task_now(&store, &tactics.id).await.unwrap();
    store
        .update_task(
            UpdateTrainingTaskInput {
                id: tactics.id.clone(),
                date: DAY.into(),
                title: "Tactics, renamed".into(),
                minutes: Some(5),
                area_id: None,
                material_id: None,
                activity: Some(PracticeSurface::Chessriddle),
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
    store.set_task_done(tactics.id.clone(), true).await.unwrap();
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
        Some(PracticeSurface::Chessriddle),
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
        Some(PracticeSurface::Chessriddle),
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
    assert_eq!(log_for_training_page(&sessions, &store).await, Ok(1));
    assert_eq!(log_for_training_page(&sessions, &store).await, Ok(0));

    // The practice records cannot be read: the page reads on.
    let unconfigured = PracticeSessionStore::new();
    assert_eq!(log_for_training_page(&unconfigured, &store).await, Ok(0));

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
