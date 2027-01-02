use super::super::tests::{
    coach_note_write, coach_takeaway, created_change, lesson_input, note_key, photo_id,
    review_input, sample_game_note_input, test_store,
};
use super::*;
use crate::coach::notebook::calendar::CreateTrainingTasksInput;

fn raw(dir: &tempfile::TempDir) -> Connection {
    Connection::open(dir.path().join("coach").join(NOTEBOOK_FILE_NAME)).unwrap()
}

const TURN: &str = "turn-access";

async fn principle(store: &Arc<NotebookStore>, title: &str, in_focus: bool) -> NotebookEntry {
    let entry = store
        .coach_write_entry(CoachWriteEntryInput {
            turn_id: "turn-before".into(),
            kind: NotebookEntryKind::Principle,
            title: title.into(),
            body: "Body".into(),
            ..CoachWriteEntryInput::default()
        })
        .await
        .unwrap()
        .entry;
    // The player's own focus click, which makes the entry theirs.
    store
        .set_principle_focus(entry.id.clone(), in_focus)
        .await
        .unwrap()
}

async fn focused(store: &Arc<NotebookStore>) -> Vec<String> {
    let mut titles: Vec<String> = store
        .list_focus_principles()
        .await
        .unwrap()
        .into_iter()
        .map(|entry| entry.title)
        .collect();
    titles.sort();
    titles
}

async fn undo_turn(store: &Arc<NotebookStore>) -> CoachUndoOutcome {
    store.undo_coach_turn_for_test(TURN).await.unwrap()
}

/// Why the turn's undo skips, newest change first.
async fn skip_reasons(store: &Arc<NotebookStore>) -> Vec<CoachUndoReason> {
    let outcome = undo_turn(store).await;
    assert_eq!(outcome.undone(), 0, "{outcome:?}");
    outcome
        .items
        .into_iter()
        .map(|item| match item.result {
            CoachUndoResult::Skipped(reason) => reason,
            other => panic!("{other:?}"),
        })
        .collect()
}

async fn changes(store: &Arc<NotebookStore>) -> Vec<CoachChangeRecord> {
    store.list_coach_changes(Some(TURN.into())).await.unwrap()
}

/// Five principles in focus and one outside.
async fn full_focus(store: &Arc<NotebookStore>) -> (Vec<NotebookEntry>, NotebookEntry) {
    let mut inside = Vec::new();
    for title in ["A", "B", "C", "D", "E"] {
        inside.push(principle(store, title, true).await);
    }
    (inside, principle(store, "New", false).await)
}

