//! Played games, the time on own games, short sessions put together and the areas of activities.

use super::super::{
    combine_short, log_pending_sessions,
    tests::{
        entries, logged_minutes_of_day, notebook, practice_store, session, task, task_now, DAY,
        DAY_START, MINUTE,
    },
};
use super::*;
use crate::coach::{
    notebook::{
        calendar::{CalendarRangeQuery, CreateTrainingTasksInput, UpdateTrainingTaskInput},
        EditBase, SaveTrainingAreaInput, SaveTrainingPlanInput, TrainingSessionNote,
    },
    practice_sessions::tests::{practice, riddle},
};

fn key(n: u8) -> String {
    format!("{n:064x}")
}

fn game(n: u8, start_minute: i64, minutes: u32, time_class: ReviewTimeClass) -> PlayedGameInput {
    PlayedGameInput {
        content_id: key(n),
        started_at: (DAY_START + start_minute * MINUTE) as f64,
        played_ms: minutes * 60_000,
        time_class,
        white: "Felix".into(),
        black: "Rival".into(),
    }
}

fn segment(id: &str, game: u8, last_minute: i64, seconds: u32) -> AnalysisSegmentInput {
    AnalysisSegmentInput {
        id: id.into(),
        game_key: key(game),
        white: "Felix".into(),
        black: "Rival".into(),
        last_at: (DAY_START + last_minute * MINUTE) as f64,
        active_ms: seconds * 1000,
    }
}

fn area(name: &str, activities: &[TrainingActivity]) -> SaveTrainingAreaInput {
    SaveTrainingAreaInput {
        id: None,
        name: name.into(),
        weekly_target_minutes: Some(60),
        activities: activities.to_vec(),
    }
}

async fn save_plan(store: &Arc<NotebookStore>, areas: Vec<SaveTrainingAreaInput>) {
    store
        .save_training_plan(
            SaveTrainingPlanInput {
                goal: String::new(),
                note: String::new(),
                first_weekday: 1,
                areas,
                weekly_questions: vec![],
                monthly_questions: vec![],
            },
            EditBase::Replace,
        )
        .await
        .unwrap();
}

async fn only(store: &Arc<NotebookStore>) -> TrainingSessionNote {
    let mut all = entries(store).await;
    assert_eq!(all.len(), 1, "{all:?}");
    all.remove(0)
}

#[tokio::test]
async fn a_rapid_game_is_logged_once_and_ticks_the_task_that_names_online_games() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    assert!(store.played_games_since().await.unwrap().is_some());
    let play = task(
        &store,
        "Play one rapid game",
        Some(20),
        Some(TrainingActivity::OnlineGames),
    )
    .await;
    let other = task(&store, "Play at the club", Some(20), None).await;

    let games = || vec![game(1, 30, 25, ReviewTimeClass::Rapid)];
    let first = store.log_played_games(games()).await.unwrap();
    assert_eq!((first.created, first.updated), (1, 0));
    let again = store.log_played_games(games()).await.unwrap();
    assert_eq!((again.created, again.updated), (0, 0));

    let entry = only(&store).await;
    assert_eq!((entry.date.as_str(), entry.minutes), (DAY, 25));
    assert_eq!(entry.subject.as_deref(), Some("Felix – Rival"));
    assert_eq!(entry.exercises, None);
    assert_eq!(entry.task_id, Some(play.id.clone()));
    assert!(task_now(&store, &play.id).await.unwrap().done);
    assert!(!task_now(&store, &other.id).await.unwrap().done);
}

/// The same game after the player wrote a comment into it: only its content id is another one.
fn commented(n: u8, game: &PlayedGameInput) -> PlayedGameInput {
    PlayedGameInput {
        content_id: key(n),
        ..game.clone()
    }
}

