use std::sync::atomic::{AtomicI64, Ordering};

use super::*;
use crate::{
    coach::{
        backend::ToolCall,
        notebook::{markdown_with_old_notes, MAX_ENTRIES},
        personal_game_links::PersonalSegment,
        practice_sessions::{
            append_session, end_session, feedback_packet,
            tests::{practice, recorded, riddle, right, solved, store, too_short, tools},
            MAX_SESSIONS, PRACTICE_SESSIONS,
        },
        puzzle_records::link_puzzles,
        training_overview::TRAINING_OVERVIEW,
    },
    infra::path_authority::AppDataDir,
};

/// 2025-12-15, 00:00 UTC.
const T0: f64 = 1_765_756_800_000.0;

/// The notebook beside the practice store of `dir`.
pub(crate) fn notebook(dir: &tempfile::TempDir) -> Arc<NotebookStore> {
    let clock = AtomicI64::new(1_765_800_000_000);
    NotebookStore::for_test_in_zone(
        AppDataDir::for_test(dir.path()),
        true,
        MAX_ENTRIES,
        Arc::new(move || clock.fetch_add(1_000, Ordering::SeqCst)),
        chrono::FixedOffset::east_opt(0).unwrap(),
    )
}

fn words(category: Option<&str>, text: &str) -> PracticeAttemptNote {
    PracticeAttemptNote {
        category: category.map(Into::into),
        text: text.into(),
    }
}

/// The player's note on attempt `number`, over whatever is there.
pub(crate) async fn note(
    practice: &PracticeSessionStore,
    notebook: &Arc<NotebookStore>,
    session: &str,
    number: u32,
    category: Option<&str>,
    text: &str,
) {
    let note = Some(words(category, text));
    let at = (session.to_owned(), number);
    write_note(practice, notebook, at, note, EditBase::Replace)
        .await
        .unwrap();
}

async fn read(
    practice: &PracticeSessionStore,
    notebook: &Arc<NotebookStore>,
    session: &str,
    number: u32,
) -> Option<StoredPuzzleNote> {
    read_note(practice, notebook, session.into(), number)
        .await
        .unwrap()
}

/// So many newer sessions that no earlier one stays.
async fn newer_sessions(practice_store: &PracticeSessionStore, name: &str) {
    for index in 0..MAX_SESSIONS {
        let attempts = vec![right(T0 + 86_400_000.0)];
        append_session(
            practice_store,
            practice(&format!("{name}{index}")),
            attempts,
        )
        .await
        .unwrap();
    }
}

fn practice_db(dir: &tempfile::TempDir) -> rusqlite::Connection {
    rusqlite::Connection::open(dir.path().join("coach").join("practice-sessions.db3")).unwrap()
}

/// A note as Studio stored it before the notebook held them.
fn old_note(dir: &tempfile::TempDir, number: u32, note: &str) {
    practice_db(dir)
        .execute(
            "UPDATE PracticeAttempts SET Note = ?2 WHERE Ord = ?1",
            rusqlite::params![number, note],
        )
        .unwrap();
}

async fn records(practice: &PracticeSessionStore, notebook: &Arc<NotebookStore>) -> PeriodRecords {
    let cancel = CancellationToken::new();
    let period = (T0 as i64, T0 as i64 + 86_400_000);
    let mut records = practice.period(period.0, period.1, &cancel).await.unwrap();
    with_period_notes(practice, notebook, &mut records, period, "t", &cancel)
        .await
        .unwrap();
    records
}

/// What the Coach reads with one of the two look-ups, about the days around [`T0`].
async fn look_up(
    practice: &Arc<PracticeSessionStore>,
    dir: &tempfile::TempDir,
    name: &str,
) -> String {
    let arguments = if name == TRAINING_OVERVIEW {
        serde_json::json!({ "start_date": "2025-12-13", "end_date": "2025-12-16" })
    } else {
        serde_json::json!({ "session": "r1" })
    };
    let call = ToolCall {
        id: "c1".into(),
        name: name.into(),
        arguments: arguments.to_string(),
        extra_content: None,
    };
    let answered = tools(practice, dir).execute(&call, &mut |_| {}).await;
    answered.unwrap().unwrap()
}