#[tokio::test]
async fn the_coach_swaps_a_full_focus_in_one_call_and_undo_swaps_it_back() {
    let (store, _dir) = test_store().await;
    let (inside, new) = full_focus(&store).await;
    let full = store
        .coach_set_focus(TURN.into(), vec![], vec![new.id.clone()])
        .await
        .unwrap();
    assert_eq!(full, Err(CoachAccessRefusal::FocusFull));
    assert!(changes(&store).await.is_empty());

    let done = store
        .coach_set_focus(
            TURN.into(),
            vec![inside[0].id.clone()],
            vec![new.id.clone()],
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(done.len(), 2);
    assert_eq!(focused(&store).await, ["B", "C", "D", "E", "New"]);
    let listed = changes(&store).await;
    assert_eq!(listed[0].action, CoachChangeAction::Focused);
    assert_eq!(listed[1].action, CoachChangeAction::Unfocused);
    assert!(listed.iter().all(|change| change.can_undo));
    // The principle stays the player's.
    let entry = store
        .read_notebook_items_for_coach(vec![new.id.clone()])
        .await
        .unwrap();
    assert!(format!("{entry:?}").contains("writer: User"), "{entry:?}");

    assert_eq!(undo_turn(&store).await.undone(), 2);
    assert_eq!(focused(&store).await, ["A", "B", "C", "D", "E"]);
}

#[tokio::test]
async fn a_focus_call_with_one_wrong_id_changes_nothing() {
    let (store, _dir) = test_store().await;
    let inside = principle(&store, "A", true).await;
    let refused = store
        .coach_set_focus(TURN.into(), vec![inside.id.clone()], vec!["missing".into()])
        .await
        .unwrap();
    assert_eq!(refused, Err(CoachAccessRefusal::NotFound("missing".into())));
    assert_eq!(focused(&store).await, ["A"]);
}

#[tokio::test]
async fn the_players_focus_click_ends_the_undo_of_the_coachs() {
    let (store, _dir) = test_store().await;
    let entry = principle(&store, "A", false).await;
    store
        .coach_set_focus(TURN.into(), vec![], vec![entry.id.clone()])
        .await
        .unwrap()
        .unwrap();
    store
        .set_principle_focus(entry.id.clone(), true)
        .await
        .unwrap();
    assert!(!changes(&store).await[0].can_undo);
    assert_eq!(undo_turn(&store).await.undone(), 0);
    assert_eq!(focused(&store).await, ["A"]);
}

#[tokio::test]
async fn an_archived_principle_returns_to_its_focus_unless_five_others_took_it() {
    let (store, _dir) = test_store().await;
    let (inside, new) = full_focus(&store).await;
    store
        .coach_archive_entry(TURN.into(), inside[0].id.clone())
        .await
        .unwrap()
        .done();
    assert_eq!(focused(&store).await, ["B", "C", "D", "E"]);
    store
        .set_principle_focus(new.id.clone(), true)
        .await
        .unwrap();
    assert_eq!(skip_reasons(&store).await, [CoachUndoReason::FocusFull]);
    assert_eq!(
        store
            .undo_coach_change(changes(&store).await[0].id.clone())
            .await,
        Err(NotebookError::FocusLimit),
        "the change line names the full focus"
    );

    store.set_principle_focus(new.id, false).await.unwrap();
    assert_eq!(undo_turn(&store).await.undone(), 1);
    assert_eq!(focused(&store).await, ["A", "B", "C", "D", "E"]);
}

#[tokio::test]
async fn an_archived_entry_is_brought_back_and_undo_archives_it_again() {
    let (store, _dir) = test_store().await;
    let entry = principle(&store, "A", false).await;
    let active = store
        .coach_restore_entry(TURN.into(), entry.id.clone())
        .await
        .unwrap();
    assert_eq!(active, Err(CoachAccessRefusal::NotArchived));
    store
        .set_entry_archived(entry.id.clone(), true)
        .await
        .unwrap();
    store
        .coach_restore_entry(TURN.into(), entry.id.clone())
        .await
        .unwrap()
        .unwrap();
    let hits = |store: Arc<NotebookStore>| async move {
        store
            .search_notebook_for_coach(None, None, 20, 0)
            .await
            .unwrap()
            .hits[0]
            .archived
    };
    assert!(!hits(Arc::clone(&store)).await);
    assert_eq!(undo_turn(&store).await.undone(), 1);
    assert!(hits(Arc::clone(&store)).await);
}

#[tokio::test]
async fn a_deleted_entry_comes_back_as_it_was_and_not_over_a_full_focus() {
    let (store, _dir) = test_store().await;
    let (inside, new) = full_focus(&store).await;
    let read = |id: String| {
        let store = Arc::clone(&store);
        async move {
            store
                .read_notebook_items_for_coach(vec![id])
                .await
                .map(|items| format!("{items:?}"))
        }
    };
    let before = read(inside[0].id.clone()).await.unwrap();
    store
        .coach_delete(TURN.into(), CoachDeleteKind::Entry, inside[0].id.clone())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(focused(&store).await, ["B", "C", "D", "E"]);
    let change = &changes(&store).await[0];
    assert_eq!(change.action, CoachChangeAction::Deleted);
    assert!(change.can_undo);

    store
        .set_principle_focus(new.id.clone(), true)
        .await
        .unwrap();
    assert_eq!(skip_reasons(&store).await, [CoachUndoReason::FocusFull]);
    store.set_principle_focus(new.id, false).await.unwrap();
    assert_eq!(undo_turn(&store).await.undone(), 1);
    assert_eq!(read(inside[0].id.clone()).await.unwrap(), before);
}

async fn material(store: &Arc<NotebookStore>) -> CoachCreatedMaterial {
    store
        .coach_create_material(CoachCreateMaterialInput {
            turn_id: "turn-before".into(),
            title: "Book".into(),
            kind: None,
            area_id: None,
            note: "Note".into(),
            source: None,
            series: None,
            status: None,
        })
        .await
        .unwrap()
}

#[tokio::test]
async fn a_deleted_material_keeps_its_file_for_the_undo_and_gets_its_links_back() {
    let (store, dir) = test_store().await;
    let material = material(&store).await.material;
    let session = store
        .create_session_note(CreateTrainingSessionNoteInput {
            date: "2026-12-20".into(),
            area_id: None,
            material_id: Some(material.id.clone()),
            minutes: 30,
            text: "Read".into(),
            task_id: None,
        })
        .await
        .unwrap();
    let other = store
        .create_material(CreateTrainingMaterialInput {
            title: "Other".into(),
            kind: None,
            area_id: None,
            location: None,
            note: String::new(),
            source: None,
            series: None,
            status: None,
        })
        .await
        .unwrap();
    for title in ["Linked", "Moved on"] {
        store
            .create_tasks(CreateTrainingTasksInput {
                games: None,
                date: "2026-12-21".into(),
                title: title.into(),
                minutes: None,
                area_id: None,
                material_id: Some(material.id.clone()),
                repeat: None,
                activity: None,
            })
            .await
            .unwrap();
    }
    let task_links = || -> Vec<Option<String>> {
        raw(&dir)
            .prepare("SELECT MaterialId FROM TrainingTasks ORDER BY Title")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap()
    };
    store
        .coach_delete(TURN.into(), CoachDeleteKind::Material, material.id.clone())
        .await
        .unwrap()
        .unwrap();
    let (existing, restorable) = store.material_ids_for_sweep().await.unwrap();
    assert_eq!(existing, HashSet::from([other.id.clone()]));
    assert!(restorable.contains(&material.id));
    assert!(changes(&store).await[0].can_undo);

    assert_eq!(task_links(), [None, None]);
    raw(&dir)
        .execute(
            "UPDATE TrainingTasks SET MaterialId = ?1 WHERE Title = 'Moved on'",
            [&other.id],
        )
        .unwrap();

    assert_eq!(undo_turn(&store).await.undone(), 1);
    assert_eq!(
        task_links(),
        [Some(material.id.clone()), Some(other.id.clone())]
    );
    let (existing, restorable) = store.material_ids_for_sweep().await.unwrap();
    assert!(existing.contains(&material.id));
    assert!(restorable.is_empty());
    let notes = store
        .list_session_notes(TrainingSessionNoteListQuery {
            start_date: None,
            end_date: None,
            limit: 10,
            offset: 0,
        })
        .await
        .unwrap();
    assert_eq!(notes.notes[0].id, session.id);
    assert_eq!(notes.notes[0].material_id, Some(material.id));
}

async fn kinds_of(store: &Arc<NotebookStore>) -> Vec<String> {
    store
        .list_mistake_categories(vec!["Time".into(), "Tactics".into(), "Opening".into()])
        .await
        .unwrap()
        .into_iter()
        .map(|kind| kind.name)
        .collect()
}

async fn change_kind(
    store: &Arc<NotebookStore>,
    change: MistakeKindChange,
) -> CoachAccessOutcome<CoachAccessDone> {
    store
        .coach_change_mistake_kind(TURN.into(), change)
        .await
        .unwrap()
}

#[tokio::test]
async fn the_kinds_of_mistake_are_changed_one_by_one_and_undone_in_reverse() {
    let (store, _dir) = test_store().await;
    let add = |name: &str| MistakeKindChange::Add { name: name.into() };
    assert_eq!(
        change_kind(&store, add("Endgame")).await,
        Err(CoachAccessRefusal::KindsNotSetUp)
    );
    assert_eq!(kinds_of(&store).await, ["Time", "Tactics", "Opening"]);
    change_kind(&store, add("Endgame")).await.unwrap();
    assert_eq!(
        change_kind(&store, add("tactics")).await,
        Err(CoachAccessRefusal::NameTaken)
    );
    change_kind(
        &store,
        MistakeKindChange::Rename {
            name: "tactics".into(),
            new_name: "Calculation".into(),
        },
    )
    .await
    .unwrap();
    change_kind(
        &store,
        MistakeKindChange::Move {
            name: "Endgame".into(),
            position: 1,
        },
    )
    .await
    .unwrap();
    change_kind(
        &store,
        MistakeKindChange::Delete {
            name: "Time".into(),
        },
    )
    .await
    .unwrap();
    assert_eq!(
        kinds_of(&store).await,
        ["Endgame", "Calculation", "Opening"]
    );
    let undone = undo_turn(&store).await;
    assert_eq!((undone.undone(), undone.skipped()), (4, 0));
    assert_eq!(kinds_of(&store).await, ["Time", "Tactics", "Opening"]);
}

#[tokio::test]
async fn a_kind_the_player_changed_or_named_again_is_not_undone() {
    let (store, _dir) = test_store().await;
    kinds_of(&store).await;
    let renamed = change_kind(
        &store,
        MistakeKindChange::Rename {
            name: "Time".into(),
            new_name: "Clock".into(),
        },
    )
    .await
    .unwrap();
    change_kind(
        &store,
        MistakeKindChange::Delete {
            name: "Opening".into(),
        },
    )
    .await
    .unwrap();
    store
        .rename_mistake_category(renamed.id, "Zeitnot".into())
        .await
        .unwrap();
    store
        .create_mistake_category("OPENING".into())
        .await
        .unwrap();
    assert_eq!(
        skip_reasons(&store).await,
        [CoachUndoReason::NameTaken, CoachUndoReason::ChangedSince]
    );
    assert_eq!(kinds_of(&store).await, ["Zeitnot", "Tactics", "OPENING"]);
}

#[tokio::test]
async fn a_deleted_kinds_takeaways_get_it_back_unless_they_have_another() {
    let (store, dir) = test_store().await;
    kinds_of(&store).await;
    let mut write = coach_note_write("turn-before", "a", "Note.");
    write.takeaways = vec![
        coach_takeaway(None, "First."),
        coach_takeaway(None, "Second."),
    ];
    for takeaway in &mut write.takeaways {
        takeaway.category = Some("Time".into());
    }
    created_change(store.coach_write_game_note(write).await.unwrap());
    let categories = || -> Vec<Option<String>> {
        raw(&dir)
            .prepare(
                "SELECT c.Name FROM GameNoteTakeaways t \
                 LEFT JOIN MistakeCategories c ON c.Id = t.CategoryId ORDER BY t.Text",
            )
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap()
    };
    let time = || Some("Time".to_owned());
    assert_eq!(categories(), [time(), time()]);
    let delete = MistakeKindChange::Delete {
        name: "Time".into(),
    };
    change_kind(&store, delete).await.unwrap();
    assert_eq!(categories(), [None, None]);
    raw(&dir)
        .execute(
            "UPDATE GameNoteTakeaways SET CategoryId = \
                 (SELECT Id FROM MistakeCategories WHERE Name = 'Opening') WHERE Text = 'Second.'",
            [],
        )
        .unwrap();
    // The note goes after the kind and comes back before it, with the same takeaways.
    store
        .coach_delete(TURN.into(), CoachDeleteKind::GameNote, note_key("a"))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(categories(), []);
    assert_eq!(undo_turn(&store).await.undone(), 2);
    assert_eq!(categories(), [time(), Some("Opening".to_owned())]);
}

#[tokio::test]
async fn an_added_kind_in_use_and_a_move_after_another_order_are_not_undone() {
    let (store, dir) = test_store().await;
    kinds_of(&store).await;
    let added = change_kind(
        &store,
        MistakeKindChange::Add {
            name: "Endgame".into(),
        },
    )
    .await
    .unwrap();
    assert!(changes(&store).await[0].can_undo);
    let mut write = coach_note_write("turn-before", "a", "Note.");
    write.takeaways = vec![coach_takeaway(None, "First.")];
    write.takeaways[0].category = Some("Endgame".into());
    created_change(store.coach_write_game_note(write).await.unwrap());
    assert!(!changes(&store).await[0].can_undo, "a takeaway uses it");
    assert_eq!(skip_reasons(&store).await, [CoachUndoReason::InUse]);

    change_kind(
        &store,
        MistakeKindChange::Move {
            name: "Opening".into(),
            position: 1,
        },
    )
    .await
    .unwrap();
    assert_eq!(
        kinds_of(&store).await,
        ["Opening", "Time", "Tactics", "Endgame"]
    );
    assert!(changes(&store).await[0].can_undo);
    // A kind added after it gives the list another order: that one is named.
    let moved = changes(&store).await[0].id.clone();
    let last = change_kind(
        &store,
        MistakeKindChange::Add {
            name: "Nerves".into(),
        },
    )
    .await
    .unwrap();
    assert_eq!(
        store.try_undo_coach_change(moved).await,
        Ok(Err(CoachUndoReason::LaterCoachChange(
            last.change_id.clone()
        )))
    );
    store.undo_coach_change(last.change_id).await.unwrap();
    // Neither that undone change nor a later rename, which moves nothing, is named after the
    // player gave the list another order.
    let moved = changes(&store).await[1].id.clone();
    change_kind(
        &store,
        MistakeKindChange::Rename {
            name: "Time".into(),
            new_name: "Clock".into(),
        },
    )
    .await
    .unwrap();
    let ids: Vec<String> = raw(&dir)
        .prepare("SELECT Id FROM MistakeCategories ORDER BY Name")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap();
    assert!(ids.contains(&added.id));
    store.reorder_mistake_categories(ids).await.unwrap();
    assert_eq!(
        store.try_undo_coach_change(moved).await,
        Ok(Err(CoachUndoReason::ChangedSince)),
        "the player's order"
    );
    assert_eq!(undo_turn(&store).await.undone(), 1, "the rename alone");
    assert_eq!(
        kinds_of(&store).await,
        ["Time", "Endgame", "Opening", "Tactics"]
    );
}

#[tokio::test]
async fn a_deleted_game_note_comes_back_whole_and_never_over_the_players() {
    let (store, dir) = test_store().await;
    let key = note_key("a");
    let mut input = sample_game_note_input(key.clone());
    input.time_class = Some(ReviewTimeClass::Rapid);
    store
        .save_game_note(input.clone(), EditBase::Nothing)
        .await
        .unwrap();
    let row = || snapshot_rows(&raw(&dir), "SELECT * FROM GameNotes", []).unwrap();
    let before = (
        row(),
        store.get_game_note(key.clone()).await.unwrap().unwrap(),
    );
    assert_eq!(before.0[0]["TimeClass"], "rapid");
    let delete = || async {
        store
            .coach_delete(TURN.into(), CoachDeleteKind::GameNote, key.clone())
            .await
            .unwrap()
            .unwrap()
    };
    delete().await;
    assert!(store.get_game_note(key.clone()).await.unwrap().is_none());
    assert!(changes(&store).await[0].can_undo);
    assert_eq!(undo_turn(&store).await.undone(), 1);
    let after = (
        row(),
        store.get_game_note(key.clone()).await.unwrap().unwrap(),
    );
    assert_eq!(after, before);

    delete().await;
    input.conclusion = "Mine again.".into();
    store
        .save_game_note(input, EditBase::Nothing)
        .await
        .unwrap();
    assert!(!changes(&store).await[0].can_undo);
    assert_eq!(undo_turn(&store).await.undone(), 0);
    let kept = store.get_game_note(key.clone()).await.unwrap().unwrap();
    assert_eq!(kept.conclusion, "Mine again.");
}

#[tokio::test]
async fn a_note_delete_without_its_time_class_is_not_undone() {
    let (store, dir) = test_store().await;
    let key = note_key("a");
    created_change(
        store
            .coach_write_game_note(coach_note_write("turn-before", "a", "Note."))
            .await
            .unwrap(),
    );
    store
        .coach_delete(TURN.into(), CoachDeleteKind::GameNote, key.clone())
        .await
        .unwrap()
        .unwrap();
    raw(&dir)
        .execute(
            "UPDATE CoachChanges SET PreviousRow = '{}' WHERE TurnId = ?1",
            [TURN],
        )
        .unwrap();
    assert_eq!(
        store.undo_coach_turn_for_test(TURN).await,
        Err(NotebookError::Storage)
    );
    assert!(store.get_game_note(key).await.unwrap().is_none());
}

#[tokio::test]
async fn a_deleted_lesson_keeps_its_picture_and_comes_back_with_its_schedule() {
    let (store, dir) = test_store().await;
    let mut input = lesson_input("Lesson");
    input.picture_id = Some(photo_id('c'));
    let lesson = store.create_entry(input).await.unwrap();
    store
        .record_lesson_review(review_input(&lesson.id, 3), EditBase::Nothing)
        .await
        .unwrap();
    let before = store.lesson_training_items().await.unwrap();
    assert!(before.items[0].review.is_some());
    let app_data = AppDataDir::for_test(dir.path());
    let pictures = || lesson_picture_ids_for_sweep(&app_data, &CancellationToken::new()).unwrap();
    store
        .coach_delete(TURN.into(), CoachDeleteKind::Entry, lesson.id.clone())
        .await
        .unwrap()
        .unwrap();
    assert!(store
        .lesson_training_items()
        .await
        .unwrap()
        .items
        .is_empty());
    assert_eq!(pictures(), [photo_id('c')]);
    assert_eq!(undo_turn(&store).await.undone(), 1);
    assert_eq!(store.lesson_training_items().await.unwrap(), before);
    assert_eq!(pictures(), [photo_id('c')]);
}

#[tokio::test]
async fn saving_a_note_again_keeps_its_takeaways_for_the_undo_of_a_kind() {
    let (store, dir) = test_store().await;
    kinds_of(&store).await;
    let mut write = coach_note_write("turn-before", "a", "Note.");
    write.takeaways = vec![coach_takeaway(None, "First.")];
    write.takeaways[0].category = Some("Time".into());
    created_change(store.coach_write_game_note(write).await.unwrap());
    let delete = MistakeKindChange::Delete {
        name: "Time".into(),
    };
    change_kind(&store, delete).await.unwrap();

    // The Coach adds to the note, then the player saves it with another conclusion.
    let mut more = coach_note_write("turn-before", "a", "Note. More.");
    more.takeaways = vec![coach_takeaway(None, "Second.")];
    created_change(store.coach_write_game_note(more).await.unwrap());
    let note = store.get_game_note(note_key("a")).await.unwrap().unwrap();
    let mut mine = sample_game_note_input(note_key("a"));
    mine.principle_marks = Vec::new();
    mine.takeaways = note
        .takeaways
        .iter()
        .map(|takeaway| SaveGameNoteTakeawayInput {
            moves_before: takeaway.moves_before,
            position_fen: takeaway.position_fen.clone(),
            move_san: takeaway.move_san.clone(),
            move_label: takeaway.move_label.clone(),
            category_id: takeaway.category_id.clone(),
            text: takeaway.text.clone(),
        })
        .collect();
    let base = EditBase::Loaded {
        updated_at: note.updated_at,
    };
    let saved = store.save_game_note(mine, base).await.unwrap();
    assert_eq!(saved.takeaways, note.takeaways, "the same ids");

    assert_eq!(undo_turn(&store).await.undone(), 1);
    let with_kind: Vec<String> = raw(&dir)
        .prepare("SELECT Text FROM GameNoteTakeaways WHERE CategoryId IS NOT NULL")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap();
    assert_eq!(with_kind, ["First."]);
}

/// Edits the turn's records in the file, then undoes the turn.
async fn undo_after(
    store: &Arc<NotebookStore>,
    dir: &tempfile::TempDir,
    previous_row: &str,
) -> Result<CoachUndoOutcome, NotebookError> {
    raw(dir)
        .execute(
            &format!("UPDATE CoachChanges SET PreviousRow = {previous_row} WHERE TurnId = ?1"),
            [TURN],
        )
        .unwrap();
    store.undo_coach_turn_for_test(TURN).await
}

#[tokio::test]
async fn a_damaged_record_of_flags_or_links_is_an_error_and_changes_nothing() {
    for previous_row in [
        "NULL",
        "'{\"InFocus\":false}'",
        "'{\"InFocus\":0,\"Archived\":0}'",
    ] {
        let (store, dir) = test_store().await;
        let entry = principle(&store, "A", false).await;
        store
            .coach_set_focus(TURN.into(), vec![], vec![entry.id])
            .await
            .unwrap()
            .unwrap();
        let undone = undo_after(&store, &dir, previous_row).await;
        assert_eq!(undone, Err(NotebookError::Storage), "{previous_row}");
        assert_eq!(focused(&store).await, ["A"]);
    }
    for previous_row in [
        "json_remove(PreviousRow, '$._TrainingTasks')",
        "json_set(PreviousRow, '$._TrainingSessionNotes', 'x')",
        "json_set(PreviousRow, '$._TrainingTasks', json('[1]'))",
    ] {
        let (store, dir) = test_store().await;
        let material = material(&store).await.material;
        store
            .coach_delete(TURN.into(), CoachDeleteKind::Material, material.id)
            .await
            .unwrap()
            .unwrap();
        let undone = undo_after(&store, &dir, previous_row).await;
        assert_eq!(undone, Err(NotebookError::Storage), "{previous_row}");
        let (existing, _) = store.material_ids_for_sweep().await.unwrap();
        assert!(existing.is_empty());
    }
}

#[tokio::test]
async fn a_damaged_record_of_a_kind_stays_offered_and_its_undo_is_an_error() {
    let rename = MistakeKindChange::Rename {
        name: "Time".into(),
        new_name: "Clock".into(),
    };
    let delete = MistakeKindChange::Delete {
        name: "Time".into(),
    };
    for change in [rename, delete] {
        for previous_row in ["'x'", "json_set(PreviousRow, '$.before', json('[]'))"] {
            let (store, dir) = test_store().await;
            kinds_of(&store).await;
            change_kind(&store, change.clone()).await.unwrap();
            let changed = kinds_of(&store).await;
            let undone = undo_after(&store, &dir, previous_row).await;
            assert_eq!(undone, Err(NotebookError::Storage), "{previous_row}");
            assert_eq!(kinds_of(&store).await, changed);
            let listed = &changes(&store).await[0];
            assert!(listed.can_undo && !listed.undone, "{previous_row}");
        }
    }
}

#[tokio::test]
async fn a_takeaway_is_found_again_by_its_place_and_keeps_its_id_when_the_coach_adds_to_it() {
    let (store, _dir) = test_store().await;
    let mut write = coach_note_write("turn-before", "a", "Note.");
    write.takeaways = vec![
        coach_takeaway(Some(0), "Same."),
        coach_takeaway(None, "Same."),
    ];
    let (note, _) = created_change(store.coach_write_game_note(write).await.unwrap());
    let at = |note: &GameNote, moves_before: Option<u32>| {
        let found = note
            .takeaways
            .iter()
            .find(|takeaway| takeaway.moves_before == moves_before);
        found.unwrap().clone()
    };
    let mut mine = sample_game_note_input(note_key("a"));
    mine.principle_marks = Vec::new();
    mine.takeaways = [None, Some(0)]
        .map(|place| at(&note, place))
        .into_iter()
        .map(|takeaway| SaveGameNoteTakeawayInput {
            moves_before: takeaway.moves_before,
            position_fen: takeaway.position_fen,
            move_san: takeaway.move_san,
            move_label: takeaway.move_label,
            category_id: takeaway.category_id,
            text: takeaway.text,
        })
        .collect();
    let base = EditBase::Loaded {
        updated_at: note.updated_at,
    };
    let saved = store.save_game_note(mine, base).await.unwrap();
    for place in [None, Some(0)] {
        assert_eq!(at(&saved, place).id, at(&note, place).id, "{place:?}");
    }

    let mut more = coach_note_write("turn-before", "a", "Note.");
    more.takeaways = vec![coach_takeaway(Some(0), "Again.")];
    let (added, _) = created_change(store.coach_write_game_note(more).await.unwrap());
    let place = at(&added, Some(0));
    assert_ne!(place.text, "Same.");
    assert_eq!(place.id, at(&note, Some(0)).id);
}

#[tokio::test]
async fn an_archive_recorded_before_schema_19_is_still_undone() {
    let (store, dir) = test_store().await;
    let entry = principle(&store, "A", false).await;
    store
        .coach_archive_entry(TURN.into(), entry.id)
        .await
        .unwrap()
        .done();
    assert_eq!(undo_after(&store, &dir, "NULL").await.unwrap().undone(), 1);
    let hit = &store
        .search_notebook_for_coach(None, None, 20, 0)
        .await
        .unwrap()
        .hits[0];
    assert!(!hit.archived);
    assert!(focused(&store).await.is_empty());
}

#[tokio::test]
async fn a_focus_call_refuses_an_archived_principle_and_records_nothing_when_nothing_changes() {
    let (store, _dir) = test_store().await;
    let entry = principle(&store, "A", true).await;
    let done = store
        .coach_set_focus(TURN.into(), vec![], vec![entry.id.clone()])
        .await
        .unwrap()
        .unwrap();
    assert!(done.is_empty());
    assert!(changes(&store).await.is_empty());
    store
        .set_entry_archived(entry.id.clone(), true)
        .await
        .unwrap();
    let refused = store
        .coach_set_focus(TURN.into(), vec![], vec![entry.id])
        .await
        .unwrap();
    assert_eq!(refused, Err(CoachAccessRefusal::Archived("A".into())));
}

#[tokio::test]
async fn a_corrupt_delete_record_fails_the_photo_sweep_and_the_undo() {
    let (store, dir) = test_store().await;
    let entry = principle(&store, "A", false).await;
    store
        .coach_delete(TURN.into(), CoachDeleteKind::Entry, entry.id)
        .await
        .unwrap()
        .unwrap();
    let conn = Connection::open(dir.path().join("coach").join(NOTEBOOK_FILE_NAME)).unwrap();
    let pictures_of = |row: &str| {
        conn.execute(
            "UPDATE CoachChanges SET EntryKind = 'lesson', PreviousRow = ?1 WHERE TurnId = ?2",
            params![row, TURN],
        )
        .unwrap();
        deleted_lesson_pictures(&conn)
    };
    assert!(pictures_of("{}").is_err());
    assert!(pictures_of(r#"{"entry":{}}"#).is_err());
    assert!(pictures_of(r#"{"entry":{"PictureId":{}}}"#).is_err());
    assert!(pictures_of(r#"{"entry":{"PictureId":null}}"#)
        .unwrap()
        .is_empty());
    let picture = "0".repeat(8);
    conn.execute(
        "UPDATE CoachChanges SET EntryKind = 'lesson', \
             PreviousRow = json_object('entry', json_object('PictureId', ?1)) WHERE TurnId = ?2",
        params![picture, TURN],
    )
    .unwrap();
    // A picture id that names no photo is skipped, as for a live lesson.
    assert_eq!(
        deleted_lesson_pictures(&conn).unwrap(),
        Vec::<String>::new()
    );
    conn.execute(
        "UPDATE CoachChanges SET PreviousRow = 'not json' WHERE TurnId = ?1",
        [TURN],
    )
    .unwrap();
    assert!(deleted_lesson_pictures(&conn).is_err());
    assert_eq!(
        store.undo_coach_turn_for_test(TURN).await,
        Err(NotebookError::Storage)
    );
}