#[tokio::test]
async fn a_game_commented_on_between_two_passes_stays_one_entry() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let first = game(1, 30, 4, ReviewTimeClass::Rapid);
    store.log_played_games(vec![first.clone()]).await.unwrap();
    for n in 2..5 {
        let pass = store.log_played_games(vec![commented(n, &first)]).await;
        let pass = pass.unwrap();
        assert_eq!((pass.created, pass.updated), (0, 0), "comment {n}");
    }
    assert_eq!(only(&store).await.minutes, 4);

    // A rematch is another game, and so is one that starts in the same second against another.
    let rematch = game(6, 40, 4, ReviewTimeClass::Rapid);
    let other = PlayedGameInput {
        black: "Another".into(),
        ..game(7, 30, 4, ReviewTimeClass::Rapid)
    };
    let pass = store.log_played_games(vec![rematch, other]).await.unwrap();
    assert_eq!(pass.created, 2);

    // A deleted entry stays deleted, whatever is written into the game afterwards.
    for entry in entries(&store).await {
        store.delete_session_note(entry.id).await.unwrap();
    }
    store
        .log_played_games(vec![commented(8, &first)])
        .await
        .unwrap();
    assert!(entries(&store).await.is_empty());
}

/// Writes the entries Studio 1.23 wrote for `games`: one for each content id.
async fn log_as_before(store: &Arc<NotebookStore>, games: Vec<PlayedGameInput>) {
    let now = store.now_ms();
    let local_day = store.local_day();
    let max_session_notes = store.max_session_notes;
    store
        .run_db("log_as_before", move |open, _max_entries, _cancel| {
            let sessions: Vec<LoggedSession> = games
                .iter()
                .map(|game| LoggedSession {
                    id: format!("{CONTENT_ID_PREFIX}{}", game.content_id),
                    ..game_session(game, 0, None).unwrap()
                })
                .collect();
            write_sessions(
                &open.connection,
                &sessions,
                &*local_day,
                now,
                max_session_notes,
            )
        })
        .await
        .unwrap();
}

#[tokio::test]
async fn a_game_an_earlier_version_logged_again_with_every_comment_is_one_entry_again() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let play = task(
        &store,
        "Play one rapid game",
        Some(12),
        Some(TrainingActivity::OnlineGames),
    )
    .await;
    let first = game(1, 30, 4, ReviewTimeClass::Rapid);
    let rematch = game(9, 60, 4, ReviewTimeClass::Rapid);
    let longer = game(10, 90, 7, ReviewTimeClass::Rapid);
    let mut before: Vec<_> = (1..5).map(|n| commented(n, &first)).collect();
    before.extend([rematch.clone(), longer.clone()]);
    log_as_before(&store, before).await;
    assert_eq!(entries(&store).await.len(), 6);
    assert!(task_now(&store, &play.id).await.unwrap().done);

    // The last comment came after the last pass of the earlier version: no entry has this id.
    let now = vec![commented(5, &first), rematch, longer];
    let pass = store.log_played_games(now.clone()).await.unwrap();
    assert_eq!((pass.created, pass.updated), (0, 3));
    let mut minutes: Vec<u32> = entries(&store).await.iter().map(|e| e.minutes).collect();
    minutes.sort_unstable();
    assert_eq!(minutes, [4, 4, 7]);
    assert_eq!(
        task_now(&store, &play.id).await.unwrap().logged_minutes,
        Some(15)
    );
    let again = store.log_played_games(now).await.unwrap();
    assert_eq!((again.created, again.updated), (0, 0));
}

#[tokio::test]
async fn the_repair_keeps_what_the_player_changed_and_unticks_a_task_only_repeats_had_ticked() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let play = task(&store, "Play", Some(8), Some(TrainingActivity::OnlineGames)).await;
    let first = game(1, 30, 4, ReviewTimeClass::Rapid);
    log_as_before(&store, (1..4).map(|n| commented(n, &first)).collect()).await;
    assert!(task_now(&store, &play.id).await.unwrap().done);
    let changed = entries(&store).await.remove(1).id;
    let id = changed.clone();
    store
        .run_db("player_writes", move |open, _max_entries, _cancel| {
            open.connection.execute(
                "UPDATE TrainingSessionNotes SET Text = 'A hard game.', UpdatedAt = UpdatedAt + 1 \
                 WHERE Id = ?1",
                [id],
            )?;
            Ok(())
        })
        .await
        .unwrap();

    store
        .log_played_games(vec![commented(3, &first)])
        .await
        .unwrap();
    let kept = only(&store).await;
    assert_eq!((kept.id, kept.text.as_str()), (changed, "A hard game."));
    assert!(!task_now(&store, &play.id).await.unwrap().done);
}