/// Makes the notebook of `dir` refuse the copy of the note "old", and no other note.
fn refuse_old_note(dir: &tempfile::TempDir) -> rusqlite::Connection {
    let db = rusqlite::Connection::open(dir.path().join("coach").join("notebook.db3")).unwrap();
    db.execute_batch(
        "CREATE TRIGGER refuse BEFORE INSERT ON PuzzleNotes WHEN NEW.Text = 'old' \
         BEGIN SELECT RAISE(ABORT, 'no'); END;",
    )
    .unwrap();
    db
}

#[tokio::test]
async fn both_look_ups_show_an_old_note_and_the_overview_keeps_it() {
    let (practice, dir) = store();
    append_session(&practice, riddle("r1"), vec![recorded(T0, 7)])
        .await
        .unwrap();
    old_note(&dir, 1, r#"{"category":null,"text":"Not seen"}"#);
    let shown = "; the player's own note: Not seen";
    for name in [PRACTICE_SESSIONS, TRAINING_OVERVIEW] {
        // Each look-up is the first use of a notebook without the old note.
        let _ = std::fs::remove_file(dir.path().join("coach").join("notebook.db3"));
        let text = look_up(&practice, &dir, name).await;
        assert!(text.contains(shown), "{name}: {text}");
    }
    newer_sessions(&practice, "s").await;
    let text = look_up(&practice, &dir, TRAINING_OVERVIEW).await;
    assert!(
        text.contains("[[puzzle:r1:1]]") && text.contains(shown),
        "{text}"
    );
}

#[tokio::test]
async fn a_note_and_its_puzzle_outlive_two_hundred_newer_sessions() {
    let (practice, dir) = store();
    let notebook = notebook(&dir);
    append_session(&practice, riddle("r1"), vec![recorded(T0, 770261)])
        .await
        .unwrap();
    note(
        &practice,
        &notebook,
        "r1",
        1,
        Some("Missed reply"),
        "Not seen",
    )
    .await;
    let kept = &records(&practice, &notebook).await;
    assert!(kept.kept_notes.is_empty());
    assert!(kept.attempts[0].row.note.is_some());

    newer_sessions(&practice, "s").await;
    let kept = records(&practice, &notebook).await;
    assert!(kept.attempts.is_empty());
    let [noted] = &kept.kept_notes[..] else {
        panic!("one kept note");
    };
    assert!(noted.linked);
    assert_eq!(noted.row.note.as_ref().unwrap().text, "Not seen");
    // The link in an answer still opens the puzzle.
    let segments = link_puzzles(
        vec![PersonalSegment::Text {
            text: "[[puzzle:r1:1]]".into(),
        }],
        Some(&practice),
        &notebook,
        "t",
        &CancellationToken::new(),
    )
    .await
    .unwrap();
    assert!(
        matches!(&segments[..], [PersonalSegment::Puzzle { puzzle }] if puzzle.puzzle_id == 770261)
    );
    let record = recorded_puzzle(&practice, &notebook, "r1".into(), 1)
        .await
        .unwrap();
    assert_eq!(Some(record.puzzle), recorded(T0, 770261).puzzle);
    // It can still be changed and removed, and then it is gone.
    note(&practice, &notebook, "r1", 1, None, "Too fast").await;
    assert_eq!(
        read(&practice, &notebook, "r1", 1).await.unwrap().note,
        words(None, "Too fast")
    );
    let export = markdown_with_old_notes(&practice, &notebook, None)
        .await
        .unwrap();
    assert!(
        export.contains("## Notes on puzzles\n\n- **2025-12-15, Puzzle \\#770261** · tactical, "),
        "{export}"
    );
    assert!(export.contains("not solved, reason: "), "{export}");
    assert!(export.contains("`: Too fast\n"), "{export}");
    let remove = || {
        let at = ("r1".to_owned(), 1);
        write_note(&practice, &notebook, at, None, EditBase::Replace)
    };
    remove().await.unwrap();
    assert_eq!(remove().await, Err(NotebookError::NotFound));
    assert_eq!(
        recorded_puzzle(&practice, &notebook, "r1".into(), 1).await,
        Err(CoachError::NotFound)
    );
}

#[tokio::test]
async fn a_note_is_written_replaced_and_removed_on_a_judged_puzzle_only() {
    let (practice, dir) = store();
    let notebook = notebook(&dir);
    append_session(
        &practice,
        riddle("r1"),
        vec![recorded(T0, 7), solved(T0 + 1.0, 8), too_short(T0 + 2.0, 9)],
    )
    .await
    .unwrap();
    end_session(&practice, "r1".into(), T0 as i64 + 10)
        .await
        .unwrap();
    let packet = || async {
        feedback_packet(
            Some(&practice),
            &notebook,
            "r1",
            "t",
            &CancellationToken::new(),
        )
        .await
        .unwrap()
    };
    note(&practice, &notebook, "r1", 1, None, "first").await;
    let text = "I stopped\nafter 3.Bb5.";
    note(
        &practice,
        &notebook,
        "r1",
        1,
        Some("Calculation error"),
        text,
    )
    .await;
    note(&practice, &notebook, "r1", 2, None, "Only a guess").await;
    let shown = packet().await;
    assert!(
        shown.contains("; the player's own note: [Calculation error] I stopped after 3.Bb5.\n"),
        "{shown}"
    );
    assert!(shown.contains("; the player's own note: Only a guess"));
    assert!(!shown.contains("first\n"), "{shown}");
    let write = |number, note: Option<PracticeAttemptNote>| {
        let at = ("r1".to_owned(), number);
        write_note(&practice, &notebook, at, note, EditBase::Replace)
    };
    write(1, None).await.unwrap();
    assert!(!packet().await.contains("Calculation error"));
    // A submission that was too short and an unknown one take none.
    for number in [3, 4] {
        assert_eq!(
            write(number, Some(words(None, "x"))).await,
            Err(NotebookError::NotFound)
        );
    }
    for refused in [
        words(None, " "),
        words(Some(""), "x"),
        words(None, &"x".repeat(501)),
        words(None, "a\u{7}"),
    ] {
        assert_eq!(
            write(1, Some(refused)).await,
            Err(NotebookError::InvalidInput)
        );
    }
}

#[tokio::test]
async fn a_save_over_a_note_the_dialog_did_not_show_is_a_conflict() {
    let (practice, dir) = store();
    let notebook = notebook(&dir);
    append_session(&practice, riddle("r1"), vec![recorded(T0, 7)])
        .await
        .unwrap();
    let write = |text: &str, base| {
        let note = Some(words(None, text));
        write_note(&practice, &notebook, ("r1".to_owned(), 1), note, base)
    };
    assert_eq!(read(&practice, &notebook, "r1", 1).await, None);
    write("one", EditBase::Nothing).await.unwrap();
    let shown = read(&practice, &notebook, "r1", 1).await.unwrap();
    write("two", EditBase::Replace).await.unwrap();
    let stale = EditBase::Loaded {
        updated_at: shown.updated_at,
    };
    for base in [EditBase::Nothing, stale] {
        assert_eq!(write("three", base).await, Err(NotebookError::Conflict));
    }
    let shown = read(&practice, &notebook, "r1", 1).await.unwrap();
    assert_eq!(shown.note.text, "two");
    let current = EditBase::Loaded {
        updated_at: shown.updated_at,
    };
    write("three", current).await.unwrap();
}

#[tokio::test]
async fn old_notes_are_copied_once_and_a_removed_one_stays_removed() {
    let (practice, dir) = store();
    append_session(
        &practice,
        riddle("r1"),
        vec![recorded(T0, 7), solved(T0 + 1.0, 8), recorded(T0 + 2.0, 9)],
    )
    .await
    .unwrap();
    old_note(&dir, 1, r#"{"category":"Missed reply","text":"old"}"#);
    old_note(&dir, 2, "not json");
    // The export is the first use of the notes: it holds the old one.
    let first = notebook(&dir);
    let export = markdown_with_old_notes(&practice, &first, None)
        .await
        .unwrap();
    assert!(
        export.contains("Kind of mistake: Missed reply: old"),
        "{export}"
    );
    assert!(!export.contains("\\#8"), "{export}");
    let at = ("r1".to_owned(), 1);
    write_note(&practice, &first, at, None, EditBase::Replace)
        .await
        .unwrap();
    let again = notebook(&dir);
    copy_old_notes_at_start(Arc::clone(&practice), Arc::clone(&again)).await;
    assert_eq!(read(&practice, &again, "r1", 1).await, None);
}

#[tokio::test]
async fn the_start_copies_old_notes_and_makes_no_notebook_without_one() {
    let (practice, dir) = store();
    append_session(&practice, riddle("r1"), vec![recorded(T0, 7)])
        .await
        .unwrap();
    let file = dir.path().join("coach").join("notebook.db3");
    copy_old_notes_at_start(Arc::clone(&practice), notebook(&dir)).await;
    assert!(!file.exists());
    old_note(&dir, 1, r#"{"category":null,"text":"old"}"#);
    let store = notebook(&dir);
    copy_old_notes_at_start(Arc::clone(&practice), Arc::clone(&store)).await;
    newer_sessions(&practice, "s").await;
    assert_eq!(
        read(&practice, &store, "r1", 1).await.unwrap().note,
        words(None, "old")
    );
}

#[tokio::test]
async fn while_the_old_notes_cannot_be_copied_no_use_reads_as_no_note() {
    let (practice, dir) = store();
    let notebook = notebook(&dir);
    append_session(&practice, riddle("r1"), vec![recorded(T0, 7)])
        .await
        .unwrap();
    old_note(&dir, 1, r#"{"category":null,"text":"old"}"#);
    // The notebook refuses the copy.
    assert!(!notebook.puzzle_notes_copied().await.unwrap());
    let db = refuse_old_note(&dir);
    let failed = Err(NotebookError::Storage);
    assert_eq!(
        read_note(&practice, &notebook, "r1".into(), 1).await,
        failed.map(|()| None)
    );
    let export = markdown_with_old_notes(&practice, &notebook, None).await;
    assert_eq!(export.map(drop), failed);
    // Written now, the note would hide the old one from the copy for good.
    let write = |note| {
        let at = ("r1".to_owned(), 1);
        write_note(&practice, &notebook, at, note, EditBase::Nothing)
    };
    assert_eq!(write(Some(words(None, "new"))).await, failed);
    for name in [PRACTICE_SESSIONS, TRAINING_OVERVIEW] {
        let text = look_up(&practice, &dir, name).await;
        assert!(
            text.contains("could not be read just now"),
            "{name}: {text}"
        );
    }
    db.execute_batch("DROP TRIGGER refuse;").unwrap();
    // The next use copies; a fresh store handle, because three failures close one for the run.
    let notebook = self::notebook(&dir);
    assert!(read(&practice, &notebook, "r1", 1).await.is_some());

    // Without a readable practice store the notes are missing and nothing is "not found".
    let unconfigured = PracticeSessionStore::new();
    assert_eq!(
        read_note(&unconfigured, &notebook, "r1".into(), 1).await,
        Err(NotebookError::Unavailable)
    );
    let unusable = Arc::new(NotebookStore::new());
    let records = records(&practice, &unusable).await;
    assert!(records.notes_missing);
    assert!(records.attempts[0].row.note.is_none());
    let packet = feedback_packet(
        Some(&practice),
        &unusable,
        "r1",
        "t",
        &CancellationToken::new(),
    )
    .await
    .unwrap();
    assert!(packet.contains("could not be read just now"), "{packet}");
    newer_sessions(&practice, "s").await;
    assert_eq!(
        recorded_puzzle(&practice, &unusable, "r1".into(), 1).await,
        Err(CoachError::Unavailable)
    );
}

/// The marker is set by the first use also when there was nothing to copy.
#[tokio::test]
async fn an_export_without_old_notes_stops_depending_on_the_practice_store() {
    let (practice, dir) = store();
    let notebook = notebook(&dir);
    let unconfigured = PracticeSessionStore::new();
    assert_eq!(
        markdown_with_old_notes(&unconfigured, &notebook, None)
            .await
            .map(drop),
        Err(NotebookError::Unavailable)
    );
    markdown_with_old_notes(&practice, &notebook, None)
        .await
        .unwrap();
    markdown_with_old_notes(&unconfigured, &notebook, None)
        .await
        .unwrap();
}

#[tokio::test]
async fn links_resolve_from_whichever_store_can_be_read() {
    let (practice, dir) = store();
    let notebook = notebook(&dir);
    append_session(&practice, riddle("r1"), vec![recorded(T0, 7)])
        .await
        .unwrap();
    note(&practice, &notebook, "r1", 1, None, "Mine").await;
    let cancel = CancellationToken::new();
    let linked = |practice: Option<Arc<PracticeSessionStore>>, notebook: Arc<NotebookStore>| {
        let cancel = &cancel;
        async move {
            let text = "[[puzzle:r1:1]] [[puzzle:gone:1]]".to_owned();
            let segments = vec![PersonalSegment::Text { text }];
            link_puzzles(segments, practice.as_ref(), &notebook, "t", cancel)
                .await
                .unwrap()
                .iter()
                .filter(|segment| matches!(segment, PersonalSegment::Puzzle { .. }))
                .count()
        }
    };
    // A failing notebook keeps the link of the stored attempt.
    let unusable = Arc::new(NotebookStore::new());
    assert_eq!(linked(Some(Arc::clone(&practice)), unusable).await, 1);
    // A practice store that cannot be read may hold another attempt under the mark.
    assert_eq!(linked(None, notebook).await, 0);
}

#[tokio::test]
async fn a_new_note_past_the_limit_is_refused_and_the_stored_ones_stay_editable() {
    use crate::coach::notebook::MAX_PUZZLE_NOTES;
    let (practice, dir) = store();
    let notebook = notebook(&dir);
    let attempts = vec![recorded(T0, 7), recorded(T0 + 1.0, 8)];
    append_session(&practice, riddle("r1"), attempts)
        .await
        .unwrap();
    note(&practice, &notebook, "r1", 1, None, "first").await;
    rusqlite::Connection::open(dir.path().join("coach").join("notebook.db3"))
        .unwrap()
        .execute(
            "WITH RECURSIVE n(i) AS (SELECT 2 UNION ALL SELECT i + 1 FROM n WHERE i < ?1) \
             INSERT INTO PuzzleNotes (Id, SessionId, Attempt, At, Exercise, Fen, Result, Hint, \
                 SolutionShown, ResponseMs, Puzzle, Text, CreatedAt, UpdatedAt) \
             SELECT 'other:' || i, 'other', i, At, Exercise, Fen, Result, Hint, SolutionShown, \
                 ResponseMs, Puzzle, Text, CreatedAt, UpdatedAt FROM n, PuzzleNotes",
            [MAX_PUZZLE_NOTES],
        )
        .unwrap();
    let write = |number| {
        let note = Some(words(None, "more"));
        let at = ("r1".to_owned(), number);
        write_note(&practice, &notebook, at, note, EditBase::Replace)
    };
    assert_eq!(write(2).await, Err(NotebookError::Full));
    write(1).await.unwrap();
}

#[tokio::test]
async fn a_run_id_that_came_back_keeps_the_old_note_and_links_only_the_new_attempt() {
    let (practice, dir) = store();
    let notebook = notebook(&dir);
    append_session(&practice, riddle("run-5"), vec![recorded(T0, 7)])
        .await
        .unwrap();
    note(&practice, &notebook, "run-5", 1, None, "old run").await;
    newer_sessions(&practice, "a").await;
    append_session(&practice, riddle("run-5"), vec![recorded(T0 + 5_000.0, 8)])
        .await
        .unwrap();
    assert_eq!(read(&practice, &notebook, "run-5", 1).await, None);
    let cancel = CancellationToken::new();
    let packet = feedback_packet(Some(&practice), &notebook, "run-5", "t", &cancel)
        .await
        .unwrap();
    assert!(!packet.contains("old run"), "{packet}");
    let linked = |records: &PeriodRecords| {
        records
            .kept_notes
            .iter()
            .map(|kept| (kept.row.note.clone().unwrap().text, kept.linked))
            .collect::<Vec<_>>()
    };
    assert_eq!(
        linked(&records(&practice, &notebook).await),
        [("old run".to_owned(), false)]
    );
    note(&practice, &notebook, "run-5", 1, None, "new run").await;
    newer_sessions(&practice, "b").await;
    assert_eq!(
        linked(&records(&practice, &notebook).await),
        [("old run".to_owned(), false), ("new run".to_owned(), true)]
    );
    let record = recorded_puzzle(&practice, &notebook, "run-5".into(), 1)
        .await
        .unwrap();
    assert_eq!(record.puzzle_id, 8);
}