#[tokio::test]
async fn what_the_player_deleted_or_changed_before_the_repair_stays_so() {
    let first = game(1, 30, 4, ReviewTimeClass::Rapid);
    let changed = |id: String| {
        move |open: &mut crate::coach::notebook::OpenNotebook| {
            open.connection.execute(
                "UPDATE TrainingSessionNotes SET Text = 'Mine.', UpdatedAt = UpdatedAt + 1 \
                 WHERE Id = ?1",
                [id],
            )
        }
    };

    // Deleted before the update: not written again under the new id.
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    log_as_before(&store, vec![first.clone()]).await;
    let deleted = only(&store).await.id;
    store.delete_session_note(deleted).await.unwrap();
    store.log_played_games(vec![first.clone()]).await.unwrap();
    assert!(entries(&store).await.is_empty());

    // The entry of the newest text was deleted and an older repeat kept: the kept one stays.
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    log_as_before(&store, vec![commented(2, &first)]).await;
    let kept = only(&store).await.id;
    log_as_before(&store, vec![first.clone()]).await;
    let newest = entries(&store).await.into_iter().find(|e| e.id != kept);
    store.delete_session_note(newest.unwrap().id).await.unwrap();
    store.log_played_games(vec![first.clone()]).await.unwrap();
    assert_eq!(only(&store).await.id, kept);

    // Two of three repeats were changed: both stay, only the untouched one goes.
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    log_as_before(&store, (1..4).map(|n| commented(n, &first)).collect()).await;
    for entry in entries(&store).await.into_iter().take(2) {
        let write = changed(entry.id);
        store
            .run_db("player_writes", move |open, _max_entries, _cancel| {
                write(open)?;
                Ok(())
            })
            .await
            .unwrap();
    }
    store.log_played_games(vec![first]).await.unwrap();
    let left = entries(&store).await;
    assert_eq!(left.len(), 2);
    assert!(left.iter().all(|entry| entry.text == "Mine."));
}

#[tokio::test]
async fn a_task_for_a_number_of_games_goes_by_the_games_and_not_by_the_minutes() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let input = |games| CreateTrainingTasksInput {
        date: DAY.into(),
        title: "Play two rapid games".into(),
        minutes: Some(45),
        area_id: None,
        material_id: None,
        repeat: None,
        activity: Some(TrainingActivity::OnlineGames),
        games,
    };
    for refused in [
        input(Some(0)),
        input(Some(21)),
        CreateTrainingTasksInput {
            activity: Some(TrainingActivity::GameAnalysis),
            ..input(Some(1))
        },
    ] {
        assert_eq!(
            store.create_tasks(refused).await,
            Err(crate::coach::notebook::NotebookError::InvalidInput)
        );
    }
    let play = store.create_tasks(input(Some(2))).await.unwrap().remove(0);
    let first = game(1, 30, 60, ReviewTimeClass::Rapid);
    store.log_played_games(vec![first]).await.unwrap();
    let halfway = task_now(&store, &play.id).await.unwrap();
    assert!(!halfway.done, "the minutes alone do not complete it");
    assert_eq!(
        (halfway.logged_games, halfway.logged_minutes),
        (1, Some(60))
    );
    // A session the player logged for the task is no game Studio saw.
    store
        .create_session_note(crate::coach::notebook::CreateTrainingSessionNoteInput {
            date: DAY.into(),
            minutes: 5,
            area_id: None,
            material_id: None,
            text: "Warm-up".into(),
            task_id: Some(play.id.clone()),
        })
        .await
        .unwrap();
    let with_session = task_now(&store, &play.id).await.unwrap();
    assert_eq!((with_session.done, with_session.logged_games), (false, 1));
    let second = game(2, 100, 1, ReviewTimeClass::Rapid);
    store.log_played_games(vec![second]).await.unwrap();
    assert!(task_now(&store, &play.id).await.unwrap().done);

    // Asking for a third game opens it again; without a number its minutes decide.
    let edit = |games| UpdateTrainingTaskInput {
        id: play.id.clone(),
        date: DAY.into(),
        title: play.title.clone(),
        minutes: play.minutes,
        area_id: None,
        material_id: None,
        activity: play.activity,
        games,
    };
    let more = store.update_task(edit(Some(3)), EditBase::Replace).await;
    assert!(!more.unwrap().done);
    let by_minutes = store.update_task(edit(None), EditBase::Replace).await;
    assert!(by_minutes.unwrap().done);
}

#[tokio::test]
async fn fast_games_count_only_from_the_moment_they_are_switched_on() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let since = store.played_games_since().await.unwrap().unwrap();
    let games = || {
        vec![
            game(1, 1, 6, ReviewTimeClass::Blitz),
            game(2, 2, 1, ReviewTimeClass::Bullet),
        ]
    };
    assert_eq!(store.log_played_games(games()).await.unwrap().created, 0);

    let settings = store.set_auto_log_settings(None, Some(true)).await.unwrap();
    assert_eq!(
        settings,
        AutoLogSettings {
            on: true,
            fast_games: true
        }
    );
    // Played after logging began and before the switch: rapid counts, blitz does not.
    let earlier = |n, time_class| PlayedGameInput {
        started_at: since as f64,
        ..game(n, 0, 6, time_class)
    };
    let between = vec![
        earlier(8, ReviewTimeClass::Blitz),
        earlier(9, ReviewTimeClass::Rapid),
    ];
    assert_eq!(store.log_played_games(between).await.unwrap().created, 1);
    // The test's clock stands an hour before the day, so both games start after the switch.
    assert_eq!(store.log_played_games(games()).await.unwrap().created, 2);

    let settings = store
        .set_auto_log_settings(None, Some(false))
        .await
        .unwrap();
    assert_eq!(
        settings,
        AutoLogSettings {
            on: true,
            fast_games: false
        }
    );
}

#[tokio::test]
async fn games_from_before_and_invalid_ones_are_left_out_alone() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    store.played_games_since().await.unwrap();
    let mut no_id = game(2, 10, 20, ReviewTimeClass::Rapid);
    no_id.content_id = "x".into();
    let mut no_time = game(3, 10, 20, ReviewTimeClass::Rapid);
    no_time.started_at = f64::NAN;
    let games = vec![
        game(1, -300, 20, ReviewTimeClass::Rapid),
        no_id,
        no_time,
        game(4, 40, 20, ReviewTimeClass::Classical),
    ];
    assert_eq!(store.log_played_games(games).await.unwrap().created, 1);
}

#[tokio::test]
async fn switched_off_neither_games_nor_time_on_games_is_logged() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    store.set_auto_log(false).await.unwrap();
    assert_eq!(store.played_games_since().await.unwrap(), None);
    let rapid = vec![game(1, 30, 25, ReviewTimeClass::Rapid)];
    assert_eq!(store.log_played_games(rapid).await.unwrap().created, 0);
    let time = vec![segment("s", 1, 30, 600)];
    assert_eq!(
        store
            .record_analysis_time(time.clone())
            .await
            .unwrap()
            .created,
        0
    );
    // What arrived while it was off is not kept for later.
    store.set_auto_log(true).await.unwrap();
    assert_eq!(store.record_analysis_time(vec![]).await.unwrap().created, 0);
}

#[tokio::test]
async fn the_time_on_a_game_grows_one_entry_and_a_segment_sent_again_counts_once() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let fix = task(
        &store,
        "Review the game",
        Some(10),
        Some(TrainingActivity::GameAnalysis),
    )
    .await;

    let send = |segments| store.record_analysis_time(segments);
    assert_eq!(
        send(vec![segment("a", 1, 10, 300)]).await.unwrap().created,
        1
    );
    assert_eq!(only(&store).await.minutes, 5);
    let again = send(vec![segment("a", 1, 10, 300)]).await.unwrap();
    assert_eq!((again.created, again.updated), (0, 0));
    assert!(!task_now(&store, &fix.id).await.unwrap().done);

    // The same segment further on, and a second one after the tab was left.
    send(vec![segment("a", 1, 14, 480), segment("b", 1, 60, 180)])
        .await
        .unwrap();
    let entry = only(&store).await;
    assert_eq!(entry.minutes, 11);
    assert_eq!(entry.source, Some(TrainingActivity::GameAnalysis));
    assert!(task_now(&store, &fix.id).await.unwrap().done);

    // Another game is another entry.
    assert_eq!(
        send(vec![segment("c", 2, 90, 240)]).await.unwrap().created,
        1
    );
    assert_eq!(logged_minutes_of_day(&store).await, 15);
}

#[tokio::test]
async fn short_sessions_of_a_day_and_trainer_become_one_entry_that_counts_once() {
    let dir = tempfile::tempdir().unwrap();
    let (store, practice_db) = (notebook(&dir).await, practice_store(&dir));
    let end = |id: &'static str| {
        let practice_db = &practice_db;
        async move {
            crate::coach::practice_sessions::end_session(practice_db, id.into(), DAY_START)
                .await
                .unwrap()
        }
    };
    let pass = || log_pending_sessions(&practice_db, &store, "a test");

    // Two answers a minute apart: under 2 minutes, and alone in the day.
    session(&practice_db, practice("short-1"), DAY_START + MINUTE, 2).await;
    end("short-1").await;
    pass().await.unwrap();
    assert!(entries(&store).await.is_empty());

    // Another trainer's short session does not help it.
    session(&practice_db, riddle("other"), DAY_START + 5 * MINUTE, 2).await;
    end("other").await;
    pass().await.unwrap();
    assert!(entries(&store).await.is_empty());

    session(
        &practice_db,
        practice("short-2"),
        DAY_START + 20 * MINUTE,
        2,
    )
    .await;
    end("short-2").await;
    pass().await.unwrap();
    let entry = only(&store).await;
    assert_eq!(entry.exercises, Some(4));
    let minutes = entry.minutes;
    assert!((2..=3).contains(&minutes), "{minutes}");
    pass().await.unwrap();
    assert_eq!(only(&store).await.minutes, minutes);

    // A long session keeps its own entry beside it; a further short one joins the others.
    session(&practice_db, practice("long"), DAY_START + 60 * MINUTE, 6).await;
    end("long").await;
    session(
        &practice_db,
        practice("short-3"),
        DAY_START + 90 * MINUTE,
        2,
    )
    .await;
    end("short-3").await;
    pass().await.unwrap();
    let mut exercises: Vec<_> = entries(&store).await.iter().map(|e| e.exercises).collect();
    exercises.sort();
    assert_eq!(exercises, [Some(6), Some(6)]);
}

#[tokio::test]
async fn an_open_short_session_waits_for_an_entry_of_its_own() {
    let dir = tempfile::tempdir().unwrap();
    let (store, practice_db) = (notebook(&dir).await, practice_store(&dir));
    session(&practice_db, practice("long"), DAY_START - 30 * MINUTE, 6).await;
    // The test's clock stands before the sessions, so an open one has only just been answered in.
    session(&practice_db, practice("open"), DAY_START + 20 * MINUTE, 2).await;
    log_pending_sessions(&practice_db, &store, "a test")
        .await
        .unwrap();
    assert_eq!(entries(&store).await.len(), 1);
}

#[tokio::test]
async fn a_deleted_combined_entry_stays_deleted() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let now = DAY_START + 600 * MINUTE;
    let day = |_: f64| chrono::NaiveDate::from_ymd_opt(2023, 11, 15);
    let short = |id: &str| LoggedSession {
        id: id.into(),
        activity: TrainingActivity::Practice,
        started_at: DAY_START,
        ended_at: DAY_START,
        open: false,
        active_ms: 80_000,
        exercises: Some(3),
        subject: None,
    };
    let write = |ids: &'static [&'static str]| {
        let store = store.clone();
        async move {
            store
                .run_db("test", move |open, _, _| {
                    let sessions = ids.iter().map(|id| short(id)).collect();
                    let conn = &open.connection;
                    let sessions = super::super::combine_short(conn, sessions, &day, now)?;
                    write_sessions(conn, &sessions, &day, now, 100)
                })
                .await
                .unwrap()
        }
    };
    assert_eq!(write(&["a", "b"]).await.created, 1);
    let entry = only(&store).await;
    store.delete_session_note(entry.id).await.unwrap();
    write(&["a", "b", "c"]).await;
    assert!(entries(&store).await.is_empty());
}

#[tokio::test]
async fn an_entry_goes_to_its_activitys_area_and_a_tasks_area_comes_first() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    store.played_games_since().await.unwrap();
    let rapid = |n| vec![game(n, i64::from(n) * 60, 20, ReviewTimeClass::Rapid)];
    // Logged before the plan names an area: it gets one with the plan.
    store.log_played_games(rapid(1)).await.unwrap();
    assert_eq!(only(&store).await.area_name, None);
    save_plan(
        &store,
        vec![
            area("Play", &[TrainingActivity::OnlineGames]),
            area("Study", &[TrainingActivity::Practice]),
        ],
    )
    .await;
    assert_eq!(only(&store).await.area_name.as_deref(), Some("Play"));
    let study = store.get_training_plan().await.unwrap().plan.unwrap().areas[1]
        .id
        .clone();

    // A task in another area takes the entry with it, and leaves it to its activity's again.
    let planned = store
        .create_tasks(crate::coach::notebook::calendar::CreateTrainingTasksInput {
            games: None,
            date: DAY.into(),
            title: "A game as study".into(),
            minutes: Some(20),
            area_id: Some(study),
            material_id: None,
            repeat: None,
            activity: Some(TrainingActivity::OnlineGames),
        })
        .await
        .unwrap()
        .remove(0);
    assert_eq!(only(&store).await.area_name.as_deref(), Some("Study"));
    store
        .update_task(
            crate::coach::notebook::calendar::UpdateTrainingTaskInput {
                games: None,
                id: planned.id,
                date: DAY.into(),
                title: planned.title,
                minutes: planned.minutes,
                area_id: planned.area_id,
                material_id: None,
                activity: None,
            },
            EditBase::Replace,
        )
        .await
        .unwrap();
    let entry = only(&store).await;
    assert_eq!(entry.area_name.as_deref(), Some("Play"));
    assert_eq!(entry.task_id, None);
}

#[tokio::test]
async fn a_plan_naming_an_activity_twice_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let twice = SaveTrainingPlanInput {
        goal: String::new(),
        note: String::new(),
        first_weekday: 1,
        areas: vec![
            area("Play", &[TrainingActivity::OnlineGames]),
            area("Fix", &[TrainingActivity::OnlineGames]),
        ],
        weekly_questions: vec![],
        monthly_questions: vec![],
    };
    assert_eq!(
        store.save_training_plan(twice, EditBase::Replace).await,
        Err(NotebookError::InvalidInput)
    );
}

#[tokio::test]
async fn a_ticked_task_counts_the_minutes_it_took() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let video = task(&store, "Video", Some(30), None).await;
    let open = task(&store, "No length", None, None).await;
    let tick = |id: &str, done, minutes| store.set_task_done(id.to_owned(), done, minutes);

    tick(&video.id, true, Some(45)).await.unwrap();
    tick(&open.id, true, Some(10)).await.unwrap();
    assert_eq!(logged_minutes_of_day(&store).await, 55);
    // Ticking again without minutes keeps them; unticking forgets them.
    assert_eq!(
        tick(&video.id, true, None).await.unwrap().done_minutes,
        Some(45)
    );
    assert_eq!(
        tick(&video.id, false, None).await.unwrap().done_minutes,
        None
    );
    assert_eq!(
        tick(&video.id, true, None).await.unwrap().done_minutes,
        None
    );
    assert_eq!(logged_minutes_of_day(&store).await, 40);

    for (done, minutes) in [(false, 5), (true, 0), (true, 1441)] {
        assert_eq!(
            tick(&video.id, done, Some(minutes)).await,
            Err(NotebookError::InvalidInput)
        );
    }
    // A task Studio logged training for has that training's minutes.
    let play = task(
        &store,
        "Play",
        Some(20),
        Some(TrainingActivity::OnlineGames),
    )
    .await;
    store.played_games_since().await.unwrap();
    let rapid = vec![game(1, 30, 25, ReviewTimeClass::Rapid)];
    store.log_played_games(rapid).await.unwrap();
    assert_eq!(
        tick(&play.id, true, Some(5)).await,
        Err(NotebookError::InvalidInput)
    );
}

#[tokio::test]
async fn the_calendar_adds_up_what_counts_toward_no_task() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    store.played_games_since().await.unwrap();
    let games = vec![
        game(1, 30, 25, ReviewTimeClass::Rapid),
        game(2, 90, 15, ReviewTimeClass::Rapid),
    ];
    store.log_played_games(games).await.unwrap();
    let range = CalendarRangeQuery {
        start_date: DAY.into(),
        end_date: "2023-11-16".into(),
    };
    let trained = store.list_calendar(range.clone()).await.unwrap().trained;
    assert_eq!(trained.len(), 1);
    assert_eq!(
        (trained[0].date.as_str(), trained[0].additional_minutes),
        (DAY, 40)
    );

    task(
        &store,
        "Play",
        Some(10),
        Some(TrainingActivity::OnlineGames),
    )
    .await;
    let left = store.list_calendar(range).await.unwrap().trained;
    assert_eq!(
        left.iter().map(|day| day.additional_minutes).sum::<u32>(),
        0,
        "{left:?}"
    );
}

#[tokio::test]
async fn the_first_written_games_set_the_moment_themselves() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let games = vec![game(1, 30, 25, ReviewTimeClass::Rapid)];
    assert_eq!(store.log_played_games(games).await.unwrap().created, 1);
    let since = store.played_games_since().await.unwrap().unwrap();
    assert!(since < DAY_START, "{since}");
}

#[tokio::test]
async fn a_combined_entry_names_a_game_only_while_it_holds_one() {
    let dir = tempfile::tempdir().unwrap();
    let store = notebook(&dir).await;
    let now = DAY_START + 600 * MINUTE;
    let day =
        |ms: f64| chrono::DateTime::from_timestamp_millis(ms as i64).map(|at| at.date_naive());
    let short = |id: &str, subject: &str, seconds: i64| LoggedSession {
        id: id.into(),
        activity: TrainingActivity::GameAnalysis,
        started_at: DAY_START + MINUTE,
        ended_at: DAY_START + 2 * MINUTE,
        open: false,
        active_ms: seconds * 1000,
        exercises: None,
        subject: Some(subject.into()),
    };
    let alone = short("alone", "Alice – Eve", 300);
    for (sessions, expected) in [
        (
            vec![alone.clone(), short("a", "Alice – Bob", 40)],
            Some("Alice – Bob"),
        ),
        (
            vec![
                alone.clone(),
                short("a", "Alice – Bob", 40),
                short("b", "Alice – Carol", 40),
            ],
            None,
        ),
    ] {
        store
            .run_db("test", move |open, _, _| {
                let conn = &open.connection;
                let sessions = combine_short(conn, sessions, &day, now)?;
                write_sessions(conn, &sessions, &day, now, 100)
            })
            .await
            .unwrap();
        let all = entries(&store).await;
        assert_eq!(all.len(), 2);
        let combined = all.iter().find(|entry| entry.minutes < 5).unwrap();
        assert_eq!(combined.subject.as_deref(), expected);
    }
}
