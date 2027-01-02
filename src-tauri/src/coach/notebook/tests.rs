use super::profile::ProfileField;
use super::*;
use std::{
    collections::HashSet,
    fs,
    path::Path,
    sync::atomic::{AtomicI64, Ordering},
};

use crate::db::sqlite_cancellation;

fn test_clock(start: i64) -> ClockFn {
    let counter = Arc::new(AtomicI64::new(start));
    Arc::new(move || counter.fetch_add(1_000, Ordering::SeqCst))
}

/// A locked store in a fresh directory with the default entry limit (step 18 tests).
pub(crate) async fn test_store() -> (Arc<NotebookStore>, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    (store, dir)
}

/// A store whose local day is the given one until the test moves the clock.
pub(crate) fn test_store_on(
    year: i32,
    month: u32,
    day: u32,
) -> (
    Arc<NotebookStore>,
    tempfile::TempDir,
    Arc<std::sync::Mutex<NaiveDateTime>>,
) {
    let dir = tempfile::tempdir().unwrap();
    let (now, local_clock) = controllable_local_clock(ymd_hms(year, month, day, 12, 0, 0));
    let store = NotebookStore::for_test_with_local_clock(
        AppDataDir::for_test(dir.path()),
        true,
        MAX_ENTRIES,
        test_clock(1_700_000_000_000),
        local_clock,
    );
    (store, dir, now)
}

pub(super) fn make_store(
    dir: &tempfile::TempDir,
    locked: bool,
    max_entries: usize,
) -> Arc<NotebookStore> {
    NotebookStore::for_test(
        AppDataDir::for_test(dir.path()),
        locked,
        max_entries,
        test_clock(1_700_000_000_000),
    )
}

fn principle_input(title: &str) -> CreateNotebookEntryInput {
    CreateNotebookEntryInput {
        kind: NotebookEntryKind::Principle,
        title: title.into(),
        body: "Check forcing moves first.".into(),
        group: None,
        source: None,
        in_focus: false,
        position_fen: None,
        orientation: None,
        line_san: Vec::new(),
        picture_id: None,
        when_to_use: None,

        ..Default::default()
    }
}

fn note_input(title: &str) -> CreateNotebookEntryInput {
    CreateNotebookEntryInput {
        kind: NotebookEntryKind::Note,
        title: title.into(),
        body: "Free note body.".into(),
        group: None,
        source: None,
        in_focus: false,
        position_fen: None,
        orientation: None,
        line_san: Vec::new(),
        picture_id: None,
        when_to_use: None,

        ..Default::default()
    }
}

fn procedure_input(title: &str) -> CreateNotebookEntryInput {
    CreateNotebookEntryInput {
        kind: NotebookEntryKind::Procedure,
        title: title.into(),
        body: "Read the matching procedure before the task.".into(),
        group: None,
        source: None,
        in_focus: false,
        position_fen: None,
        orientation: None,
        line_san: Vec::new(),
        picture_id: None,
        when_to_use: Some("When the player asks for a review.".into()),

        ..Default::default()
    }
}

pub(super) fn lesson_input(title: &str) -> CreateNotebookEntryInput {
    CreateNotebookEntryInput {
        kind: NotebookEntryKind::Lesson,
        title: title.into(),
        body: "Keep the bishop pair.".into(),
        group: None,
        source: None,
        in_focus: false,
        position_fen: Some("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1".into()),
        orientation: Some(BoardOrientation::Black),
        line_san: vec!["c5".into(), "Nf3".into()],
        picture_id: None,
        when_to_use: None,

        ..Default::default()
    }
}

fn update_input(id: String, title: &str) -> UpdateNotebookEntryInput {
    UpdateNotebookEntryInput {
        id,
        title: title.into(),
        body: String::new(),
        group: None,
        source: None,
        in_focus: false,
        position_fen: None,
        orientation: None,
        line_san: Vec::new(),
        picture_id: None,
        when_to_use: None,

        ..Default::default()
    }
}

fn default_query(kind: NotebookEntryKind) -> NotebookListQuery {
    NotebookListQuery {
        kind,
        include_archived: false,
        search: None,
        limit: MAX_PAGE_LIMIT,
        offset: 0,
    }
}

impl NotebookStore {
    /// Every entry of `kind`, archived ones included, as the list shows them.
    async fn list_entries_for_test(
        self: &Arc<Self>,
        kind: NotebookEntryKind,
    ) -> Vec<NotebookEntry> {
        let mut query = default_query(kind);
        query.include_archived = true;
        self.list_entries(query).await.unwrap().entries
    }
}

#[tokio::test]
async fn unavailable_without_instance_lock_and_creates_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, false, MAX_ENTRIES);
    assert_eq!(
        store
            .list_entries(default_query(NotebookEntryKind::Principle))
            .await,
        Err(NotebookError::Unavailable)
    );
    assert_eq!(
        store.create_entry(principle_input("A")).await,
        Err(NotebookError::Unavailable)
    );
    assert!(!dir.path().join("coach").exists());
}

#[tokio::test]
async fn validates_all_bounds_and_refusals() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, 2);

    // Empty / whitespace / too-long / control-char title
    assert_eq!(
        store.create_entry(principle_input("   ")).await,
        Err(NotebookError::InvalidInput)
    );
    assert_eq!(
        store
            .create_entry(principle_input(&"a".repeat(MAX_TITLE_CHARS + 1)))
            .await,
        Err(NotebookError::InvalidInput)
    );
    assert_eq!(
        store.create_entry(principle_input("line1\nline2")).await,
        Err(NotebookError::InvalidInput)
    );

    // Body > 16 KiB or NUL byte
    let mut big_body = principle_input("Big");
    big_body.body = "x".repeat(MAX_BODY_BYTES + 1);
    assert_eq!(
        store.create_entry(big_body).await,
        Err(NotebookError::InvalidInput)
    );
    let mut nul_body = principle_input("Nul");
    nul_body.body = "a\0b".into();
    assert_eq!(
        store.create_entry(nul_body).await,
        Err(NotebookError::InvalidInput)
    );

    // Group > 64 chars or control char
    let mut long_group = principle_input("G");
    long_group.group = Some("g".repeat(MAX_GROUP_CHARS + 1));
    assert_eq!(
        store.create_entry(long_group).await,
        Err(NotebookError::InvalidInput)
    );
    let mut ctrl_group = principle_input("G");
    ctrl_group.group = Some("bad\tgroup".into());
    assert_eq!(
        store.create_entry(ctrl_group).await,
        Err(NotebookError::InvalidInput)
    );

    // Source > 200 chars or control char
    let mut long_source = principle_input("S");
    long_source.source = Some("s".repeat(MAX_SOURCE_CHARS + 1));
    assert_eq!(
        store.create_entry(long_source).await,
        Err(NotebookError::InvalidInput)
    );
    let mut ctrl_source = principle_input("S");
    ctrl_source.source = Some("bad\nsource".into());
    assert_eq!(
        store.create_entry(ctrl_source).await,
        Err(NotebookError::InvalidInput)
    );

    // validate_id: empty, overlong, control char
    for bad_id in [
        String::new(),
        "i".repeat(MAX_ID_CHARS + 1),
        "bad\nid".into(),
    ] {
        assert_eq!(
            store.delete_entry(bad_id.clone()).await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store.set_entry_archived(bad_id.clone(), true).await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store.set_principle_focus(bad_id.clone(), true).await,
            Err(NotebookError::InvalidInput)
        );
        assert_eq!(
            store
                .update_entry(update_input(bad_id, "Valid"), EditBase::Replace)
                .await,
            Err(NotebookError::InvalidInput)
        );
    }

    // normalize_search: > MAX_SEARCH_CHARS and NUL
    assert_eq!(
        store
            .list_entries(NotebookListQuery {
                search: Some("q".repeat(MAX_SEARCH_CHARS + 1)),
                ..default_query(NotebookEntryKind::Principle)
            })
            .await,
        Err(NotebookError::InvalidInput)
    );
    assert_eq!(
        store
            .list_entries(NotebookListQuery {
                search: Some("abc\0def".into()),
                ..default_query(NotebookEntryKind::Principle)
            })
            .await,
        Err(NotebookError::InvalidInput)
    );

    // Note cannot be in focus
    let mut focused_note = note_input("N");
    focused_note.in_focus = true;
    assert_eq!(
        store.create_entry(focused_note).await,
        Err(NotebookError::InvalidInput)
    );

    // List limit 0 or > 200
    assert_eq!(
        store
            .list_entries(NotebookListQuery {
                limit: 0,
                ..default_query(NotebookEntryKind::Principle)
            })
            .await,
        Err(NotebookError::InvalidInput)
    );
    assert_eq!(
        store
            .list_entries(NotebookListQuery {
                limit: MAX_PAGE_LIMIT + 1,
                ..default_query(NotebookEntryKind::Principle)
            })
            .await,
        Err(NotebookError::InvalidInput)
    );

    // Full notebook cap
    store.create_entry(principle_input("One")).await.unwrap();
    store.create_entry(note_input("Two")).await.unwrap();
    assert_eq!(
        store.create_entry(principle_input("Three")).await,
        Err(NotebookError::Full)
    );
}

#[tokio::test]
async fn crud_archive_restore_delete_and_not_found() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);

    let created = store
        .create_entry(CreateNotebookEntryInput {
            kind: NotebookEntryKind::Principle,
            title: "  Develop pieces  ".into(),
            body: "Before attacking.".into(),
            group: Some("  Opening  ".into()),
            source: Some("  Club game  ".into()),
            in_focus: true,
            position_fen: None,
            orientation: None,
            line_san: Vec::new(),
            picture_id: None,
            when_to_use: None,

            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(created.title, "Develop pieces");
    assert_eq!(created.group.as_deref(), Some("Opening"));
    assert_eq!(created.source.as_deref(), Some("Club game"));
    assert!(created.in_focus);
    assert!(!created.archived);
    assert_eq!(created.created_at, created.updated_at);

    // Update
    let updated = store
        .update_entry(
            UpdateNotebookEntryInput {
                id: created.id.clone(),
                title: "Develop before attacking".into(),
                body: "Castle early.".into(),
                group: Some("   ".into()), // whitespace normalizes to None
                source: None,
                in_focus: true,
                position_fen: None,
                orientation: None,
                line_san: Vec::new(),
                picture_id: None,
                when_to_use: None,

                ..Default::default()
            },
            EditBase::Replace,
        )
        .await
        .unwrap();
    assert_eq!(updated.title, "Develop before attacking");
    assert_eq!(updated.group, None);
    assert_eq!(updated.source, None);
    assert!(updated.updated_at > created.updated_at);

    // Archive clears focus
    let archived = store
        .set_entry_archived(created.id.clone(), true)
        .await
        .unwrap();
    assert!(archived.archived);
    assert!(!archived.in_focus);

    // Cannot focus while archived
    assert_eq!(
        store.set_principle_focus(created.id.clone(), true).await,
        Err(NotebookError::InvalidInput)
    );

    // Hidden by default, visible with include_archived
    let active_list = store
        .list_entries(default_query(NotebookEntryKind::Principle))
        .await
        .unwrap();
    assert_eq!(active_list.entries.len(), 0);
    assert_eq!(active_list.total, 0);

    let with_archived = store
        .list_entries(NotebookListQuery {
            include_archived: true,
            ..default_query(NotebookEntryKind::Principle)
        })
        .await
        .unwrap();
    assert_eq!(with_archived.entries.len(), 1);
    assert_eq!(with_archived.entries[0].id, created.id);

    // Restore (remains unfocused)
    let restored = store
        .set_entry_archived(created.id.clone(), false)
        .await
        .unwrap();
    assert!(!restored.archived);
    assert!(!restored.in_focus);

    // Delete
    store.delete_entry(created.id.clone()).await.unwrap();
    assert_eq!(
        store.delete_entry(created.id.clone()).await,
        Err(NotebookError::NotFound)
    );
    assert_eq!(
        store.set_entry_archived(created.id, true).await,
        Err(NotebookError::NotFound)
    );
}

#[tokio::test]
async fn focus_limit_and_archiving_clears_slot() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);

    let mut ids = Vec::new();
    for i in 1..=5 {
        let mut input = principle_input(&format!("P{i}"));
        input.in_focus = true;
        let entry = store.create_entry(input).await.unwrap();
        ids.push(entry.id);
    }

    // 6th focused principle on create -> FocusLimit
    let mut sixth = principle_input("P6");
    sixth.in_focus = true;
    assert_eq!(
        store.create_entry(sixth).await,
        Err(NotebookError::FocusLimit)
    );

    // Create 6th unfocused, then try focusing -> FocusLimit
    let p6 = store.create_entry(principle_input("P6")).await.unwrap();
    assert_eq!(
        store.set_principle_focus(p6.id.clone(), true).await,
        Err(NotebookError::FocusLimit)
    );

    // Updating an already-focused principle keeps focus
    store
        .update_entry(
            UpdateNotebookEntryInput {
                id: ids[0].clone(),
                title: "P1 edited".into(),
                body: "Updated".into(),
                group: None,
                source: None,
                in_focus: true,
                position_fen: None,
                orientation: None,
                line_san: Vec::new(),
                picture_id: None,
                when_to_use: None,

                ..Default::default()
            },
            EditBase::Replace,
        )
        .await
        .unwrap();

    // Archiving one focused principle frees a focus slot
    let archived = store
        .set_entry_archived(ids[0].clone(), true)
        .await
        .unwrap();
    assert!(!archived.in_focus);
    let focused_p6 = store
        .set_principle_focus(p6.id.clone(), true)
        .await
        .unwrap();
    assert!(focused_p6.in_focus);

    // Note cannot be focused via set_principle_focus
    let note = store.create_entry(note_input("A note")).await.unwrap();
    assert_eq!(
        store.set_principle_focus(note.id.clone(), true).await,
        Err(NotebookError::InvalidInput)
    );

    // update_entry domain errors: NotFound, focus on note, focus on archived principle, 6th focus
    assert_eq!(
        store
            .update_entry(
                update_input("does-not-exist".into(), "Missing"),
                EditBase::Replace
            )
            .await,
        Err(NotebookError::NotFound)
    );
    assert_eq!(
        store
            .update_entry(
                UpdateNotebookEntryInput {
                    in_focus: true,
                    ..update_input(note.id, "Note focused")
                },
                EditBase::Replace
            )
            .await,
        Err(NotebookError::InvalidInput)
    );
    assert_eq!(
        store
            .update_entry(
                UpdateNotebookEntryInput {
                    in_focus: true,
                    ..update_input(ids[0].clone(), "Archived focused")
                },
                EditBase::Replace
            )
            .await,
        Err(NotebookError::InvalidInput)
    );
    // Currently 5 principles are in focus (ids[1..=4] + p6); focusing an unfocused 6th via update_entry fails
    let p7 = store.create_entry(principle_input("P7")).await.unwrap();
    assert_eq!(
        store
            .update_entry(
                UpdateNotebookEntryInput {
                    in_focus: true,
                    ..update_input(p7.id, "P7 focused")
                },
                EditBase::Replace
            )
            .await,
        Err(NotebookError::FocusLimit)
    );
}

#[tokio::test]
async fn listing_order_paging_totals_counts_groups_and_unicode_search() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);

    // Create in deliberate order so UpdatedAt differs monotonically:
    // 1. Group "Endgame", not focused
    let mut e1 = principle_input("Rook activity");
    e1.group = Some("Endgame".into());
    let p_endgame = store.create_entry(e1).await.unwrap();

    // 2. Ungrouped, not focused (older)
    let p_ungrouped_old = store
        .create_entry(principle_input("Blunder check"))
        .await
        .unwrap();

    // 3. Group "Calculation", not focused
    let mut e3 = principle_input("Übersicht behalten");
    e3.group = Some("Calculation".into());
    e3.body = "Ändere den Plan bei 100% Taktik_Check.".into();
    let p_calc = store.create_entry(e3).await.unwrap();

    // 4. Ungrouped, not focused (newer)
    let p_ungrouped_new = store
        .create_entry(principle_input("King safety"))
        .await
        .unwrap();

    // 5. Group "Endgame", IN FOCUS
    let mut e5 = principle_input("Activate the king");
    e5.group = Some("Endgame".into());
    e5.in_focus = true;
    let p_focus = store.create_entry(e5).await.unwrap();

    // 6. A note with its own group
    let mut n1 = note_input("Match reflection");
    n1.group = Some("Tournaments".into());
    n1.source = Some("Дмитрий".into());
    store.create_entry(n1).await.unwrap();

    let page1 = store
        .list_entries(NotebookListQuery {
            kind: NotebookEntryKind::Principle,
            include_archived: false,
            search: None,
            limit: 3,
            offset: 0,
        })
        .await
        .unwrap();
    assert_eq!(page1.total, 5);
    assert_eq!(
        page1.counts,
        NotebookKindCounts {
            principles: 5,
            lessons: 0,
            notes: 1,
            coach_notes: 0,
            game_notes: 0,
            procedures: 0,
        }
    );
    assert_eq!(page1.focus_count, 1);
    assert_eq!(page1.groups, vec!["Calculation", "Endgame", "Tournaments"]);
    // Order: focus first, then ungrouped (newest first), then groups alphabetically
    assert_eq!(
        page1
            .entries
            .iter()
            .map(|e| e.id.as_str())
            .collect::<Vec<_>>(),
        vec![
            p_focus.id.as_str(),
            p_ungrouped_new.id.as_str(),
            p_ungrouped_old.id.as_str(),
        ]
    );

    let page2 = store
        .list_entries(NotebookListQuery {
            kind: NotebookEntryKind::Principle,
            include_archived: false,
            search: None,
            limit: 3,
            offset: 3,
        })
        .await
        .unwrap();
    assert_eq!(
        page2
            .entries
            .iter()
            .map(|e| e.id.as_str())
            .collect::<Vec<_>>(),
        vec![p_calc.id.as_str(), p_endgame.id.as_str()]
    );

    // Non-ASCII case-insensitive search (Ü/ü, Ä/ä) and literal % / _
    let found_umlaut = store
        .list_entries(NotebookListQuery {
            search: Some("übersicht".into()),
            ..default_query(NotebookEntryKind::Principle)
        })
        .await
        .unwrap();
    assert_eq!(found_umlaut.entries.len(), 1);
    assert_eq!(found_umlaut.entries[0].id, p_calc.id);

    let found_percent = store
        .list_entries(NotebookListQuery {
            search: Some("100% taktik_check".into()),
            ..default_query(NotebookEntryKind::Principle)
        })
        .await
        .unwrap();
    assert_eq!(found_percent.entries.len(), 1);
    assert_eq!(found_percent.entries[0].id, p_calc.id);

    // `%` does not act as a wildcard matching everything
    let percent_only = store
        .list_entries(NotebookListQuery {
            search: Some("%".into()),
            ..default_query(NotebookEntryKind::Principle)
        })
        .await
        .unwrap();
    assert_eq!(percent_only.entries.len(), 1);

    // Non-ASCII Cyrillic search against source field
    let found_cyrillic = store
        .list_entries(NotebookListQuery {
            search: Some("дмитрий".into()),
            ..default_query(NotebookEntryKind::Note)
        })
        .await
        .unwrap();
    assert_eq!(found_cyrillic.entries.len(), 1);
}

#[tokio::test]
async fn searches_find_words_typed_without_accents_and_apostrophes() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let mut entry = principle_input("Grünfeld plans");
    entry.body = "Compare them with the King's Indian.\nTrade the bishop 100% of the time.".into();
    let entry_id = store.create_entry(entry).await.unwrap().id;
    store
        .create_entry(principle_input("King safety"))
        .await
        .unwrap();
    let category_id = store
        .list_mistake_categories(vec!["Calculation".into()])
        .await
        .unwrap()[0]
        .id
        .clone();
    let note_key = sample_analysis_key("a1");
    let mut note = sample_game_note_input(note_key.clone());
    note.white = "Müller, Hans".into();
    note.takeaways[0].category_id = Some(category_id.clone());
    note.conclusion = "The Grünfeld suits me better than the King's Indian.".into();
    store.save_game_note(note, EditBase::Replace).await.unwrap();

    for (search, in_entry, in_note) in [
        ("grunfeld", true, true),
        ("Kings Indian", true, true),
        ("king’s-indian", true, true),
        ("muller", false, true),
        ("Muller Hans", false, true),
        // A sign that is no part of a name's spelling keeps the text as written.
        ("100% of", true, false),
        ("grunfeld%", false, false),
        ("grunfeld_plans", false, false),
        // The end of one line and the start of the next are not one phrase.
        ("indian trade", false, false),
    ] {
        let entries = store
            .list_entries(NotebookListQuery {
                search: Some(search.into()),
                ..default_query(NotebookEntryKind::Principle)
            })
            .await
            .unwrap();
        let found: Vec<_> = entries.entries.iter().map(|e| e.id.as_str()).collect();
        let expected_entries = if in_entry {
            vec![entry_id.as_str()]
        } else {
            vec![]
        };
        assert_eq!(found, expected_entries, "entries for {search:?}");
        assert_eq!(entries.total, u32::from(in_entry), "{search:?}");
        assert_eq!(entries.counts.game_notes, u32::from(in_note), "{search:?}");

        let notes = store
            .list_game_notes(GameNoteListQuery {
                include_archived: false,
                search: Some(search.into()),
                category_id: None,
                limit: 50,
                offset: 0,
            })
            .await
            .unwrap();
        assert_eq!(
            notes.notes.len(),
            usize::from(in_note),
            "notes for {search:?}"
        );
        assert_eq!(notes.total, u32::from(in_note), "{search:?}");

        // With a kind of mistake the total is counted by a query of its own.
        let by_kind = store
            .list_game_notes(GameNoteListQuery {
                include_archived: false,
                search: Some(search.into()),
                category_id: Some(category_id.clone()),
                limit: 50,
                offset: 0,
            })
            .await
            .unwrap();
        assert_eq!(by_kind.notes.len(), usize::from(in_note), "{search:?}");
        assert_eq!(by_kind.total, u32::from(in_note), "{search:?}");

        let hits = store
            .search_notebook_for_coach(Some(search.into()), None, 20, 0)
            .await
            .unwrap()
            .hits;
        let mut found: Vec<_> = hits.iter().map(|hit| hit.id.as_str()).collect();
        found.sort_unstable();
        let mut expected = expected_entries;
        if in_note {
            expected.push(note_key.as_str());
        }
        expected.sort_unstable();
        assert_eq!(found, expected, "the Coach's hits for {search:?}");
    }
}

async fn assert_all_commands_return(store: &Arc<NotebookStore>, expected: NotebookError) {
    assert_eq!(
        store
            .list_entries(default_query(NotebookEntryKind::Principle))
            .await,
        Err(expected)
    );
    assert_eq!(
        store.create_entry(principle_input("Title")).await,
        Err(expected)
    );
    assert_eq!(
        store
            .update_entry(update_input("any-id".into(), "Title"), EditBase::Replace)
            .await,
        Err(expected)
    );
    assert_eq!(
        store.set_entry_archived("any-id".into(), true).await,
        Err(expected)
    );
    assert_eq!(
        store.set_principle_focus("any-id".into(), true).await,
        Err(expected)
    );
    assert_eq!(store.delete_entry("any-id".into()).await, Err(expected));
}

#[tokio::test]
async fn unopenable_directory_and_garbage_file_stay_untouched_and_answer_damaged() {
    // 1. Directory named `notebook.db3` (cross-platform unopenable fixture)
    let dir1 = tempfile::tempdir().unwrap();
    let blocker = dir1.path().join("coach").join("notebook.db3");
    fs::create_dir_all(&blocker).unwrap();
    let store1 = make_store(&dir1, true, MAX_ENTRIES);
    assert_all_commands_return(&store1, NotebookError::Damaged).await;
    assert!(blocker.is_dir(), "directory fixture must not be removed");

    // 2. Garbage bytes at `notebook.db3`
    let dir2 = tempfile::tempdir().unwrap();
    let coach_dir = dir2.path().join("coach");
    fs::create_dir_all(&coach_dir).unwrap();
    let db_path = coach_dir.join("notebook.db3");
    let original = b"not a valid sqlite notebook file at all".to_vec();
    fs::write(&db_path, &original).unwrap();
    let store2 = make_store(&dir2, true, MAX_ENTRIES);
    assert_all_commands_return(&store2, NotebookError::Damaged).await;
    assert_eq!(
        fs::read(&db_path).unwrap(),
        original,
        "damaged file must remain byte-identical"
    );
}

#[tokio::test]
async fn failed_integrity_check_leaves_file_byte_identical_and_answers_damaged() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    for i in 0..20 {
        store
            .create_entry(principle_input(&format!("Entry {i}")))
            .await
            .unwrap();
    }
    store.shutdown().await;

    let db_path = dir.path().join("coach").join("notebook.db3");
    let mut bytes = fs::read(&db_path).unwrap();
    assert!(bytes.len() >= 8192);
    for byte in &mut bytes[4096..4128] {
        *byte = 0xff;
    }
    fs::write(&db_path, &bytes).unwrap();

    let reopened = make_store(&dir, true, MAX_ENTRIES);
    assert_all_commands_return(&reopened, NotebookError::Damaged).await;
    assert_eq!(
        fs::read(&db_path).unwrap(),
        bytes,
        "corrupted file must remain byte-identical"
    );
}

#[tokio::test]
async fn newer_schema_version_leaves_file_byte_identical_and_answers_too_new() {
    let dir = tempfile::tempdir().unwrap();
    let coach_dir = dir.path().join("coach");
    fs::create_dir_all(&coach_dir).unwrap();
    let db_path = coach_dir.join("notebook.db3");
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(&format!(
            "PRAGMA user_version = {}; CREATE TABLE Entries(Id TEXT);",
            SCHEMA_VERSION + 1
        ))
        .unwrap();
    }
    let original = fs::read(&db_path).unwrap();

    let store = make_store(&dir, true, MAX_ENTRIES);
    assert_all_commands_return(&store, NotebookError::TooNew).await;
    assert_eq!(
        fs::read(&db_path).unwrap(),
        original,
        "too-new file must remain byte-identical"
    );
}

#[tokio::test]
async fn in_flight_cancellation_and_shutdown_behave_cleanly() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    store.create_entry(principle_input("Seed")).await.unwrap();

    let res: Result<(), NotebookError> = store
        .run_db("in_flight_cancel", |open, _, cancel| {
            let _guard = sqlite_cancellation::cancel_on_scoped_callback(cancel.clone(), 1);
            let mut stmt = open.connection.prepare(
                "WITH RECURSIVE cnt(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM cnt WHERE x < 100000) \
                 SELECT COUNT(*) FROM cnt",
            )?;
            let _count: i64 = stmt.query_row([], |r| r.get(0))?;
            Ok(())
        })
        .await;
    assert_eq!(res, Err(NotebookError::Cancelled));
    assert_eq!(store.store.lock_inner().consecutive_failures, 0);
    assert_eq!(store.store.lock_inner().state, StoreLifecycle::Ready);

    // Shutdown cancels the shutdown token and drops the open connection
    store.shutdown().await;
    assert_eq!(store.store.lock_inner().state, StoreLifecycle::Unavailable);
    assert!(store.store.lock_inner().open.is_none());
    assert_eq!(
        store
            .list_entries(default_query(NotebookEntryKind::Principle))
            .await,
        Err(NotebookError::Cancelled)
    );
}

#[tokio::test]
async fn three_consecutive_storage_failures_close_store_while_domain_errors_do_not_count() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    store.create_entry(principle_input("Seed")).await.unwrap();

    // 2 runtime storage failures
    for _ in 0..2 {
        let err: Result<(), NotebookError> = store
            .run_db("test_fail", |open, _, _| {
                open.connection.execute("SELECT * FROM NoSuchTable", [])?;
                Ok(())
            })
            .await;
        assert_eq!(err, Err(NotebookError::Storage));
    }
    assert_eq!(store.store.lock_inner().consecutive_failures, 2);

    // A domain error does not trip the 3rd strike
    assert_eq!(
        store.delete_entry("missing-id".into()).await,
        Err(NotebookError::NotFound)
    );
    assert_eq!(store.store.lock_inner().consecutive_failures, 2);

    // A success resets the counter
    store
        .list_entries(default_query(NotebookEntryKind::Principle))
        .await
        .unwrap();
    assert_eq!(store.store.lock_inner().consecutive_failures, 0);

    // 3 consecutive storage failures close the store for the run
    for _ in 0..3 {
        let err: Result<(), NotebookError> = store
            .run_db("test_fail", |open, _, _| {
                open.connection.execute("SELECT * FROM NoSuchTable", [])?;
                Ok(())
            })
            .await;
        assert_eq!(err, Err(NotebookError::Storage));
    }
    assert_eq!(
        store
            .list_entries(default_query(NotebookEntryKind::Principle))
            .await,
        Err(NotebookError::Unavailable)
    );
}

#[tokio::test]
async fn lesson_crud_and_native_bounds_validation() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);

    // Create lesson with position, orientation, and line
    let created = store
        .create_entry(lesson_input("Sicilian idea"))
        .await
        .unwrap();
    assert_eq!(created.kind, NotebookEntryKind::Lesson);
    assert_eq!(
        created.position_fen.as_deref(),
        Some("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1")
    );
    assert_eq!(created.orientation, Some(BoardOrientation::Black));
    assert_eq!(created.line_san, vec!["c5", "Nf3"]);

    // Create lesson without position (optional)
    let text_only = store
        .create_entry(CreateNotebookEntryInput {
            kind: NotebookEntryKind::Lesson,
            title: "Text-only lesson".into(),
            body: "No board attached yet.".into(),
            group: Some("Endgame".into()),
            source: None,
            in_focus: false,
            position_fen: Some("   ".into()),
            orientation: None,
            line_san: Vec::new(),
            picture_id: None,
            when_to_use: None,

            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(text_only.position_fen, None);
    assert_eq!(text_only.orientation, None);
    assert!(text_only.line_san.is_empty());

    // Default orientation to White when position is set and orientation omitted
    let default_white = store
        .create_entry(CreateNotebookEntryInput {
            orientation: None,
            line_san: Vec::new(),
            ..lesson_input("White default")
        })
        .await
        .unwrap();
    assert_eq!(default_white.orientation, Some(BoardOrientation::White));

    // Listing lessons updates counts and returns stored position/line
    let listed = store
        .list_entries(default_query(NotebookEntryKind::Lesson))
        .await
        .unwrap();
    assert_eq!(listed.total, 3);
    assert_eq!(
        listed.counts,
        NotebookKindCounts {
            principles: 0,
            lessons: 3,
            notes: 0,
            coach_notes: 0,
            game_notes: 0,
            procedures: 0,
        }
    );
    let found = listed.entries.iter().find(|e| e.id == created.id).unwrap();
    assert_eq!(found.line_san, vec!["c5", "Nf3"]);

    // Update lesson position, orientation, and line; then clear them
    let updated = store
        .update_entry(
            UpdateNotebookEntryInput {
                id: created.id.clone(),
                title: "Sicilian updated".into(),
                body: "Updated note.".into(),
                group: None,
                source: Some("Club rapid".into()),
                in_focus: false,
                position_fen: Some(
                    "rnbqkbnr/pp1ppppp/8/2p5/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2".into(),
                ),
                orientation: Some(BoardOrientation::White),
                line_san: vec!["d6".into(), "d4".into(), "cxd4".into()],
                picture_id: None,
                when_to_use: None,

                ..Default::default()
            },
            EditBase::Replace,
        )
        .await
        .unwrap();
    assert_eq!(updated.orientation, Some(BoardOrientation::White));
    assert_eq!(updated.line_san, vec!["d6", "d4", "cxd4"]);

    let cleared = store
        .update_entry(
            UpdateNotebookEntryInput {
                id: created.id.clone(),
                title: "Sicilian cleared".into(),
                body: String::new(),
                group: None,
                source: None,
                in_focus: false,
                position_fen: None,
                orientation: None,
                line_san: Vec::new(),
                picture_id: None,
                when_to_use: None,

                ..Default::default()
            },
            EditBase::Replace,
        )
        .await
        .unwrap();
    assert_eq!(cleared.position_fen, None);
    assert_eq!(cleared.orientation, None);
    assert!(cleared.line_san.is_empty());

    // Lesson cannot be in focus
    let mut focused_lesson = lesson_input("Focused lesson");
    focused_lesson.in_focus = true;
    assert_eq!(
        store.create_entry(focused_lesson).await,
        Err(NotebookError::InvalidInput)
    );
    assert_eq!(
        store.set_principle_focus(created.id.clone(), true).await,
        Err(NotebookError::InvalidInput)
    );

    // Principles and notes reject lesson fields
    let mut principle_with_pos = principle_input("Bad principle");
    principle_with_pos.position_fen =
        Some("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1".into());
    assert_eq!(
        store.create_entry(principle_with_pos).await,
        Err(NotebookError::InvalidInput)
    );
    let mut note_with_line = note_input("Bad note");
    note_with_line.line_san = vec!["e4".into()];
    assert_eq!(
        store.create_entry(note_with_line).await,
        Err(NotebookError::InvalidInput)
    );
    let p = store.create_entry(principle_input("P")).await.unwrap();
    assert_eq!(
        store
            .update_entry(
                UpdateNotebookEntryInput {
                    orientation: Some(BoardOrientation::White),
                    ..update_input(p.id, "P")
                },
                EditBase::Replace
            )
            .await,
        Err(NotebookError::InvalidInput)
    );

    // Lesson rejects orientation or line without position
    assert_eq!(
        store
            .create_entry(CreateNotebookEntryInput {
                position_fen: None,
                orientation: Some(BoardOrientation::Black),
                line_san: Vec::new(),
                ..lesson_input("No pos orientation")
            })
            .await,
        Err(NotebookError::InvalidInput)
    );
    assert_eq!(
        store
            .create_entry(CreateNotebookEntryInput {
                position_fen: None,
                orientation: None,
                line_san: vec!["e4".into()],
                ..lesson_input("No pos line")
            })
            .await,
        Err(NotebookError::InvalidInput)
    );

    // Position bounds: > 128 chars, control char, non-ASCII
    for bad_fen in [
        "a".repeat(MAX_POSITION_FEN_CHARS + 1),
        "8/8/8/8/8/8/8/8\nw - - 0 1".into(),
        "8/8/8/8/8/8/8/♔ w - - 0 1".into(),
    ] {
        let mut input = lesson_input("Bad FEN");
        input.position_fen = Some(bad_fen);
        assert_eq!(
            store.create_entry(input).await,
            Err(NotebookError::InvalidInput)
        );
    }

    // Line bounds: > 40 moves, empty move, move > 12 chars, whitespace/control/non-ASCII in move
    let mut too_many = lesson_input("Too many moves");
    too_many.line_san = vec!["e4".into(); MAX_LINE_MOVES + 1];
    assert_eq!(
        store.create_entry(too_many).await,
        Err(NotebookError::InvalidInput)
    );
    for bad_move in [
        String::new(),
        "   ".into(),
        "a".repeat(MAX_LINE_MOVE_CHARS + 1),
        "e4 e5".into(),
        "Nf3\n".into(),
        "♘f3".into(),
    ] {
        let mut input = lesson_input("Bad move");
        input.line_san = vec![bad_move];
        assert_eq!(
            store.create_entry(input).await,
            Err(NotebookError::InvalidInput)
        );
    }

    // Well-formed but illegal SAN: Nf6 from the start, White to move.
    let start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    let mut illegal_line = lesson_input("Illegal SAN");
    illegal_line.position_fen = Some(start.into());
    illegal_line.orientation = Some(BoardOrientation::White);
    illegal_line.line_san = vec!["Nf6".into()];
    assert_eq!(
        store.create_entry(illegal_line).await,
        Err(NotebookError::InvalidInput)
    );
    assert_eq!(
        store
            .coach_write_entry(CoachWriteEntryInput {
                turn_id: "turn-illegal-line".into(),
                kind: NotebookEntryKind::Lesson,
                title: "Illegal SAN".into(),
                body: "Keep the bishop pair.".into(),
                lesson: CoachLessonFields {
                    position_fen: Some(start.into()),
                    orientation: Some(BoardOrientation::White),
                    line_san: vec!["Nf6".into()],
                    ..Default::default()
                },
                ..Default::default()
            })
            .await,
        Err(NotebookError::InvalidInput)
    );
}

fn controllable_local_clock(
    initial: NaiveDateTime,
) -> (Arc<std::sync::Mutex<NaiveDateTime>>, LocalDateTimeFn) {
    let cell = Arc::new(std::sync::Mutex::new(initial));
    let reader = Arc::clone(&cell);
    let clock: LocalDateTimeFn = Arc::new(move || *reader.lock().unwrap());
    (cell, clock)
}

fn ymd_hms(y: i32, m: u32, d: u32, h: u32, min: u32, s: u32) -> NaiveDateTime {
    NaiveDate::from_ymd_opt(y, m, d)
        .and_then(|date| date.and_hms_opt(h, min, s))
        .unwrap()
}

#[tokio::test]
async fn daily_backup_runs_once_per_day_after_validation_before_write_rotates_and_preserves_foreign_files(
) {
    let dir = tempfile::tempdir().unwrap();
    let (local_cell, local_clock) = controllable_local_clock(ymd_hms(2026, 11, 1, 9, 0, 0));
    let store = NotebookStore::for_test_with_local_clock(
        AppDataDir::for_test(dir.path()),
        true,
        MAX_ENTRIES,
        test_clock(1_700_000_000_000),
        local_clock,
    );

    let backups_dir = dir.path().join("coach").join("backups");

    // Failed validation must NOT trigger a daily backup.
    assert_eq!(
        store.create_entry(principle_input("   ")).await,
        Err(NotebookError::InvalidInput)
    );
    assert_eq!(
        store.delete_entry("does-not-exist".into()).await,
        Err(NotebookError::NotFound)
    );
    assert!(
        !backups_dir.exists(),
        "failed validation must not create backups"
    );

    // First validated write on 2026-11-01 creates backup of pre-write state (0 entries).
    store
        .create_entry(principle_input("Day 1 first"))
        .await
        .unwrap();
    let day1_backup = backups_dir.join("notebook-20261101.db3");
    assert!(day1_backup.exists());

    // Check backup captures pre-write state (0 rows).
    {
        let conn = Connection::open(&day1_backup).unwrap();
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM Entries", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 0, "backup must capture pre-write state");
    }

    // Place foreign files in backups/ — rotation must never touch them.
    let foreign_txt = backups_dir.join("notes.txt");
    let foreign_near = backups_dir.join("notebook-20261101.db3.bak");
    let foreign_bad_date = backups_dir.join("notebook-99999999.db3");
    fs::write(&foreign_txt, b"keep me").unwrap();
    fs::write(&foreign_near, b"keep me too").unwrap();
    fs::write(&foreign_bad_date, b"not a valid date").unwrap();

    // Second write on the same day does NOT overwrite the day's backup.
    let day1_bytes = fs::read(&day1_backup).unwrap();
    store
        .create_entry(principle_input("Day 1 second"))
        .await
        .unwrap();
    assert_eq!(fs::read(&day1_backup).unwrap(), day1_bytes);

    // Advance through days 2..=9 (total 9 days -> keeps newest 7: Nov 3..Nov 9).
    for day in 2..=9u32 {
        *local_cell.lock().unwrap() = ymd_hms(2026, 11, day, 10, 0, 0);
        store
            .create_entry(principle_input(&format!("Day {day}")))
            .await
            .unwrap();
    }

    assert!(!backups_dir.join("notebook-20261101.db3").exists());
    assert!(!backups_dir.join("notebook-20261102.db3").exists());
    for day in 3..=9u32 {
        assert!(
            backups_dir
                .join(format!("notebook-2026110{day}.db3"))
                .exists(),
            "expected day {day} backup to be retained"
        );
    }
    assert!(foreign_txt.exists());
    assert!(foreign_near.exists());
    assert!(foreign_bad_date.exists());

    // Newest backup date is reported in list_entries.
    let listed = store
        .list_entries(default_query(NotebookEntryKind::Principle))
        .await
        .unwrap();
    assert_eq!(listed.latest_backup_date.as_deref(), Some("2026-11-09"));
}

#[tokio::test]
async fn failed_backup_does_not_block_writes_or_count_as_storage_failure_and_retries_next_day() {
    let dir = tempfile::tempdir().unwrap();
    let (local_cell, local_clock) = controllable_local_clock(ymd_hms(2026, 11, 10, 8, 0, 0));
    let store = NotebookStore::for_test_with_local_clock(
        AppDataDir::for_test(dir.path()),
        true,
        MAX_ENTRIES,
        test_clock(1_700_000_000_000),
        local_clock,
    );

    // Block `backups` directory creation with a regular file (cross-platform).
    let coach_dir = dir.path().join("coach");
    fs::create_dir_all(&coach_dir).unwrap();
    let blocker = coach_dir.join("backups");
    fs::write(&blocker, b"blocks directory creation").unwrap();

    // Multiple writes on 2026-11-10 succeed even though backup fails; store stays Ready
    // (failed backups do not count toward the 3-failure unavailable threshold).
    for i in 0..4 {
        store
            .create_entry(principle_input(&format!("Write {i}")))
            .await
            .unwrap();
    }
    assert_eq!(store.store.lock_inner().consecutive_failures, 0);
    assert_eq!(store.store.lock_inner().state, StoreLifecycle::Ready);

    // Remove the blocker on the same day: still not retried until next local calendar day.
    fs::remove_file(&blocker).unwrap();
    store
        .create_entry(principle_input("Same day"))
        .await
        .unwrap();
    assert!(!blocker.exists(), "must not retry backup on the same day");

    // Advance to next local calendar day: backup is retried and succeeds.
    *local_cell.lock().unwrap() = ymd_hms(2026, 11, 11, 8, 0, 0);
    store
        .create_entry(principle_input("Next day"))
        .await
        .unwrap();
    assert!(blocker.join("notebook-20261111.db3").exists());
}

#[tokio::test]
async fn restore_picks_newest_valid_backup_skipping_broken_and_preserves_damaged_with_side_files() {
    let dir = tempfile::tempdir().unwrap();
    let (local_cell, local_clock) = controllable_local_clock(ymd_hms(2026, 11, 1, 10, 0, 0));
    let store = NotebookStore::for_test_with_local_clock(
        AppDataDir::for_test(dir.path()),
        true,
        MAX_ENTRIES,
        test_clock(1_700_000_000_000),
        local_clock,
    );

    // Day 1: create entry "Alpha".
    store.create_entry(principle_input("Alpha")).await.unwrap();
    // Day 2: create entry "Beta" -> creates backup of Day 1 (has "Alpha").
    *local_cell.lock().unwrap() = ymd_hms(2026, 11, 2, 10, 0, 0);
    store.create_entry(principle_input("Beta")).await.unwrap();
    // Day 3: create entry "Gamma" -> creates backup of Day 2 (has "Alpha", "Beta").
    *local_cell.lock().unwrap() = ymd_hms(2026, 11, 3, 10, 0, 0);
    store.create_entry(principle_input("Gamma")).await.unwrap();

    // Close handles before corrupting notebook.db3 (required on Windows).
    store.shutdown().await;

    let coach_dir = dir.path().join("coach");
    let backups_dir = coach_dir.join("backups");
    // Corrupt the newest backup (2026-11-03) and add an even newer too-new backup (2026-11-04).
    fs::write(backups_dir.join("notebook-20261103.db3"), b"corrupt backup").unwrap();
    {
        let future_conn = Connection::open(backups_dir.join("notebook-20261104.db3")).unwrap();
        future_conn
            .execute_batch("PRAGMA user_version = 99;")
            .unwrap();
    }

    // Corrupt main notebook.db3.
    let main_path = coach_dir.join("notebook.db3");
    let wal_path = coach_dir.join("notebook.db3-wal");
    let shm_path = coach_dir.join("notebook.db3-shm");
    let journal_path = coach_dir.join("notebook.db3-journal");
    let damaged_bytes = b"not a valid sqlite database".to_vec();
    fs::write(&main_path, &damaged_bytes).unwrap();

    // Fresh store sees Damaged.
    let (local_cell2, local_clock2) = controllable_local_clock(ymd_hms(2026, 11, 5, 14, 30, 45));
    let store2 = NotebookStore::for_test_with_local_clock(
        AppDataDir::for_test(dir.path()),
        true,
        MAX_ENTRIES,
        test_clock(1_700_000_100_000),
        local_clock2,
    );
    assert_eq!(
        store2
            .list_entries(default_query(NotebookEntryKind::Principle))
            .await,
        Err(NotebookError::Damaged)
    );

    // Place SQLite side files alongside the damaged main file for recovery quarantine.
    fs::write(&wal_path, b"wal-bytes").unwrap();
    fs::write(&shm_path, b"shm-bytes").unwrap();
    fs::write(&journal_path, b"journal-bytes").unwrap();

    // damaged_status skips broken 2026-11-03 and future 2026-11-04, picks 2026-11-02!
    let status = store2.damaged_status().await.unwrap();
    assert_eq!(status.restorable_backup_date.as_deref(), Some("2026-11-02"));

    // Restore succeeds and moves damaged files to Windows-safe names (no ':').
    store2.restore_backup().await.unwrap();
    let expected_damaged = "notebook.damaged-20261105-143045.db3";
    assert!(!expected_damaged.contains(':'));
    assert_eq!(
        fs::read(coach_dir.join(expected_damaged)).unwrap(),
        damaged_bytes
    );
    assert_eq!(
        fs::read(coach_dir.join(format!("{expected_damaged}-wal"))).unwrap(),
        b"wal-bytes"
    );
    assert_eq!(
        fs::read(coach_dir.join(format!("{expected_damaged}-shm"))).unwrap(),
        b"shm-bytes"
    );
    assert_eq!(
        fs::read(coach_dir.join(format!("{expected_damaged}-journal"))).unwrap(),
        b"journal-bytes"
    );

    // Restored notebook has "Alpha" from the 2026-11-02 backup.
    let listed = store2
        .list_entries(default_query(NotebookEntryKind::Principle))
        .await
        .unwrap();
    let titles: Vec<&str> = listed.entries.iter().map(|e| e.title.as_str()).collect();
    assert_eq!(titles, vec!["Alpha"]);

    // Recovery is refused once healthy.
    let _ = local_cell2;
    assert_eq!(
        store2.restore_backup().await,
        Err(NotebookError::InvalidInput)
    );
    assert_eq!(store2.start_empty().await, Err(NotebookError::InvalidInput));
}

#[tokio::test]
async fn start_empty_preserves_damaged_and_recovery_rollback_restores_original_on_failure() {
    let dir = tempfile::tempdir().unwrap();
    let coach_dir = dir.path().join("coach");
    fs::create_dir_all(&coach_dir).unwrap();
    let main_path = coach_dir.join("notebook.db3");
    let wal_path = coach_dir.join("notebook.db3-wal");
    fs::write(&main_path, b"corrupt-main").unwrap();

    let (_cell, local_clock) = controllable_local_clock(ymd_hms(2026, 11, 6, 9, 15, 0));
    let store = NotebookStore::for_test_with_local_clock(
        AppDataDir::for_test(dir.path()),
        true,
        MAX_ENTRIES,
        test_clock(1_700_000_000_000),
        local_clock,
    );
    assert_eq!(
        store
            .list_entries(default_query(NotebookEntryKind::Principle))
            .await,
        Err(NotebookError::Damaged)
    );
    fs::write(&wal_path, b"corrupt-wal").unwrap();
    assert_eq!(
        store.damaged_status().await.unwrap().restorable_backup_date,
        None
    );
    assert_eq!(store.restore_backup().await, Err(NotebookError::NotFound));

    // 1. Injected rename failure on the 2nd leaf exercises production `rollback_moved_files`.
    store.set_recovery_fault(Some(RecoveryFault::FailRenameAt(1)));
    assert_eq!(store.start_empty().await, Err(NotebookError::Storage));
    assert_eq!(fs::read(&main_path).unwrap(), b"corrupt-main");
    assert_eq!(fs::read(&wal_path).unwrap(), b"corrupt-wal");
    assert!(!coach_dir
        .join("notebook.damaged-20261106-091500.db3")
        .exists());
    assert_eq!(store.store.lock_inner().state, StoreLifecycle::Damaged);

    // 2. Injected replacement failure after creating a partial `notebook.db3` exercises
    // production `remove_partial_notebook_files` + `rollback_moved_files`.
    store.set_recovery_fault(Some(RecoveryFault::FailReplacementAfterPartialCreate));
    assert_eq!(store.start_empty().await, Err(NotebookError::Storage));
    assert_eq!(fs::read(&main_path).unwrap(), b"corrupt-main");
    assert_eq!(fs::read(&wal_path).unwrap(), b"corrupt-wal");
    assert!(!coach_dir
        .join("notebook.damaged-20261106-091500.db3")
        .exists());
    assert_eq!(store.store.lock_inner().state, StoreLifecycle::Damaged);

    // 3. Normal start_empty succeeds, keeps damaged files, and opens an empty notebook.
    store.start_empty().await.unwrap();
    assert_eq!(
        fs::read(coach_dir.join("notebook.damaged-20261106-091500.db3")).unwrap(),
        b"corrupt-main"
    );
    assert_eq!(
        fs::read(coach_dir.join("notebook.damaged-20261106-091500.db3-wal")).unwrap(),
        b"corrupt-wal"
    );
    let listed = store
        .list_entries(default_query(NotebookEntryKind::Principle))
        .await
        .unwrap();
    assert_eq!(listed.total, 0);
}

#[tokio::test]
async fn hot_rollback_journal_recovers_ready_and_keeps_committed_entries() {
    let src_dir = tempfile::tempdir().unwrap();
    let src_store = make_store(&src_dir, true, MAX_ENTRIES);
    src_store
        .create_entry(principle_input("Committed before crash"))
        .await
        .unwrap();
    src_store.shutdown().await;

    let src_coach = src_dir.path().join("coach");
    let src_db = src_coach.join("notebook.db3");
    let src_journal = src_coach.join("notebook.db3-journal");

    // Open a separate connection with a tiny cache so an uncommitted write transaction spills
    // dirty pages into a real hot rollback journal on disk.
    let dst_dir = tempfile::tempdir().unwrap();
    let dst_coach = dst_dir.path().join("coach");
    fs::create_dir_all(&dst_coach).unwrap();
    {
        let writer = Connection::open(&src_db).unwrap();
        writer
            .execute_batch("PRAGMA journal_mode=DELETE; PRAGMA cache_size=1; BEGIN IMMEDIATE;")
            .unwrap();
        let filler = "x".repeat(2048);
        for i in 0..80 {
            writer
                .execute(
                    "INSERT INTO Entries ( \
                        Id, Kind, Title, Body, GroupName, Source, InFocus, Archived, \
                        PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt \
                     ) VALUES (?1, 'note', ?2, ?3, NULL, NULL, 0, 0, NULL, NULL, NULL, ?4, 1, 1)",
                    params![
                        format!("spilled-{i}"),
                        format!("Uncommitted {i}"),
                        &filler,
                        "uncommitted"
                    ],
                )
                .unwrap();
        }
        assert!(
            src_journal.exists() && fs::metadata(&src_journal).unwrap().len() > 0,
            "expected a non-empty hot rollback journal"
        );
        // Snapshot both files mid-transaction to simulate a process crash.
        fs::copy(&src_db, dst_coach.join("notebook.db3")).unwrap();
        fs::copy(&src_journal, dst_coach.join("notebook.db3-journal")).unwrap();
        // Roll back and close source writer cleanly before tempdir drop (Windows).
        writer.execute_batch("ROLLBACK;").unwrap();
    }

    // Opening the crashed copy recovers via SQLite hot-journal rollback and stays Ready.
    let recovered_store = make_store(&dst_dir, true, MAX_ENTRIES);
    let listed = recovered_store
        .list_entries(default_query(NotebookEntryKind::Principle))
        .await
        .unwrap();
    let titles: Vec<&str> = listed.entries.iter().map(|e| e.title.as_str()).collect();
    assert_eq!(titles, vec!["Committed before crash"]);
    let notes = recovered_store
        .list_entries(default_query(NotebookEntryKind::Note))
        .await
        .unwrap();
    assert_eq!(
        notes.total, 0,
        "uncommitted spilled rows must be rolled back"
    );
}

#[test]
fn durability_uncertain_rename_continues_in_quarantine_and_rollback() {
    use crate::infra::fs::{install_test_atomic_file_injector, ParentSyncFault};

    let dir = tempfile::tempdir().unwrap();
    let coach_dir = open_coach_dir(&AppDataDir::for_test(dir.path())).unwrap();
    let main_path = coach_dir.path().join("notebook.db3");
    fs::write(&main_path, b"corrupt-main").unwrap();

    let _guard =
        install_test_atomic_file_injector(Arc::new(ParentSyncFault("injected parent sync fault")));
    let moved = move_damaged_files_aside(&coach_dir, ymd_hms(2026, 11, 7, 10, 0, 0), None)
        .expect("durability-uncertain rename must continue");
    assert_eq!(moved.len(), 1);
    assert!(coach_dir
        .path()
        .join("notebook.damaged-20261107-100000.db3")
        .exists());

    rollback_moved_files(&coach_dir, &moved);
    assert_eq!(fs::read(&main_path).unwrap(), b"corrupt-main");
}

#[tokio::test]
async fn daily_backup_triggered_by_all_write_operations_and_survives_same_day_restart() {
    let dir = tempfile::tempdir().unwrap();
    let (local_cell, local_clock) = controllable_local_clock(ymd_hms(2026, 11, 1, 9, 0, 0));
    let store = NotebookStore::for_test_with_local_clock(
        AppDataDir::for_test(dir.path()),
        true,
        MAX_ENTRIES,
        test_clock(1_700_000_000_000),
        local_clock,
    );
    let backups_dir = dir.path().join("coach").join("backups");

    // Day 1: create_entry
    let entry = store
        .create_entry(principle_input("Original"))
        .await
        .unwrap();
    assert!(backups_dir.join("notebook-20261101.db3").exists());

    // Day 2: update_entry
    *local_cell.lock().unwrap() = ymd_hms(2026, 11, 2, 9, 0, 0);
    store
        .update_entry(update_input(entry.id.clone(), "Updated"), EditBase::Replace)
        .await
        .unwrap();
    assert!(backups_dir.join("notebook-20261102.db3").exists());

    // Day 3: set_principle_focus
    *local_cell.lock().unwrap() = ymd_hms(2026, 11, 3, 9, 0, 0);
    store
        .set_principle_focus(entry.id.clone(), true)
        .await
        .unwrap();
    assert!(backups_dir.join("notebook-20261103.db3").exists());

    // Day 4: set_entry_archived
    *local_cell.lock().unwrap() = ymd_hms(2026, 11, 4, 9, 0, 0);
    store
        .set_entry_archived(entry.id.clone(), true)
        .await
        .unwrap();
    assert!(backups_dir.join("notebook-20261104.db3").exists());

    // Day 5: delete_entry
    *local_cell.lock().unwrap() = ymd_hms(2026, 11, 5, 9, 0, 0);
    store.delete_entry(entry.id).await.unwrap();
    let day5_backup = backups_dir.join("notebook-20261105.db3");
    assert!(day5_backup.exists());
    let day5_bytes = fs::read(&day5_backup).unwrap();

    // Same-day restart (new store instance on 2026-11-05): must NOT overwrite existing backup.
    store.shutdown().await;
    let (_cell2, local_clock2) = controllable_local_clock(ymd_hms(2026, 11, 5, 18, 0, 0));
    let restarted = NotebookStore::for_test_with_local_clock(
        AppDataDir::for_test(dir.path()),
        true,
        MAX_ENTRIES,
        test_clock(1_700_000_500_000),
        local_clock2,
    );
    restarted
        .create_entry(principle_input("After restart"))
        .await
        .unwrap();
    assert_eq!(
        fs::read(&day5_backup).unwrap(),
        day5_bytes,
        "same-day restart must not overwrite today's existing backup"
    );
}

#[tokio::test]
async fn recovery_and_damaged_status_answer_unavailable_without_instance_lock() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, false, MAX_ENTRIES);
    assert_eq!(
        store.damaged_status().await,
        Err(NotebookError::Unavailable)
    );
    assert_eq!(
        store.restore_backup().await,
        Err(NotebookError::Unavailable)
    );
    assert_eq!(store.start_empty().await, Err(NotebookError::Unavailable));
}

#[tokio::test]
async fn directory_shaped_notebook_is_recovered_by_start_empty() {
    let dir = tempfile::tempdir().unwrap();
    let coach_dir = dir.path().join("coach");
    let dir_shaped = coach_dir.join("notebook.db3");
    fs::create_dir_all(&dir_shaped).unwrap();
    fs::write(dir_shaped.join("marker.txt"), b"keep-inside-dir").unwrap();

    let (_cell, local_clock) = controllable_local_clock(ymd_hms(2026, 11, 8, 11, 22, 33));
    let store = NotebookStore::for_test_with_local_clock(
        AppDataDir::for_test(dir.path()),
        true,
        MAX_ENTRIES,
        test_clock(1_700_000_000_000),
        local_clock,
    );
    assert_eq!(
        store
            .list_entries(default_query(NotebookEntryKind::Principle))
            .await,
        Err(NotebookError::Damaged)
    );

    store.start_empty().await.unwrap();
    let moved_dir = coach_dir.join("notebook.damaged-20261108-112233.db3");
    assert!(moved_dir.is_dir());
    assert_eq!(
        fs::read(moved_dir.join("marker.txt")).unwrap(),
        b"keep-inside-dir"
    );
    let created = store
        .create_entry(principle_input("Fresh after dir recovery"))
        .await
        .unwrap();
    assert_eq!(created.title, "Fresh after dir recovery");
}

#[tokio::test]
async fn restore_backup_cancellation_removes_partial_file_and_rolls_back_damaged_files() {
    let dir = tempfile::tempdir().unwrap();
    let (local_cell, local_clock) = controllable_local_clock(ymd_hms(2026, 11, 1, 10, 0, 0));
    let store = NotebookStore::for_test_with_local_clock(
        AppDataDir::for_test(dir.path()),
        true,
        MAX_ENTRIES,
        test_clock(1_700_000_000_000),
        local_clock,
    );
    store.create_entry(principle_input("Alpha")).await.unwrap();
    *local_cell.lock().unwrap() = ymd_hms(2026, 11, 2, 10, 0, 0);
    store.create_entry(principle_input("Beta")).await.unwrap();
    store.shutdown().await;

    let coach_dir = dir.path().join("coach");
    let main_path = coach_dir.join("notebook.db3");
    let wal_path = coach_dir.join("notebook.db3-wal");
    fs::write(&main_path, b"corrupt-main").unwrap();

    let (_cell2, local_clock2) = controllable_local_clock(ymd_hms(2026, 11, 9, 12, 0, 0));
    let store2 = NotebookStore::for_test_with_local_clock(
        AppDataDir::for_test(dir.path()),
        true,
        MAX_ENTRIES,
        test_clock(1_700_000_100_000),
        local_clock2,
    );
    assert_eq!(
        store2
            .list_entries(default_query(NotebookEntryKind::Principle))
            .await,
        Err(NotebookError::Damaged)
    );
    fs::write(&wal_path, b"corrupt-wal").unwrap();

    store2.set_recovery_fault(Some(RecoveryFault::CancelBeforeBackupCopy));
    assert_eq!(store2.restore_backup().await, Err(NotebookError::Cancelled));
    assert_eq!(fs::read(&main_path).unwrap(), b"corrupt-main");
    assert_eq!(fs::read(&wal_path).unwrap(), b"corrupt-wal");
    assert!(!coach_dir
        .join("notebook.damaged-20261109-120000.db3")
        .exists());
    assert!(!coach_dir
        .join("notebook.damaged-20261109-120000.db3-wal")
        .exists());
    assert_eq!(store2.store.lock_inner().state, StoreLifecycle::Damaged);
}

#[tokio::test]
async fn non_directory_backups_entry_answers_storage_and_moves_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let coach_dir = dir.path().join("coach");
    fs::create_dir_all(&coach_dir).unwrap();
    let main_path = coach_dir.join("notebook.db3");
    let wal_path = coach_dir.join("notebook.db3-wal");
    fs::write(&main_path, b"corrupt-main").unwrap();
    fs::write(coach_dir.join("backups"), b"not-a-directory").unwrap();

    let (_cell, local_clock) = controllable_local_clock(ymd_hms(2026, 11, 10, 13, 0, 0));
    let store = NotebookStore::for_test_with_local_clock(
        AppDataDir::for_test(dir.path()),
        true,
        MAX_ENTRIES,
        test_clock(1_700_000_000_000),
        local_clock,
    );
    assert_eq!(
        store
            .list_entries(default_query(NotebookEntryKind::Principle))
            .await,
        Err(NotebookError::Damaged)
    );
    fs::write(&wal_path, b"corrupt-wal").unwrap();

    assert_eq!(store.damaged_status().await, Err(NotebookError::Storage));
    assert_eq!(store.restore_backup().await, Err(NotebookError::Storage));
    assert_eq!(fs::read(&main_path).unwrap(), b"corrupt-main");
    assert_eq!(fs::read(&wal_path).unwrap(), b"corrupt-wal");
    assert!(!coach_dir
        .join("notebook.damaged-20261110-130000.db3")
        .exists());
    assert_eq!(store.store.lock_inner().state, StoreLifecycle::Damaged);
}

#[tokio::test]
async fn damaged_status_answers_storage_when_coach_dir_cannot_be_opened() {
    let dir = tempfile::tempdir().unwrap();
    let coach_dir = dir.path().join("coach");
    fs::create_dir_all(&coach_dir).unwrap();
    fs::write(coach_dir.join("notebook.db3"), b"corrupt-main").unwrap();

    let store = make_store(&dir, true, MAX_ENTRIES);
    assert_eq!(
        store
            .list_entries(default_query(NotebookEntryKind::Principle))
            .await,
        Err(NotebookError::Damaged)
    );

    // Replace `coach/` with a regular file so `open_coach_dir` fails on every platform.
    fs::remove_dir_all(&coach_dir).unwrap();
    fs::write(&coach_dir, b"blocks-coach-dir").unwrap();

    assert_eq!(store.damaged_status().await, Err(NotebookError::Storage));
    assert_eq!(store.store.lock_inner().state, StoreLifecycle::Damaged);
}

#[tokio::test]
async fn too_new_refuses_both_recovery_actions() {
    let dir = tempfile::tempdir().unwrap();
    let coach_dir = dir.path().join("coach");
    fs::create_dir_all(&coach_dir).unwrap();
    let db_path = coach_dir.join("notebook.db3");
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch("PRAGMA user_version = 99;").unwrap();
    }
    let original_bytes = fs::read(&db_path).unwrap();

    let store = make_store(&dir, true, MAX_ENTRIES);
    assert_eq!(
        store
            .list_entries(default_query(NotebookEntryKind::Principle))
            .await,
        Err(NotebookError::TooNew)
    );
    assert_eq!(store.damaged_status().await, Err(NotebookError::TooNew));
    assert_eq!(store.restore_backup().await, Err(NotebookError::TooNew));
    assert_eq!(store.start_empty().await, Err(NotebookError::TooNew));
    assert_eq!(fs::read(&db_path).unwrap(), original_bytes);
}

#[tokio::test]
async fn export_markdown_includes_all_kinds_archived_appendix_escaped_titles_and_black_move_line() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);

    let mut p1 = principle_input("Check *forcing* [moves] #1 <fast>");
    p1.in_focus = true;
    p1.group = Some("Tactics".into());
    p1.source = Some("Coach [notes]".into());
    p1.body = "Look at **checks**, captures, threats.".into();
    store.create_entry(p1).await.unwrap();

    let mut l1 = lesson_input("Sicilian counterplay");
    l1.group = Some("Middlegame".into());
    l1.source = Some("Felix – Elena, 2026".into());
    l1.position_fen =
        Some("r1bq1rk1/pp2bppp/2n1pn2/3p4/3P4/2NBPN2/PP3PPP/R1BQ1RK1 b - - 4 15".into());
    l1.line_san = vec!["Bd7".into(), "a3".into(), "Rc8".into()];
    store.create_entry(l1).await.unwrap();

    let n1 = store
        .create_entry(note_input("Tournament reflection"))
        .await
        .unwrap();
    store
        .create_entry(procedure_input("Review games first"))
        .await
        .unwrap();
    let archived_note = store.create_entry(note_input("Old prep")).await.unwrap();
    store
        .set_entry_archived(archived_note.id, true)
        .await
        .unwrap();
    let _ = n1;

    let md = store.export_markdown().await.unwrap();
    assert!(md.starts_with("# Coach Notebook\n"));
    assert!(md.contains("## Principles"));
    assert!(md.contains("### In focus"));
    assert!(md.contains(r"#### Check \*forcing\* \[moves\] \#1 \<fast\>"));
    assert!(md.contains(r"- Source: Coach \[notes\]"));
    assert!(md.contains("## Lessons"));
    assert!(md.contains("### Middlegame"));
    assert!(md.contains(
        "- Position (FEN): `r1bq1rk1/pp2bppp/2n1pn2/3p4/3P4/2NBPN2/PP3PPP/R1BQ1RK1 b - - 4 15`"
    ));
    assert!(md.contains("- Line: 15... Bd7 16. a3 Rc8"));
    assert!(md.contains("## Notes"));
    assert!(md.contains("#### Tournament reflection"));
    assert!(md.contains("## Procedures"));
    assert!(md.contains("#### Review games first"));
    assert!(md.contains("- When to use: When the player asks for a review."));
    assert!(md.contains("## Appendix: Archived"));
    assert!(md.contains("#### Old prep"));
}

#[tokio::test]
async fn export_writes_md_file_and_maps_write_durability_cancel_and_store_failures_cr1() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    store
        .create_entry(principle_input("Export me"))
        .await
        .unwrap();

    // 1. Real native export write to an `.md` file via `save_native_export_blocking`.
    let export_dir = tempfile::tempdir().unwrap();
    let md_path = export_dir.path().join("my-notebook.md");
    let md_path_for_write = md_path.clone();
    store
        .export_markdown_with_writer(move |markdown| {
            workspace_commands::save_native_export_blocking(
                md_path_for_write,
                "md".into(),
                markdown.into_bytes(),
            )
        })
        .await
        .unwrap();
    assert_eq!(md_path.extension().and_then(OsStr::to_str), Some("md"));
    let written = fs::read_to_string(&md_path).unwrap();
    assert!(written.contains("# Coach Notebook"));
    assert!(written.contains("Export me"));

    // 2. Dismissed dialog -> Cancelled.
    assert_eq!(
        store
            .export_markdown_with_writer(|_| Err(Error::Cancellation))
            .await,
        Err(NotebookError::Cancelled)
    );

    // 3. Write failure (real IO failure via missing parent dir) -> WriteFailed.
    let missing_dir_path = export_dir.path().join("no-such-dir").join("out.md");
    assert_eq!(
        store
            .export_markdown_with_writer(move |markdown| {
                workspace_commands::save_native_export_blocking(
                    missing_dir_path,
                    "md".into(),
                    markdown.into_bytes(),
                )
            })
            .await,
        Err(NotebookError::WriteFailed)
    );

    // 4. Durability failure -> WriteFailed.
    let durability_err = crate::infra::fs::require_durable(
        crate::infra::fs::AtomicFileOutcome::CommittedDurabilityUncertain(std::io::Error::other(
            "sync failed",
        )),
        crate::error::DurabilityStage::NativeExport,
    )
    .unwrap_err();
    assert_eq!(
        map_native_export_error("markdown", durability_err),
        NotebookError::WriteFailed
    );

    // 5. Store failure (Damaged / Unavailable) surfaces store's own code and does not write.
    let unavailable_dir = tempfile::tempdir().unwrap();
    let unavailable_store = make_store(&unavailable_dir, false, MAX_ENTRIES);
    let writer_called = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let writer_called_clone = Arc::clone(&writer_called);
    assert_eq!(
        unavailable_store
            .export_markdown_with_writer(move |_| {
                writer_called_clone.store(true, Ordering::SeqCst);
                Ok(())
            })
            .await,
        Err(NotebookError::Unavailable)
    );
    assert!(!writer_called.load(Ordering::SeqCst));

    let damaged_dir = tempfile::tempdir().unwrap();
    fs::create_dir_all(damaged_dir.path().join("coach")).unwrap();
    fs::write(
        damaged_dir.path().join("coach").join("notebook.db3"),
        b"broken",
    )
    .unwrap();
    let damaged_store = make_store(&damaged_dir, true, MAX_ENTRIES);
    assert_eq!(
        damaged_store.export_markdown_with_writer(|_| Ok(())).await,
        Err(NotebookError::Damaged)
    );
}

#[test]
fn error_variants_never_leak_sqlite_or_paths() {
    for variant in [
        NotebookError::Unavailable,
        NotebookError::Damaged,
        NotebookError::TooNew,
        NotebookError::InvalidInput,
        NotebookError::NotFound,
        NotebookError::Full,
        NotebookError::FocusLimit,
        NotebookError::Storage,
        NotebookError::WriteFailed,
        NotebookError::Cancelled,
    ] {
        let rendered = variant.to_string().to_lowercase();
        assert!(!rendered.contains("sqlite"), "leaked sqlite: {rendered}");
        assert!(
            !rendered.contains("notebook.db3"),
            "leaked path: {rendered}"
        );
    }
}

// -----------------------------------------------------------------------
// Phase 1 tests: Schema v2 migration, game notes, and mistake categories
// -----------------------------------------------------------------------

fn create_v1_notebook_with_entry(dir: &tempfile::TempDir, title: &str) -> std::path::PathBuf {
    let coach_dir = dir.path().join("coach");
    fs::create_dir_all(&coach_dir).unwrap();
    let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
    let conn = Connection::open(&db_path).unwrap();
    conn.execute_batch(&notebook_schema_sql(1)).unwrap();
    conn.execute(
        "INSERT INTO Entries ( \
            Id, Kind, Title, Body, GroupName, Source, InFocus, Archived, \
            PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt \
         ) VALUES (?1, 'principle', ?2, 'Body text', NULL, NULL, 1, 0, NULL, NULL, NULL, ?3, 1000, 1000)",
        params!["p-v1-1", title, title.to_lowercase()],
    )
    .unwrap();
    db_path
}

fn read_user_version(path: &std::path::Path) -> i32 {
    let conn = Connection::open(path).unwrap();
    conn.query_row("PRAGMA user_version", [], |row| row.get(0))
        .unwrap()
}

fn default_cat_names() -> Vec<String> {
    vec![
        "Own candidate move missed".into(),
        "Opponent's candidate move missed".into(),
        "Calculation error".into(),
        "Evaluation error".into(),
    ]
}

fn sample_analysis_key(byte_hex: &str) -> String {
    byte_hex.repeat(32)
}

pub(super) fn sample_game_note_input(analysis_key: String) -> SaveGameNoteInput {
    SaveGameNoteInput {
        analysis_key,
        white: "Carlsen".into(),
        black: "Caruana".into(),
        date: "2026.11.28".into(),
        date_key: Some("20261128".into()),
        result: "1-0".into(),
        event: "World Championship".into(),
        mainline_plies: 4,
        start_fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1".into(),
        orientation: BoardOrientation::White,
        mainline_san: vec!["e4".into(), "e5".into(), "Nf3".into(), "Nc6".into()],
        conclusion: "Calculate forcing lines to the end.".into(),
        principle_marks: vec![GameNotePrincipleMark {
            principle_id: "p-1".into(),
            principle_title: "Check candidate moves".into(),
            kept: true,
        }],
        takeaways: vec![SaveGameNoteTakeawayInput {
            moves_before: Some(0),
            position_fen: Some("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1".into()),
            move_san: Some("e4".into()),
            move_label: Some("1. e4".into()),
            category_id: None,
            text: "First move takeaway".into(),
        }],
        source_id: None,
        content_id: None,
        row_number_hint: None,
        time_class: None,
    }
}

#[tokio::test]
async fn migrates_v1_notebook_creating_validated_backup_and_keeping_entries() {
    let dir = tempfile::tempdir().unwrap();
    let db_path = create_v1_notebook_with_entry(&dir, "Check forcing moves");
    assert_eq!(read_user_version(&db_path), 1);

    // Plant a leftover .tmp file that must be overwritten.
    let backups_dir = dir.path().join("coach").join(BACKUPS_DIR_NAME);
    fs::create_dir_all(&backups_dir).unwrap();
    let tmp_path = backups_dir.join(migration_tmp_name(2));
    fs::write(&tmp_path, b"stale tmp bytes").unwrap();

    let store = make_store(&dir, true, MAX_ENTRIES);
    let listed = store
        .list_entries(default_query(NotebookEntryKind::Principle))
        .await
        .unwrap();
    assert_eq!(listed.entries.len(), 1);
    assert_eq!(listed.entries[0].title, "Check forcing moves");
    assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);

    let backup_path = backups_dir.join(migration_backup_name(2));
    assert!(backup_path.exists(), "migration backup must be created");
    assert!(!tmp_path.exists(), "leftover .tmp must be renamed away");
    assert_eq!(read_user_version(&backup_path), 1);

    // Existing migration backup is kept on a subsequent v1 open (never overwritten).
    store.shutdown().await;
    fs::write(&backup_path, b"sentinel-keep-me").unwrap();
    // Reset notebook.db3 back to v1 to verify existing backup is preserved.
    fs::remove_file(&db_path).unwrap();
    create_v1_notebook_with_entry(&dir, "Second v1");
    let store2 = make_store(&dir, true, MAX_ENTRIES);
    let listed2 = store2
        .list_entries(default_query(NotebookEntryKind::Principle))
        .await
        .unwrap();
    assert_eq!(listed2.entries[0].title, "Second v1");
    assert_eq!(fs::read(&backup_path).unwrap(), b"sentinel-keep-me");
}

#[tokio::test]
async fn failed_migration_copy_or_rename_leaves_v1_untouched_and_store_unavailable() {
    for fault in [
        MigrationFault::FailBackupCopy,
        MigrationFault::FailBackupRename,
    ] {
        let dir = tempfile::tempdir().unwrap();
        let db_path = create_v1_notebook_with_entry(&dir, "Keep me v1");
        let store = make_store(&dir, true, MAX_ENTRIES);
        store.set_migration_fault(Some(fault));

        assert_eq!(
            store
                .list_entries(default_query(NotebookEntryKind::Principle))
                .await,
            Err(NotebookError::Unavailable)
        );
        assert_eq!(read_user_version(&db_path), 1);
        let backups_dir = dir.path().join("coach").join(BACKUPS_DIR_NAME);
        assert!(!backups_dir.join(migration_backup_name(2)).exists());
        assert!(!backups_dir.join(migration_tmp_name(2)).exists());

        // Store stays unavailable for the rest of the run (not damaged).
        assert_eq!(
            store
                .list_entries(default_query(NotebookEntryKind::Principle))
                .await,
            Err(NotebookError::Unavailable)
        );
    }
}

#[tokio::test]
async fn failed_migration_sql_rolls_back_to_v1_and_marks_store_unavailable() {
    let dir = tempfile::tempdir().unwrap();
    let db_path = create_v1_notebook_with_entry(&dir, "Rollback me");
    let store = make_store(&dir, true, MAX_ENTRIES);
    store.set_migration_fault(Some(MigrationFault::FailMigrationSql));

    assert_eq!(
        store
            .list_entries(default_query(NotebookEntryKind::Principle))
            .await,
        Err(NotebookError::Unavailable)
    );
    assert_eq!(read_user_version(&db_path), 1);
    assert!(dir
        .path()
        .join("coach")
        .join(BACKUPS_DIR_NAME)
        .join(migration_backup_name(2))
        .exists());
}

#[tokio::test]
async fn cancelled_open_leaves_store_unopened_and_next_request_migrates() {
    for fault in [
        MigrationFault::CancelBeforeBackup,
        MigrationFault::CancelBeforeMigration,
    ] {
        let dir = tempfile::tempdir().unwrap();
        let db_path = create_v1_notebook_with_entry(&dir, "Cancel then migrate");
        let store = make_store(&dir, true, MAX_ENTRIES);
        store.set_migration_fault(Some(fault));

        assert_eq!(
            store
                .list_entries(default_query(NotebookEntryKind::Principle))
                .await,
            Err(NotebookError::Cancelled)
        );
        assert_eq!(read_user_version(&db_path), 1);

        // Next request on the SAME store succeeds and migrates to v2!
        let listed = store
            .list_entries(default_query(NotebookEntryKind::Principle))
            .await
            .unwrap();
        assert_eq!(listed.entries.len(), 1);
        assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
    }
}

#[tokio::test]
async fn corrupt_v1_file_stays_damaged_untouched_and_not_migrated() {
    let dir = tempfile::tempdir().unwrap();
    let coach_dir = dir.path().join("coach");
    fs::create_dir_all(&coach_dir).unwrap();
    let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
    {
        // Version 1 but missing required table Entries -> damaged, not migrated.
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch("PRAGMA user_version = 1; CREATE TABLE Other(X INT);")
            .unwrap();
    }
    let original = fs::read(&db_path).unwrap();

    let store = make_store(&dir, true, MAX_ENTRIES);
    assert_eq!(
        store
            .list_entries(default_query(NotebookEntryKind::Principle))
            .await,
        Err(NotebookError::Damaged)
    );
    assert_eq!(fs::read(&db_path).unwrap(), original);
    assert!(!coach_dir
        .join(BACKUPS_DIR_NAME)
        .join(migration_backup_name(2))
        .exists());
}

#[tokio::test]
async fn v1_daily_backup_can_be_restored_and_migrated_on_next_open() {
    let dir = tempfile::tempdir().unwrap();
    let coach_dir = dir.path().join("coach");
    let backups_dir = coach_dir.join(BACKUPS_DIR_NAME);
    fs::create_dir_all(&backups_dir).unwrap();

    // Create a valid v1 daily backup.
    let backup_path = backups_dir.join("notebook-20261127.db3");
    {
        let conn = Connection::open(&backup_path).unwrap();
        conn.execute_batch(&notebook_schema_sql(1)).unwrap();
        conn.execute(
            "INSERT INTO Entries ( \
                Id, Kind, Title, Body, GroupName, Source, InFocus, Archived, \
                PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt \
             ) VALUES ('p-bak', 'principle', 'From v1 backup', '', NULL, NULL, 0, 0, NULL, NULL, NULL, 'from v1 backup', 1000, 1000)",
            [],
        )
        .unwrap();
    }

    // Plant a damaged live notebook.db3.
    let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
    fs::write(&db_path, b"corrupt bytes").unwrap();

    let store = make_store(&dir, true, MAX_ENTRIES);
    assert_eq!(
        store
            .list_entries(default_query(NotebookEntryKind::Principle))
            .await,
        Err(NotebookError::Damaged)
    );

    let status = store.damaged_status().await.unwrap();
    assert_eq!(status.restorable_backup_date.as_deref(), Some("2026-11-27"));

    store.restore_backup().await.unwrap();
    // Restored v1 file is left unopened at v1 until the next request migrates it.
    assert_eq!(read_user_version(&db_path), 1);

    let listed = store
        .list_entries(default_query(NotebookEntryKind::Principle))
        .await
        .unwrap();
    assert_eq!(listed.entries.len(), 1);
    assert_eq!(listed.entries[0].title, "From v1 backup");
    assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
}

#[tokio::test]
async fn mistake_categories_seed_once_and_support_crud_reorder_and_clear_takeaways() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);

    let cats = store
        .list_mistake_categories(default_cat_names())
        .await
        .unwrap();
    assert_eq!(cats.len(), 4);
    assert_eq!(cats[0].name, "Own candidate move missed");

    // Deleting all four defaults does NOT cause them to be re-seeded.
    for cat in &cats {
        store.delete_mistake_category(cat.id.clone()).await.unwrap();
    }
    let after_delete_all = store
        .list_mistake_categories(default_cat_names())
        .await
        .unwrap();
    assert!(after_delete_all.is_empty());

    // Add, rename, case-insensitive duplicate refusal, reorder, and 17th refusal.
    let c1 = store
        .create_mistake_category("Tactics".into())
        .await
        .unwrap();
    assert_eq!(
        store.create_mistake_category("tactics".into()).await,
        Err(NotebookError::InvalidInput)
    );
    let c2 = store
        .create_mistake_category("Time trouble".into())
        .await
        .unwrap();
    assert_eq!(
        store
            .rename_mistake_category(c2.id.clone(), "TACTICS".into())
            .await,
        Err(NotebookError::InvalidInput)
    );
    let c1_renamed = store
        .rename_mistake_category(c1.id.clone(), "Tactical oversight".into())
        .await
        .unwrap();
    assert_eq!(c1_renamed.name, "Tactical oversight");

    let reordered = store
        .reorder_mistake_categories(vec![c2.id.clone(), c1.id.clone()])
        .await
        .unwrap();
    assert_eq!(reordered[0].id, c2.id);
    assert_eq!(reordered[1].id, c1.id);

    // Missing category refused with NotFound.
    assert_eq!(
        store
            .rename_mistake_category("missing-id".into(), "Valid".into())
            .await,
        Err(NotebookError::NotFound)
    );
    assert_eq!(
        store.delete_mistake_category("missing-id".into()).await,
        Err(NotebookError::NotFound)
    );
    assert_eq!(
        store
            .reorder_mistake_categories(vec!["missing-id".into(), c1.id.clone()])
            .await,
        Err(NotebookError::NotFound)
    );

    // Save a game note referencing c1, then delete c1 and verify takeaway keeps text with category cleared.
    let key = sample_analysis_key("aa");
    let mut input = sample_game_note_input(key.clone());
    input.takeaways[0].category_id = Some(c1.id.clone());
    let saved = store
        .save_game_note(input, EditBase::Replace)
        .await
        .unwrap();
    assert_eq!(
        saved.takeaways[0].category_id.as_deref(),
        Some(c1.id.as_str())
    );

    store.delete_mistake_category(c1.id.clone()).await.unwrap();
    let reloaded = store.get_game_note(key).await.unwrap().unwrap();
    assert_eq!(reloaded.takeaways[0].text, "First move takeaway");
    assert_eq!(reloaded.takeaways[0].category_id, None);

    // Fill up to 16 categories and verify 17th is refused with Full.
    for i in 0..15 {
        store
            .create_mistake_category(format!("Category {i}"))
            .await
            .unwrap();
    }
    assert_eq!(
        store.create_mistake_category("Seventeenth".into()).await,
        Err(NotebookError::Full)
    );
}

#[tokio::test]
async fn the_query_for_existing_game_notes_answers_in_order_within_its_bound() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let with_note = sample_analysis_key("0a");
    let without = sample_analysis_key("0b");
    let mut input = sample_game_note_input(with_note.clone());
    input.principle_marks.clear();
    store
        .save_game_note(input, EditBase::Replace)
        .await
        .unwrap();

    assert_eq!(
        store
            .game_notes_exist(vec![without.clone(), with_note.clone(), without.clone()])
            .await,
        Ok(vec![false, true, false])
    );
    assert_eq!(store.game_notes_exist(vec![]).await, Ok(vec![]));
    assert_eq!(
        store
            .game_notes_exist(vec![without.clone(); MAX_GAME_NOTE_EXISTS_KEYS])
            .await
            .map(|answer| answer.len()),
        Ok(MAX_GAME_NOTE_EXISTS_KEYS)
    );
    assert_eq!(
        store
            .game_notes_exist(vec![without; MAX_GAME_NOTE_EXISTS_KEYS + 1])
            .await,
        Err(NotebookError::InvalidInput)
    );
    assert_eq!(
        store.game_notes_exist(vec!["not-a-key".into()]).await,
        Err(NotebookError::InvalidInput)
    );
}

fn import_note(key: &str, category: Option<&str>) -> SaveGameNoteInput {
    let mut input = sample_game_note_input(sample_analysis_key(key));
    input.principle_marks.clear();
    input.conclusion = format!("Imported {key}");
    input.takeaways[0].category_id = category.map(str::to_owned);
    input
}

#[tokio::test]
async fn an_import_save_stores_every_note_as_the_board_does_in_one_transaction() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let categories = store
        .list_mistake_categories(default_cat_names())
        .await
        .unwrap();
    let category = categories[1].id.clone();
    let answer = store
        .save_game_notes(vec![
            import_note("a1", Some(&category)),
            import_note("a2", None),
        ])
        .await
        .unwrap();
    assert_eq!(
        answer,
        GameNotesSaveResult {
            saved: 2,
            left_out: 0
        }
    );

    // Each note reads back exactly as the board's save would have stored it.
    let stored = store
        .get_game_note(sample_analysis_key("a1"))
        .await
        .unwrap()
        .unwrap();
    let board_dir = tempfile::tempdir().unwrap();
    let board = make_store(&board_dir, true, MAX_ENTRIES);
    let board_categories = board
        .list_mistake_categories(default_cat_names())
        .await
        .unwrap();
    let board_input = import_note("a1", Some(&board_categories[1].id));
    let from_board = board
        .save_game_note(board_input, EditBase::Replace)
        .await
        .unwrap();
    assert_eq!(stored.conclusion, from_board.conclusion);
    assert_eq!(stored.mainline_san, from_board.mainline_san);
    assert_eq!(stored.white, from_board.white);
    assert_eq!(stored.takeaways.len(), from_board.takeaways.len());
    assert_eq!(
        stored.takeaways[0].move_label,
        from_board.takeaways[0].move_label
    );
    assert_eq!(
        stored.takeaways[0].category_id.as_deref(),
        Some(category.as_str())
    );
    assert!(stored.principle_marks.is_empty());
}

/// A tracking-sheet proposal for `key`: the game, the sheet's conclusion and takeaways only.
fn sheet_note(key: &str, conclusion: &str, takeaways: &[(Option<u32>, &str)]) -> SaveGameNoteInput {
    let mut input = sample_game_note_input(sample_analysis_key(key));
    input.principle_marks.clear();
    input.conclusion = conclusion.into();
    let start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    input.takeaways = takeaways
        .iter()
        .map(|(moves_before, text)| match moves_before {
            Some(n) => SaveGameNoteTakeawayInput {
                moves_before: Some(*n),
                position_fen: Some(start.into()),
                move_san: Some("e4".into()),
                move_label: Some("1. e4".into()),
                category_id: None,
                text: (*text).into(),
            },
            None => SaveGameNoteTakeawayInput {
                moves_before: None,
                position_fen: None,
                move_san: None,
                move_label: None,
                category_id: None,
                text: (*text).into(),
            },
        })
        .collect();
    input
}

#[tokio::test]
async fn a_sheet_import_creates_fresh_notes_and_merges_into_existing_ones() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let categories = store
        .list_mistake_categories(default_cat_names())
        .await
        .unwrap();
    // The note written at the board: a conclusion, a takeaway with a kind of mistake, a mark.
    let mut board = sample_game_note_input(sample_analysis_key("c1"));
    board.conclusion = "Played too fast.".into();
    board.takeaways[0].category_id = Some(categories[0].id.clone());
    let before = store
        .save_game_note(board, EditBase::Replace)
        .await
        .unwrap();

    let answer = store
        .import_game_notes(vec![
            sheet_note(
                "c1",
                "Zeiteinteilung mittel.\n\nBesser: schneller entscheiden",
                &[
                    (Some(0), "24 min für den Zug"),
                    (None, "Gut: Druck aufgebaut"),
                ],
            ),
            sheet_note("c2", "Eröffnung sehr gut.", &[]),
        ])
        .await
        .unwrap();
    assert_eq!(
        answer,
        GameNotesImportResult {
            created: 1,
            merged: 1,
            unchanged: 0
        }
    );
    let merged = store
        .get_game_note(sample_analysis_key("c1"))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        merged.conclusion,
        "Played too fast.\n\nZeiteinteilung mittel.\n\nBesser: schneller entscheiden"
    );
    assert_eq!(merged.principle_marks, before.principle_marks);
    assert_eq!(merged.created_at, before.created_at);
    assert_eq!(merged.white, before.white);
    assert_eq!(merged.takeaways.len(), 2);
    assert_eq!(
        merged.takeaways[0].text,
        "First move takeaway\n24 min für den Zug"
    );
    assert_eq!(
        merged.takeaways[0].category_id,
        Some(categories[0].id.clone())
    );
    assert_eq!(merged.takeaways[1].moves_before, None);
    assert_eq!(merged.takeaways[1].text, "Gut: Druck aufgebaut");
    let fresh = store
        .get_game_note(sample_analysis_key("c2"))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(fresh.conclusion, "Eröffnung sehr gut.");
    assert!(fresh.principle_marks.is_empty());
}

#[tokio::test]
async fn reading_the_same_sheet_again_changes_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let first = sheet_note("d1", "C1", &[(Some(0), "t"), (None, "whole game")]);
    store.import_game_notes(vec![first.clone()]).await.unwrap();
    let stored = store
        .get_game_note(sample_analysis_key("d1"))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        store.import_game_notes(vec![first]).await,
        Ok(GameNotesImportResult {
            created: 0,
            merged: 0,
            unchanged: 1
        })
    );
    // An earlier save held only the first paragraph: only the new one is added.
    let fuller = sheet_note("d1", "C1\n\nC2", &[(Some(0), "t"), (None, "whole game")]);
    assert_eq!(
        store.import_game_notes(vec![fuller.clone()]).await,
        Ok(GameNotesImportResult {
            created: 0,
            merged: 1,
            unchanged: 0
        })
    );
    let after = store
        .get_game_note(sample_analysis_key("d1"))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(after.conclusion, "C1\n\nC2");
    assert_eq!(after.takeaways.len(), stored.takeaways.len());
    // A whole-game takeaway that a stored whole-game takeaway contains adds nothing.
    assert_eq!(
        store
            .import_game_notes(vec![sheet_note("d1", "C2", &[(None, "game")])])
            .await,
        Ok(GameNotesImportResult {
            created: 0,
            merged: 0,
            unchanged: 1
        })
    );
    assert_eq!(
        store.import_game_notes(vec![fuller]).await,
        Ok(GameNotesImportResult {
            created: 0,
            merged: 0,
            unchanged: 1
        })
    );
}

#[tokio::test]
async fn a_sheet_import_refuses_marks_kinds_and_repeated_keys_and_a_full_notebook_stores_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, 1);
    let mut marked = sheet_note("e1", "c", &[]);
    marked.principle_marks = sample_game_note_input(sample_analysis_key("e1")).principle_marks;
    let mut kind = sheet_note("e1", "c", &[(Some(0), "t")]);
    // Refused before the store is asked, whether or not the kind exists.
    kind.takeaways[0].category_id = Some("c-1".into());
    for inputs in [
        vec![marked],
        vec![kind],
        vec![sheet_note("e1", "a", &[]), sheet_note("e1", "b", &[])],
        Vec::new(),
    ] {
        assert_eq!(
            store.import_game_notes(inputs).await,
            Err(NotebookError::InvalidInput)
        );
    }
    // One note fits; two fresh ones do not, and neither is stored.
    assert_eq!(
        store
            .import_game_notes(vec![sheet_note("e1", "a", &[]), sheet_note("e2", "b", &[])])
            .await,
        Err(NotebookError::Full)
    );
    assert_eq!(
        store.get_game_note(sample_analysis_key("e1")).await,
        Ok(None)
    );
}

#[tokio::test]
async fn an_import_save_never_overwrites_and_counts_what_it_leaves_out() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let mut existing = import_note("b1", None);
    existing.conclusion = "Written at the board".into();
    store
        .save_game_note(existing, EditBase::Replace)
        .await
        .unwrap();

    let answer = store
        .save_game_notes(vec![
            import_note("b1", None),
            import_note("b2", None),
            import_note("b2", None),
        ])
        .await
        .unwrap();
    assert_eq!(
        answer,
        GameNotesSaveResult {
            saved: 1,
            left_out: 2
        }
    );
    let kept = store
        .get_game_note(sample_analysis_key("b1"))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(kept.conclusion, "Written at the board");

    // Every note left out: nothing stored, zero saved.
    assert_eq!(
        store
            .save_game_notes(vec![import_note("b1", None), import_note("b2", None)])
            .await,
        Ok(GameNotesSaveResult {
            saved: 0,
            left_out: 2
        })
    );
}

#[tokio::test]
async fn any_other_refusal_of_an_import_save_stores_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, 2);
    store
        .list_mistake_categories(default_cat_names())
        .await
        .unwrap();
    let count = || async {
        store
            .list_game_notes(GameNoteListQuery {
                include_archived: true,
                search: None,
                category_id: None,
                limit: MAX_GAME_NOTES_PAGE_LIMIT,
                offset: 0,
            })
            .await
            .unwrap()
            .total
    };
    // An unknown kind of mistake.
    assert_eq!(
        store
            .save_game_notes(vec![
                import_note("c1", None),
                import_note("c2", Some("nope"))
            ])
            .await,
        Err(NotebookError::InvalidInput)
    );
    // A note outside the bounds.
    let mut empty = import_note("c3", None);
    empty.conclusion = String::new();
    empty.takeaways.clear();
    assert_eq!(
        store
            .save_game_notes(vec![import_note("c1", None), empty])
            .await,
        Err(NotebookError::InvalidInput)
    );
    // The notebook would pass its capacity (two game notes here).
    assert_eq!(
        store
            .save_game_notes(vec![
                import_note("c1", None),
                import_note("c2", None),
                import_note("c4", None),
            ])
            .await,
        Err(NotebookError::Full)
    );
    assert_eq!(count().await, 0);
    // Empty and oversized saves are refused before the store is touched.
    assert_eq!(
        store.save_game_notes(vec![]).await,
        Err(NotebookError::InvalidInput)
    );
    assert_eq!(
        store
            .save_game_notes(vec![import_note("c1", None); MAX_GAME_NOTES_PER_SAVE + 1])
            .await,
        Err(NotebookError::InvalidInput)
    );
}

#[tokio::test]
async fn game_note_crud_ordering_empty_and_bounds() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, 2);

    let cats = store
        .list_mistake_categories(default_cat_names())
        .await
        .unwrap();

    let key1 = sample_analysis_key("01");
    assert_eq!(store.get_game_note(key1.clone()).await.unwrap(), None);

    // Empty note refused.
    let mut empty = sample_game_note_input(key1.clone());
    empty.conclusion = "   ".into();
    empty.principle_marks.clear();
    empty.takeaways.clear();
    assert_eq!(
        store.save_game_note(empty, EditBase::Replace).await,
        Err(NotebookError::InvalidInput)
    );

    // Unknown category refused.
    let mut bad_cat = sample_game_note_input(key1.clone());
    bad_cat.takeaways[0].category_id = Some("does-not-exist".into());
    assert_eq!(
        store.save_game_note(bad_cat, EditBase::Replace).await,
        Err(NotebookError::InvalidInput)
    );

    // Save with moves_before = None (whole game), 5, and 0 -> returned in order 0, 5, None.
    let mut note = sample_game_note_input(key1.clone());
    note.takeaways = vec![
        SaveGameNoteTakeawayInput {
            moves_before: None,
            position_fen: None,
            move_san: None,
            move_label: None,
            category_id: Some(cats[0].id.clone()),
            text: "Whole game".into(),
        },
        SaveGameNoteTakeawayInput {
            moves_before: Some(5),
            position_fen: Some("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1".into()),
            move_san: Some("Nf3".into()),
            move_label: Some("3... Nf3".into()),
            category_id: None,
            text: "Later move".into(),
        },
        SaveGameNoteTakeawayInput {
            moves_before: Some(0),
            position_fen: Some("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1".into()),
            move_san: Some("e4".into()),
            move_label: Some("1. e4".into()),
            category_id: Some(cats[1].id.clone()),
            text: "First move".into(),
        },
    ];
    let saved = store.save_game_note(note, EditBase::Replace).await.unwrap();
    assert_eq!(saved.takeaways.len(), 3);
    assert_eq!(saved.takeaways[0].moves_before, Some(0));
    assert_eq!(saved.takeaways[1].moves_before, Some(5));
    assert_eq!(saved.takeaways[2].moves_before, None);

    // Update same analysis_key preserves created_at and replaces content.
    let mut updated_input = sample_game_note_input(key1.clone());
    updated_input.mainline_san.clear(); // without mainline (e.g. > 600 moves)
    updated_input.conclusion = "Updated conclusion".into();
    let updated = store
        .save_game_note(updated_input, EditBase::Replace)
        .await
        .unwrap();
    assert_eq!(updated.created_at, saved.created_at);
    assert!(updated.updated_at > saved.updated_at);
    assert!(updated.mainline_san.is_empty());

    // Second note fills max_game_notes = 2; third fails with Full; updating key1 still works.
    let key2 = sample_analysis_key("02");
    store
        .save_game_note(sample_game_note_input(key2.clone()), EditBase::Replace)
        .await
        .unwrap();
    let key3 = sample_analysis_key("03");
    assert_eq!(
        store
            .save_game_note(sample_game_note_input(key3), EditBase::Replace)
            .await,
        Err(NotebookError::Full)
    );
    store
        .save_game_note(sample_game_note_input(key1.clone()), EditBase::Replace)
        .await
        .unwrap();

    // Delete works and second delete returns NotFound.
    store
        .delete_game_note(key1.clone(), EditBase::Replace)
        .await
        .unwrap();
    assert_eq!(store.get_game_note(key1.clone()).await.unwrap(), None);
    assert_eq!(
        store.delete_game_note(key1, EditBase::Replace).await,
        Err(NotebookError::NotFound)
    );
}

#[tokio::test]
async fn game_note_bounds_and_malformed_fields_refused() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let key = sample_analysis_key("ab");

    // Bad analysis key (short / uppercase)
    let mut bad = sample_game_note_input("short".into());
    assert_eq!(
        store.save_game_note(bad, EditBase::Replace).await,
        Err(NotebookError::InvalidInput)
    );
    bad = sample_game_note_input("AB".repeat(32));
    assert_eq!(
        store.save_game_note(bad, EditBase::Replace).await,
        Err(NotebookError::InvalidInput)
    );

    // Conclusion > 4 KiB
    bad = sample_game_note_input(key.clone());
    bad.conclusion = "x".repeat(MAX_CONCLUSION_BYTES + 1);
    assert_eq!(
        store.save_game_note(bad, EditBase::Replace).await,
        Err(NotebookError::InvalidInput)
    );

    // > 30 takeaways
    bad = sample_game_note_input(key.clone());
    bad.takeaways = (0..=MAX_TAKEAWAYS_PER_NOTE)
        .map(|i| SaveGameNoteTakeawayInput {
            moves_before: None,
            position_fen: None,
            move_san: None,
            move_label: None,
            category_id: None,
            text: format!("T{i}"),
        })
        .collect();
    assert_eq!(
        store.save_game_note(bad, EditBase::Replace).await,
        Err(NotebookError::InvalidInput)
    );

    // Takeaway text > 1 KiB
    bad = sample_game_note_input(key.clone());
    bad.takeaways[0].text = "x".repeat(MAX_TAKEAWAY_TEXT_BYTES + 1);
    assert_eq!(
        store.save_game_note(bad, EditBase::Replace).await,
        Err(NotebookError::InvalidInput)
    );

    // > 10 principle marks
    bad = sample_game_note_input(key.clone());
    bad.principle_marks = (0..=MAX_PRINCIPLE_MARKS_PER_NOTE)
        .map(|i| GameNotePrincipleMark {
            principle_id: format!("p-{i}"),
            principle_title: "Title".into(),
            kept: true,
        })
        .collect();
    assert_eq!(
        store.save_game_note(bad, EditBase::Replace).await,
        Err(NotebookError::InvalidInput)
    );

    // Meta > 200 chars
    bad = sample_game_note_input(key.clone());
    bad.white = "a".repeat(MAX_GAME_META_CHARS + 1);
    assert_eq!(
        store.save_game_note(bad, EditBase::Replace).await,
        Err(NotebookError::InvalidInput)
    );

    // Position > 128 chars or non-ASCII
    bad = sample_game_note_input(key.clone());
    bad.start_fen = "a".repeat(MAX_POSITION_FEN_CHARS + 1);
    assert_eq!(
        store.save_game_note(bad, EditBase::Replace).await,
        Err(NotebookError::InvalidInput)
    );
    bad = sample_game_note_input(key.clone());
    bad.start_fen = "rnbqkbnr/é".into();
    assert_eq!(
        store.save_game_note(bad, EditBase::Replace).await,
        Err(NotebookError::InvalidInput)
    );

    // Mainline > 600 moves or malformed move
    bad = sample_game_note_input(key.clone());
    bad.mainline_san = vec!["e4".into(); MAX_GAME_MAINLINE_MOVES + 1];
    assert_eq!(
        store.save_game_note(bad, EditBase::Replace).await,
        Err(NotebookError::InvalidInput)
    );
    bad = sample_game_note_input(key.clone());
    bad.mainline_san = vec!["bad move".into()];
    assert_eq!(
        store.save_game_note(bad, EditBase::Replace).await,
        Err(NotebookError::InvalidInput)
    );

    // moves_before > 5,000 or label > 16 chars
    bad = sample_game_note_input(key.clone());
    bad.takeaways[0].moves_before = Some(MAX_TAKEAWAY_MOVES_BEFORE + 1);
    assert_eq!(
        store.save_game_note(bad, EditBase::Replace).await,
        Err(NotebookError::InvalidInput)
    );
    bad = sample_game_note_input(key.clone());
    bad.takeaways[0].move_label = Some("1".repeat(MAX_MOVE_LABEL_CHARS + 1));
    assert_eq!(
        store.save_game_note(bad, EditBase::Replace).await,
        Err(NotebookError::InvalidInput)
    );

    // moves_before = None with position_fen = Some refused
    bad = sample_game_note_input(key.clone());
    bad.takeaways[0].moves_before = None;
    assert_eq!(
        store.save_game_note(bad, EditBase::Replace).await,
        Err(NotebookError::InvalidInput)
    );

    // Invalid date keys refused via review_cache::is_valid_date_key (F4)
    for bad_date_key in ["00009999", "20260015"] {
        bad = sample_game_note_input(key.clone());
        bad.date_key = Some(bad_date_key.into());
        assert_eq!(
            store.save_game_note(bad, EditBase::Replace).await,
            Err(NotebookError::InvalidInput),
            "expected invalid date_key {bad_date_key} to be refused"
        );
    }

    // Category name empty, > 64 chars, control chars; empty default list on first unseeded open (F12)
    assert_eq!(
        store.list_mistake_categories(Vec::new()).await,
        Err(NotebookError::InvalidInput)
    );
    for bad_cat_name in [
        "".to_owned(),
        "   ".to_owned(),
        "x".repeat(MAX_CATEGORY_NAME_CHARS + 1),
        "Line\nbreak".to_owned(),
    ] {
        assert_eq!(
            store.create_mistake_category(bad_cat_name).await,
            Err(NotebookError::InvalidInput)
        );
    }

    // Empty and whitespace-only takeaway text refused (F12)
    for bad_text in ["", "   \t  "] {
        bad = sample_game_note_input(key.clone());
        bad.takeaways[0].text = bad_text.into();
        assert_eq!(
            store.save_game_note(bad, EditBase::Replace).await,
            Err(NotebookError::InvalidInput)
        );
    }

    // Move SAN over 12 chars refused in mainline and takeaway (F12)
    let long_move = "a".repeat(MAX_LINE_MOVE_CHARS + 1);
    bad = sample_game_note_input(key.clone());
    bad.mainline_san = vec![long_move.clone()];
    assert_eq!(
        store.save_game_note(bad, EditBase::Replace).await,
        Err(NotebookError::InvalidInput)
    );
    bad = sample_game_note_input(key.clone());
    bad.takeaways[0].move_san = Some(long_move);
    assert_eq!(
        store.save_game_note(bad, EditBase::Replace).await,
        Err(NotebookError::InvalidInput)
    );

    // Principle mark title over 200 chars is cut to 200 chars (G1, F12)
    let mut cut_title_input = sample_game_note_input(key);
    let long_title = format!("{}TAIL", "P".repeat(MAX_TITLE_CHARS));
    cut_title_input.principle_marks[0].principle_title = long_title;
    let saved = store
        .save_game_note(cut_title_input, EditBase::Replace)
        .await
        .unwrap();
    assert_eq!(
        saved.principle_marks[0].principle_title.chars().count(),
        MAX_TITLE_CHARS
    );
    assert_eq!(
        saved.principle_marks[0].principle_title,
        "P".repeat(MAX_TITLE_CHARS)
    );
}

#[tokio::test]
async fn list_game_notes_pages_orders_and_searches() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);

    // Bounds on limit and search
    assert_eq!(
        store
            .list_game_notes(GameNoteListQuery {
                include_archived: false,
                search: None,
                category_id: None,
                limit: 0,
                offset: 0,
            })
            .await,
        Err(NotebookError::InvalidInput)
    );
    assert_eq!(
        store
            .list_game_notes(GameNoteListQuery {
                include_archived: false,
                search: None,
                category_id: None,
                limit: MAX_GAME_NOTES_PAGE_LIMIT + 1,
                offset: 0,
            })
            .await,
        Err(NotebookError::InvalidInput)
    );
    assert_eq!(
        store
            .list_game_notes(GameNoteListQuery {
                include_archived: false,
                search: Some("a".repeat(MAX_SEARCH_CHARS + 1)),
                category_id: None,
                limit: 10,
                offset: 0,
            })
            .await,
        Err(NotebookError::InvalidInput)
    );

    let key_old = sample_analysis_key("11");
    let key_new = sample_analysis_key("22");
    let key_same_date_newer = sample_analysis_key("33");
    let key_nodate = sample_analysis_key("44");

    let mut old_note = sample_game_note_input(key_old.clone());
    old_note.white = "Alice".into();
    old_note.black = "Bob".into();
    old_note.date = "2026.10.01".into();
    old_note.date_key = Some("20261001".into());
    old_note.conclusion = "Endgame technique".into();
    store
        .save_game_note(old_note, EditBase::Replace)
        .await
        .unwrap();

    let mut new_note = sample_game_note_input(key_new.clone());
    new_note.white = "Felix".into();
    new_note.black = "Elena".into();
    new_note.date = "2026.11.20".into();
    new_note.date_key = Some("20261120".into());
    new_note.conclusion = "Solid opening".into();
    new_note.takeaways[0].text = "Missed rook lift".into();
    store
        .save_game_note(new_note, EditBase::Replace)
        .await
        .unwrap();

    let mut same_date = sample_game_note_input(key_same_date_newer.clone());
    same_date.white = "Felix".into();
    same_date.black = "Marcus".into();
    same_date.date = "2026.11.20".into();
    same_date.date_key = Some("20261120".into());
    same_date.conclusion = "Time trouble".into();
    store
        .save_game_note(same_date, EditBase::Replace)
        .await
        .unwrap();

    let mut nodate = sample_game_note_input(key_nodate.clone());
    nodate.white = "Clara".into();
    nodate.black = "David".into();
    nodate.date = "".into();
    nodate.date_key = None;
    nodate.conclusion = "Undated blitz".into();
    store
        .save_game_note(nodate, EditBase::Replace)
        .await
        .unwrap();

    // Page 1 of size 2: newest date first, then updated_at desc, undated last
    let page1 = store
        .list_game_notes(GameNoteListQuery {
            include_archived: false,
            search: None,
            category_id: None,
            limit: 2,
            offset: 0,
        })
        .await
        .unwrap();
    assert_eq!(page1.total, 4);
    assert_eq!(page1.counts.game_notes, 4);
    assert_eq!(
        page1
            .notes
            .iter()
            .map(|n| n.analysis_key.as_str())
            .collect::<Vec<_>>(),
        vec![key_same_date_newer.as_str(), key_new.as_str()]
    );

    // Page 2 of size 2: older dated note, then undated note last
    let page2 = store
        .list_game_notes(GameNoteListQuery {
            include_archived: false,
            search: None,
            category_id: None,
            limit: 2,
            offset: 2,
        })
        .await
        .unwrap();
    assert_eq!(page2.total, 4);
    assert_eq!(
        page2
            .notes
            .iter()
            .map(|n| n.analysis_key.as_str())
            .collect::<Vec<_>>(),
        vec![key_old.as_str(), key_nodate.as_str()]
    );

    // Search matches player name, conclusion, and takeaway text case-insensitively
    let by_name = store
        .list_game_notes(GameNoteListQuery {
            include_archived: false,
            search: Some("ALICE".into()),
            category_id: None,
            limit: 50,
            offset: 0,
        })
        .await
        .unwrap();
    assert_eq!(by_name.total, 1);
    assert_eq!(by_name.notes[0].analysis_key, key_old);

    let by_takeaway = store
        .list_game_notes(GameNoteListQuery {
            include_archived: false,
            search: Some("ROOK LIFT".into()),
            category_id: None,
            limit: 50,
            offset: 0,
        })
        .await
        .unwrap();
    assert_eq!(by_takeaway.total, 1);
    assert_eq!(by_takeaway.notes[0].analysis_key, key_new);

    // K2: GameNoteListResult returns current mistake categories in sort order
    store
        .list_mistake_categories(vec!["Calculation".into(), "Evaluation".into()])
        .await
        .unwrap();
    let with_cats = store
        .list_game_notes(GameNoteListQuery {
            include_archived: false,
            search: None,
            category_id: None,
            limit: 50,
            offset: 0,
        })
        .await
        .unwrap();
    assert_eq!(
        with_cats
            .categories
            .iter()
            .map(|c| (c.name.as_str(), c.sort_order))
            .collect::<Vec<_>>(),
        vec![("Calculation", 0), ("Evaluation", 1)]
    );
}

#[tokio::test]
async fn list_game_notes_filters_by_kind_of_mistake() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let cats = store
        .list_mistake_categories(vec!["Calculation".into(), "Evaluation".into()])
        .await
        .unwrap();
    let (cat_calc, cat_eval) = (cats[0].id.clone(), cats[1].id.clone());

    let takeaway = |category: &str, text: &str| SaveGameNoteTakeawayInput {
        moves_before: None,
        position_fen: None,
        move_san: None,
        move_label: None,
        category_id: Some(category.to_owned()),
        text: text.into(),
    };
    let key_calc = sample_analysis_key("51");
    let key_both = sample_analysis_key("52");
    let key_eval = sample_analysis_key("53");
    for (key, white, day, takeaways) in [
        (&key_calc, "Anna", "01", vec![takeaway(&cat_calc, "calc")]),
        (
            &key_both,
            "Berta",
            "02",
            vec![takeaway(&cat_calc, "calc"), takeaway(&cat_eval, "eval")],
        ),
        (&key_eval, "Anna", "03", vec![takeaway(&cat_eval, "eval")]),
    ] {
        let mut input = sample_game_note_input(key.clone());
        input.white = white.into();
        input.date = format!("2026.11.{day}");
        input.date_key = Some(format!("202611{day}"));
        input.takeaways = takeaways;
        store
            .save_game_note(input, EditBase::Replace)
            .await
            .unwrap();
    }

    let query = |search: Option<&str>, category_id: Option<&str>| GameNoteListQuery {
        include_archived: false,
        search: search.map(str::to_owned),
        category_id: category_id.map(str::to_owned),
        limit: 50,
        offset: 0,
    };
    let keys = |result: &GameNoteListResult| {
        result
            .notes
            .iter()
            .map(|n| n.analysis_key.clone())
            .collect::<Vec<_>>()
    };

    // The kind filter narrows the list and its total; the tab count stays the search's.
    let calc = store
        .list_game_notes(query(None, Some(&cat_calc)))
        .await
        .unwrap();
    assert_eq!(keys(&calc), vec![key_both.clone(), key_calc.clone()]);
    assert_eq!(calc.total, 2);
    assert_eq!(calc.counts.game_notes, 3);

    // Search and kind filter combine.
    let anna_eval = store
        .list_game_notes(query(Some("anna"), Some(&cat_eval)))
        .await
        .unwrap();
    assert_eq!(keys(&anna_eval), vec![key_eval.clone()]);
    assert_eq!(anna_eval.total, 1);
    assert_eq!(anna_eval.counts.game_notes, 2);

    // A kind no takeaway carries lists nothing; a malformed id is refused.
    let none = store
        .list_game_notes(query(None, Some("no-such-kind")))
        .await
        .unwrap();
    assert!(none.notes.is_empty());
    assert_eq!(none.total, 0);
    assert_eq!(
        store.list_game_notes(query(None, Some(""))).await,
        Err(NotebookError::InvalidInput)
    );
}

#[tokio::test]
async fn mistake_tally_windows_more_than_30_notes_and_removed_category() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);

    let cats = store
        .list_mistake_categories(vec!["Calculation".into(), "Evaluation".into()])
        .await
        .unwrap();
    let cat_calc = cats[0].id.clone();
    let cat_eval = cats[1].id.clone();

    // Save 35 game notes ordered by date_key 20260101..=20260135 (using day offsets).
    // Newest 10 (indices 25..35): 2 calc each, 1 eval on even index, 0 uncategorized
    // Middle 20 (indices 5..25): 1 calc each, 1 uncategorized each
    // Oldest 5 (indices 0..5): 3 eval each
    for i in 0u32..35 {
        let key = format!("{:064x}", i + 1);
        let mut input = sample_game_note_input(key);
        input.white = format!("Player{i}");
        input.black = "Opponent".into();
        let month = 1 + (i / 28);
        let day = 1 + (i % 28);
        input.date = format!("2026.{month:02}.{day:02}");
        input.date_key = Some(format!("2026{month:02}{day:02}"));
        input.principle_marks.clear();
        input.takeaways.clear();
        if i >= 25 {
            for _ in 0..2 {
                input.takeaways.push(SaveGameNoteTakeawayInput {
                    moves_before: None,
                    position_fen: None,
                    move_san: None,
                    move_label: None,
                    category_id: Some(cat_calc.clone()),
                    text: "calc".into(),
                });
            }
            if i % 2 == 0 {
                input.takeaways.push(SaveGameNoteTakeawayInput {
                    moves_before: None,
                    position_fen: None,
                    move_san: None,
                    move_label: None,
                    category_id: Some(cat_eval.clone()),
                    text: "eval".into(),
                });
            }
        } else if i >= 5 {
            input.takeaways.push(SaveGameNoteTakeawayInput {
                moves_before: None,
                position_fen: None,
                move_san: None,
                move_label: None,
                category_id: Some(cat_calc.clone()),
                text: "calc".into(),
            });
            input.takeaways.push(SaveGameNoteTakeawayInput {
                moves_before: None,
                position_fen: None,
                move_san: None,
                move_label: None,
                category_id: None,
                text: "uncat".into(),
            });
        } else {
            for _ in 0..3 {
                input.takeaways.push(SaveGameNoteTakeawayInput {
                    moves_before: None,
                    position_fen: None,
                    move_san: None,
                    move_label: None,
                    category_id: Some(cat_eval.clone()),
                    text: "eval".into(),
                });
            }
        }
        store
            .save_game_note(input, EditBase::Replace)
            .await
            .unwrap();
    }

    // Last 10: 10 notes (25..35), 20 calc, 5 eval (26,28,30,32,34), 0 uncategorized
    let t10 = store
        .mistake_tally(MistakeTallyWindow::Last10, Vec::new())
        .await
        .unwrap();
    assert_eq!(t10.total_notes_in_window, 10);
    assert_eq!(t10.rows.len(), 10);
    assert_eq!(t10.category_totals, vec![20, 5]);
    assert_eq!(t10.uncategorized_total, 0);
    // J9: assert per-row analysis_key, category_counts, and uncategorized_count for newest rows
    assert_eq!(t10.rows[0].analysis_key, format!("{:064x}", 35));
    assert_eq!(t10.rows[0].category_counts, vec![2, 1]);
    assert_eq!(t10.rows[0].uncategorized_count, 0);
    assert_eq!(t10.rows[1].analysis_key, format!("{:064x}", 34));
    assert_eq!(t10.rows[1].category_counts, vec![2, 0]);
    assert_eq!(t10.rows[1].uncategorized_count, 0);
    assert_eq!(t10.rows[9].analysis_key, format!("{:064x}", 26));
    assert_eq!(t10.rows[9].category_counts, vec![2, 0]);
    assert_eq!(t10.rows[9].uncategorized_count, 0);

    // Last 30: 30 notes (5..35), 20+20=40 calc, 5 eval, 20 uncategorized
    let t30 = store
        .mistake_tally(MistakeTallyWindow::Last30, Vec::new())
        .await
        .unwrap();
    assert_eq!(t30.total_notes_in_window, 30);
    assert_eq!(t30.rows.len(), 30);
    assert_eq!(t30.category_totals, vec![40, 5]);
    assert_eq!(t30.uncategorized_total, 20);
    assert_eq!(t30.rows[0].analysis_key, format!("{:064x}", 35));
    assert_eq!(t30.rows[10].analysis_key, format!("{:064x}", 25));
    assert_eq!(t30.rows[10].category_counts, vec![1, 0]);
    assert_eq!(t30.rows[10].uncategorized_count, 1);
    assert_eq!(t30.rows[29].analysis_key, format!("{:064x}", 6));
    assert_eq!(t30.rows[29].category_counts, vec![1, 0]);
    assert_eq!(t30.rows[29].uncategorized_count, 1);

    // All: 35 notes in window, sums over all 35 (40 calc, 5+15=20 eval, 20 uncategorized),
    // and rows are strictly the newest 30 (indices 34 down to 5, keys 35 down to 6).
    let tall = store
        .mistake_tally(MistakeTallyWindow::All, Vec::new())
        .await
        .unwrap();
    assert_eq!(tall.total_notes_in_window, 35);
    assert_eq!(tall.rows.len(), 30);
    assert_eq!(tall.category_totals, vec![40, 20]);
    assert_eq!(tall.uncategorized_total, 20);
    assert_eq!(tall.rows[0].analysis_key, format!("{:064x}", 35));
    assert_eq!(tall.rows[0].category_counts, vec![2, 1]);
    assert_eq!(tall.rows[29].analysis_key, format!("{:064x}", 6));
    assert_eq!(tall.rows[29].category_counts, vec![1, 0]);
    assert_eq!(tall.rows[29].uncategorized_count, 1);
    assert!(tall
        .rows
        .iter()
        .all(|r| r.analysis_key != format!("{:064x}", 1)));

    // Removing Evaluation removes its column and moves its 20 takeaways to uncategorized
    store.delete_mistake_category(cat_eval).await.unwrap();
    let after_del = store
        .mistake_tally(MistakeTallyWindow::All, Vec::new())
        .await
        .unwrap();
    assert_eq!(after_del.categories.len(), 1);
    assert_eq!(after_del.categories[0].name, "Calculation");
    assert_eq!(after_del.category_totals, vec![40]);
    assert_eq!(after_del.uncategorized_total, 40);
}

#[tokio::test]
async fn principle_counts_uses_newest_ten_marking_notes_and_handles_deleted_principle() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);

    let p_active = store
        .create_entry(CreateNotebookEntryInput {
            kind: NotebookEntryKind::Principle,
            title: "Check candidate moves".into(),
            body: "".into(),
            group: None,
            source: None,
            in_focus: true,
            position_fen: None,
            orientation: None,
            line_san: vec![],
            picture_id: None,
            when_to_use: None,

            ..Default::default()
        })
        .await
        .unwrap();

    let p_deleted = store
        .create_entry(CreateNotebookEntryInput {
            kind: NotebookEntryKind::Principle,
            title: "Old principle".into(),
            body: "".into(),
            group: None,
            source: None,
            in_focus: true,
            position_fen: None,
            orientation: None,
            line_san: vec![],
            picture_id: None,
            when_to_use: None,

            ..Default::default()
        })
        .await
        .unwrap();

    // Create 15 notes:
    // Notes 1..=12 mark p_active (notes 1..=2 broken, notes 3..=12: 7 kept + 3 broken),
    // with 3 non-marking notes interleaved (indices 100, 101, 102 with dates in between).
    // Newest 10 marking notes for p_active should be notes 3..=12 -> 7 kept of 10 rated.
    for i in 1u32..=12 {
        let key = format!("{:064x}", i);
        let mut input = sample_game_note_input(key);
        input.date = format!("2026.11.{i:02}");
        input.date_key = Some(format!("202611{i:02}"));
        let kept = i >= 6; // among 3..=12: 6,7,8,9,10,11,12 = 7 kept; 3,4,5 = 3 broken
        input.principle_marks = vec![GameNotePrincipleMark {
            principle_id: p_active.id.clone(),
            principle_title: p_active.title.clone(),
            kept,
        }];
        if i <= 3 {
            input.principle_marks.push(GameNotePrincipleMark {
                principle_id: p_deleted.id.clone(),
                principle_title: p_deleted.title.clone(),
                kept: i != 2, // 2 kept of 3 rated
            });
        }
        store
            .save_game_note(input, EditBase::Replace)
            .await
            .unwrap();
    }

    // Interleave 3 notes that do NOT mark p_active (newer dates)
    for j in 13u32..=15 {
        let key = format!("{:064x}", j);
        let mut input = sample_game_note_input(key);
        input.date = format!("2026.11.{j:02}");
        input.date_key = Some(format!("202611{j:02}"));
        input.principle_marks.clear();
        store
            .save_game_note(input, EditBase::Replace)
            .await
            .unwrap();
    }

    // Delete p_deleted from Entries; marks outlive the principle
    store.delete_entry(p_deleted.id.clone()).await.unwrap();

    let counts = store
        .principle_counts(
            vec![
                p_active.id.clone(),
                p_deleted.id.clone(),
                "unmarked-id".into(),
            ],
            vec![],
        )
        .await
        .unwrap();

    assert_eq!(
        counts,
        vec![
            PrincipleFocusCount {
                principle_id: p_active.id.clone(),
                kept: 7,
                rated: 10,
            },
            PrincipleFocusCount {
                principle_id: p_deleted.id,
                kept: 2,
                rated: 3,
            },
        ]
    );

    // J12: empty list, duplicate ids (deduplicated), invalid id, and > MAX_PAGE_LIMIT ids
    assert_eq!(
        store.principle_counts(vec![], vec![]).await.unwrap(),
        vec![]
    );
    assert_eq!(
        store
            .principle_counts(vec![p_active.id.clone(), p_active.id.clone()], vec![])
            .await
            .unwrap(),
        vec![PrincipleFocusCount {
            principle_id: p_active.id,
            kept: 7,
            rated: 10,
        }]
    );
    assert_eq!(
        store.principle_counts(vec!["".into()], vec![]).await,
        Err(NotebookError::InvalidInput)
    );
    assert_eq!(
        store.principle_counts(vec!["bad\nid".into()], vec![]).await,
        Err(NotebookError::InvalidInput)
    );
    let too_many: Vec<String> = (0..=(MAX_PAGE_LIMIT as usize))
        .map(|i| format!("p-{i}"))
        .collect();
    assert_eq!(
        store.principle_counts(too_many, vec![]).await,
        Err(NotebookError::InvalidInput)
    );
}

#[tokio::test]
async fn export_markdown_includes_game_notes_after_entries() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);

    let cats = store
        .list_mistake_categories(vec!["Calculation error".into()])
        .await
        .unwrap();

    store
        .create_entry(CreateNotebookEntryInput {
            kind: NotebookEntryKind::Principle,
            title: "Activate pieces".into(),
            body: "Develop before attacking.".into(),
            group: None,
            source: None,
            in_focus: true,
            position_fen: None,
            orientation: None,
            line_san: vec![],
            picture_id: None,
            when_to_use: None,

            ..Default::default()
        })
        .await
        .unwrap();

    let key = sample_analysis_key("cd");
    let mut input = sample_game_note_input(key);
    input.white = "Felix".into();
    input.black = "Elena".into();
    input.date = "2026.11.28".into();
    input.date_key = Some("20261128".into());
    input.result = "1-0".into();
    input.event = "Club Rapid".into();
    input.conclusion = "Good endgame conversion.".into();
    input.principle_marks = vec![GameNotePrincipleMark {
        principle_id: "p-1".into(),
        principle_title: "Activate pieces".into(),
        kept: true,
    }];
    input.takeaways = vec![SaveGameNoteTakeawayInput {
        moves_before: Some(0),
        position_fen: Some("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1".into()),
        move_san: Some("e4".into()),
        move_label: Some("1. e4".into()),
        category_id: Some(cats[0].id.clone()),
        text: "Missed central break".into(),
    }];
    store
        .save_game_note(input, EditBase::Replace)
        .await
        .unwrap();

    let md = store.export_markdown().await.unwrap();
    let entries_pos = md.find("## Principles").expect("entries section");
    let game_notes_pos = md.find("## Game notes").expect("game notes section");
    assert!(game_notes_pos > entries_pos);
    assert!(md.contains("### Felix – Elena"));
    assert!(md.contains("Good endgame conversion."));
    assert!(md.contains("- Activate pieces: Kept"));
    assert!(md.contains("**1. e4** [Calculation error]: Missed central break"));
    assert!(
        md.contains("Position (FEN): `rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1`")
    );
}

#[tokio::test]
async fn list_game_notes_respects_include_archived_for_kind_counts() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);

    let active = store
        .create_entry(CreateNotebookEntryInput {
            kind: NotebookEntryKind::Principle,
            title: "Active principle".into(),
            body: String::new(),
            group: None,
            source: None,
            in_focus: false,
            position_fen: None,
            orientation: None,
            line_san: vec![],
            picture_id: None,
            when_to_use: None,

            ..Default::default()
        })
        .await
        .unwrap();
    let archived = store
        .create_entry(CreateNotebookEntryInput {
            kind: NotebookEntryKind::Principle,
            title: "Archived principle".into(),
            body: String::new(),
            group: None,
            source: None,
            in_focus: false,
            position_fen: None,
            orientation: None,
            line_san: vec![],
            picture_id: None,
            when_to_use: None,

            ..Default::default()
        })
        .await
        .unwrap();
    store.set_entry_archived(archived.id, true).await.unwrap();
    let _ = active;

    store
        .save_game_note(
            sample_game_note_input(sample_analysis_key("aa")),
            EditBase::Replace,
        )
        .await
        .unwrap();

    let without_archived = store
        .list_game_notes(GameNoteListQuery {
            include_archived: false,
            search: None,
            category_id: None,
            limit: 50,
            offset: 0,
        })
        .await
        .unwrap();
    assert_eq!(without_archived.counts.principles, 1);
    assert_eq!(without_archived.counts.game_notes, 1);
    assert_eq!(without_archived.total, 1);

    let with_archived = store
        .list_game_notes(GameNoteListQuery {
            include_archived: true,
            search: None,
            category_id: None,
            limit: 50,
            offset: 0,
        })
        .await
        .unwrap();
    assert_eq!(with_archived.counts.principles, 2);
    assert_eq!(with_archived.counts.game_notes, 1);
    assert_eq!(with_archived.total, 1);
}

#[tokio::test]
async fn rename_category_keeps_id_takeaways_and_tally_counts() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);

    let cats = store
        .list_mistake_categories(vec!["Calculation error".into(), "Evaluation error".into()])
        .await
        .unwrap();
    let calc_id = cats[0].id.clone();

    let key = sample_analysis_key("ee");
    let mut input = sample_game_note_input(key.clone());
    input.takeaways = vec![
        SaveGameNoteTakeawayInput {
            moves_before: Some(0),
            position_fen: Some("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1".into()),
            move_san: Some("e4".into()),
            move_label: Some("1. e4".into()),
            category_id: Some(calc_id.clone()),
            text: "First calculation miss".into(),
        },
        SaveGameNoteTakeawayInput {
            moves_before: None,
            position_fen: None,
            move_san: None,
            move_label: None,
            category_id: Some(calc_id.clone()),
            text: "Second calculation miss".into(),
        },
    ];
    store
        .save_game_note(input, EditBase::Replace)
        .await
        .unwrap();

    let tally_before = store
        .mistake_tally(MistakeTallyWindow::All, Vec::new())
        .await
        .unwrap();
    assert_eq!(tally_before.category_totals, vec![2, 0]);
    assert_eq!(tally_before.rows[0].category_counts, vec![2, 0]);

    let renamed = store
        .rename_mistake_category(calc_id.clone(), "Tactical miscalculation".into())
        .await
        .unwrap();
    assert_eq!(renamed.id, calc_id);
    assert_eq!(renamed.name, "Tactical miscalculation");

    let note = store.get_game_note(key).await.unwrap().unwrap();
    assert_eq!(note.takeaways.len(), 2);
    assert_eq!(
        note.takeaways[0].category_id.as_deref(),
        Some(calc_id.as_str())
    );
    assert_eq!(
        note.takeaways[1].category_id.as_deref(),
        Some(calc_id.as_str())
    );

    let tally_after = store
        .mistake_tally(MistakeTallyWindow::All, Vec::new())
        .await
        .unwrap();
    assert_eq!(tally_after.categories[0].id, calc_id);
    assert_eq!(tally_after.categories[0].name, "Tactical miscalculation");
    assert_eq!(tally_after.category_totals, vec![2, 0]);
    assert_eq!(tally_after.rows[0].category_counts, vec![2, 0]);
}

// -----------------------------------------------------------------------
// Step 2c Phase 1 tests: v3 migration, calendar date, plan, areas, materials
// -----------------------------------------------------------------------

fn create_v2_notebook_with_entry_and_game_note(
    dir: &tempfile::TempDir,
    entry_title: &str,
    analysis_key: &str,
) -> std::path::PathBuf {
    let coach_dir = dir.path().join("coach");
    fs::create_dir_all(&coach_dir).unwrap();
    let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
    let conn = Connection::open(&db_path).unwrap();
    conn.execute_batch(&notebook_schema_sql(2)).unwrap();
    conn.execute(
        "INSERT INTO Entries ( \
            Id, Kind, Title, Body, GroupName, Source, InFocus, Archived, \
            PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt \
         ) VALUES ('p-v2', 'principle', ?1, 'Body v2', NULL, NULL, 0, 0, NULL, NULL, NULL, ?2, 1000, 1000)",
        params![entry_title, entry_title.to_lowercase()],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO GameNotes ( \
            AnalysisKey, White, Black, Date, DateKey, Result, Event, MainlinePlies, \
            StartFen, Orientation, MainlineSan, Conclusion, SearchText, CreatedAt, UpdatedAt \
         ) VALUES (?1, 'Alice', 'Bob', '2026.11.20', '20261120', '1-0', 'Club', 2, \
            'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', 'white', 'e4 e5', \
            'Good endgame', 'alice bob good endgame', 2000, 2000)",
        [analysis_key],
    )
    .unwrap();
    db_path
}

#[tokio::test]
async fn v2_notebook_migrates_to_v3_with_backup_and_preserves_entries_and_game_notes() {
    let dir = tempfile::tempdir().unwrap();
    let key = format!("{:064x}", 99);
    let db_path = create_v2_notebook_with_entry_and_game_note(&dir, "Keep v2 entry", &key);

    let backups_dir = dir.path().join("coach").join(BACKUPS_DIR_NAME);
    fs::create_dir_all(&backups_dir).unwrap();
    let tmp_path = backups_dir.join(migration_tmp_name(3));
    fs::write(&tmp_path, b"stale v3 tmp").unwrap();

    let store = make_store(&dir, true, MAX_ENTRIES);
    let listed = store
        .list_entries(default_query(NotebookEntryKind::Principle))
        .await
        .unwrap();
    assert_eq!(listed.entries.len(), 1);
    assert_eq!(listed.entries[0].title, "Keep v2 entry");
    let note = store.get_game_note(key).await.unwrap().unwrap();
    assert_eq!(note.conclusion, "Good endgame");
    assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);

    let backup_path = backups_dir.join(migration_backup_name(3));
    assert!(backup_path.exists());
    assert!(!tmp_path.exists());
    assert_eq!(read_user_version(&backup_path), 2);

    // Existing migration backup is kept on a subsequent v2 open (never overwritten).
    store.shutdown().await;
    fs::write(&backup_path, b"sentinel-v3-keep").unwrap();
    fs::remove_file(&db_path).unwrap();
    create_v2_notebook_with_entry_and_game_note(&dir, "Second v2", &format!("{:064x}", 100));
    let store2 = make_store(&dir, true, MAX_ENTRIES);
    let listed2 = store2
        .list_entries(default_query(NotebookEntryKind::Principle))
        .await
        .unwrap();
    assert_eq!(listed2.entries[0].title, "Second v2");
    assert_eq!(fs::read(&backup_path).unwrap(), b"sentinel-v3-keep");
}

#[tokio::test]
async fn v1_notebook_migrates_through_v2_to_v3_with_both_backups() {
    let dir = tempfile::tempdir().unwrap();
    let db_path = create_v1_notebook_with_entry(&dir, "From v1 to v3");
    let store = make_store(&dir, true, MAX_ENTRIES);

    let listed = store
        .list_entries(default_query(NotebookEntryKind::Principle))
        .await
        .unwrap();
    assert_eq!(listed.entries.len(), 1);
    assert_eq!(listed.entries[0].title, "From v1 to v3");
    assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);

    let backups_dir = dir.path().join("coach").join(BACKUPS_DIR_NAME);
    let v2_bak = backups_dir.join(migration_backup_name(2));
    let v3_bak = backups_dir.join(migration_backup_name(3));
    assert!(v2_bak.exists());
    assert!(v3_bak.exists());
    assert_eq!(read_user_version(&v2_bak), 1);
    assert_eq!(read_user_version(&v3_bak), 2);
}

#[tokio::test]
async fn v2_to_v3_migration_faults_leave_v2_untouched_or_cancelled() {
    for fault in [
        MigrationFault::FailBackupCopy,
        MigrationFault::FailBackupRename,
    ] {
        let dir = tempfile::tempdir().unwrap();
        let db_path =
            create_v2_notebook_with_entry_and_game_note(&dir, "Keep v2", &format!("{:064x}", 101));
        let store = make_store(&dir, true, MAX_ENTRIES);
        store.set_migration_fault(Some(fault));
        assert_eq!(
            store.get_training_plan().await,
            Err(NotebookError::Unavailable)
        );
        assert_eq!(read_user_version(&db_path), 2);
        let backups_dir = dir.path().join("coach").join(BACKUPS_DIR_NAME);
        assert!(!backups_dir.join(migration_backup_name(3)).exists());
        assert!(!backups_dir.join(migration_tmp_name(3)).exists());
    }

    // SQL failure rolls back to v2 and keeps backup.
    {
        let dir = tempfile::tempdir().unwrap();
        let db_path = create_v2_notebook_with_entry_and_game_note(
            &dir,
            "Rollback v2",
            &format!("{:064x}", 102),
        );
        let store = make_store(&dir, true, MAX_ENTRIES);
        store.set_migration_fault(Some(MigrationFault::FailMigrationSql));
        assert_eq!(
            store.get_training_plan().await,
            Err(NotebookError::Unavailable)
        );
        assert_eq!(read_user_version(&db_path), 2);
        assert!(dir
            .path()
            .join("coach")
            .join(BACKUPS_DIR_NAME)
            .join(migration_backup_name(3))
            .exists());
    }

    // Cancel on v2->v3 leaves v2 untouched and next request migrates to v3.
    for fault in [
        MigrationFault::CancelBeforeBackup,
        MigrationFault::CancelBeforeMigration,
    ] {
        let dir = tempfile::tempdir().unwrap();
        let db_path = create_v2_notebook_with_entry_and_game_note(
            &dir,
            "Cancel v2",
            &format!("{:064x}", 103),
        );
        let store = make_store(&dir, true, MAX_ENTRIES);
        store.set_migration_fault(Some(fault));
        assert_eq!(
            store.get_training_plan().await,
            Err(NotebookError::Cancelled)
        );
        assert_eq!(read_user_version(&db_path), 2);
        let state = store.get_training_plan().await.unwrap();
        assert!(state.plan.is_none());
        assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
    }

    // Fault on step 2->3 during a 1->2->3 migration leaves the file at version 2.
    {
        let dir = tempfile::tempdir().unwrap();
        let db_path = create_v1_notebook_with_entry(&dir, "Chain v1->v2->v3 fail at v3");
        let store = make_store(&dir, true, MAX_ENTRIES);
        store.set_migration_fault_for_step(3, MigrationFault::FailMigrationSql);
        assert_eq!(
            store.get_training_plan().await,
            Err(NotebookError::Unavailable)
        );
        assert_eq!(read_user_version(&db_path), 2);
        let backups_dir = dir.path().join("coach").join(BACKUPS_DIR_NAME);
        assert!(backups_dir.join(migration_backup_name(2)).exists());
        assert!(backups_dir.join(migration_backup_name(3)).exists());
    }
}

#[tokio::test]
async fn corrupt_v2_file_stays_damaged_untouched_and_not_migrated() {
    let dir = tempfile::tempdir().unwrap();
    let coach_dir = dir.path().join("coach");
    fs::create_dir_all(&coach_dir).unwrap();
    let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
    {
        let conn = Connection::open(&db_path).unwrap();
        // Version 2 but missing required v2 tables -> damaged, untouched, not copied.
        conn.execute_batch("PRAGMA user_version = 2; CREATE TABLE Entries(Id TEXT);")
            .unwrap();
    }
    let original = fs::read(&db_path).unwrap();

    let store = make_store(&dir, true, MAX_ENTRIES);
    assert_eq!(store.get_training_plan().await, Err(NotebookError::Damaged));
    assert_eq!(fs::read(&db_path).unwrap(), original);
    assert!(!coach_dir
        .join(BACKUPS_DIR_NAME)
        .join(migration_backup_name(3))
        .exists());
}

#[tokio::test]
async fn v2_daily_backup_can_be_restored_and_migrated_on_next_open() {
    let dir = tempfile::tempdir().unwrap();
    let coach_dir = dir.path().join("coach");
    let backups_dir = coach_dir.join(BACKUPS_DIR_NAME);
    fs::create_dir_all(&backups_dir).unwrap();

    let backup_path = backups_dir.join("notebook-20261127.db3");
    {
        let conn = Connection::open(&backup_path).unwrap();
        conn.execute_batch(&notebook_schema_sql(2)).unwrap();
        conn.execute(
            "INSERT INTO Entries ( \
                Id, Kind, Title, Body, GroupName, Source, InFocus, Archived, \
                PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt \
             ) VALUES ('p-v2-bak', 'principle', 'From v2 backup', '', NULL, NULL, 0, 0, NULL, NULL, NULL, 'from v2 backup', 1000, 1000)",
            [],
        )
        .unwrap();
    }

    let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
    fs::write(&db_path, b"corrupt bytes").unwrap();

    let store = make_store(&dir, true, MAX_ENTRIES);
    assert_eq!(store.get_training_plan().await, Err(NotebookError::Damaged));

    let status = store.damaged_status().await.unwrap();
    assert_eq!(status.restorable_backup_date.as_deref(), Some("2026-11-27"));

    store.restore_backup().await.unwrap();
    assert_eq!(read_user_version(&db_path), 2);

    let listed = store
        .list_entries(default_query(NotebookEntryKind::Principle))
        .await
        .unwrap();
    assert_eq!(listed.entries.len(), 1);
    assert_eq!(listed.entries[0].title, "From v2 backup");
    assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
}

#[test]
fn validate_calendar_date_checks_real_dates_and_year_bounds() {
    assert_eq!(validate_calendar_date("1970-01-01").unwrap(), "1970-01-01");
    assert_eq!(validate_calendar_date("2024-02-29").unwrap(), "2024-02-29");
    assert_eq!(validate_calendar_date("2199-12-31").unwrap(), "2199-12-31");
    for bad in [
        "",
        "2026-2-01",
        "2026/02/01",
        "1969-12-31",
        "2200-01-01",
        "2026-02-29",
        "2026-04-31",
        "2026-00-10",
        "2026-13-01",
        "2026-01-00",
        "2026-01-32",
        "2026-01-01T00:00:00",
    ] {
        assert_eq!(
            validate_calendar_date(bad),
            Err(NotebookError::InvalidInput),
            "expected {bad:?} to be rejected"
        );
    }
}

#[tokio::test]
async fn training_plan_save_load_and_dismiss_setup() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);

    let initial = store.get_training_plan().await.unwrap();
    assert!(initial.plan.is_none());
    assert!(!initial.setup_dismissed);

    store.dismiss_training_setup().await.unwrap();
    let dismissed = store.get_training_plan().await.unwrap();
    assert!(dismissed.plan.is_none());
    assert!(dismissed.setup_dismissed);

    // Reopen on a new store instance and verify dismissal persisted.
    store.shutdown().await;
    let store2 = make_store(&dir, true, MAX_ENTRIES);
    let reopened = store2.get_training_plan().await.unwrap();
    assert!(reopened.plan.is_none());
    assert!(reopened.setup_dismissed);

    let saved = store2
        .save_training_plan(
            SaveTrainingPlanInput {
                goal: "Reach 1800 FIDE".into(),
                note: "Rest on Sundays.".into(),
                first_weekday: 7,
                areas: vec![
                    SaveTrainingAreaInput {
                        id: None,
                        name: "  Tactics  ".into(),
                        weekly_target_minutes: Some(90),
                        activities: Vec::new(),
                    },
                    SaveTrainingAreaInput {
                        id: None,
                        name: "Endgames".into(),
                        weekly_target_minutes: None,
                        activities: Vec::new(),
                    },
                ],
                weekly_questions: vec!["What went well?".into()],
                monthly_questions: vec!["What improved?".into(), "Focus next month?".into()],
            },
            EditBase::Replace,
        )
        .await
        .unwrap();

    assert_eq!(saved.goal, "Reach 1800 FIDE");
    assert_eq!(saved.note, "Rest on Sundays.");
    assert_eq!(saved.first_weekday, 7);
    assert_eq!(saved.areas.len(), 2);
    assert_eq!(saved.areas[0].name, "Tactics");
    assert_eq!(saved.areas[0].weekly_target_minutes, Some(90));
    assert_eq!(saved.areas[1].name, "Endgames");
    assert_eq!(saved.areas[1].weekly_target_minutes, None);
    assert_eq!(saved.weekly_questions.len(), 1);
    assert_eq!(saved.monthly_questions.len(), 2);

    let loaded = store2.get_training_plan().await.unwrap().plan.unwrap();
    assert_eq!(loaded, saved);
}

#[tokio::test]
async fn training_areas_rename_swap_duplicate_and_remove_clears_notes_and_materials() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);

    let plan1 = store
        .save_training_plan(
            SaveTrainingPlanInput {
                goal: String::new(),
                note: String::new(),
                first_weekday: 1,
                areas: vec![
                    SaveTrainingAreaInput {
                        id: None,
                        name: "Tactics".into(),
                        weekly_target_minutes: Some(60),
                        activities: Vec::new(),
                    },
                    SaveTrainingAreaInput {
                        id: None,
                        name: "Endgames".into(),
                        weekly_target_minutes: Some(45),
                        activities: Vec::new(),
                    },
                ],
                weekly_questions: vec![],
                monthly_questions: vec![],
            },
            EditBase::Replace,
        )
        .await
        .unwrap();
    let tactics_id = plan1.areas[0].id.clone();
    let endgames_id = plan1.areas[1].id.clone();

    // Create a material and a session note linked to each area.
    let mat_tactics = store
        .create_material(CreateTrainingMaterialInput {
            title: "Woodpecker".into(),
            kind: Some("Book".into()),
            area_id: Some(tactics_id.clone()),
            location: None,
            note: String::new(),
            source: None,
            series: None,
            status: None,
        })
        .await
        .unwrap();
    let mat_endgames = store
        .create_material(CreateTrainingMaterialInput {
            title: "100 Endgames".into(),
            kind: Some("Book".into()),
            area_id: Some(endgames_id.clone()),
            location: None,
            note: String::new(),
            source: None,
            series: None,
            status: None,
        })
        .await
        .unwrap();

    // Insert two session notes directly into TrainingSessionNotes (table created in phase 1).
    let db_path = dir.path().join("coach").join(NOTEBOOK_FILE_NAME);
    store.shutdown().await;
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.execute(
            "INSERT INTO TrainingSessionNotes (Id, Date, Minutes, AreaId, MaterialId, Text, CreatedAt, UpdatedAt) \
             VALUES ('sn-1', '2026-11-28', 30, ?1, ?2, 'Puzzles', 1000, 1000)",
            params![&tactics_id, &mat_tactics.id],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO TrainingSessionNotes (Id, Date, Minutes, AreaId, MaterialId, Text, CreatedAt, UpdatedAt) \
             VALUES ('sn-2', '2026-11-28', 45, ?1, ?2, 'Rook endings', 1000, 1000)",
            params![&endgames_id, &mat_endgames.id],
        )
        .unwrap();
    }

    let store = make_store(&dir, true, MAX_ENTRIES);

    // Duplicate name without regard to case is refused.
    assert_eq!(
        store
            .save_training_plan(
                SaveTrainingPlanInput {
                    goal: String::new(),
                    note: String::new(),
                    first_weekday: 1,
                    areas: vec![
                        SaveTrainingAreaInput {
                            id: Some(tactics_id.clone()),
                            name: "Tactics".into(),
                            weekly_target_minutes: None,
                            activities: Vec::new(),
                        },
                        SaveTrainingAreaInput {
                            id: None,
                            name: "tactics".into(),
                            weekly_target_minutes: None,
                            activities: Vec::new(),
                        },
                    ],
                    weekly_questions: vec![],
                    monthly_questions: vec![],
                },
                EditBase::Replace
            )
            .await,
        Err(NotebookError::InvalidInput)
    );

    // Unknown area id is refused (a save that replaces a change drops it instead).
    let stored_at = store
        .get_training_plan()
        .await
        .unwrap()
        .plan
        .unwrap()
        .updated_at;
    assert_eq!(
        store
            .save_training_plan(
                SaveTrainingPlanInput {
                    goal: String::new(),
                    note: String::new(),
                    first_weekday: 1,
                    areas: vec![SaveTrainingAreaInput {
                        id: Some("does-not-exist".into()),
                        name: "Ghost".into(),
                        weekly_target_minutes: None,
                        activities: Vec::new(),
                    }],
                    weekly_questions: vec![],
                    monthly_questions: vec![],
                },
                EditBase::Loaded {
                    updated_at: stored_at
                }
            )
            .await,
        Err(NotebookError::InvalidInput)
    );

    // Rename tactics_id to the old temporary pattern of endgames_id to prove the two-phase
    // placeholder lies outside the valid name domain and never collides.
    let old_tmp_pattern = format!("__tmp_{endgames_id}");
    let plan_with_pattern = store
        .save_training_plan(
            SaveTrainingPlanInput {
                goal: String::new(),
                note: String::new(),
                first_weekday: 1,
                areas: vec![
                    SaveTrainingAreaInput {
                        id: Some(tactics_id.clone()),
                        name: old_tmp_pattern.clone(),
                        weekly_target_minutes: Some(60),
                        activities: Vec::new(),
                    },
                    SaveTrainingAreaInput {
                        id: Some(endgames_id.clone()),
                        name: "Endgames".into(),
                        weekly_target_minutes: Some(45),
                        activities: Vec::new(),
                    },
                ],
                weekly_questions: vec![],
                monthly_questions: vec![],
            },
            EditBase::Replace,
        )
        .await
        .unwrap();
    assert_eq!(plan_with_pattern.areas[0].id, tactics_id);
    assert_eq!(plan_with_pattern.areas[0].name, old_tmp_pattern);
    assert_eq!(plan_with_pattern.areas[1].id, endgames_id);

    // Rename tactics_id to "Calculation", add a new area named "Tactics" (its old name),
    // and remove endgames_id in one transaction.
    let plan2 = store
        .save_training_plan(
            SaveTrainingPlanInput {
                goal: String::new(),
                note: String::new(),
                first_weekday: 1,
                areas: vec![
                    SaveTrainingAreaInput {
                        id: Some(tactics_id.clone()),
                        name: "Calculation".into(),
                        weekly_target_minutes: Some(90),
                        activities: Vec::new(),
                    },
                    SaveTrainingAreaInput {
                        id: None,
                        name: "Tactics".into(),
                        weekly_target_minutes: Some(30),
                        activities: Vec::new(),
                    },
                ],
                weekly_questions: vec![],
                monthly_questions: vec![],
            },
            EditBase::Replace,
        )
        .await
        .unwrap();
    assert_eq!(plan2.areas.len(), 2);
    assert_eq!(plan2.areas[0].id, tactics_id);
    assert_eq!(plan2.areas[0].name, "Calculation");
    assert_ne!(plan2.areas[1].id, tactics_id);
    assert_eq!(plan2.areas[1].name, "Tactics");

    // Material for kept area still points to tactics_id; removed area's material lost its area.
    let mats = store
        .list_materials(TrainingMaterialListQuery {
            include_completed: true,
            limit: 100,
            offset: 0,
        })
        .await
        .unwrap();
    let m1 = mats
        .materials
        .iter()
        .find(|m| m.id == mat_tactics.id)
        .unwrap();
    let m2 = mats
        .materials
        .iter()
        .find(|m| m.id == mat_endgames.id)
        .unwrap();
    assert_eq!(m1.area_id.as_deref(), Some(tactics_id.as_str()));
    assert_eq!(m2.area_id, None);

    // Session note for kept area still points to tactics_id; removed area's session note lost its area.
    store.shutdown().await;
    let conn = Connection::open(&db_path).unwrap();
    let sn1_area: Option<String> = conn
        .query_row(
            "SELECT AreaId FROM TrainingSessionNotes WHERE Id = 'sn-1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    let sn2_area: Option<String> = conn
        .query_row(
            "SELECT AreaId FROM TrainingSessionNotes WHERE Id = 'sn-2'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(sn1_area.as_deref(), Some(tactics_id.as_str()));
    assert_eq!(sn2_area, None);
}

#[tokio::test]
async fn training_plan_bounds_refused() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);

    let base = || SaveTrainingPlanInput {
        goal: String::new(),
        note: String::new(),
        first_weekday: 1,
        areas: vec![],
        weekly_questions: vec![],
        monthly_questions: vec![],
    };

    let mut over_goal = base();
    over_goal.goal = "a".repeat(MAX_PLAN_GOAL_BYTES + 1);
    assert_eq!(
        store.save_training_plan(over_goal, EditBase::Replace).await,
        Err(NotebookError::InvalidInput)
    );

    let mut nul_goal = base();
    nul_goal.goal = "ok\0bad".into();
    assert_eq!(
        store.save_training_plan(nul_goal, EditBase::Replace).await,
        Err(NotebookError::InvalidInput)
    );

    let mut over_note = base();
    over_note.note = "b".repeat(MAX_PLAN_NOTE_BYTES + 1);
    assert_eq!(
        store.save_training_plan(over_note, EditBase::Replace).await,
        Err(NotebookError::InvalidInput)
    );

    for bad_day in [0u8, 8u8] {
        let mut bad = base();
        bad.first_weekday = bad_day;
        assert_eq!(
            store.save_training_plan(bad, EditBase::Replace).await,
            Err(NotebookError::InvalidInput)
        );
    }

    let mut too_many_areas = base();
    for i in 0..=MAX_TRAINING_AREAS {
        too_many_areas.areas.push(SaveTrainingAreaInput {
            id: None,
            name: format!("Area {i}"),
            weekly_target_minutes: None,
            activities: Vec::new(),
        });
    }
    assert_eq!(
        store
            .save_training_plan(too_many_areas, EditBase::Replace)
            .await,
        Err(NotebookError::InvalidInput)
    );

    let mut over_target = base();
    over_target.areas.push(SaveTrainingAreaInput {
        id: None,
        name: "Tactics".into(),
        weekly_target_minutes: Some(MAX_WEEKLY_TARGET_MINUTES + 1),
        activities: Vec::new(),
    });
    assert_eq!(
        store
            .save_training_plan(over_target, EditBase::Replace)
            .await,
        Err(NotebookError::InvalidInput)
    );

    let mut long_area = base();
    long_area.areas.push(SaveTrainingAreaInput {
        id: None,
        name: "x".repeat(MAX_TRAINING_AREA_NAME_CHARS + 1),
        weekly_target_minutes: None,
        activities: Vec::new(),
    });
    assert_eq!(
        store.save_training_plan(long_area, EditBase::Replace).await,
        Err(NotebookError::InvalidInput)
    );

    let mut too_many_wq = base();
    too_many_wq.weekly_questions = (0..=MAX_REVIEW_QUESTIONS_PER_PERIOD)
        .map(|i| format!("Q{i}"))
        .collect();
    assert_eq!(
        store
            .save_training_plan(too_many_wq, EditBase::Replace)
            .await,
        Err(NotebookError::InvalidInput)
    );

    let mut too_many_mq = base();
    too_many_mq.monthly_questions = (0..=MAX_REVIEW_QUESTIONS_PER_PERIOD)
        .map(|i| format!("M{i}"))
        .collect();
    assert_eq!(
        store
            .save_training_plan(too_many_mq, EditBase::Replace)
            .await,
        Err(NotebookError::InvalidInput)
    );

    let mut long_q = base();
    long_q.weekly_questions = vec!["?".repeat(MAX_REVIEW_QUESTION_CHARS + 1)];
    assert_eq!(
        store.save_training_plan(long_q, EditBase::Replace).await,
        Err(NotebookError::InvalidInput)
    );
}

#[tokio::test]
async fn training_materials_crud_finish_reopen_delete_clears_session_notes() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);

    let plan = store
        .save_training_plan(
            SaveTrainingPlanInput {
                goal: String::new(),
                note: String::new(),
                first_weekday: 1,
                areas: vec![SaveTrainingAreaInput {
                    id: None,
                    name: "Openings".into(),
                    weekly_target_minutes: None,
                    activities: Vec::new(),
                }],
                weekly_questions: vec![],
                monthly_questions: vec![],
            },
            EditBase::Replace,
        )
        .await
        .unwrap();
    let area_id = plan.areas[0].id.clone();

    let created = store
        .create_material(CreateTrainingMaterialInput {
            title: "  Sicilian Najdorf  ".into(),
            kind: Some("  Course  ".into()),
            area_id: Some(area_id.clone()),
            location: Some("https://example.com/najdorf".into()),
            note: "Chapter 1–3".into(),
            source: None,
            series: None,
            status: None,
        })
        .await
        .unwrap();
    assert_eq!(created.title, "Sicilian Najdorf");
    assert_eq!(created.kind.as_deref(), Some("Course"));
    assert_eq!(created.area_id.as_deref(), Some(area_id.as_str()));
    assert_eq!(
        created.location.as_deref(),
        Some("https://example.com/najdorf")
    );
    assert_eq!(created.status, None);

    let updated = store
        .update_material(
            UpdateTrainingMaterialInput {
                id: created.id.clone(),
                title: "Sicilian Najdorf 2nd ed".into(),
                kind: Some("Book".into()),
                area_id: None,
                location: Some("Shelf 2".into()),
                note: "Updated note".into(),
                source: None,
                series: None,
                status: None,
            },
            EditBase::Replace,
        )
        .await
        .unwrap();
    assert_eq!(updated.title, "Sicilian Najdorf 2nd ed");
    assert_eq!(updated.kind.as_deref(), Some("Book"));
    assert_eq!(updated.area_id, None);
    assert_eq!(updated.location.as_deref(), Some("Shelf 2"));

    // Updating a missing material returns NotFound; unknown area_id returns InvalidInput
    // and leaves the existing material unchanged.
    assert_eq!(
        store
            .update_material(
                UpdateTrainingMaterialInput {
                    id: "missing-material".into(),
                    title: "Ghost".into(),
                    kind: None,
                    area_id: None,
                    location: None,
                    note: String::new(),
                    source: None,
                    series: None,
                    status: None,
                },
                EditBase::Replace
            )
            .await,
        Err(NotebookError::NotFound)
    );
    assert_eq!(
        store
            .update_material(
                UpdateTrainingMaterialInput {
                    id: created.id.clone(),
                    title: "Should not save".into(),
                    kind: None,
                    area_id: Some("unknown-area".into()),
                    location: None,
                    note: String::new(),
                    source: None,
                    series: None,
                    status: None,
                },
                EditBase::Replace
            )
            .await,
        Err(NotebookError::InvalidInput)
    );
    let unchanged = store
        .list_materials(TrainingMaterialListQuery {
            include_completed: true,
            limit: 100,
            offset: 0,
        })
        .await
        .unwrap();
    assert_eq!(unchanged.materials.len(), 1);
    assert_eq!(unchanged.materials[0].title, "Sicilian Najdorf 2nd ed");

    let finished = store
        .set_material_status(created.id.clone(), Some(TrainingMaterialStatus::Completed))
        .await
        .unwrap();
    assert_eq!(finished.status, Some(TrainingMaterialStatus::Completed));

    let active_only = store
        .list_materials(TrainingMaterialListQuery {
            include_completed: false,
            limit: 100,
            offset: 0,
        })
        .await
        .unwrap();
    assert_eq!(active_only.total, 0);
    assert_eq!(active_only.kinds, vec!["Book".to_string()]);
    assert_eq!(active_only.areas.len(), 1);

    let reopened = store
        .set_material_status(created.id.clone(), None)
        .await
        .unwrap();
    assert_eq!(reopened.status, None);

    // Link a session note to this material, then delete the material and verify MaterialId is cleared.
    let db_path = dir.path().join("coach").join(NOTEBOOK_FILE_NAME);
    store.shutdown().await;
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.execute(
            "INSERT INTO TrainingSessionNotes (Id, Date, Minutes, AreaId, MaterialId, Text, CreatedAt, UpdatedAt) \
             VALUES ('sn-mat', '2026-11-28', 25, NULL, ?1, 'Lines', 1000, 1000)",
            [&created.id],
        )
        .unwrap();
    }

    let store = make_store(&dir, true, MAX_ENTRIES);
    store.delete_material(created.id.clone()).await.unwrap();
    assert_eq!(
        store.delete_material(created.id.clone()).await,
        Err(NotebookError::NotFound)
    );
    assert_eq!(
        store
            .set_material_status("missing-id".into(), Some(TrainingMaterialStatus::Completed))
            .await,
        Err(NotebookError::NotFound)
    );

    store.shutdown().await;
    let conn = Connection::open(&db_path).unwrap();
    let mat_ref: Option<String> = conn
        .query_row(
            "SELECT MaterialId FROM TrainingSessionNotes WHERE Id = 'sn-mat'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(mat_ref, None);
}

#[tokio::test]
async fn training_materials_paging_order_bounds_and_full_limit() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, 3);

    let m1 = store
        .create_material(CreateTrainingMaterialInput {
            title: "First".into(),
            kind: Some("Book".into()),
            area_id: None,
            location: None,
            note: String::new(),
            source: None,
            series: None,
            status: None,
        })
        .await
        .unwrap();
    let m2 = store
        .create_material(CreateTrainingMaterialInput {
            title: "Second".into(),
            kind: Some("Course".into()),
            area_id: None,
            location: None,
            note: String::new(),
            source: None,
            series: None,
            status: None,
        })
        .await
        .unwrap();
    let m3 = store
        .create_material(CreateTrainingMaterialInput {
            title: "Third".into(),
            kind: Some("Book".into()),
            area_id: None,
            location: None,
            note: String::new(),
            source: None,
            series: None,
            status: None,
        })
        .await
        .unwrap();

    // Full limit (3 in test config) refused with Full.
    assert_eq!(
        store
            .create_material(CreateTrainingMaterialInput {
                title: "Fourth".into(),
                kind: None,
                area_id: None,
                location: None,
                note: String::new(),
                source: None,
                series: None,
                status: None,
            })
            .await,
        Err(NotebookError::Full)
    );

    // A completed m2 comes after the others (m3, m1 newest first).
    store
        .set_material_status(m2.id.clone(), Some(TrainingMaterialStatus::Completed))
        .await
        .unwrap();

    let page1 = store
        .list_materials(TrainingMaterialListQuery {
            include_completed: true,
            limit: 2,
            offset: 0,
        })
        .await
        .unwrap();
    assert_eq!(page1.total, 3);
    assert_eq!(page1.materials.len(), 2);
    assert_eq!(page1.materials[0].id, m3.id);
    assert_eq!(page1.materials[1].id, m1.id);

    let page2 = store
        .list_materials(TrainingMaterialListQuery {
            include_completed: true,
            limit: 2,
            offset: 2,
        })
        .await
        .unwrap();
    assert_eq!(page2.materials.len(), 1);
    assert_eq!(page2.materials[0].id, m2.id);

    // Bounds checks on list limit and material fields.
    for bad_limit in [0, MAX_TRAINING_PAGE_LIMIT + 1] {
        assert_eq!(
            store
                .list_materials(TrainingMaterialListQuery {
                    include_completed: false,
                    limit: bad_limit,
                    offset: 0,
                })
                .await,
            Err(NotebookError::InvalidInput)
        );
    }
    assert_eq!(
        store
            .create_material(CreateTrainingMaterialInput {
                title: "   ".into(),
                kind: None,
                area_id: None,
                location: None,
                note: String::new(),
                source: None,
                series: None,
                status: None,
            })
            .await,
        Err(NotebookError::InvalidInput)
    );
    assert_eq!(
        store
            .create_material(CreateTrainingMaterialInput {
                title: "t".repeat(MAX_MATERIAL_TITLE_CHARS + 1),
                kind: None,
                area_id: None,
                location: None,
                note: String::new(),
                source: None,
                series: None,
                status: None,
            })
            .await,
        Err(NotebookError::InvalidInput)
    );
    assert_eq!(
        store
            .create_material(CreateTrainingMaterialInput {
                title: "Valid".into(),
                kind: Some("k".repeat(MAX_MATERIAL_KIND_CHARS + 1)),
                area_id: None,
                location: None,
                note: String::new(),
                source: None,
                series: None,
                status: None,
            })
            .await,
        Err(NotebookError::InvalidInput)
    );
    assert_eq!(
        store
            .create_material(CreateTrainingMaterialInput {
                title: "Valid".into(),
                kind: None,
                area_id: None,
                location: Some("l".repeat(MAX_MATERIAL_LOCATION_CHARS + 1)),
                note: String::new(),
                source: None,
                series: None,
                status: None,
            })
            .await,
        Err(NotebookError::InvalidInput)
    );
    assert_eq!(
        store
            .create_material(CreateTrainingMaterialInput {
                title: "Valid".into(),
                kind: None,
                area_id: None,
                location: None,
                note: "n".repeat(MAX_MATERIAL_NOTE_BYTES + 1),
                source: None,
                series: None,
                status: None,
            })
            .await,
        Err(NotebookError::InvalidInput)
    );
    // Unknown area_id refused (delete m3 first so Full doesn't mask InvalidInput).
    store.delete_material(m3.id).await.unwrap();
    assert_eq!(
        store
            .create_material(CreateTrainingMaterialInput {
                title: "Valid".into(),
                kind: None,
                area_id: Some("missing-area".into()),
                location: None,
                note: String::new(),
                source: None,
                series: None,
                status: None,
            })
            .await,
        Err(NotebookError::InvalidInput)
    );
}

#[tokio::test]
async fn session_notes_crud_paging_order_bounds_and_minutes_summary() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, 4);

    let plan = store
        .save_training_plan(
            SaveTrainingPlanInput {
                goal: String::new(),
                note: String::new(),
                first_weekday: 1,
                areas: vec![
                    SaveTrainingAreaInput {
                        id: None,
                        name: "Tactics".into(),
                        weekly_target_minutes: Some(90),
                        activities: Vec::new(),
                    },
                    SaveTrainingAreaInput {
                        id: None,
                        name: "Endgames".into(),
                        weekly_target_minutes: Some(60),
                        activities: Vec::new(),
                    },
                ],
                weekly_questions: vec![],
                monthly_questions: vec![],
            },
            EditBase::Replace,
        )
        .await
        .unwrap();
    let tactics_id = plan.areas[0].id.clone();
    let endgames_id = plan.areas[1].id.clone();

    let mat = store
        .create_material(CreateTrainingMaterialInput {
            title: "Woodpecker".into(),
            kind: Some("Book".into()),
            area_id: Some(tactics_id.clone()),
            location: None,
            note: String::new(),
            source: None,
            series: None,
            status: None,
        })
        .await
        .unwrap();

    // Create 4 session notes across dates (fills max_session_notes = 4).
    let n1 = store
        .create_session_note(CreateTrainingSessionNoteInput {
            date: "2026-11-24".into(),
            minutes: 45,
            area_id: Some(tactics_id.clone()),
            material_id: Some(mat.id.clone()),
            text: "Cycle 1 set A".into(),
            task_id: None,
        })
        .await
        .unwrap();
    assert_eq!(n1.area_name.as_deref(), Some("Tactics"));
    assert_eq!(n1.material_title.as_deref(), Some("Woodpecker"));

    let n2 = store
        .create_session_note(CreateTrainingSessionNoteInput {
            date: "2026-11-26".into(),
            minutes: 30,
            area_id: Some(endgames_id.clone()),
            material_id: None,
            text: "Lucena drill".into(),
            task_id: None,
        })
        .await
        .unwrap();

    // Same date as n2, newer CreatedAt -> sorts before n2.
    let n3 = store
        .create_session_note(CreateTrainingSessionNoteInput {
            date: "2026-11-26".into(),
            minutes: 25,
            area_id: None,
            material_id: None,
            text: "Casual blitz review".into(),
            task_id: None,
        })
        .await
        .unwrap();

    // Outside the week 2026-11-23..2026-11-29.
    let n4 = store
        .create_session_note(CreateTrainingSessionNoteInput {
            date: "2026-11-22".into(),
            minutes: 60,
            area_id: Some(tactics_id.clone()),
            material_id: None,
            text: "Earlier week".into(),
            task_id: None,
        })
        .await
        .unwrap();

    // Capacity limit reached -> Full.
    assert_eq!(
        store
            .create_session_note(CreateTrainingSessionNoteInput {
                date: "2026-11-27".into(),
                minutes: 15,
                area_id: None,
                material_id: None,
                text: String::new(),
                task_id: None,
            })
            .await,
        Err(NotebookError::Full)
    );

    // Paging and newest-first order without date filter.
    let page1 = store
        .list_session_notes(TrainingSessionNoteListQuery {
            start_date: None,
            end_date: None,
            limit: 2,
            offset: 0,
        })
        .await
        .unwrap();
    assert_eq!(page1.total, 4);
    assert_eq!(
        page1
            .notes
            .iter()
            .map(|n| n.id.as_str())
            .collect::<Vec<_>>(),
        vec![n3.id.as_str(), n2.id.as_str()]
    );

    let page2 = store
        .list_session_notes(TrainingSessionNoteListQuery {
            start_date: None,
            end_date: None,
            limit: 2,
            offset: 2,
        })
        .await
        .unwrap();
    assert_eq!(page2.total, 4);
    assert_eq!(
        page2
            .notes
            .iter()
            .map(|n| n.id.as_str())
            .collect::<Vec<_>>(),
        vec![n1.id.as_str(), n4.id.as_str()]
    );

    // Date-range filtered list.
    let week_list = store
        .list_session_notes(TrainingSessionNoteListQuery {
            start_date: Some("2026-11-23".into()),
            end_date: Some("2026-11-29".into()),
            limit: MAX_TRAINING_PAGE_LIMIT,
            offset: 0,
        })
        .await
        .unwrap();
    assert_eq!(week_list.total, 3);
    assert_eq!(
        week_list
            .notes
            .iter()
            .map(|n| n.id.as_str())
            .collect::<Vec<_>>(),
        vec![n3.id.as_str(), n2.id.as_str(), n1.id.as_str()]
    );

    // Minutes summary for the week (excludes n4 on 2026-11-22).
    let summary = store
        .training_minutes_summary(TrainingMinutesSummaryQuery {
            start_date: "2026-11-23".into(),
            end_date: "2026-11-29".into(),
        })
        .await
        .unwrap();
    assert_eq!(summary.total_minutes, 100);
    assert_eq!(summary.without_area_minutes, 25);
    assert_eq!(summary.session_count, 3);
    assert_eq!(summary.by_area.len(), 2);
    let tactics_sum = summary
        .by_area
        .iter()
        .find(|a| a.area_id == tactics_id)
        .map(|a| a.minutes);
    let endgames_sum = summary
        .by_area
        .iter()
        .find(|a| a.area_id == endgames_id)
        .map(|a| a.minutes);
    assert_eq!(tactics_sum, Some(45));
    assert_eq!(endgames_sum, Some(30));

    // Empty range returns zeros.
    let empty_summary = store
        .training_minutes_summary(TrainingMinutesSummaryQuery {
            start_date: "2026-12-01".into(),
            end_date: "2026-12-07".into(),
        })
        .await
        .unwrap();
    assert_eq!(empty_summary.total_minutes, 0);
    assert_eq!(empty_summary.without_area_minutes, 0);
    assert_eq!(empty_summary.session_count, 0);
    assert!(empty_summary.by_area.is_empty());

    // Update n2 -> move to tactics, change minutes and text.
    let updated = store
        .update_session_note(
            UpdateTrainingSessionNoteInput {
                id: n2.id.clone(),
                date: "2026-11-25".into(),
                minutes: 50,
                area_id: Some(tactics_id.clone()),
                material_id: None,
                text: "Updated note".into(),
                task_id: None,
            },
            EditBase::Replace,
        )
        .await
        .unwrap();
    assert_eq!(updated.date, "2026-11-25");
    assert_eq!(updated.minutes, 50);
    assert_eq!(updated.area_id.as_deref(), Some(tactics_id.as_str()));
    assert_eq!(updated.text, "Updated note");

    let summary_after_update = store
        .training_minutes_summary(TrainingMinutesSummaryQuery {
            start_date: "2026-11-23".into(),
            end_date: "2026-11-29".into(),
        })
        .await
        .unwrap();
    assert_eq!(summary_after_update.total_minutes, 120);
    assert_eq!(summary_after_update.by_area.len(), 1);
    assert_eq!(summary_after_update.by_area[0].area_id, tactics_id);
    assert_eq!(summary_after_update.by_area[0].minutes, 95);

    // Delete n4 and verify NotFound on second delete and update.
    store.delete_session_note(n4.id.clone()).await.unwrap();
    assert_eq!(
        store.delete_session_note(n4.id.clone()).await,
        Err(NotebookError::NotFound)
    );
    assert_eq!(
        store
            .update_session_note(
                UpdateTrainingSessionNoteInput {
                    id: n4.id,
                    date: "2026-11-25".into(),
                    minutes: 10,
                    area_id: None,
                    material_id: None,
                    text: String::new(),
                    task_id: None,
                },
                EditBase::Replace
            )
            .await,
        Err(NotebookError::NotFound)
    );

    // Validation refusals: bounds, dates, unknown ids, bad page limits, inverted ranges.
    assert_eq!(
        store
            .create_session_note(CreateTrainingSessionNoteInput {
                date: "2026-02-29".into(),
                minutes: 30,
                area_id: None,
                material_id: None,
                text: String::new(),
                task_id: None,
            })
            .await,
        Err(NotebookError::InvalidInput)
    );
    assert_eq!(
        store
            .create_session_note(CreateTrainingSessionNoteInput {
                date: "2026-11-27".into(),
                minutes: 0,
                area_id: None,
                material_id: None,
                text: String::new(),
                task_id: None,
            })
            .await,
        Err(NotebookError::InvalidInput)
    );
    assert_eq!(
        store
            .create_session_note(CreateTrainingSessionNoteInput {
                date: "2026-11-27".into(),
                minutes: MAX_SESSION_MINUTES + 1,
                area_id: None,
                material_id: None,
                text: String::new(),
                task_id: None,
            })
            .await,
        Err(NotebookError::InvalidInput)
    );
    assert_eq!(
        store
            .create_session_note(CreateTrainingSessionNoteInput {
                date: "2026-11-27".into(),
                minutes: 15,
                area_id: None,
                material_id: None,
                text: "x".repeat(MAX_SESSION_TEXT_BYTES + 1),
                task_id: None,
            })
            .await,
        Err(NotebookError::InvalidInput)
    );
    assert_eq!(
        store
            .create_session_note(CreateTrainingSessionNoteInput {
                date: "2026-11-27".into(),
                minutes: 15,
                area_id: None,
                material_id: None,
                text: "bad\0text".into(),
                task_id: None,
            })
            .await,
        Err(NotebookError::InvalidInput)
    );
    assert_eq!(
        store
            .create_session_note(CreateTrainingSessionNoteInput {
                date: "2026-11-27".into(),
                minutes: 15,
                area_id: Some("missing-area".into()),
                material_id: None,
                text: String::new(),
                task_id: None,
            })
            .await,
        Err(NotebookError::InvalidInput)
    );
    assert_eq!(
        store
            .create_session_note(CreateTrainingSessionNoteInput {
                date: "2026-11-27".into(),
                minutes: 15,
                area_id: None,
                material_id: Some("missing-material".into()),
                text: String::new(),
                task_id: None,
            })
            .await,
        Err(NotebookError::InvalidInput)
    );
    assert_eq!(
        store
            .list_session_notes(TrainingSessionNoteListQuery {
                start_date: None,
                end_date: None,
                limit: 0,
                offset: 0,
            })
            .await,
        Err(NotebookError::InvalidInput)
    );
    assert_eq!(
        store
            .list_session_notes(TrainingSessionNoteListQuery {
                start_date: None,
                end_date: None,
                limit: MAX_TRAINING_PAGE_LIMIT + 1,
                offset: 0,
            })
            .await,
        Err(NotebookError::InvalidInput)
    );
    assert_eq!(
        store
            .list_session_notes(TrainingSessionNoteListQuery {
                start_date: Some("2026-11-29".into()),
                end_date: Some("2026-11-23".into()),
                limit: 10,
                offset: 0,
            })
            .await,
        Err(NotebookError::InvalidInput)
    );
    assert_eq!(
        store
            .training_minutes_summary(TrainingMinutesSummaryQuery {
                start_date: "2026-11-29".into(),
                end_date: "2026-11-23".into(),
            })
            .await,
        Err(NotebookError::InvalidInput)
    );
}

#[tokio::test]
async fn training_reviews_crud_duplicate_skip_paging_and_offer_facts() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, 100);

    // Initial offer facts: no plan, no reviews, no session notes.
    let facts0 = store
        .training_review_offer_facts(TrainingReviewOfferFactsQuery {
            week_start_date: "2026-11-16".into(),
            week_end_date: "2026-11-22".into(),
            month_start_date: "2026-10-01".into(),
            month_end_date: "2026-10-31".into(),
        })
        .await
        .unwrap();
    assert!(!facts0.plan_exists);
    assert_eq!(facts0.first_weekday, 1);
    assert_eq!(facts0.newest_weekly_end_date, None);
    assert_eq!(facts0.newest_monthly_end_date, None);
    assert!(!facts0.has_week_session_note);
    assert!(!facts0.has_month_session_note);

    // Add a session note in the week range.
    store
        .create_session_note(CreateTrainingSessionNoteInput {
            date: "2026-11-18".into(),
            minutes: 30,
            area_id: None,
            material_id: None,
            text: "Puzzles".into(),
            task_id: None,
        })
        .await
        .unwrap();

    let facts1 = store
        .training_review_offer_facts(TrainingReviewOfferFactsQuery {
            week_start_date: "2026-11-16".into(),
            week_end_date: "2026-11-22".into(),
            month_start_date: "2026-10-01".into(),
            month_end_date: "2026-10-31".into(),
        })
        .await
        .unwrap();
    assert!(facts1.has_week_session_note);
    assert!(!facts1.has_month_session_note);

    // Create a written weekly review.
    let stored_facts = r#"{"version":1,"training":{"status":"unavailable"},"ownGames":{"status":"unavailable"},"gameNotes":{"status":"unavailable"}}"#.to_string();
    let r1 = store
        .create_training_review(
            CreateTrainingReviewInput {
                period_kind: TrainingReviewPeriodKind::Week,
                start_date: "2026-11-16".into(),
                end_date: "2026-11-22".into(),
                answers: vec![TrainingReviewAnswer {
                    question: "What went well?".into(),
                    answer: "Consistent tactics".into(),
                    writer: NotebookEntryWriter::User,
                }],
                ratings: Vec::new(),
                facts_json: Some(stored_facts.clone()),
            },
            EditBase::Nothing,
        )
        .await
        .unwrap();
    assert_eq!(r1.period_kind, TrainingReviewPeriodKind::Week);
    assert_eq!(r1.facts_json.as_deref(), Some(stored_facts.as_str()));

    // Second record for same kind & start_date is refused with Conflict and leaves first unchanged.
    assert_eq!(
        store
            .create_training_review(
                CreateTrainingReviewInput {
                    period_kind: TrainingReviewPeriodKind::Week,
                    start_date: "2026-11-16".into(),
                    end_date: "2026-11-22".into(),
                    answers: vec![TrainingReviewAnswer {
                        question: "Other".into(),
                        answer: "Overwrite attempt".into(),
                        writer: NotebookEntryWriter::User,
                    }],
                    ratings: Vec::new(),
                    facts_json: None,
                },
                EditBase::Nothing
            )
            .await,
        Err(NotebookError::Conflict)
    );
    let fetched = store.get_training_review(r1.id.clone()).await.unwrap();
    assert_eq!(fetched.answers[0].answer, "Consistent tactics");

    // Update keeps facts untouched while updating answers and ratings.
    let updated = store
        .update_training_review(
            UpdateTrainingReviewInput {
                id: r1.id.clone(),
                answers: vec![TrainingReviewAnswer {
                    question: "What went well?".into(),
                    answer: "Updated answer".into(),
                    writer: NotebookEntryWriter::User,
                }],
                ratings: Vec::new(),
            },
            EditBase::Replace,
        )
        .await
        .unwrap();
    assert_eq!(updated.answers[0].answer, "Updated answer");
    assert_eq!(updated.facts_json.as_deref(), Some(stored_facts.as_str()));

    // Skip a monthly review: does not appear in list_training_reviews, DOES update newest_monthly_end_date.
    store
        .skip_training_review(SkipTrainingReviewInput {
            period_kind: TrainingReviewPeriodKind::Month,
            start_date: "2026-10-01".into(),
            end_date: "2026-10-31".into(),
        })
        .await
        .unwrap();
    // Duplicate skip refused.
    assert_eq!(
        store
            .skip_training_review(SkipTrainingReviewInput {
                period_kind: TrainingReviewPeriodKind::Month,
                start_date: "2026-10-01".into(),
                end_date: "2026-10-31".into(),
            })
            .await,
        Err(NotebookError::Conflict)
    );

    let facts2 = store
        .training_review_offer_facts(TrainingReviewOfferFactsQuery {
            week_start_date: "2026-11-16".into(),
            week_end_date: "2026-11-22".into(),
            month_start_date: "2026-10-01".into(),
            month_end_date: "2026-10-31".into(),
        })
        .await
        .unwrap();
    assert_eq!(facts2.newest_weekly_end_date.as_deref(), Some("2026-11-22"));
    assert_eq!(
        facts2.newest_monthly_end_date.as_deref(),
        Some("2026-10-31")
    );

    // Add a second written weekly review (newer) and verify paging & newest-first order.
    let r2 = store
        .create_training_review(
            CreateTrainingReviewInput {
                period_kind: TrainingReviewPeriodKind::Week,
                start_date: "2026-11-23".into(),
                end_date: "2026-11-29".into(),
                answers: Vec::new(),
                ratings: Vec::new(),
                facts_json: None,
            },
            EditBase::Nothing,
        )
        .await
        .unwrap();

    let page1 = store
        .list_training_reviews(TrainingReviewListQuery {
            limit: 1,
            offset: 0,
        })
        .await
        .unwrap();
    assert_eq!(page1.total, 2);
    assert_eq!(page1.reviews.len(), 1);
    assert_eq!(page1.reviews[0].id, r2.id);

    let page2 = store
        .list_training_reviews(TrainingReviewListQuery {
            limit: 1,
            offset: 1,
        })
        .await
        .unwrap();
    assert_eq!(page2.reviews.len(), 1);
    assert_eq!(page2.reviews[0].id, r1.id);

    // Delete r1 and verify NotFound on second delete.
    store.delete_training_review(r1.id.clone()).await.unwrap();
    assert_eq!(
        store.delete_training_review(r1.id.clone()).await,
        Err(NotebookError::NotFound)
    );
    assert_eq!(
        store.get_training_review(r1.id).await,
        Err(NotebookError::NotFound)
    );
}

#[tokio::test]
async fn training_reviews_bounds_capacity_and_earlier_monthly_ratings() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, 8);

    // Facts over 16 KiB refused.
    assert_eq!(
        store
            .create_training_review(
                CreateTrainingReviewInput {
                    period_kind: TrainingReviewPeriodKind::Week,
                    start_date: "2026-11-01".into(),
                    end_date: "2026-11-07".into(),
                    answers: Vec::new(),
                    ratings: Vec::new(),
                    facts_json: Some("x".repeat(MAX_REVIEW_FACTS_BYTES + 1)),
                },
                EditBase::Nothing
            )
            .await,
        Err(NotebookError::InvalidInput)
    );
    // Answer over 4 KiB refused.
    assert_eq!(
        store
            .create_training_review(
                CreateTrainingReviewInput {
                    period_kind: TrainingReviewPeriodKind::Week,
                    start_date: "2026-11-01".into(),
                    end_date: "2026-11-07".into(),
                    answers: vec![TrainingReviewAnswer {
                        question: "Q".into(),
                        answer: "a".repeat(MAX_REVIEW_ANSWER_BYTES + 1),
                        writer: NotebookEntryWriter::User,
                    }],
                    ratings: Vec::new(),
                    facts_json: None,
                },
                EditBase::Nothing
            )
            .await,
        Err(NotebookError::InvalidInput)
    );
    // Rating over 4,000 or > 6 lines refused.
    assert_eq!(
        store
            .create_training_review(
                CreateTrainingReviewInput {
                    period_kind: TrainingReviewPeriodKind::Month,
                    start_date: "2026-01-01".into(),
                    end_date: "2026-01-31".into(),
                    answers: Vec::new(),
                    ratings: vec![TrainingReviewRatingLine {
                        label: "Rapid".into(),
                        value: MAX_REVIEW_RATING_VALUE + 1,
                        writer: NotebookEntryWriter::User,
                    }],
                    facts_json: None,
                },
                EditBase::Nothing
            )
            .await,
        Err(NotebookError::InvalidInput)
    );
    assert_eq!(
        store
            .create_training_review(
                CreateTrainingReviewInput {
                    period_kind: TrainingReviewPeriodKind::Month,
                    start_date: "2026-01-01".into(),
                    end_date: "2026-01-31".into(),
                    answers: Vec::new(),
                    ratings: (0..=MAX_REVIEW_RATING_LINES)
                        .map(|i| TrainingReviewRatingLine {
                            label: format!("R{i}"),
                            value: 1500,
                            writer: NotebookEntryWriter::User,
                        })
                        .collect(),
                    facts_json: None,
                },
                EditBase::Nothing
            )
            .await,
        Err(NotebookError::InvalidInput)
    );

    // Create 7 monthly reviews + 1 skipped = 8 (hits max_reviews = 8).
    for month in 1..=7u32 {
        store
            .create_training_review(
                CreateTrainingReviewInput {
                    period_kind: TrainingReviewPeriodKind::Month,
                    start_date: format!("2026-{month:02}-01"),
                    end_date: format!("2026-{month:02}-28"),
                    answers: Vec::new(),
                    ratings: vec![TrainingReviewRatingLine {
                        label: "Lichess rapid".into(),
                        value: 1500 + month * 10,
                        writer: NotebookEntryWriter::User,
                    }],
                    facts_json: None,
                },
                EditBase::Nothing,
            )
            .await
            .unwrap();
    }
    store
        .skip_training_review(SkipTrainingReviewInput {
            period_kind: TrainingReviewPeriodKind::Month,
            start_date: "2026-08-01".into(),
            end_date: "2026-08-31".into(),
        })
        .await
        .unwrap();

    // 9th review hits Full.
    assert_eq!(
        store
            .create_training_review(
                CreateTrainingReviewInput {
                    period_kind: TrainingReviewPeriodKind::Month,
                    start_date: "2026-09-01".into(),
                    end_date: "2026-09-30".into(),
                    answers: Vec::new(),
                    ratings: Vec::new(),
                    facts_json: None,
                },
                EditBase::Nothing
            )
            .await,
        Err(NotebookError::Full)
    );

    // Earlier monthly ratings before 2026-09-01 returns at most 6 newest written months (07 down to 02).
    let earlier = store
        .earlier_monthly_ratings("2026-09-01".into())
        .await
        .unwrap();
    assert_eq!(earlier.len(), 6);
    assert_eq!(earlier[0].start_date, "2026-07-01");
    assert_eq!(earlier[0].ratings[0].value, 1570);
    assert_eq!(earlier[5].start_date, "2026-02-01");
    assert_eq!(earlier[5].ratings[0].value, 1520);

    // A period that has a row needs no room: the skipped August becomes a review.
    store
        .create_training_review(
            CreateTrainingReviewInput {
                period_kind: TrainingReviewPeriodKind::Month,
                start_date: "2026-08-01".into(),
                end_date: "2026-08-31".into(),
                answers: Vec::new(),
                ratings: Vec::new(),
                facts_json: None,
            },
            EditBase::Nothing,
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn game_note_facts_summary_excludes_partial_date_keys_and_counts_categories_and_marks() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, 100);

    let cat = store
        .create_mistake_category("Time trouble".into())
        .await
        .unwrap();
    let principle = store
        .create_entry(principle_input("Check forcing moves"))
        .await
        .unwrap();

    let make_note =
        |key: &str, date_key: Option<&str>, kept: bool, with_cat: bool| SaveGameNoteInput {
            analysis_key: key.into(),
            white: "Alice".into(),
            black: "Bob".into(),
            date: "2026.10.28".into(),
            date_key: date_key.map(String::from),
            result: "1-0".into(),
            event: "Club".into(),
            mainline_plies: 20,
            start_fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1".into(),
            orientation: BoardOrientation::White,
            mainline_san: vec!["e4".into(), "e5".into()],
            conclusion: "Note".into(),
            principle_marks: vec![GameNotePrincipleMark {
                principle_id: principle.id.clone(),
                principle_title: principle.title.clone(),
                kept,
            }],
            takeaways: vec![SaveGameNoteTakeawayInput {
                moves_before: None,
                position_fen: None,
                move_san: None,
                move_label: None,
                category_id: if with_cat { Some(cat.id.clone()) } else { None },
                text: "Takeaway".into(),
            }],
            source_id: None,
            content_id: None,
            row_number_hint: None,
            time_class: None,
        };

    // Full date inside cross-month range 20261026..20261101.
    store
        .save_game_note(
            make_note(&"a".repeat(64), Some("20261028"), true, true),
            EditBase::Replace,
        )
        .await
        .unwrap();
    store
        .save_game_note(
            make_note(&"b".repeat(64), Some("20261101"), false, false),
            EditBase::Replace,
        )
        .await
        .unwrap();
    // Partial date key 20261100 sorts between 20261026 and 20261101, MUST be excluded (difference 4).
    store
        .save_game_note(
            make_note(&"c".repeat(64), Some("20261100"), true, true),
            EditBase::Replace,
        )
        .await
        .unwrap();
    // Outside range.
    store
        .save_game_note(
            make_note(&"d".repeat(64), Some("20261102"), true, true),
            EditBase::Replace,
        )
        .await
        .unwrap();

    let summary = store
        .game_note_facts_summary(GameNoteFactsQuery {
            start_date_key: "20261026".into(),
            end_date_key: "20261101".into(),
            time_classes: Vec::new(),
        })
        .await
        .unwrap();
    assert_eq!(summary.note_count, 2);
    assert_eq!(summary.principles_kept, 1);
    assert_eq!(summary.principles_broken, 1);
    assert_eq!(summary.takeaways_by_category.len(), 2);
    assert_eq!(
        summary.takeaways_by_category[0].category_name.as_deref(),
        Some("Time trouble")
    );
    assert_eq!(summary.takeaways_by_category[0].count, 1);
    assert_eq!(summary.takeaways_by_category[1].category_id, None);
    assert_eq!(summary.takeaways_by_category[1].count, 1);
}

#[tokio::test]
async fn export_markdown_dates_entries_by_the_local_day() {
    // f-20261211-06: an entry written at 2026-12-10T23:30Z is dated 2026-12-11 at UTC+1.
    let dir = tempfile::tempdir().unwrap();
    let store = NotebookStore::for_test_in_zone(
        AppDataDir::for_test(dir.path()),
        true,
        100,
        test_clock(1_796_945_400_000),
        chrono::FixedOffset::east_opt(3_600).unwrap(),
    );
    store.create_entry(principle_input("Late")).await.unwrap();
    store
        .save_game_note(
            sample_game_note_input(sample_analysis_key("cd")),
            EditBase::Replace,
        )
        .await
        .unwrap();

    let markdown = store.export_markdown().await.unwrap();
    assert!(markdown.contains("## Game notes"), "{markdown}");
    // One entry and one game note, each with a Created and an Updated line.
    assert_eq!(
        markdown.matches("- Created: 2026-12-11\n").count(),
        2,
        "{markdown}"
    );
    assert_eq!(
        markdown.matches("- Updated: 2026-12-11\n").count(),
        2,
        "{markdown}"
    );
}

#[tokio::test]
async fn export_markdown_holds_the_player_profile_and_no_section_for_an_empty_one() {
    // f-20261224-88: the export left the profile and the chess background out without a word.
    use super::profile::{BackgroundWrite, ProfileField};
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, 100);
    let empty = store.export_markdown().await.unwrap();
    assert!(!empty.contains("Player profile"), "{empty}");

    store
        .set_player_profile_field(ProfileField::Style, "Sharp".into(), EditBase::Nothing)
        .await
        .unwrap();
    store
        .coach_save_background(
            Uuid::new_v4().to_string(),
            BackgroundWrite::Append {
                text: "a\n\n## b".into(),
            },
        )
        .await
        .unwrap();

    let markdown = store.export_markdown().await.unwrap();
    let written = store.get_player_profile().await.unwrap();
    let day = format_local_date(store.local_day().as_ref(), written.fields[0].updated_at);
    assert_eq!(
        markdown,
        format!(
            "# Coach Notebook\n\n## Player profile\n\n\
             - **Chess background** · written by the Coach · {day}\n\n  a\n\n  ## b\n\n\
             - **Playing style** · written by the player · {day}\n\n  Sharp\n\n"
        )
    );
}

#[tokio::test]
async fn export_markdown_keeps_multi_line_session_and_event_notes_inside_their_bullet() {
    // f-20261211-07: a blank line or a "## " line in a note stays inside its list item.
    use super::calendar::{CalendarEventInput, CalendarEventKind};
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, 100);
    store
        .create_session_note(CreateTrainingSessionNoteInput {
            date: "2026-11-18".into(),
            minutes: 30,
            area_id: None,
            material_id: None,
            text: "a\n\n## b\r\n- c\r## d".into(),
            task_id: None,
        })
        .await
        .unwrap();
    store
        .create_event(CalendarEventInput {
            kind: CalendarEventKind::Club,
            title: "Club evening".into(),
            start_date: "2026-12-16".into(),
            end_date: "2026-12-16".into(),
            start_time: None,
            end_time: None,
            location: String::new(),
            note: "a\n\n## b".into(),
            repeat_weekly: false,
            repeat_until: None,
            skipped_days: Vec::new(),
        })
        .await
        .unwrap();

    let markdown = store.export_markdown().await.unwrap();
    assert!(
        markdown.contains("** — 30 min: a\n\n  ## b\n  - c\n  ## d\n"),
        "{markdown}"
    );
    assert!(
        markdown.contains("Club evening: a\n\n  ## b\n"),
        "{markdown}"
    );
    let headings: Vec<&str> = markdown
        .lines()
        .filter(|line| line.starts_with("## "))
        .collect();
    assert_eq!(headings, ["## Session notes", "## Calendar"], "{markdown}");
}

#[tokio::test]
async fn export_markdown_includes_training_plan_materials_sessions_by_month_and_reviews() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, 100);

    let plan = store
        .save_training_plan(
            SaveTrainingPlanInput {
                goal: "Reach 1800 rapid".into(),
                note: "Sunday rest".into(),
                first_weekday: 1,
                areas: vec![SaveTrainingAreaInput {
                    id: None,
                    name: "Tactics".into(),
                    weekly_target_minutes: Some(120),
                    activities: Vec::new(),
                }],
                weekly_questions: vec!["What went well?".into()],
                monthly_questions: vec!["What improved?".into()],
            },
            EditBase::Replace,
        )
        .await
        .unwrap();
    let tactics_id = plan.areas[0].id.clone();

    let mat = store
        .create_material(CreateTrainingMaterialInput {
            title: "Woodpecker Method".into(),
            kind: Some("Book".into()),
            area_id: Some(tactics_id.clone()),
            location: None,
            note: "Cycle 1".into(),
            source: Some("Quality Chess".into()),
            series: Some("Tactics *books*".into()),
            status: Some(TrainingMaterialStatus::Active),
        })
        .await
        .unwrap();

    store
        .create_session_note(CreateTrainingSessionNoteInput {
            date: "2026-10-28".into(),
            minutes: 45,
            area_id: Some(tactics_id.clone()),
            material_id: Some(mat.id.clone()),
            text: "October set".into(),
            task_id: None,
        })
        .await
        .unwrap();
    store
        .create_session_note(CreateTrainingSessionNoteInput {
            date: "2026-11-18".into(),
            minutes: 30,
            area_id: Some(tactics_id),
            material_id: None,
            text: "November set".into(),
            task_id: None,
        })
        .await
        .unwrap();

    // Review with valid v1 facts.
    let valid_facts = serde_json::json!({
        "version": 1,
        "training": {
            "status": "ok",
            "areas": [{ "name": "Tactics", "minutes": 90, "targetMinutes": 120 }],
            "withoutAreaMinutes": 0,
            "totalMinutes": 90,
            "sessionCount": 2
        },
        "ownGames": {
            "status": "ok",
            "gameCount": 4,
            "mistakesByKind": {
                "allowsMate": 1,
                "missesMate": 0,
                "losesMaterial": 2,
                "missesMaterial": 0,
                "missesWin": 0,
                "decisive": 0,
                "other": 0
            },
            "cut": false
        },
        "gameNotes": {
            "status": "ok",
            "noteCount": 2,
            "takeawaysByCategory": [{ "categoryName": "Time trouble", "count": 2 }],
            "principlesKept": 3,
            "principlesBroken": 1,
            "timeClasses": ["rapid", "classical"]
        }
    })
    .to_string();

    store
        .create_training_review(
            CreateTrainingReviewInput {
                period_kind: TrainingReviewPeriodKind::Week,
                start_date: "2026-11-16".into(),
                end_date: "2026-11-22".into(),
                answers: vec![TrainingReviewAnswer {
                    question: "What went well?".into(),
                    answer: "Focused calculation".into(),
                    writer: NotebookEntryWriter::User,
                }],
                ratings: Vec::new(),
                facts_json: Some(valid_facts),
            },
            EditBase::Nothing,
        )
        .await
        .unwrap();

    // Review with unreadable / newer-version facts must NOT fail export.
    store
        .create_training_review(
            CreateTrainingReviewInput {
                period_kind: TrainingReviewPeriodKind::Month,
                start_date: "2026-10-01".into(),
                end_date: "2026-10-31".into(),
                answers: vec![TrainingReviewAnswer {
                    question: "What improved?".into(),
                    answer: "Endgame conversion".into(),
                    writer: NotebookEntryWriter::User,
                }],
                ratings: vec![TrainingReviewRatingLine {
                    label: "Rapid".into(),
                    value: 1650,
                    writer: NotebookEntryWriter::User,
                }],
                facts_json: Some(r#"{"version":99,"future":true}"#.into()),
            },
            EditBase::Nothing,
        )
        .await
        .unwrap();

    // Skipped review must NOT appear in export.
    store
        .skip_training_review(SkipTrainingReviewInput {
            period_kind: TrainingReviewPeriodKind::Week,
            start_date: "2026-11-09".into(),
            end_date: "2026-11-15".into(),
        })
        .await
        .unwrap();

    let md = store.export_markdown().await.unwrap();
    assert!(md.contains("## Training plan"));
    assert!(md.contains("Reach 1800 rapid"));
    assert!(md.contains("## Training materials"));
    assert!(md.contains("### Woodpecker Method (Active)"));
    assert!(md.contains("Source: Quality Chess · Series: Tactics \\*books\\*"));
    assert!(md.contains("## Session notes"));
    let nov_pos = md.find("### 2026-11").unwrap();
    let oct_pos = md.find("### 2026-10").unwrap();
    assert!(
        nov_pos < oct_pos,
        "session notes months must be newest first"
    );
    assert!(md.contains("## Training reviews"));
    assert!(md.contains("Focused calculation"));
    assert!(md.contains("90 min across 2 sessions"));
    assert!(md.contains("- Game notes (rapid, classical): 2 notes; principles kept: 3"));
    assert!(md.contains("Endgame conversion"));
    assert!(md.contains("Rapid: 1650"));
    assert!(md.contains("stored facts for this review could not be read"));
    assert!(!md.contains("2026-11-09"));
}

#[tokio::test]
async fn corrupt_review_answers_or_ratings_return_storage_and_export_degrades_cleanly() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, 100);

    let r1 = store
        .create_training_review(
            CreateTrainingReviewInput {
                period_kind: TrainingReviewPeriodKind::Month,
                start_date: "2026-09-01".into(),
                end_date: "2026-09-30".into(),
                answers: vec![TrainingReviewAnswer {
                    question: "Q1".into(),
                    answer: "Real answer".into(),
                    writer: NotebookEntryWriter::User,
                }],
                ratings: vec![TrainingReviewRatingLine {
                    label: "Rapid".into(),
                    value: 1650,
                    writer: NotebookEntryWriter::User,
                }],
                facts_json: None,
            },
            EditBase::Nothing,
        )
        .await
        .unwrap();

    // Corrupt AnswersJson directly in SQLite.
    let db_path = dir.path().join("coach").join("notebook.db3");
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.execute(
            "UPDATE TrainingReviews SET AnswersJson = '{not-json' WHERE Id = ?1",
            [&r1.id],
        )
        .unwrap();
    }

    assert_eq!(
        make_store(&dir, true, 100)
            .get_training_review(r1.id.clone())
            .await,
        Err(NotebookError::Storage)
    );
    assert_eq!(
        make_store(&dir, true, 100)
            .list_training_reviews(TrainingReviewListQuery {
                limit: 10,
                offset: 0,
            })
            .await,
        Err(NotebookError::Storage)
    );
    // Update checks fetch_training_review_by_id first, so it fails with Storage and never overwrites.
    assert_eq!(
        make_store(&dir, true, 100)
            .update_training_review(
                UpdateTrainingReviewInput {
                    id: r1.id.clone(),
                    answers: Vec::new(),
                    ratings: Vec::new(),
                },
                EditBase::Replace
            )
            .await,
        Err(NotebookError::Storage)
    );

    // Export never fails and writes the single degradation line instead of fabricating empty answers.
    let md = make_store(&dir, true, 100).export_markdown().await.unwrap();
    assert!(md.contains("stored text for this review could not be read"));

    // Corrupt RatingsJson as well -> earlier_monthly_ratings returns Storage.
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.execute(
            "UPDATE TrainingReviews SET AnswersJson = '[]', RatingsJson = '{bad' WHERE Id = ?1",
            [&r1.id],
        )
        .unwrap();
    }
    assert_eq!(
        make_store(&dir, true, 100)
            .earlier_monthly_ratings("2026-10-01".into())
            .await,
        Err(NotebookError::Storage)
    );
    assert_eq!(
        make_store(&dir, true, 100)
            .get_training_review(r1.id.clone())
            .await,
        Err(NotebookError::Storage)
    );
    let md2 = make_store(&dir, true, 100).export_markdown().await.unwrap();
    assert!(md2.contains("stored text for this review could not be read"));
}

#[tokio::test]
async fn training_reviews_unguarded_validation_and_capacity_branches() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, 1);

    // Answers over 8 refused.
    assert_eq!(
        store
            .create_training_review(
                CreateTrainingReviewInput {
                    period_kind: TrainingReviewPeriodKind::Week,
                    start_date: "2026-11-02".into(),
                    end_date: "2026-11-08".into(),
                    answers: (0..=MAX_REVIEW_QUESTIONS_PER_PERIOD)
                        .map(|i| TrainingReviewAnswer {
                            question: format!("Q{i}"),
                            answer: "ok".into(),
                            writer: NotebookEntryWriter::User,
                        })
                        .collect(),
                    ratings: Vec::new(),
                    facts_json: None,
                },
                EditBase::Nothing
            )
            .await,
        Err(NotebookError::InvalidInput)
    );

    // Question over 200 chars refused.
    assert_eq!(
        store
            .create_training_review(
                CreateTrainingReviewInput {
                    period_kind: TrainingReviewPeriodKind::Week,
                    start_date: "2026-11-02".into(),
                    end_date: "2026-11-08".into(),
                    answers: vec![TrainingReviewAnswer {
                        question: "q".repeat(MAX_REVIEW_QUESTION_CHARS + 1),
                        answer: "ok".into(),
                        writer: NotebookEntryWriter::User,
                    }],
                    ratings: Vec::new(),
                    facts_json: None,
                },
                EditBase::Nothing
            )
            .await,
        Err(NotebookError::InvalidInput)
    );

    // Rating label empty and over 64 chars refused.
    for bad_label in ["", "   ", &"r".repeat(MAX_REVIEW_RATING_LABEL_CHARS + 1)] {
        assert_eq!(
            store
                .create_training_review(
                    CreateTrainingReviewInput {
                        period_kind: TrainingReviewPeriodKind::Month,
                        start_date: "2026-10-01".into(),
                        end_date: "2026-10-31".into(),
                        answers: Vec::new(),
                        ratings: vec![TrainingReviewRatingLine {
                            label: bad_label.into(),
                            value: 1500,
                            writer: NotebookEntryWriter::User,
                        }],
                        facts_json: None,
                    },
                    EditBase::Nothing
                )
                .await,
            Err(NotebookError::InvalidInput)
        );
    }

    // Invalid dates & inverted ranges across offer facts, create, skip, and game-note facts.
    assert_eq!(
        store
            .training_review_offer_facts(TrainingReviewOfferFactsQuery {
                week_start_date: "2026-11-22".into(),
                week_end_date: "2026-11-16".into(),
                month_start_date: "2026-10-01".into(),
                month_end_date: "2026-10-31".into(),
            })
            .await,
        Err(NotebookError::InvalidInput)
    );
    assert_eq!(
        store
            .training_review_offer_facts(TrainingReviewOfferFactsQuery {
                week_start_date: "2026-11-16".into(),
                week_end_date: "2026-11-22".into(),
                month_start_date: "not-a-date".into(),
                month_end_date: "2026-10-31".into(),
            })
            .await,
        Err(NotebookError::InvalidInput)
    );
    assert_eq!(
        store
            .create_training_review(
                CreateTrainingReviewInput {
                    period_kind: TrainingReviewPeriodKind::Week,
                    start_date: "2026-11-22".into(),
                    end_date: "2026-11-16".into(),
                    answers: Vec::new(),
                    ratings: Vec::new(),
                    facts_json: None,
                },
                EditBase::Nothing
            )
            .await,
        Err(NotebookError::InvalidInput)
    );
    assert_eq!(
        store
            .skip_training_review(SkipTrainingReviewInput {
                period_kind: TrainingReviewPeriodKind::Week,
                start_date: "2026-02-30".into(),
                end_date: "2026-03-05".into(),
            })
            .await,
        Err(NotebookError::InvalidInput)
    );
    assert_eq!(
        store
            .skip_training_review(SkipTrainingReviewInput {
                period_kind: TrainingReviewPeriodKind::Week,
                start_date: "2026-11-22".into(),
                end_date: "2026-11-16".into(),
            })
            .await,
        Err(NotebookError::InvalidInput)
    );
    assert_eq!(
        store
            .game_note_facts_summary(GameNoteFactsQuery {
                start_date_key: "20261122".into(),
                end_date_key: "20261116".into(),
                time_classes: Vec::new(),
            })
            .await,
        Err(NotebookError::InvalidInput)
    );
    assert_eq!(
        store
            .game_note_facts_summary(GameNoteFactsQuery {
                start_date_key: "20261100".into(),
                end_date_key: "20261122".into(),
                time_classes: Vec::new(),
            })
            .await,
        Err(NotebookError::InvalidInput)
    );

    // Update on missing review -> NotFound.
    assert_eq!(
        store
            .update_training_review(
                UpdateTrainingReviewInput {
                    id: "missing-review-id".into(),
                    answers: Vec::new(),
                    ratings: Vec::new(),
                },
                EditBase::Replace
            )
            .await,
        Err(NotebookError::NotFound)
    );

    // Fill capacity (max_reviews = 1) with a skipped review.
    store
        .skip_training_review(SkipTrainingReviewInput {
            period_kind: TrainingReviewPeriodKind::Week,
            start_date: "2026-11-09".into(),
            end_date: "2026-11-15".into(),
        })
        .await
        .unwrap();

    // Update on a skipped review -> NotFound.
    let skipped_id: String = {
        let db_path = dir.path().join("coach").join("notebook.db3");
        let conn = Connection::open(&db_path).unwrap();
        conn.query_row(
            "SELECT Id FROM TrainingReviews WHERE Skipped = 1 LIMIT 1",
            [],
            |row| row.get(0),
        )
        .unwrap()
    };
    assert_eq!(
        store
            .update_training_review(
                UpdateTrainingReviewInput {
                    id: skipped_id,
                    answers: Vec::new(),
                    ratings: Vec::new(),
                },
                EditBase::Replace
            )
            .await,
        Err(NotebookError::NotFound)
    );

    // skip_training_review at capacity -> Full.
    assert_eq!(
        store
            .skip_training_review(SkipTrainingReviewInput {
                period_kind: TrainingReviewPeriodKind::Week,
                start_date: "2026-11-16".into(),
                end_date: "2026-11-22".into(),
            })
            .await,
        Err(NotebookError::Full)
    );
}

// -----------------------------------------------------------------------
// Schema v4 migration, Coach writes, change log, undo, search, export (C2, C7, C10)
// -----------------------------------------------------------------------

fn create_v3_notebook_with_entry_and_plan(
    dir: &tempfile::TempDir,
    entry_title: &str,
    plan_goal: &str,
) -> std::path::PathBuf {
    let coach_dir = dir.path().join("coach");
    fs::create_dir_all(&coach_dir).unwrap();
    let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
    let conn = Connection::open(&db_path).unwrap();
    conn.execute_batch(&notebook_schema_sql(3)).unwrap();
    conn.execute(
        "INSERT INTO Entries ( \
            Id, Kind, Title, Body, GroupName, Source, InFocus, Archived, \
            PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt \
         ) VALUES ('p-v3-1', 'principle', ?1, 'v3 body', 'Endgame', NULL, 1, 0, NULL, NULL, NULL, ?2, 1000, 1000)",
        params![entry_title, entry_title.to_lowercase()],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO TrainingPlan (Id, Goal, Note, FirstWeekday, CreatedAt, UpdatedAt) \
         VALUES (1, ?1, 'v3 note', 1, 1000, 1000)",
        params![plan_goal],
    )
    .unwrap();
    db_path
}

#[tokio::test]
async fn v4_notebook_migrates_to_v5_keeping_coach_changes_and_adding_the_profile() {
    let dir = tempfile::tempdir().unwrap();
    let coach_dir = dir.path().join("coach");
    fs::create_dir_all(&coach_dir).unwrap();
    let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(&notebook_schema_sql(4)).unwrap();
        conn.execute(
            "INSERT INTO Entries ( \
                Id, Kind, Writer, Title, Body, GroupName, Source, InFocus, Archived, \
                PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt \
             ) VALUES ('n-v4-1', 'coachNote', 'coach', 'Goal', 'FM title', NULL, NULL, 0, 0, \
                NULL, NULL, NULL, 'goal fm title', 1000, 1000)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO CoachChanges ( \
                Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, Undone \
             ) VALUES ('c-v4-1', 1000, 'turn-v4', 'written', 'n-v4-1', 'coachNote', 'Goal', 0)",
            [],
        )
        .unwrap();
    }
    let store = make_store(&dir, true, MAX_ENTRIES);
    let changes = store.list_coach_changes(None).await.unwrap();
    assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
    assert_eq!(changes.len(), 1);
    assert_eq!(changes[0].entry_kind, CoachChangeKind::CoachNote);
    assert!(changes[0].can_undo);
    assert!(dir
        .path()
        .join("coach")
        .join(BACKUPS_DIR_NAME)
        .join(migration_backup_name(5))
        .exists());
    store
        .coach_update_profile("turn-v5".into(), ProfileField::Style, "Positional".into())
        .await
        .unwrap();
    assert_eq!(
        store
            .get_player_profile()
            .await
            .unwrap()
            .text_of(ProfileField::Style),
        Some("Positional")
    );
    // The old change is still undoable after the rebuild.
    store.undo_coach_change("c-v4-1".into()).await.unwrap();
    assert!(
        store
            .list_coach_changes(Some("turn-v4".into()))
            .await
            .unwrap()[0]
            .undone
    );
}

#[tokio::test]
async fn v3_notebook_migrates_to_v4_with_backup_and_existing_entries_become_users() {
    let dir = tempfile::tempdir().unwrap();
    let db_path = create_v3_notebook_with_entry_and_plan(&dir, "Keep v3 principle", "Reach 1800");

    let backups_dir = dir.path().join("coach").join(BACKUPS_DIR_NAME);
    fs::create_dir_all(&backups_dir).unwrap();
    let tmp_path = backups_dir.join(migration_tmp_name(4));
    fs::write(&tmp_path, b"stale v4 tmp").unwrap();

    let store = make_store(&dir, true, MAX_ENTRIES);
    let listed = store
        .list_entries(default_query(NotebookEntryKind::Principle))
        .await
        .unwrap();
    assert_eq!(listed.entries.len(), 1);
    assert_eq!(listed.entries[0].title, "Keep v3 principle");
    assert_eq!(listed.entries[0].writer, NotebookEntryWriter::User);
    assert!(listed.entries[0].in_focus);
    let plan_state = store.get_training_plan().await.unwrap();
    assert_eq!(plan_state.plan.unwrap().goal, "Reach 1800");
    assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);

    let backup_path = backups_dir.join(migration_backup_name(4));
    assert!(backup_path.exists());
    assert!(!tmp_path.exists());
    assert_eq!(read_user_version(&backup_path), 3);

    // Existing migration backup is kept on a subsequent v3 open (never overwritten).
    store.shutdown().await;
    fs::write(&backup_path, b"sentinel-v4-keep").unwrap();
    fs::remove_file(&db_path).unwrap();
    create_v3_notebook_with_entry_and_plan(&dir, "Second v3", "Goal 2");
    let store2 = make_store(&dir, true, MAX_ENTRIES);
    let listed2 = store2
        .list_entries(default_query(NotebookEntryKind::Principle))
        .await
        .unwrap();
    assert_eq!(listed2.entries[0].title, "Second v3");
    assert_eq!(listed2.entries[0].writer, NotebookEntryWriter::User);
    assert_eq!(fs::read(&backup_path).unwrap(), b"sentinel-v4-keep");
}

#[tokio::test]
async fn v1_notebook_migrates_through_v2_v3_to_v4_with_all_backups() {
    let dir = tempfile::tempdir().unwrap();
    let db_path = create_v1_notebook_with_entry(&dir, "From v1 to v4");
    let store = make_store(&dir, true, MAX_ENTRIES);

    let listed = store
        .list_entries(default_query(NotebookEntryKind::Principle))
        .await
        .unwrap();
    assert_eq!(listed.entries.len(), 1);
    assert_eq!(listed.entries[0].title, "From v1 to v4");
    assert_eq!(listed.entries[0].writer, NotebookEntryWriter::User);
    assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);

    let backups_dir = dir.path().join("coach").join(BACKUPS_DIR_NAME);
    let v2_bak = backups_dir.join(migration_backup_name(2));
    let v3_bak = backups_dir.join(migration_backup_name(3));
    let v4_bak = backups_dir.join(migration_backup_name(4));
    assert!(v2_bak.exists());
    assert!(v3_bak.exists());
    assert!(v4_bak.exists());
    assert_eq!(read_user_version(&v2_bak), 1);
    assert_eq!(read_user_version(&v3_bak), 2);
    assert_eq!(read_user_version(&v4_bak), 3);
}

#[tokio::test]
async fn v3_to_v4_migration_faults_leave_v3_untouched_or_cancelled() {
    for fault in [
        MigrationFault::FailBackupCopy,
        MigrationFault::FailBackupRename,
    ] {
        let dir = tempfile::tempdir().unwrap();
        let db_path = create_v3_notebook_with_entry_and_plan(&dir, "Keep v3", "Goal");
        let store = make_store(&dir, true, MAX_ENTRIES);
        store.set_migration_fault(Some(fault));
        assert_eq!(
            store.list_coach_changes(None).await,
            Err(NotebookError::Unavailable)
        );
        assert_eq!(read_user_version(&db_path), 3);
        let backups_dir = dir.path().join("coach").join(BACKUPS_DIR_NAME);
        assert!(!backups_dir.join(migration_backup_name(4)).exists());
        assert!(!backups_dir.join(migration_tmp_name(4)).exists());
    }

    // SQL failure rolls back to v3 and keeps backup.
    {
        let dir = tempfile::tempdir().unwrap();
        let db_path = create_v3_notebook_with_entry_and_plan(&dir, "Rollback v3", "Goal");
        let store = make_store(&dir, true, MAX_ENTRIES);
        store.set_migration_fault(Some(MigrationFault::FailMigrationSql));
        assert_eq!(
            store.list_coach_changes(None).await,
            Err(NotebookError::Unavailable)
        );
        assert_eq!(read_user_version(&db_path), 3);
        assert!(dir
            .path()
            .join("coach")
            .join(BACKUPS_DIR_NAME)
            .join(migration_backup_name(4))
            .exists());
    }

    // Cancel on v3->v4 leaves v3 untouched and next request migrates to v4.
    for fault in [
        MigrationFault::CancelBeforeBackup,
        MigrationFault::CancelBeforeMigration,
    ] {
        let dir = tempfile::tempdir().unwrap();
        let db_path = create_v3_notebook_with_entry_and_plan(&dir, "Cancel v3", "Goal");
        let store = make_store(&dir, true, MAX_ENTRIES);
        store.set_migration_fault(Some(fault));
        assert_eq!(
            store.list_coach_changes(None).await,
            Err(NotebookError::Cancelled)
        );
        assert_eq!(read_user_version(&db_path), 3);
        let changes = store.list_coach_changes(None).await.unwrap();
        assert!(changes.is_empty());
        assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
    }

    // Fault on step 3->4 during a 1->2->3->4 chain leaves the file at version 3.
    {
        let dir = tempfile::tempdir().unwrap();
        let db_path = create_v1_notebook_with_entry(&dir, "Chain v1->v4 fail at v4");
        let store = make_store(&dir, true, MAX_ENTRIES);
        store.set_migration_fault_for_step(4, MigrationFault::FailMigrationSql);
        assert_eq!(
            store.list_coach_changes(None).await,
            Err(NotebookError::Unavailable)
        );
        assert_eq!(read_user_version(&db_path), 3);
        let backups_dir = dir.path().join("coach").join(BACKUPS_DIR_NAME);
        assert!(backups_dir.join(migration_backup_name(2)).exists());
        assert!(backups_dir.join(migration_backup_name(3)).exists());
        assert!(backups_dir.join(migration_backup_name(4)).exists());
    }
}

#[tokio::test]
async fn corrupt_v3_file_stays_damaged_untouched_and_not_migrated() {
    let dir = tempfile::tempdir().unwrap();
    let coach_dir = dir.path().join("coach");
    fs::create_dir_all(&coach_dir).unwrap();
    let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch("PRAGMA user_version = 3; CREATE TABLE Entries(Id TEXT);")
            .unwrap();
    }
    let original = fs::read(&db_path).unwrap();

    let store = make_store(&dir, true, MAX_ENTRIES);
    assert_eq!(
        store.list_coach_changes(None).await,
        Err(NotebookError::Damaged)
    );
    assert_eq!(fs::read(&db_path).unwrap(), original);
    assert!(!coach_dir
        .join(BACKUPS_DIR_NAME)
        .join(migration_backup_name(4))
        .exists());
}

#[tokio::test]
async fn v3_daily_backup_can_be_restored_and_migrated_to_v4_on_next_open() {
    let dir = tempfile::tempdir().unwrap();
    let coach_dir = dir.path().join("coach");
    let backups_dir = coach_dir.join(BACKUPS_DIR_NAME);
    fs::create_dir_all(&backups_dir).unwrap();

    let backup_path = backups_dir.join("notebook-20261128.db3");
    {
        let conn = Connection::open(&backup_path).unwrap();
        conn.execute_batch(&notebook_schema_sql(3)).unwrap();
        conn.execute(
            "INSERT INTO Entries ( \
                Id, Kind, Title, Body, GroupName, Source, InFocus, Archived, \
                PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt \
             ) VALUES ('p-v3-bak', 'note', 'From v3 backup', '', NULL, NULL, 0, 0, NULL, NULL, NULL, 'from v3 backup', 1000, 1000)",
            [],
        )
        .unwrap();
    }

    let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
    fs::write(&db_path, b"corrupt bytes").unwrap();

    let store = make_store(&dir, true, MAX_ENTRIES);
    assert_eq!(
        store.list_coach_changes(None).await,
        Err(NotebookError::Damaged)
    );

    let status = store.damaged_status().await.unwrap();
    assert_eq!(status.restorable_backup_date.as_deref(), Some("2026-11-28"));

    store.restore_backup().await.unwrap();
    assert_eq!(read_user_version(&db_path), 3);

    let listed = store
        .list_entries(default_query(NotebookEntryKind::Note))
        .await
        .unwrap();
    assert_eq!(listed.entries.len(), 1);
    assert_eq!(listed.entries[0].title, "From v3 backup");
    assert_eq!(listed.entries[0].writer, NotebookEntryWriter::User);
    assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
}

#[tokio::test]
async fn coach_write_change_archive_and_turn_limit() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);

    // A Coach-written lesson is stored with Writer=coach.
    let lesson = store
        .coach_write_entry(CoachWriteEntryInput {
            turn_id: "turn-1".into(),
            kind: NotebookEntryKind::Lesson,
            title: "Sicilian start".into(),
            body: String::new(),
            group: None,
            when_to_use: None,
            lesson: CoachLessonFields {
                position_fen: Some(
                    "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1".into(),
                ),
                orientation: Some(BoardOrientation::Black),
                line_san: vec!["c5".into()],
                ..Default::default()
            },
        })
        .await
        .unwrap()
        .entry;
    assert_eq!(lesson.writer, NotebookEntryWriter::Coach);
    assert_eq!(lesson.kind, NotebookEntryKind::Lesson);
    assert_eq!(
        lesson.position_fen.as_deref(),
        Some("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1")
    );
    assert_eq!(lesson.orientation, Some(BoardOrientation::Black));
    assert_eq!(lesson.line_san, vec!["c5".to_string()]);
    assert_eq!(MAX_COACH_CHANGES_PER_TURN, 20);

    // Allowed kinds: Principle, Note, CoachNote, Lesson.
    let p = store
        .coach_write_entry(CoachWriteEntryInput {
            turn_id: "turn-1".into(),
            kind: NotebookEntryKind::Principle,
            title: "Calculate forcing moves".into(),
            body: "Checks first.".into(),
            group: Some("Tactics".into()),
            when_to_use: None,

            ..Default::default()
        })
        .await
        .unwrap()
        .entry;
    assert_eq!(p.writer, NotebookEntryWriter::Coach);
    assert_eq!(p.kind, NotebookEntryKind::Principle);

    let n = store
        .coach_write_entry(CoachWriteEntryInput {
            turn_id: "turn-1".into(),
            kind: NotebookEntryKind::Note,
            title: "Endgame reminder".into(),
            body: "Activate the king.".into(),
            group: None,
            when_to_use: None,

            ..Default::default()
        })
        .await
        .unwrap()
        .entry;
    assert_eq!(n.writer, NotebookEntryWriter::Coach);

    let cn = store
        .coach_write_entry(CoachWriteEntryInput {
            turn_id: "turn-1".into(),
            kind: NotebookEntryKind::CoachNote,
            title: "Player profile".into(),
            body: "Plays 15+10 rapid, wants to reach 1800.".into(),
            group: Some("Goals".into()),
            when_to_use: None,

            ..Default::default()
        })
        .await
        .unwrap()
        .entry;
    assert_eq!(cn.writer, NotebookEntryWriter::Coach);
    assert_eq!(cn.kind, NotebookEntryKind::CoachNote);

    // 5th change in turn-1: change CoachNote.
    let cn_changed = store
        .coach_change_entry(CoachChangeEntryInput {
            turn_id: "turn-1".into(),
            id: cn.id.clone(),
            title: "Player profile updated".into(),
            body: "Plays 15+10 rapid, 5 hours a week.".into(),
            group: Some("Profile".into()),
            when_to_use: None,

            ..Default::default()
        })
        .await
        .unwrap()
        .done();
    assert_eq!(cn_changed.writer, NotebookEntryWriter::Coach);
    assert_eq!(cn_changed.title, "Player profile updated");
    assert_eq!(cn_changed.group.as_deref(), Some("Profile"));

    // 6th change in turn-1: archive Note.
    let n_archived = store
        .coach_archive_entry("turn-1".into(), n.id.clone())
        .await
        .unwrap()
        .done();
    assert!(n_archived.archived);
    assert_eq!(n_archived.writer, NotebookEntryWriter::Coach);

    // Archiving an already archived entry is refused, naming why (step 21, D).
    assert_eq!(
        store
            .coach_archive_entry("turn-1".into(), n.id.clone())
            .await,
        Ok(CoachEntryOutcome::Refused(CoachEntryRefusal::Archived))
    );
    // Changing an archived entry is refused.
    assert_eq!(
        store
            .coach_change_entry(CoachChangeEntryInput {
                turn_id: "turn-1".into(),
                id: n.id.clone(),
                title: "Nope".into(),
                body: String::new(),
                group: None,
                when_to_use: None,

                ..Default::default()
            })
            .await,
        Ok(CoachEntryOutcome::Refused(CoachEntryRefusal::Archived))
    );

    // Remaining changes in turn-1 succeed up to the cap, which the new lesson is not part of.
    for index in 6..=MAX_COACH_CHANGES_PER_TURN {
        store
            .coach_write_entry(CoachWriteEntryInput {
                turn_id: "turn-1".into(),
                kind: NotebookEntryKind::CoachNote,
                title: format!("Change {index}"),
                body: String::new(),
                group: None,
                when_to_use: None,

                ..Default::default()
            })
            .await
            .unwrap();
    }

    // The next change in turn-1 is refused with Full for write, change, and archive alike.
    assert_eq!(
        store
            .coach_write_entry(CoachWriteEntryInput {
                turn_id: "turn-1".into(),
                kind: NotebookEntryKind::CoachNote,
                title: "Over the cap".into(),
                body: String::new(),
                group: None,
                when_to_use: None,

                ..Default::default()
            })
            .await,
        Err(NotebookError::Full)
    );
    assert_eq!(
        store
            .coach_change_entry(CoachChangeEntryInput {
                turn_id: "turn-1".into(),
                id: cn.id.clone(),
                title: "Seventh via change".into(),
                body: String::new(),
                group: None,
                when_to_use: None,

                ..Default::default()
            })
            .await,
        Err(NotebookError::Full)
    );
    assert_eq!(
        store
            .coach_archive_entry("turn-1".into(), cn.id.clone())
            .await,
        Err(NotebookError::Full)
    );

    // New lessons have a cap of their own, which the other changes do not use up.
    let lesson = |turn: &str| CoachWriteEntryInput {
        turn_id: turn.into(),
        kind: NotebookEntryKind::Lesson,
        title: "Lesson".into(),
        ..Default::default()
    };
    for _ in 1..MAX_COACH_LESSONS_PER_TURN {
        store.coach_write_entry(lesson("turn-1")).await.unwrap();
    }
    assert_eq!(
        store.coach_write_entry(lesson("turn-1")).await,
        Err(NotebookError::Full)
    );
    // Lessons alone leave the other changes their whole cap.
    for _ in 0..MAX_COACH_LESSONS_PER_TURN {
        store
            .coach_write_entry(lesson("turn-lessons"))
            .await
            .unwrap();
    }
    store
        .coach_write_entry(CoachWriteEntryInput {
            kind: NotebookEntryKind::Note,
            ..lesson("turn-lessons")
        })
        .await
        .unwrap();

    // A new turn has its own budget.
    store
        .coach_write_entry(CoachWriteEntryInput {
            turn_id: "turn-2".into(),
            kind: NotebookEntryKind::CoachNote,
            title: "Fresh turn".into(),
            body: String::new(),
            group: None,
            when_to_use: None,

            ..Default::default()
        })
        .await
        .unwrap();

    let turn1_changes = store
        .list_coach_changes(Some("turn-1".into()))
        .await
        .unwrap();
    assert_eq!(
        turn1_changes.len(),
        MAX_COACH_CHANGES_PER_TURN + MAX_COACH_LESSONS_PER_TURN
    );
    let turn2_changes = store
        .list_coach_changes(Some("turn-2".into()))
        .await
        .unwrap();
    assert_eq!(turn2_changes.len(), 1);
}

fn user_note_input(title: &str) -> CreateNotebookEntryInput {
    CreateNotebookEntryInput {
        kind: NotebookEntryKind::Note,
        title: title.into(),
        body: "Mine".into(),
        group: None,
        source: None,
        in_focus: false,
        position_fen: None,
        orientation: None,
        line_san: Vec::new(),
        picture_id: None,
        when_to_use: None,

        ..Default::default()
    }
}

fn edit_input(entry: &NotebookEntry, title: &str) -> UpdateNotebookEntryInput {
    UpdateNotebookEntryInput {
        id: entry.id.clone(),
        title: title.into(),
        body: entry.body.clone(),
        group: entry.group.clone(),
        source: entry.source.clone(),
        in_focus: entry.in_focus,
        position_fen: entry.position_fen.clone(),
        orientation: entry.orientation,
        line_san: entry.line_san.clone(),
        picture_id: entry.picture_id.clone(),
        when_to_use: None,

        ..Default::default()
    }
}

/// Step 21, D: the Coach changes an entry the player wrote, which stays the player's and
/// carries the change as its mark; the player's edit clears the mark and blocks the undo.
#[tokio::test]
async fn the_coach_changes_a_players_entry_and_the_players_edit_blocks_the_undo() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let user_note = store
        .create_entry(user_note_input("User note"))
        .await
        .unwrap();
    assert!(!user_note.coach_changed);

    let changed = store
        .coach_change_entry(CoachChangeEntryInput {
            turn_id: "t1".into(),
            id: user_note.id.clone(),
            title: "Sharpened".into(),
            body: "Mine, sharper".into(),
            group: Some("Endgames".into()),
            when_to_use: None,

            ..Default::default()
        })
        .await
        .unwrap()
        .done();
    assert_eq!(changed.writer, NotebookEntryWriter::User);
    assert!(changed.coach_changed);
    assert_eq!(changed.title, "Sharpened");
    let change = &store.list_coach_changes(Some("t1".into())).await.unwrap()[0];
    assert_eq!(change.entry_kind, CoachChangeKind::Note);
    assert!(change.can_undo);

    let edited = store
        .update_entry(edit_input(&changed, "Edited by me"), EditBase::Replace)
        .await
        .unwrap();
    assert!(!edited.coach_changed, "a player write clears the mark");
    let change = &store.list_coach_changes(Some("t1".into())).await.unwrap()[0];
    assert!(!change.can_undo);
    assert_eq!(
        store.undo_coach_change(change.id.clone()).await,
        Err(NotebookError::InvalidInput)
    );
    let kept = store.list_entries_for_test(NotebookEntryKind::Note).await;
    assert_eq!(kept[0].title, "Edited by me");
}

/// Step 21, D: undo of a Coach change of the player's entry restores the text and group and
/// the mark the change replaced; a second change's undo leaves the first change's mark.
#[tokio::test]
async fn undo_of_a_change_to_a_players_entry_restores_text_and_the_previous_mark() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let user_note = store
        .create_entry(user_note_input("Original"))
        .await
        .unwrap();
    let change = |title: &str, turn: &str| CoachChangeEntryInput {
        turn_id: turn.into(),
        id: user_note.id.clone(),
        title: title.into(),
        body: format!("{title} body"),
        group: None,
        when_to_use: None,

        ..Default::default()
    };
    store
        .coach_change_entry(change("First", "t1"))
        .await
        .unwrap()
        .done();
    store
        .coach_change_entry(change("Second", "t2"))
        .await
        .unwrap()
        .done();
    let second = store.list_coach_changes(Some("t2".into())).await.unwrap()[0].clone();
    let first = store.list_coach_changes(Some("t1".into())).await.unwrap()[0].clone();
    assert!(second.can_undo);
    assert!(!first.can_undo, "a later change comes first");

    assert_eq!(store.undo_coach_change(second.id.clone()).await, Ok(None));
    let entry = store
        .list_entries_for_test(NotebookEntryKind::Note)
        .await
        .remove(0);
    assert_eq!(entry.title, "First");
    assert!(entry.coach_changed, "the first change's mark is back");
    assert!(store.list_coach_changes(Some("t1".into())).await.unwrap()[0].can_undo);

    assert_eq!(store.undo_coach_change(first.id).await, Ok(None));
    let entry = store
        .list_entries_for_test(NotebookEntryKind::Note)
        .await
        .remove(0);
    assert_eq!(entry.title, "Original");
    assert_eq!(entry.body, "Mine");
    assert!(!entry.coach_changed);
}

/// Step 21, D: a Coach change of a lesson keeps its position, line and picture; archiving a
/// principle in focus takes it out of focus; an archive of the player's entry is
/// undone with its mark.
#[tokio::test]
async fn the_coach_keeps_a_lessons_position_and_archives_a_focused_principle() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let mut input = lesson_input("Lesson");
    input.picture_id = Some(photo_id('c'));
    let lesson = store.create_entry(input).await.unwrap();
    let changed = store
        .coach_change_entry(CoachChangeEntryInput {
            turn_id: "t1".into(),
            id: lesson.id.clone(),
            title: "Lesson, clearer".into(),
            body: "Why the knight goes to d5.".into(),
            group: None,
            when_to_use: None,

            ..Default::default()
        })
        .await
        .unwrap()
        .done();
    assert_eq!(changed.position_fen, lesson.position_fen);
    assert_eq!(changed.orientation, lesson.orientation);
    assert_eq!(changed.line_san, lesson.line_san);
    assert_eq!(changed.picture_id, lesson.picture_id);
    assert_eq!(changed.kind, NotebookEntryKind::Lesson);
    assert_eq!(
        store.list_coach_changes(Some("t1".into())).await.unwrap()[0].entry_kind,
        CoachChangeKind::Lesson
    );

    let mut principle = user_note_input("Focus");
    principle.kind = NotebookEntryKind::Principle;
    principle.in_focus = true;
    let principle = store.create_entry(principle).await.unwrap();
    // A principle in focus is archived too and leaves the focus.
    let archived_principle = store
        .coach_archive_entry("t2".into(), principle.id.clone())
        .await
        .unwrap()
        .done();
    assert!(archived_principle.archived && !archived_principle.in_focus);

    let note = store
        .create_entry(user_note_input("Old idea"))
        .await
        .unwrap();
    let archived = store
        .coach_archive_entry("t3".into(), note.id.clone())
        .await
        .unwrap()
        .done();
    assert!(archived.archived && archived.coach_changed);
    let change = store
        .list_coach_changes(Some("t3".into()))
        .await
        .unwrap()
        .remove(0);
    assert_eq!(store.undo_coach_change(change.id).await, Ok(None));
    let restored = store.list_entries_for_test(NotebookEntryKind::Note).await;
    let restored = restored.iter().find(|e| e.id == note.id).unwrap();
    assert!(!restored.archived && !restored.coach_changed);
}

#[tokio::test]
async fn user_actions_claim_coach_entries_and_block_the_coachs_undo() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);

    // 1) User edit makes Coach entry the user's; the Coach's write can no longer be undone.
    let e1 = store
        .coach_write_entry(CoachWriteEntryInput {
            turn_id: "t2".into(),
            kind: NotebookEntryKind::CoachNote,
            title: "Coach note 1".into(),
            body: "Original".into(),
            group: None,
            when_to_use: None,

            ..Default::default()
        })
        .await
        .unwrap()
        .entry;
    let e1_edited = store
        .update_entry(edit_input(&e1, "Edited by user"), EditBase::Replace)
        .await
        .unwrap();
    assert_eq!(e1_edited.writer, NotebookEntryWriter::User);
    let t2_changes = store.list_coach_changes(Some("t2".into())).await.unwrap();
    assert!(!t2_changes[0].can_undo);
    assert_eq!(
        store.undo_coach_change(t2_changes[0].id.clone()).await,
        Err(NotebookError::InvalidInput)
    );

    // 2) User archive makes Coach entry the user's.
    let e2 = store
        .coach_write_entry(CoachWriteEntryInput {
            turn_id: "t3".into(),
            kind: NotebookEntryKind::CoachNote,
            title: "Coach note 2".into(),
            body: String::new(),
            group: None,
            when_to_use: None,

            ..Default::default()
        })
        .await
        .unwrap()
        .entry;
    let e2_archived = store.set_entry_archived(e2.id.clone(), true).await.unwrap();
    assert_eq!(e2_archived.writer, NotebookEntryWriter::User);

    // 3) User restore of a Coach-archived entry makes it the user's; the archive's undo is
    // refused.
    let e3 = store
        .coach_write_entry(CoachWriteEntryInput {
            turn_id: "t4".into(),
            kind: NotebookEntryKind::CoachNote,
            title: "Coach note 3".into(),
            body: String::new(),
            group: None,
            when_to_use: None,

            ..Default::default()
        })
        .await
        .unwrap()
        .entry;
    store
        .coach_archive_entry("t4".into(), e3.id.clone())
        .await
        .unwrap()
        .done();
    let e3_restored = store
        .set_entry_archived(e3.id.clone(), false)
        .await
        .unwrap();
    assert_eq!(e3_restored.writer, NotebookEntryWriter::User);
    let archive = store
        .list_coach_changes(Some("t4".into()))
        .await
        .unwrap()
        .remove(0);
    assert_eq!(
        store.undo_coach_change(archive.id).await,
        Err(NotebookError::InvalidInput)
    );

    // 4) User focus set makes Coach principle the user's.
    let p1 = store
        .coach_write_entry(CoachWriteEntryInput {
            turn_id: "t5".into(),
            kind: NotebookEntryKind::Principle,
            title: "Coach principle".into(),
            body: String::new(),
            group: None,
            when_to_use: None,

            ..Default::default()
        })
        .await
        .unwrap()
        .entry;
    let p1_focused = store
        .set_principle_focus(p1.id.clone(), true)
        .await
        .unwrap();
    assert_eq!(p1_focused.writer, NotebookEntryWriter::User);
    assert!(
        store
            .coach_archive_entry("t5".into(), p1.id.clone())
            .await
            .unwrap()
            .done()
            .archived
    );
}

#[tokio::test]
async fn coach_change_undo_all_actions_ordering_idempotency_and_not_found() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);

    // Write -> Change -> Archive on the same entry.
    let entry = store
        .coach_write_entry(CoachWriteEntryInput {
            turn_id: "turn-a".into(),
            kind: NotebookEntryKind::CoachNote,
            title: "Initial title".into(),
            body: "Initial body".into(),
            group: Some("Initial group".into()),
            when_to_use: None,

            ..Default::default()
        })
        .await
        .unwrap()
        .entry;
    store
        .coach_change_entry(CoachChangeEntryInput {
            turn_id: "turn-a".into(),
            id: entry.id.clone(),
            title: "Changed title".into(),
            body: "Changed body".into(),
            group: None,
            when_to_use: None,

            ..Default::default()
        })
        .await
        .unwrap();
    store
        .coach_archive_entry("turn-a".into(), entry.id.clone())
        .await
        .unwrap()
        .done();

    let changes = store
        .list_coach_changes(Some("turn-a".into()))
        .await
        .unwrap();
    assert_eq!(changes.len(), 3);
    // Newest first: archived (can_undo), changed (!can_undo), written (!can_undo).
    let archived_rec = &changes[0];
    let changed_rec = &changes[1];
    let written_rec = &changes[2];
    assert_eq!(archived_rec.action, CoachChangeAction::Archived);
    assert!(archived_rec.can_undo);
    assert_eq!(changed_rec.action, CoachChangeAction::Changed);
    assert!(!changed_rec.can_undo);
    assert_eq!(written_rec.action, CoachChangeAction::Written);
    assert!(!written_rec.can_undo);

    // Undoing an earlier record while a later Coach change exists -> InvalidInput.
    assert_eq!(
        store.undo_coach_change(changed_rec.id.clone()).await,
        Err(NotebookError::InvalidInput)
    );
    assert_eq!(
        store.undo_coach_change(written_rec.id.clone()).await,
        Err(NotebookError::InvalidInput)
    );

    // 1) Undo archived -> entry restored, still Coach's.
    store
        .undo_coach_change(archived_rec.id.clone())
        .await
        .unwrap();
    let listed = store
        .list_entries(default_query(NotebookEntryKind::CoachNote))
        .await
        .unwrap();
    assert_eq!(listed.entries.len(), 1);
    assert!(!listed.entries[0].archived);
    assert_eq!(listed.entries[0].writer, NotebookEntryWriter::Coach);

    // Undoing an already-undone record succeeds as a no-op.
    store
        .undo_coach_change(archived_rec.id.clone())
        .await
        .unwrap();

    // 2) Undo changed -> previous title, body, group restored, search text updated.
    let changes_after_1 = store
        .list_coach_changes(Some("turn-a".into()))
        .await
        .unwrap();
    assert!(changes_after_1[0].undone);
    assert!(!changes_after_1[0].can_undo);
    assert!(changes_after_1[1].can_undo);

    store
        .undo_coach_change(changed_rec.id.clone())
        .await
        .unwrap();
    let listed = store
        .list_entries(NotebookListQuery {
            kind: NotebookEntryKind::CoachNote,
            include_archived: false,
            search: Some("initial body".into()),
            limit: 50,
            offset: 0,
        })
        .await
        .unwrap();
    assert_eq!(listed.entries.len(), 1);
    assert_eq!(listed.entries[0].title, "Initial title");
    assert_eq!(listed.entries[0].body, "Initial body");
    assert_eq!(listed.entries[0].group.as_deref(), Some("Initial group"));
    assert_eq!(listed.entries[0].writer, NotebookEntryWriter::Coach);

    // 3) Undo written -> entry deleted.
    store
        .undo_coach_change(written_rec.id.clone())
        .await
        .unwrap();
    let listed = store
        .list_entries(NotebookListQuery {
            kind: NotebookEntryKind::CoachNote,
            include_archived: true,
            search: None,
            limit: 50,
            offset: 0,
        })
        .await
        .unwrap();
    assert!(listed.entries.is_empty());

    // Missing entry -> NotFound.
    let e_del = store
        .coach_write_entry(CoachWriteEntryInput {
            turn_id: "turn-b".into(),
            kind: NotebookEntryKind::CoachNote,
            title: "Will be deleted".into(),
            body: String::new(),
            group: None,
            when_to_use: None,

            ..Default::default()
        })
        .await
        .unwrap()
        .entry;
    let rec_del = store
        .list_coach_changes(Some("turn-b".into()))
        .await
        .unwrap()
        .pop()
        .unwrap();
    store.delete_entry(e_del.id).await.unwrap();
    let rec_after_del = store
        .list_coach_changes(Some("turn-b".into()))
        .await
        .unwrap()
        .pop()
        .unwrap();
    assert!(!rec_after_del.can_undo);
    assert_eq!(
        store.undo_coach_change(rec_del.id).await,
        Err(NotebookError::NotFound)
    );

    // Unknown change id -> NotFound.
    assert_eq!(
        store.undo_coach_change("no-such-change".into()).await,
        Err(NotebookError::NotFound)
    );
}

#[tokio::test]
async fn coach_change_log_prunes_at_500_and_list_returns_newest_50() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);

    let entry = store
        .coach_write_entry(CoachWriteEntryInput {
            turn_id: "turn-0".into(),
            kind: NotebookEntryKind::CoachNote,
            title: "Base".into(),
            body: String::new(),
            group: None,
            when_to_use: None,

            ..Default::default()
        })
        .await
        .unwrap()
        .entry;
    let oldest_change_id = store
        .list_coach_changes(Some("turn-0".into()))
        .await
        .unwrap()[0]
        .id
        .clone();

    // Add 505 more changes across distinct turns (total 506; oldest 6 pruned).
    for i in 1..=505 {
        store
            .coach_change_entry(CoachChangeEntryInput {
                turn_id: format!("turn-{i}"),
                id: entry.id.clone(),
                title: format!("Title {i}"),
                body: String::new(),
                group: None,
                when_to_use: None,

                ..Default::default()
            })
            .await
            .unwrap();
    }

    // Verify DB retains at most 500 rows.
    let total_rows: i64 = {
        let db_path = dir.path().join("coach").join(NOTEBOOK_FILE_NAME);
        let conn = Connection::open(&db_path).unwrap();
        conn.query_row("SELECT COUNT(*) FROM CoachChanges", [], |row| row.get(0))
            .unwrap()
    };
    assert_eq!(total_rows, MAX_COACH_CHANGES_LOG as i64);

    // Dropped record returns NotFound on undo.
    assert_eq!(
        store.undo_coach_change(oldest_change_id).await,
        Err(NotebookError::NotFound)
    );

    // list_coach_changes(None) returns newest 50, newest first.
    let newest = store.list_coach_changes(None).await.unwrap();
    assert_eq!(newest.len(), MAX_COACH_CHANGES_LIST_LIMIT);
    assert_eq!(newest[0].entry_title, "Title 505");
    assert!(newest[0].can_undo);
    assert_eq!(newest[49].entry_title, "Title 456");
    assert!(!newest[49].can_undo);
}

#[tokio::test]
async fn search_finds_coach_notes_and_export_includes_section_and_writers() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);

    store
        .create_entry(CreateNotebookEntryInput {
            kind: NotebookEntryKind::Principle,
            title: "My own principle".into(),
            body: "Check queen safety.".into(),
            group: None,
            source: None,
            in_focus: false,
            position_fen: None,
            orientation: None,
            line_san: Vec::new(),
            picture_id: None,
            when_to_use: None,

            ..Default::default()
        })
        .await
        .unwrap();

    let coach_note = store
        .coach_write_entry(CoachWriteEntryInput {
            turn_id: "turn-export".into(),
            kind: NotebookEntryKind::CoachNote,
            title: "Time trouble pattern".into(),
            body: "Often spends 8 minutes on move 12.".into(),
            group: Some("Habits".into()),
            when_to_use: None,

            ..Default::default()
        })
        .await
        .unwrap()
        .entry;

    // Search finds the Coach's note and counts it.
    let search_res = store
        .list_entries(NotebookListQuery {
            kind: NotebookEntryKind::CoachNote,
            include_archived: false,
            search: Some("MOVE 12".into()),
            limit: 50,
            offset: 0,
        })
        .await
        .unwrap();
    assert_eq!(search_res.entries.len(), 1);
    assert_eq!(search_res.entries[0].id, coach_note.id);
    assert_eq!(search_res.counts.coach_notes, 1);

    // Markdown export includes Coach's notes section and writer lines for every entry.
    let md = store.export_markdown().await.unwrap();
    assert!(md.contains("## Principles\n"));
    assert!(md.contains("#### My own principle\n\n- Written by: User\n"));
    assert!(md.contains("## Coach's notes\n"));
    assert!(md.contains("#### Time trouble pattern\n\n- Written by: Coach\n"));
}

#[tokio::test]
async fn coach_change_log_orders_and_prunes_by_monotonic_seq_even_when_clock_steps_backwards() {
    let dir = tempfile::tempdir().unwrap();
    let clock_val = Arc::new(AtomicI64::new(5_000_000));
    let clock_ref = Arc::clone(&clock_val);
    let store = NotebookStore::for_test(
        AppDataDir::for_test(dir.path()),
        true,
        MAX_ENTRIES,
        Arc::new(move || clock_ref.load(Ordering::SeqCst)),
    );

    // First change at t = 5_000_000.
    let entry = store
        .coach_write_entry(CoachWriteEntryInput {
            turn_id: "turn-back".into(),
            kind: NotebookEntryKind::CoachNote,
            title: "Earlier at higher timestamp".into(),
            body: String::new(),
            group: None,
            when_to_use: None,

            ..Default::default()
        })
        .await
        .unwrap()
        .entry;
    let first_id = store
        .list_coach_changes(Some("turn-back".into()))
        .await
        .unwrap()[0]
        .id
        .clone();

    // Wall clock steps backwards on every subsequent change, so surviving rows have timestamps
    // that strictly disagree with their monotonic Seq order (Later 500 has the smallest
    // ChangedAt but the highest Seq).
    for i in 1..=500_i64 {
        clock_val.store(4_000_000 - i * 1_000, Ordering::SeqCst);
        store
            .coach_change_entry(CoachChangeEntryInput {
                turn_id: format!("turn-later-{i}"),
                id: entry.id.clone(),
                title: format!("Later {i}"),
                body: String::new(),
                group: None,
                when_to_use: None,

                ..Default::default()
            })
            .await
            .unwrap();
    }

    // The earliest Seq record (with the highest timestamp) was pruned, NOT the newest Seq record.
    assert_eq!(
        store.undo_coach_change(first_id).await,
        Err(NotebookError::NotFound)
    );
    // list_coach_changes orders surviving rows by Seq DESC, NOT ChangedAt DESC.
    let newest = store.list_coach_changes(None).await.unwrap();
    assert_eq!(newest[0].entry_title, "Later 500");
    assert!(newest[0].can_undo);
    assert_eq!(newest[1].entry_title, "Later 499");
    assert!(!newest[1].can_undo);
    assert!(newest[0].changed_at < newest[1].changed_at);
}

#[tokio::test]
async fn coach_change_log_failure_rolls_back_write_change_and_archive() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);

    // 1) Write rolled back when log insert fails.
    store.set_coach_change_log_fault(true);
    assert_eq!(
        store
            .coach_write_entry(CoachWriteEntryInput {
                turn_id: "turn-rb".into(),
                kind: NotebookEntryKind::CoachNote,
                title: "Should roll back".into(),
                body: "Never persisted".into(),
                group: None,
                when_to_use: None,

                ..Default::default()
            })
            .await,
        Err(NotebookError::Storage)
    );
    let listed = store
        .list_entries(default_query(NotebookEntryKind::CoachNote))
        .await
        .unwrap();
    assert!(listed.entries.is_empty());
    assert!(store.list_coach_changes(None).await.unwrap().is_empty());

    // Write cleanly once.
    let entry = store
        .coach_write_entry(CoachWriteEntryInput {
            turn_id: "turn-ok".into(),
            kind: NotebookEntryKind::CoachNote,
            title: "Original".into(),
            body: "Original body".into(),
            group: Some("G1".into()),
            when_to_use: None,

            ..Default::default()
        })
        .await
        .unwrap()
        .entry;

    // 2) Change rolled back when log insert fails.
    store.set_coach_change_log_fault(true);
    assert_eq!(
        store
            .coach_change_entry(CoachChangeEntryInput {
                turn_id: "turn-rb".into(),
                id: entry.id.clone(),
                title: "Mutated".into(),
                body: "Mutated body".into(),
                group: None,
                when_to_use: None,

                ..Default::default()
            })
            .await,
        Err(NotebookError::Storage)
    );
    let listed = store
        .list_entries(default_query(NotebookEntryKind::CoachNote))
        .await
        .unwrap();
    assert_eq!(listed.entries[0].title, "Original");
    assert_eq!(listed.entries[0].body, "Original body");
    assert_eq!(listed.entries[0].group.as_deref(), Some("G1"));
    assert_eq!(store.list_coach_changes(None).await.unwrap().len(), 1);

    // 3) Archive rolled back when log insert fails.
    store.set_coach_change_log_fault(true);
    assert_eq!(
        store
            .coach_archive_entry("turn-rb".into(), entry.id.clone())
            .await,
        Err(NotebookError::Storage)
    );
    let listed = store
        .list_entries(default_query(NotebookEntryKind::CoachNote))
        .await
        .unwrap();
    assert_eq!(listed.entries.len(), 1);
    assert!(!listed.entries[0].archived);
    assert_eq!(store.list_coach_changes(None).await.unwrap().len(), 1);
}

#[tokio::test]
async fn material_totals_sums_time_per_material() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, 100);
    let empty = store.material_totals().await.unwrap();
    assert_eq!(
        empty,
        MaterialTotals {
            by_material: vec![]
        }
    );

    let material = |title: &str| CreateTrainingMaterialInput {
        title: title.into(),
        kind: None,
        area_id: None,
        location: None,
        note: String::new(),
        source: None,
        series: None,
        status: None,
    };
    let a = store.create_material(material("Woodpecker")).await.unwrap();
    let b = store
        .create_material(material("Endgame course"))
        .await
        .unwrap();
    let _c = store
        .create_material(material("Unused book"))
        .await
        .unwrap();
    store
        .set_material_status(b.id.clone(), Some(TrainingMaterialStatus::Completed))
        .await
        .unwrap();
    for (date, minutes, material_id) in [
        ("2026-11-24", 45, Some(a.id.clone())),
        ("2026-11-26", 30, Some(a.id.clone())),
        ("2026-10-01", 20, Some(b.id.clone())),
        ("2026-11-27", 15, None),
    ] {
        store
            .create_session_note(CreateTrainingSessionNoteInput {
                date: date.into(),
                minutes,
                area_id: None,
                material_id,
                text: String::new(),
                task_id: None,
            })
            .await
            .unwrap();
    }
    let totals = store.material_totals().await.unwrap();
    let mut by_material = totals.by_material.clone();
    by_material.sort_by_key(|x| x.minutes);
    assert_eq!(
        by_material,
        vec![
            MaterialTime {
                material_id: b.id.clone(),
                minutes: 20,
                sessions: 1,
                last_date: "2026-10-01".into(),
            },
            MaterialTime {
                material_id: a.id.clone(),
                minutes: 75,
                sessions: 2,
                last_date: "2026-11-26".into(),
            },
        ]
    );
}

// -- Notes import (Coach 5a) ---------------------------------------------------------

fn check(title: &str, body: &str) -> ImportCheckProposal {
    ImportCheckProposal {
        title: title.into(),
        body: body.into(),
    }
}

fn import_entry(kind: NotebookEntryKind, title: &str) -> ImportSaveEntry {
    ImportSaveEntry {
        kind,
        title: title.into(),
        body: "From my notes.".into(),
        group: Some("Openings".into()),
        position_fen: None,
        orientation: None,
    }
}

#[tokio::test]
async fn the_import_check_compares_titles_and_long_bodies_without_case_and_white_space() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, 10);
    let mut kept = principle_input("Develop  your PIECES");
    kept.body = "Bring every piece out before the queen moves.".into();
    store.create_entry(kept).await.unwrap();
    let mut short = note_input("Short body");
    short.body = "Castle early.".into();
    store.create_entry(short).await.unwrap();
    // Bodies of exactly 19 and 20 characters after normalising: only the second is compared.
    let mut nineteen = note_input("Nineteen");
    nineteen.body = "abcdefghij  klmnopqr".into();
    store.create_entry(nineteen).await.unwrap();
    let mut twenty = note_input("Twenty");
    twenty.body = "abcdefghij klmnopqrs".into();
    store.create_entry(twenty).await.unwrap();
    let archived = store
        .create_entry(note_input("Archived title"))
        .await
        .unwrap();
    store.set_entry_archived(archived.id, true).await.unwrap();

    let result = store
        .import_check(vec![
            check(" develop your\tpieces ", ""),
            check("Other", "bring every piece out   before the QUEEN moves."),
            check("Other", "castle early."),
            check("Archived title", ""),
            check("New", ""),
            check("Other", "ABCDEFGHIJ KLMNOPQR"),
            check("Other", "ABCDEFGHIJ\tKLMNOPQRS"),
        ])
        .await
        .unwrap();
    // By title, by a body of at least 20 characters; short bodies and archived entries never.
    assert_eq!(
        result.in_notebook,
        vec![true, true, false, false, false, false, true]
    );
    assert_eq!(result.free, 5);
}

#[tokio::test]
async fn the_import_check_refuses_a_page_over_fifty_and_a_field_over_its_bound() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let page: Vec<_> = (0..MAX_IMPORT_CHECK_PAGE)
        .map(|n| check(&format!("T{n}"), ""))
        .collect();
    assert_eq!(
        store
            .import_check(page.clone())
            .await
            .unwrap()
            .in_notebook
            .len(),
        MAX_IMPORT_CHECK_PAGE
    );
    let mut over = page;
    over.push(check("one more", ""));
    assert_eq!(
        store.import_check(over).await,
        Err(NotebookError::InvalidInput)
    );
    assert_eq!(
        store
            .import_check(vec![check(&"t".repeat(MAX_TITLE_CHARS + 1), "")])
            .await,
        Err(NotebookError::InvalidInput)
    );
    assert_eq!(
        store
            .import_check(vec![check("t", &"b".repeat(MAX_BODY_BYTES + 1))])
            .await,
        Err(NotebookError::InvalidInput)
    );
}

#[tokio::test]
async fn the_import_save_stores_every_entry_as_the_users_with_its_source_in_one_go() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, 10);
    let saved = store
        .import_save(
            vec![
                import_entry(NotebookEntryKind::Principle, "Develop"),
                import_entry(NotebookEntryKind::Lesson, "Rook endgames"),
                import_entry(NotebookEntryKind::Note, "Trainer"),
            ],
            "Import, Schach-Training.docx, 30.11.2026".into(),
        )
        .await
        .unwrap();
    assert_eq!(saved, 3);
    for kind in [
        NotebookEntryKind::Principle,
        NotebookEntryKind::Lesson,
        NotebookEntryKind::Note,
    ] {
        let list = store.list_entries(default_query(kind)).await.unwrap();
        assert_eq!(list.entries.len(), 1);
        let entry = &list.entries[0];
        assert_eq!(entry.writer, NotebookEntryWriter::User);
        assert_eq!(
            entry.source.as_deref(),
            Some("Import, Schach-Training.docx, 30.11.2026")
        );
        assert_eq!(entry.group.as_deref(), Some("Openings"));
        assert!(entry.position_fen.is_none() && !entry.in_focus && !entry.archived);
    }
}

#[tokio::test]
async fn the_import_save_is_one_transaction_and_takes_at_most_six_hundred_entries() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    store.create_entry(note_input("Existing")).await.unwrap();
    let source = || "Import, pasted text, 30.11.2026".to_owned();
    let notes = || async {
        store
            .list_entries(default_query(NotebookEntryKind::Note))
            .await
            .unwrap()
            .entries
            .len()
    };

    // A failure in the middle of the inserts (a trigger refuses the second row after every
    // check has passed) leaves none of the earlier rows behind.
    let conn = Connection::open(dir.path().join("coach").join(NOTEBOOK_FILE_NAME)).unwrap();
    conn.execute_batch(
        "CREATE TRIGGER refuse_boom BEFORE INSERT ON Entries WHEN NEW.Title = 'boom' \
         BEGIN SELECT RAISE(ABORT, 'refused'); END;",
    )
    .unwrap();
    drop(conn);
    let refused = store
        .import_save(
            vec![
                import_entry(NotebookEntryKind::Note, "first"),
                import_entry(NotebookEntryKind::Note, "boom"),
                import_entry(NotebookEntryKind::Note, "third"),
            ],
            source(),
        )
        .await;
    assert!(refused.is_err());
    assert_eq!(notes().await, 1);

    // 600 entries are one import's bound; 601 are refused before anything is written.
    let many = |count: usize| -> Vec<ImportSaveEntry> {
        (0..count)
            .map(|n| import_entry(NotebookEntryKind::Note, &format!("Entry {n}")))
            .collect()
    };
    assert_eq!(
        store
            .import_save(many(MAX_IMPORT_SAVE_ENTRIES + 1), source())
            .await,
        Err(NotebookError::InvalidInput)
    );
    assert_eq!(notes().await, 1);
    assert_eq!(
        store
            .import_save(many(MAX_IMPORT_SAVE_ENTRIES), source())
            .await,
        Ok(MAX_IMPORT_SAVE_ENTRIES as u32)
    );
}

#[tokio::test]
async fn the_import_save_stores_a_lessons_confirmed_position_and_refuses_a_refused_one_whole() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, 10);
    let source = || "Import, Diagrams.docx, 01.12.2026".to_owned();
    let fen = "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1";
    let mut lesson = import_entry(NotebookEntryKind::Lesson, "King in front of the pawn");
    lesson.position_fen = Some(fen.into());
    lesson.orientation = Some(BoardOrientation::Black);
    let mut without_orientation = import_entry(NotebookEntryKind::Lesson, "White below");
    without_orientation.position_fen = Some(format!("  {fen}  "));
    let plain = import_entry(NotebookEntryKind::Lesson, "No position");
    assert_eq!(
        store
            .import_save(vec![lesson, without_orientation, plain], source())
            .await,
        Ok(3)
    );
    let lessons = store
        .list_entries(default_query(NotebookEntryKind::Lesson))
        .await
        .unwrap()
        .entries;
    let by_title = |title: &str| {
        lessons
            .iter()
            .find(|entry| entry.title == title)
            .expect("saved")
            .clone()
    };
    let stored = by_title("King in front of the pawn");
    assert_eq!(stored.position_fen.as_deref(), Some(fen));
    assert_eq!(stored.orientation, Some(BoardOrientation::Black));
    assert_eq!(stored.source.as_deref(), Some(source().as_str()));
    // A position without an orientation is seen from White's side, trimmed as sent.
    let white = by_title("White below");
    assert_eq!(white.position_fen.as_deref(), Some(fen));
    assert_eq!(white.orientation, Some(BoardOrientation::White));
    let none = by_title("No position");
    assert_eq!(none.position_fen, None);
    assert_eq!(none.orientation, None);

    // A refused position refuses the whole save: bad shape, a position on a principle or a
    // note, an orientation without a position.
    let mut control = import_entry(NotebookEntryKind::Lesson, "Control");
    control.position_fen = Some("4k3/8/8/8/8/8/4P3/4K3 w - -\n0 1".into());
    let mut too_long = import_entry(NotebookEntryKind::Lesson, "Too long");
    too_long.position_fen = Some("8".repeat(MAX_POSITION_FEN_CHARS + 1));
    let mut non_ascii = import_entry(NotebookEntryKind::Lesson, "Non ASCII");
    non_ascii.position_fen = Some("4k3/8/8/8/8/8/4P3/4K3 w - – 0 1".into());
    let mut on_principle = import_entry(NotebookEntryKind::Principle, "On a principle");
    on_principle.position_fen = Some(fen.into());
    let mut on_note = import_entry(NotebookEntryKind::Note, "On a note");
    on_note.orientation = Some(BoardOrientation::White);
    let mut orientation_only = import_entry(NotebookEntryKind::Lesson, "Orientation only");
    orientation_only.orientation = Some(BoardOrientation::Black);
    for refused in [
        control,
        too_long,
        non_ascii,
        on_principle,
        on_note,
        orientation_only,
    ] {
        let title = refused.title.clone();
        assert_eq!(
            store
                .import_save(
                    vec![import_entry(NotebookEntryKind::Note, "Kept back"), refused],
                    source()
                )
                .await,
            Err(NotebookError::InvalidInput),
            "{title}"
        );
    }
    let notes = store
        .list_entries(default_query(NotebookEntryKind::Note))
        .await
        .unwrap()
        .entries;
    assert!(notes.is_empty());
}

#[test]
fn an_import_save_entry_takes_an_optional_position_and_refuses_unknown_fields() {
    let entry: ImportSaveEntry = serde_json::from_value(serde_json::json!({
        "kind": "lesson", "title": "t", "body": "", "group": null,
        "positionFen": "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1", "orientation": "black"
    }))
    .unwrap();
    assert_eq!(entry.orientation, Some(BoardOrientation::Black));
    let plain: ImportSaveEntry = serde_json::from_value(serde_json::json!({
        "kind": "note", "title": "t", "body": "", "group": null
    }))
    .unwrap();
    assert_eq!(plain.position_fen, None);
    assert!(
        serde_json::from_value::<ImportSaveEntry>(serde_json::json!({
            "kind": "lesson", "title": "t", "body": "", "group": null, "picture": "data:x"
        }))
        .is_err()
    );
}

#[tokio::test]
async fn the_import_save_stores_nothing_when_one_entry_is_refused_or_the_notebook_would_be_full() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, 3);
    store.create_entry(note_input("Existing")).await.unwrap();
    let source = || "Import, pasted text, 30.11.2026".to_owned();
    let count = || async {
        let mut total = 0;
        for kind in [NotebookEntryKind::Principle, NotebookEntryKind::Note] {
            total += store
                .list_entries(default_query(kind))
                .await
                .unwrap()
                .entries
                .len();
        }
        total
    };

    // One title over its bound, a coach note, an over-long source, no entries: nothing stored.
    let mut bad = import_entry(NotebookEntryKind::Note, "b");
    bad.title = "t".repeat(MAX_TITLE_CHARS + 1);
    for (entries, source) in [
        (
            vec![import_entry(NotebookEntryKind::Principle, "a"), bad],
            source(),
        ),
        (
            vec![import_entry(NotebookEntryKind::CoachNote, "c")],
            source(),
        ),
        (
            vec![import_entry(NotebookEntryKind::Procedure, "p")],
            source(),
        ),
        (
            vec![import_entry(NotebookEntryKind::Note, "d")],
            "s".repeat(MAX_SOURCE_CHARS + 1),
        ),
        (
            vec![import_entry(NotebookEntryKind::Note, "e")],
            "  ".to_owned(),
        ),
        (Vec::new(), source()),
    ] {
        assert_eq!(
            store.import_save(entries, source).await,
            Err(NotebookError::InvalidInput)
        );
    }
    assert_eq!(count().await, 1);

    // Three more would pass the capacity of 3: `full`, and nothing stored.
    let three: Vec<_> = ["x", "y", "z"]
        .iter()
        .map(|title| import_entry(NotebookEntryKind::Principle, title))
        .collect();
    assert_eq!(
        store.import_save(three.clone(), source()).await,
        Err(NotebookError::Full)
    );
    assert_eq!(count().await, 1);
    assert_eq!(
        store.import_save(three[..2].to_vec(), source()).await,
        Ok(2)
    );
    assert_eq!(count().await, 3);
    assert_eq!(store.import_check(vec![]).await.unwrap().free, 0);
}

// -----------------------------------------------------------------------
// Schema 6: a lesson's picture (photo store id) and the photo sweep's read
// -----------------------------------------------------------------------

pub(super) fn photo_id(hex: char) -> String {
    std::iter::repeat_n(hex, crate::db::scoresheet_photo_tag::PHOTO_ID_HEX_LEN).collect()
}

#[tokio::test]
async fn v5_notebook_migrates_to_v6_and_its_lessons_have_no_picture() {
    let dir = tempfile::tempdir().unwrap();
    let coach_dir = dir.path().join("coach");
    fs::create_dir_all(&coach_dir).unwrap();
    let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(&notebook_schema_sql(5)).unwrap();
        conn.execute(
            "INSERT INTO Entries ( \
                Id, Kind, Writer, Title, Body, GroupName, Source, InFocus, Archived, \
                PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt \
             ) VALUES ('l-v5-1', 'lesson', 'user', 'Old lesson', '', NULL, NULL, 0, 0, \
                NULL, NULL, NULL, 'old lesson', 1000, 1000)",
            [],
        )
        .unwrap();
    }
    let store = make_store(&dir, true, MAX_ENTRIES);
    let listed = store
        .list_entries(default_query(NotebookEntryKind::Lesson))
        .await
        .unwrap();
    assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
    assert_eq!(listed.entries.len(), 1);
    assert_eq!(listed.entries[0].title, "Old lesson");
    assert_eq!(listed.entries[0].picture_id, None);
    let backup = coach_dir
        .join(BACKUPS_DIR_NAME)
        .join(migration_backup_name(6));
    assert_eq!(read_user_version(&backup), 5);
}

// -----------------------------------------------------------------------
// Schema 7: the chess background field (step 19, E)
// -----------------------------------------------------------------------

#[tokio::test]
async fn v6_notebook_migrates_to_v7_keeps_its_profile_and_takes_a_background() {
    let dir = tempfile::tempdir().unwrap();
    let coach_dir = dir.path().join("coach");
    fs::create_dir_all(&coach_dir).unwrap();
    let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(&notebook_schema_sql(6)).unwrap();
        conn.execute(
            "INSERT INTO PlayerProfile (Field, Text, Writer, UpdatedAt) \
             VALUES ('style', 'Positional', 'coach', 1000), ('other', 'Blitz fan', 'user', 2000)",
            [],
        )
        .unwrap();
        // Schema 6 refuses the new field: the reason for the rebuild.
        assert!(conn
            .execute(
                "INSERT INTO PlayerProfile (Field, Text, Writer, UpdatedAt) \
                 VALUES ('background', 'x', 'user', 1)",
                [],
            )
            .is_err());
    }
    let store = make_store(&dir, true, MAX_ENTRIES);
    let profile = store.get_player_profile().await.unwrap();
    assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
    assert_eq!(profile.text_of(ProfileField::Style), Some("Positional"));
    assert_eq!(profile.text_of(ProfileField::Other), Some("Blitz fan"));
    let profile = store
        .set_player_profile_field(
            ProfileField::Background,
            "Ich spiele seit 1998.".into(),
            EditBase::Replace,
        )
        .await
        .unwrap();
    assert_eq!(
        profile.fields.iter().map(|f| f.field).collect::<Vec<_>>(),
        vec![
            ProfileField::Background,
            ProfileField::Style,
            ProfileField::Other
        ]
    );
    let backup = coach_dir
        .join(BACKUPS_DIR_NAME)
        .join(migration_backup_name(7));
    assert_eq!(read_user_version(&backup), 6);
}

// -----------------------------------------------------------------------
// Schema 8: tasks and dates (step 20)
// -----------------------------------------------------------------------

#[tokio::test]
async fn v7_notebook_migrates_to_v8_keeps_its_sessions_and_takes_tasks_and_dates() {
    let dir = tempfile::tempdir().unwrap();
    let coach_dir = dir.path().join("coach");
    fs::create_dir_all(&coach_dir).unwrap();
    let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(&notebook_schema_sql(7)).unwrap();
        conn.execute(
            "INSERT INTO TrainingSessionNotes ( \
                Id, Date, Minutes, AreaId, MaterialId, Text, CreatedAt, UpdatedAt \
             ) VALUES ('sn-v7', '2026-12-01', 40, NULL, NULL, 'Old session', 1000, 1000)",
            [],
        )
        .unwrap();
    }
    let store = make_store(&dir, true, MAX_ENTRIES);
    let summary = store
        .training_minutes_summary(TrainingMinutesSummaryQuery {
            start_date: "2026-12-01".into(),
            end_date: "2026-12-07".into(),
        })
        .await
        .unwrap();
    assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
    assert_eq!(summary.total_minutes, 40);
    let tasks = store
        .create_tasks(calendar::CreateTrainingTasksInput {
            games: None,
            date: "2026-12-02".into(),
            title: "Tactics".into(),
            minutes: Some(20),
            area_id: None,
            material_id: None,
            repeat: None,
            activity: None,
        })
        .await
        .unwrap();
    assert_eq!(tasks.len(), 1);
    let backup = coach_dir
        .join(BACKUPS_DIR_NAME)
        .join(migration_backup_name(8));
    assert_eq!(read_user_version(&backup), 7);
}

#[test]
fn the_sweep_reads_the_lesson_picture_ids_of_a_v7_notebook() {
    let dir = tempfile::tempdir().unwrap();
    let app_data = AppDataDir::for_test(dir.path());
    let token = CancellationToken::new();
    let coach_dir = dir.path().join("coach");
    fs::create_dir_all(&coach_dir).unwrap();
    let conn = Connection::open(coach_dir.join(NOTEBOOK_FILE_NAME)).unwrap();
    conn.execute_batch(&notebook_schema_sql(7)).unwrap();
    conn.execute(
        &format!(
            "INSERT INTO Entries ( \
                Id, Kind, Writer, Title, Body, GroupName, Source, InFocus, Archived, \
                PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt, PictureId \
             ) VALUES ('l-v7', 'lesson', 'user', 'Old', '', NULL, NULL, 0, 0, \
                NULL, NULL, NULL, 'old', 1000, 1000, '{}')",
            photo_id('d')
        ),
        [],
    )
    .unwrap();
    drop(conn);
    assert_eq!(
        lesson_picture_ids_for_sweep(&app_data, &token),
        Ok(vec![photo_id('d')])
    );
}

#[tokio::test]
async fn a_v1_notebook_migrates_through_every_step_to_the_current_schema() {
    let dir = tempfile::tempdir().unwrap();
    let coach_dir = dir.path().join("coach");
    fs::create_dir_all(&coach_dir).unwrap();
    let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
    Connection::open(&db_path)
        .unwrap()
        .execute_batch(&notebook_schema_sql(1))
        .unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let mut input = lesson_input("After v1");
    input.picture_id = Some(photo_id('a'));
    let created = store.create_entry(input).await.unwrap();
    assert_eq!(created.picture_id, Some(photo_id('a')));
    assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
}

#[tokio::test]
async fn only_a_lesson_keeps_a_valid_picture_id_and_update_writes_it_as_given() {
    let (store, _dir) = test_store().await;

    let mut input = lesson_input("Pictured");
    input.picture_id = Some(photo_id('b'));
    let lesson = store.create_entry(input).await.unwrap();
    assert_eq!(lesson.picture_id, Some(photo_id('b')));

    // A picture without a position is allowed.
    let mut input = lesson_input("Picture only");
    input.position_fen = None;
    input.orientation = None;
    input.line_san = Vec::new();
    input.picture_id = Some(photo_id('c'));
    let picture_only = store.create_entry(input).await.unwrap();
    assert_eq!(picture_only.position_fen, None);
    assert_eq!(picture_only.picture_id, Some(photo_id('c')));

    // Malformed ids (a path, upper case, too short) and an id on another kind are refused.
    for bad in ["../notebook.db3".to_owned(), photo_id('B'), "ab".repeat(31)] {
        let mut input = lesson_input("Bad");
        input.picture_id = Some(bad.clone());
        assert_eq!(
            store.create_entry(input).await,
            Err(NotebookError::InvalidInput),
            "{bad}"
        );
    }
    let mut principle = principle_input("No pictures");
    principle.picture_id = Some(photo_id('d'));
    assert_eq!(
        store.create_entry(principle).await,
        Err(NotebookError::InvalidInput)
    );
    let note = store.create_entry(note_input("A note")).await.unwrap();
    let mut update = update_input(note.id.clone(), "A note");
    update.picture_id = Some(photo_id('d'));
    assert_eq!(
        store.update_entry(update, EditBase::Replace).await,
        Err(NotebookError::InvalidInput)
    );

    // Archiving keeps the picture; update replaces it and `None` removes it.
    let archived = store
        .set_entry_archived(lesson.id.clone(), true)
        .await
        .unwrap();
    assert_eq!(archived.picture_id, Some(photo_id('b')));
    let mut update = update_input(lesson.id.clone(), "Pictured");
    update.picture_id = Some(photo_id('e'));
    let updated = store.update_entry(update, EditBase::Replace).await.unwrap();
    assert_eq!(updated.picture_id, Some(photo_id('e')));
    let updated = store
        .update_entry(
            update_input(lesson.id.clone(), "Pictured"),
            EditBase::Replace,
        )
        .await
        .unwrap();
    assert_eq!(updated.picture_id, None);
}

#[tokio::test]
async fn the_sweep_reads_the_lesson_picture_ids_of_a_v6_notebook() {
    let (store, dir) = test_store().await;
    let app_data = AppDataDir::for_test(dir.path());
    let token = CancellationToken::new();
    // No coach root yet: no references.
    assert_eq!(
        lesson_picture_ids_for_sweep(&app_data, &token),
        Ok(Vec::new())
    );

    let mut input = lesson_input("Pictured");
    input.picture_id = Some(photo_id('a'));
    store.create_entry(input).await.unwrap();
    store.create_entry(lesson_input("Without")).await.unwrap();
    // A lesson without a picture (NULL) stays in the notebook and is not read.
    store
        .create_entry(lesson_input("Still without"))
        .await
        .unwrap();
    // A stored value that is no photo id names nothing and is skipped.
    {
        let conn = Connection::open(dir.path().join("coach").join(NOTEBOOK_FILE_NAME)).unwrap();
        conn.execute(
            "UPDATE Entries SET PictureId = '../x' WHERE Title = 'Without'",
            [],
        )
        .unwrap();
    }
    assert_eq!(
        lesson_picture_ids_for_sweep(&app_data, &token),
        Ok(vec![photo_id('a')])
    );
}

#[test]
fn the_picture_id_must_be_sent_and_only_null_means_no_picture() {
    let update =
        |value: serde_json::Value| serde_json::from_value::<UpdateNotebookEntryInput>(value);
    let fields = serde_json::json!({
        "id": "e1", "title": "T", "body": "", "group": null, "source": null,
        "inFocus": false, "positionFen": null, "orientation": null, "lineSan": [],
        "whenToUse": null,
        "sourceId": null, "contentId": null, "rowNumberHint": null,
        "originLabel": null, "originWhite": null
    });
    assert!(
        update(fields.clone()).is_err(),
        "an absent pictureId is refused"
    );
    let mut with_null = fields.clone();
    with_null["pictureId"] = serde_json::Value::Null;
    assert_eq!(update(with_null.clone()).unwrap().picture_id, None);
    assert_eq!(update(with_null.clone()).unwrap().when_to_use, None);
    assert_eq!(update(with_null).unwrap().source_id, None);
    let mut with_id = fields.clone();
    with_id["pictureId"] = serde_json::json!(photo_id('a'));
    assert_eq!(update(with_id).unwrap().picture_id, Some(photo_id('a')));
    let mut without_when = fields.clone();
    without_when["pictureId"] = serde_json::Value::Null;
    without_when.as_object_mut().unwrap().remove("whenToUse");
    assert!(
        update(without_when).is_err(),
        "an absent whenToUse is refused"
    );
    let mut without_origin = fields.clone();
    without_origin["pictureId"] = serde_json::Value::Null;
    without_origin.as_object_mut().unwrap().remove("sourceId");
    assert!(
        update(without_origin).is_err(),
        "an absent sourceId is refused"
    );

    let create = serde_json::json!({
        "kind": "lesson", "title": "T", "body": "", "group": null, "source": null,
        "inFocus": false, "positionFen": null, "orientation": null, "lineSan": []
    });
    assert!(serde_json::from_value::<CreateNotebookEntryInput>(create).is_err());
    let create_without_origin = serde_json::json!({
        "kind": "lesson", "title": "T", "body": "", "group": null, "source": null,
        "inFocus": false, "positionFen": null, "orientation": null, "lineSan": [],
        "pictureId": null
    });
    assert!(serde_json::from_value::<CreateNotebookEntryInput>(create_without_origin).is_err());
}

#[test]
fn the_sweep_read_treats_only_valid_older_notebooks_as_without_pictures() {
    let dir = tempfile::tempdir().unwrap();
    let app_data = AppDataDir::for_test(dir.path());
    let token = CancellationToken::new();
    let coach_dir = dir.path().join("coach");
    fs::create_dir_all(&coach_dir).unwrap();
    let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
    // Coach root without a notebook: no references.
    assert_eq!(
        lesson_picture_ids_for_sweep(&app_data, &token),
        Ok(Vec::new())
    );

    // A valid version-5 notebook has no PictureId column yet: no references.
    Connection::open(&db_path)
        .unwrap()
        .execute_batch(&notebook_schema_sql(5))
        .unwrap();
    assert_eq!(
        lesson_picture_ids_for_sweep(&app_data, &token),
        Ok(Vec::new())
    );

    // A newer notebook may hold pictures this build cannot read: abort.
    Connection::open(&db_path)
        .unwrap()
        .execute_batch(&format!("PRAGMA user_version = {};", SCHEMA_VERSION + 1))
        .unwrap();
    assert_eq!(
        lesson_picture_ids_for_sweep(&app_data, &token),
        Err(ErrorCategory::Database)
    );

    // A zero-byte file reads as version 0: damaged, abort.
    fs::remove_file(&db_path).unwrap();
    fs::write(&db_path, b"").unwrap();
    assert_eq!(
        lesson_picture_ids_for_sweep(&app_data, &token),
        Err(ErrorCategory::Database)
    );

    // Bytes that are no SQLite file: abort.
    fs::write(
        &db_path,
        b"not a sqlite database, only garbage bytes ......",
    )
    .unwrap();
    assert!(lesson_picture_ids_for_sweep(&app_data, &token).is_err());

    // A version-6 number without the column (a damaged schema): abort.
    fs::remove_file(&db_path).unwrap();
    Connection::open(&db_path)
        .unwrap()
        .execute_batch(&format!(
            "CREATE TABLE Entries (Id TEXT); PRAGMA user_version = {SCHEMA_VERSION};"
        ))
        .unwrap();
    assert_eq!(
        lesson_picture_ids_for_sweep(&app_data, &token),
        Err(ErrorCategory::Database)
    );
}

// -----------------------------------------------------------------------
// Schema 9: the Coach's memory of the player (step 21)
// -----------------------------------------------------------------------

#[tokio::test]
async fn v8_notebook_migrates_to_v9_keeps_entries_changes_and_materials() {
    let dir = tempfile::tempdir().unwrap();
    let coach_dir = dir.path().join("coach");
    fs::create_dir_all(&coach_dir).unwrap();
    let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(&notebook_schema_sql(8)).unwrap();
        conn.execute_batch(
            "INSERT INTO Entries ( \
                Id, Kind, Writer, Title, Body, GroupName, Source, InFocus, Archived, \
                PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt \
             ) VALUES ('e-v8', 'note', 'coach', 'Kept', 'Body', NULL, NULL, 0, 0, \
                NULL, NULL, NULL, 'kept', 1000, 1000); \
             INSERT INTO CoachChanges ( \
                Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, Undone \
             ) VALUES ('c-v8', 1000, 'turn-v8', 'written', 'e-v8', 'note', 'Kept', 0); \
             INSERT INTO TrainingMaterials ( \
                Id, Title, Kind, AreaId, Location, Note, Finished, CreatedAt, UpdatedAt \
             ) VALUES ('m-v8', 'Old book', NULL, NULL, NULL, '', 0, 1000, 1000);",
        )
        .unwrap();
    }
    let store = make_store(&dir, true, MAX_ENTRIES);
    let changes = store
        .list_coach_changes(Some("turn-v8".into()))
        .await
        .unwrap();
    assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
    assert_eq!(changes.len(), 1);
    assert!(changes[0].can_undo, "a v8 Coach entry keeps its undo");
    let entries = store.list_entries_for_test(NotebookEntryKind::Note).await;
    assert_eq!(entries[0].title, "Kept");
    assert!(!entries[0].coach_changed);
    let conn = Connection::open(&db_path).unwrap();
    let material_mark: Option<String> = conn
        .query_row(
            "SELECT CoachChangeId FROM TrainingMaterials WHERE Id = 'm-v8'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(material_mark, None);
    // The rebuilt log admits the new kinds.
    conn.execute(
        "INSERT INTO CoachChanges (Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle) \
         VALUES ('c-m', 1, 't', 'written', 'm-v8', 'material', 'Old book')",
        [],
    )
    .unwrap();
    let backup = coach_dir
        .join(BACKUPS_DIR_NAME)
        .join(migration_backup_name(9));
    assert_eq!(read_user_version(&backup), 8);
}

#[test]
fn the_sweep_reads_the_lesson_picture_ids_of_an_older_and_a_current_notebook() {
    for (name, schema) in [
        ("v6", notebook_schema_sql(6)),
        ("v8", notebook_schema_sql(8)),
        ("current", notebook_schema_sql(SCHEMA_VERSION)),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let app_data = AppDataDir::for_test(dir.path());
        let token = CancellationToken::new();
        let coach_dir = dir.path().join("coach");
        fs::create_dir_all(&coach_dir).unwrap();
        let conn = Connection::open(coach_dir.join(NOTEBOOK_FILE_NAME)).unwrap();
        conn.execute_batch(&schema).unwrap();
        conn.execute(
            &format!(
                "INSERT INTO Entries ( \
                    Id, Kind, Writer, Title, Body, GroupName, Source, InFocus, Archived, \
                    PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt, PictureId \
                 ) VALUES ('l', 'lesson', 'user', 'L', '', NULL, NULL, 0, 0, \
                    NULL, NULL, NULL, 'l', 1000, 1000, '{}')",
                photo_id('e')
            ),
            [],
        )
        .unwrap();
        drop(conn);
        assert_eq!(
            lesson_picture_ids_for_sweep(&app_data, &token),
            Ok(vec![photo_id('e')]),
            "{name}"
        );
    }
}

fn coach_material_input(turn: &str, title: &str) -> CoachCreateMaterialInput {
    CoachCreateMaterialInput {
        turn_id: turn.into(),
        title: title.into(),
        kind: Some("notes".into()),
        area_id: None,
        note: String::new(),
        source: None,
        series: None,
        status: None,
    }
}

/// Step 21, C: a Coach material is created with its change record and mark, counts in the
/// turn's changes, is undone while unchanged, and the take-back removes both rows.
#[tokio::test]
async fn a_coach_material_is_recorded_undone_and_taken_back() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let created = store
        .coach_create_material(coach_material_input("t1", "Notes from Michel"))
        .await
        .unwrap();
    assert_eq!(created.material.title, "Notes from Michel");
    let changes = store.list_coach_changes(Some("t1".into())).await.unwrap();
    assert_eq!(changes.len(), 1);
    assert_eq!(changes[0].entry_kind, CoachChangeKind::Material);
    assert_eq!(changes[0].action, CoachChangeAction::Written);
    assert_eq!(changes[0].id, created.change_id);
    assert!(changes[0].can_undo);

    // Undo deletes the material and answers its id, whose file the caller removes.
    assert_eq!(
        store.undo_coach_change(created.change_id.clone()).await,
        Ok(Some(created.material.id.clone()))
    );
    assert!(store.material_titles().await.unwrap().is_empty());
    assert_eq!(store.undo_coach_change(created.change_id).await, Ok(None));

    // The take-back after a failed file store removes the material and its record.
    let second = store
        .coach_create_material(coach_material_input("t2", "Pasted"))
        .await
        .unwrap();
    store
        .coach_discard_material(second.change_id.clone(), second.material.id.clone())
        .await
        .unwrap();
    assert!(store.material_titles().await.unwrap().is_empty());
    assert!(store
        .list_coach_changes(Some("t2".into()))
        .await
        .unwrap()
        .is_empty());

    // Six changes per turn, materials included.
    for index in 0..MAX_COACH_CHANGES_PER_TURN {
        store
            .coach_create_material(coach_material_input("t3", &format!("M{index}")))
            .await
            .unwrap();
    }
    assert_eq!(
        store
            .coach_create_material(coach_material_input("t3", "Seventh"))
            .await,
        Err(NotebookError::Full)
    );
}

/// Step 21, C: the undo of a Coach material is refused once the player changed it, logged a
/// session with it, or attached or removed its file (the mark is cleared).
#[tokio::test]
async fn a_coach_materials_undo_is_refused_once_the_player_used_it() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);

    let edited = store
        .coach_create_material(coach_material_input("t1", "Edited"))
        .await
        .unwrap();
    store
        .update_material(
            UpdateTrainingMaterialInput {
                id: edited.material.id.clone(),
                title: "Edited by me".into(),
                kind: None,
                area_id: None,
                location: None,
                note: String::new(),
                source: None,
                series: None,
                status: None,
            },
            EditBase::Replace,
        )
        .await
        .unwrap();
    assert!(!store.list_coach_changes(Some("t1".into())).await.unwrap()[0].can_undo);
    assert_eq!(
        store.undo_coach_change(edited.change_id).await,
        Err(NotebookError::InvalidInput)
    );

    let finished = store
        .coach_create_material(coach_material_input("t2", "Finished"))
        .await
        .unwrap();
    store
        .set_material_status(
            finished.material.id.clone(),
            Some(TrainingMaterialStatus::Completed),
        )
        .await
        .unwrap();
    assert_eq!(
        store.undo_coach_change(finished.change_id).await,
        Err(NotebookError::InvalidInput)
    );

    let used = store
        .coach_create_material(coach_material_input("t3", "Used"))
        .await
        .unwrap();
    store
        .create_session_note(CreateTrainingSessionNoteInput {
            date: "2026-12-09".into(),
            minutes: 30,
            area_id: None,
            material_id: Some(used.material.id.clone()),
            text: String::new(),
            task_id: None,
        })
        .await
        .unwrap();
    assert!(!store.list_coach_changes(Some("t3".into())).await.unwrap()[0].can_undo);
    assert_eq!(
        store.undo_coach_change(used.change_id).await,
        Err(NotebookError::InvalidInput)
    );

    let filed = store
        .coach_create_material(coach_material_input("t4", "Filed"))
        .await
        .unwrap();
    store
        .clear_material_coach_mark(filed.material.id.clone())
        .await
        .unwrap();
    assert_eq!(
        store.undo_coach_change(filed.change_id).await,
        Err(NotebookError::InvalidInput)
    );
    assert_eq!(store.material_titles().await.unwrap().len(), 4);
}

/// Step 21, C: the undo command path removes the file of the Coach material it deletes.
#[tokio::test]
async fn undoing_a_coach_material_removes_its_file() {
    use crate::coach::material_parts::{parts_from_text, MaterialFileKind};
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let files = MaterialFileStore::for_test(AppDataDir::for_test(dir.path()));
    let created = store
        .coach_create_material(coach_material_input("t1", "Pasted"))
        .await
        .unwrap();
    files
        .store_file(
            created.material.id.clone(),
            "Pasted.txt".into(),
            5,
            parts_from_text("# One\nText", MaterialFileKind::Text),
        )
        .await
        .unwrap();
    assert_eq!(files.file_summaries(&store, None).await.unwrap().len(), 1);
    undo_coach_change_with_file(&store, &files, created.change_id)
        .await
        .unwrap();
    assert!(files.file_summaries(&store, None).await.unwrap().is_empty());
}

/// Step 21, B: the map counts active principles, lessons and notes by kind and group.
#[tokio::test]
async fn the_notebook_map_counts_active_entries_by_kind_and_group() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    for (kind, group, archived) in [
        (NotebookEntryKind::Principle, Some("Endgames"), false),
        (NotebookEntryKind::Principle, Some("Endgames"), false),
        (NotebookEntryKind::Principle, None, false),
        (NotebookEntryKind::Principle, Some("Endgames"), true),
        (NotebookEntryKind::Note, Some("Openings"), false),
    ] {
        let mut input = user_note_input("Entry");
        input.kind = kind;
        input.group = group.map(str::to_owned);
        let entry = store.create_entry(input).await.unwrap();
        if archived {
            store.set_entry_archived(entry.id, true).await.unwrap();
        }
    }
    store
        .coach_write_entry(CoachWriteEntryInput {
            turn_id: "t".into(),
            kind: NotebookEntryKind::CoachNote,
            title: "Not on the map".into(),
            body: String::new(),
            group: Some("Profile".into()),
            when_to_use: None,

            ..Default::default()
        })
        .await
        .unwrap();
    let mut map = store.notebook_map().await.unwrap();
    map.sort_by(|a, b| (a.kind.as_str(), &a.group).cmp(&(b.kind.as_str(), &b.group)));
    assert_eq!(
        map,
        vec![
            NotebookMapGroup {
                kind: NotebookEntryKind::Note,
                group: Some("Openings".into()),
                count: 1
            },
            NotebookMapGroup {
                kind: NotebookEntryKind::Principle,
                group: None,
                count: 1
            },
            NotebookMapGroup {
                kind: NotebookEntryKind::Principle,
                group: Some("Endgames".into()),
                count: 2
            },
        ]
    );
}

/// Step 21, D: a change without a group keeps the entry's group, an empty group removes it,
/// and undo restores the group the change replaced.
#[tokio::test]
async fn a_coach_change_keeps_or_removes_the_group_and_undo_restores_it() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let mut input = user_note_input("Grouped");
    input.group = Some("Endgames".into());
    let note = store.create_entry(input).await.unwrap();
    let change = |group: Option<&str>, turn: &str| CoachChangeEntryInput {
        turn_id: turn.into(),
        id: note.id.clone(),
        title: "Grouped".into(),
        body: "New words".into(),
        group: group.map(str::to_owned),
        when_to_use: None,

        ..Default::default()
    };
    let kept = store
        .coach_change_entry(change(None, "t1"))
        .await
        .unwrap()
        .done();
    assert_eq!(kept.group.as_deref(), Some("Endgames"));
    let removed = store
        .coach_change_entry(change(Some(""), "t2"))
        .await
        .unwrap()
        .done();
    assert_eq!(removed.group, None);
    let last = store
        .list_coach_changes(Some("t2".into()))
        .await
        .unwrap()
        .remove(0);
    store.undo_coach_change(last.id).await.unwrap();
    let entry = store
        .list_entries_for_test(NotebookEntryKind::Note)
        .await
        .remove(0);
    assert_eq!(entry.group.as_deref(), Some("Endgames"));
}

/// Step 21, C: a task that uses a Coach material ends its undo too.
#[tokio::test]
async fn a_task_with_a_coach_material_ends_its_undo() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let planned = store
        .coach_create_material(coach_material_input("t1", "Planned"))
        .await
        .unwrap();
    store
        .create_tasks(calendar::CreateTrainingTasksInput {
            games: None,
            date: "2026-12-10".into(),
            title: "Read it".into(),
            minutes: Some(20),
            area_id: None,
            material_id: Some(planned.material.id.clone()),
            repeat: None,
            activity: None,
        })
        .await
        .unwrap();
    assert!(!store.list_coach_changes(Some("t1".into())).await.unwrap()[0].can_undo);
    assert_eq!(
        store.undo_coach_change(planned.change_id).await,
        Err(NotebookError::InvalidInput)
    );
}

// ---- Coach write access, area 1: the Coach writes game notes ----

/// A 64-hex analysis key from a short hex pattern.
pub(super) fn note_key(pattern: &str) -> String {
    pattern.repeat(64 / pattern.len())
}

fn coach_note_header(key: &str) -> GameNoteHeader {
    let input = sample_game_note_input(note_key(key));
    GameNoteHeader {
        analysis_key: input.analysis_key,
        white: input.white,
        black: input.black,
        date: input.date,
        date_key: input.date_key,
        result: input.result,
        event: input.event,
        mainline_plies: input.mainline_plies,
        start_fen: input.start_fen,
        orientation: input.orientation,
        mainline_san: input.mainline_san,
        time_class: None,
    }
}

pub(super) fn coach_takeaway(moves_before: Option<u32>, text: &str) -> CoachGameNoteTakeaway {
    match moves_before {
        Some(n) => CoachGameNoteTakeaway {
            moves_before: Some(n),
            position_fen: Some("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1".into()),
            move_san: Some("e4".into()),
            move_label: Some("1. e4".into()),
            category: None,
            text: text.into(),
        },
        None => CoachGameNoteTakeaway {
            moves_before: None,
            position_fen: None,
            move_san: None,
            move_label: None,
            category: None,
            text: text.into(),
        },
    }
}

pub(super) fn coach_note_write(turn: &str, key: &str, conclusion: &str) -> CoachGameNoteWrite {
    CoachGameNoteWrite {
        turn_id: turn.into(),
        header: coach_note_header(key),
        conclusion: conclusion.into(),
        takeaways: Vec::new(),
        principle_marks: Vec::new(),
        mode: GameNoteWriteMode::Add,
        player_agreed: false,
        source_id: None,
        content_id: None,
        row_number_hint: None,
    }
}

pub(super) fn created_change(outcome: CoachGameNoteOutcome) -> (GameNote, String) {
    match outcome {
        CoachGameNoteOutcome::Created { note, change_id }
        | CoachGameNoteOutcome::Updated { note, change_id } => (note, change_id),
        other => panic!("expected a write, got {other:?}"),
    }
}

async fn stored_note(store: &Arc<NotebookStore>, key: &str) -> Option<GameNote> {
    store.get_game_note(note_key(key)).await.unwrap()
}

/// f-20261211-05: the game note dialog's save is refused when the Coach wrote the note after
/// the dialog loaded it, and the Coach's note stays. After the conflict the player can still
/// save their version on purpose.
#[tokio::test]
async fn a_player_save_over_a_game_note_the_coach_wrote_meanwhile_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let mut draft = sample_game_note_input(note_key("a"));
    draft.conclusion = "Mine.".into();

    // The dialog opened on a game without a note; the Coach writes one meanwhile.
    let (coach_note, _) = created_change(
        store
            .coach_write_game_note(coach_note_write("t1", "a", "Coach text."))
            .await
            .unwrap(),
    );
    assert_eq!(
        store.save_game_note(draft.clone(), EditBase::Nothing).await,
        Err(NotebookError::Conflict)
    );
    assert_eq!(stored_note(&store, "a").await, Some(coach_note.clone()));

    // A dialog that loaded the Coach's note saves over it.
    let saved = store
        .save_game_note(
            draft.clone(),
            EditBase::Loaded {
                updated_at: coach_note.updated_at,
            },
        )
        .await
        .unwrap();
    assert_eq!(saved.conclusion, "Mine.");

    // The Coach adds to it; the stamp the dialog loaded is now stale.
    let (added, _) = created_change(
        store
            .coach_write_game_note(coach_note_write("t2", "a", "More."))
            .await
            .unwrap(),
    );
    assert_eq!(
        store
            .save_game_note(
                draft.clone(),
                EditBase::Loaded {
                    updated_at: saved.updated_at,
                },
            )
            .await,
        Err(NotebookError::Conflict)
    );
    assert_eq!(stored_note(&store, "a").await, Some(added.clone()));

    // Emptying the note it loaded deletes nothing the Coach wrote since.
    assert_eq!(
        store
            .delete_game_note(
                note_key("a"),
                EditBase::Loaded {
                    updated_at: saved.updated_at,
                },
            )
            .await,
        Err(NotebookError::Conflict)
    );
    assert_eq!(stored_note(&store, "a").await, Some(added));

    // Told about the change, the player saves their version anyway.
    let replaced = store
        .save_game_note(draft, EditBase::Replace)
        .await
        .unwrap();
    assert_eq!(replaced.conclusion, "Mine.");
}

/// f-20261211-05: a note entry the Coach changed while the player's dialog was open is not
/// overwritten by the dialog's save.
#[tokio::test]
async fn a_player_save_over_an_entry_the_coach_changed_meanwhile_is_refused() {
    let (store, _dir) = test_store().await;
    let loaded = store.create_entry(note_input("Calculate")).await.unwrap();
    store
        .coach_change_entry(CoachChangeEntryInput {
            turn_id: "turn-1".into(),
            id: loaded.id.clone(),
            title: "Calculate".into(),
            body: "Coach body.".into(),
            group: None,
            when_to_use: None,

            ..Default::default()
        })
        .await
        .unwrap()
        .done();
    assert_eq!(
        store
            .update_entry(
                update_input(loaded.id.clone(), "Mine"),
                EditBase::Loaded {
                    updated_at: loaded.updated_at,
                },
            )
            .await,
        Err(NotebookError::Conflict)
    );
    let stored = store.list_entries_for_test(NotebookEntryKind::Note).await;
    assert_eq!(stored.len(), 1);
    assert_eq!(stored[0].body, "Coach body.");
}

/// f-20261229-15: the plan editor keeps its draft while the Coach writes the plan. The player's
/// "save again" must also succeed when that write removed an area the draft still names by its id.
#[tokio::test]
async fn replacing_a_changed_plan_brings_back_an_area_the_change_removed() {
    let (store, _dir) = test_store().await;
    let area = |id: Option<&String>, name: &str| SaveTrainingAreaInput {
        id: id.cloned(),
        name: name.into(),
        weekly_target_minutes: None,
        activities: Vec::new(),
    };
    let plan_input = |areas: Vec<SaveTrainingAreaInput>| SaveTrainingPlanInput {
        goal: String::new(),
        note: String::new(),
        first_weekday: 1,
        areas,
        weekly_questions: Vec::new(),
        monthly_questions: Vec::new(),
    };
    let first = store
        .save_training_plan(
            plan_input(vec![area(None, "Tactics"), area(None, "Endgames")]),
            EditBase::Nothing,
        )
        .await
        .unwrap();
    let (tactics, endgames) = (&first.areas[0].id, &first.areas[1].id);
    // Stands in for the Coach's write: Endgames is gone.
    store
        .save_training_plan(
            plan_input(vec![area(Some(tactics), "Tactics")]),
            EditBase::Replace,
        )
        .await
        .unwrap();

    let replaced = store
        .save_training_plan(
            plan_input(vec![
                area(Some(tactics), "Tactics"),
                area(Some(endgames), "Endgames"),
            ]),
            EditBase::Replace,
        )
        .await
        .unwrap();
    assert_eq!(replaced.areas.len(), 2);
    assert_eq!(&replaced.areas[0].id, tactics, "a stored area keeps its id");
    assert_eq!(replaced.areas[1].name, "Endgames");
    assert_ne!(&replaced.areas[1].id, endgames);

    // The draft still names the first id; the stored area of that name keeps its links. A stored
    // id belongs to the area that names it, also when a new one takes its former name.
    let again = store
        .save_training_plan(
            plan_input(vec![
                area(Some(tactics), "Calculation"),
                area(None, "Tactics"),
                area(Some(endgames), "endgames"),
            ]),
            EditBase::Replace,
        )
        .await
        .unwrap();
    assert_eq!(&again.areas[0].id, tactics);
    assert_ne!(&again.areas[1].id, tactics);
    assert_eq!(again.areas[2].id, replaced.areas[1].id);
}

/// f-20261211-05: every other player editor of a training item refuses a save based on an
/// older load. The Coach's writers store through the same `*_tx` helpers as these player
/// saves, so a second save stands in for the Coach's write.
#[tokio::test]
async fn training_saves_based_on_an_older_load_are_refused() {
    let (store, _dir) = test_store().await;
    let plan_input = |goal: &str| SaveTrainingPlanInput {
        goal: goal.into(),
        note: String::new(),
        first_weekday: 1,
        areas: Vec::new(),
        weekly_questions: Vec::new(),
        monthly_questions: Vec::new(),
    };
    let plan = store
        .save_training_plan(plan_input("First"), EditBase::Nothing)
        .await
        .unwrap();
    assert_eq!(
        store
            .save_training_plan(plan_input("Second"), EditBase::Nothing)
            .await,
        Err(NotebookError::Conflict),
        "a dialog that found no plan cannot replace one stored meanwhile"
    );
    store
        .save_training_plan(
            plan_input("Second"),
            EditBase::Loaded {
                updated_at: plan.updated_at,
            },
        )
        .await
        .unwrap();
    assert_eq!(
        store
            .save_training_plan(
                plan_input("Third"),
                EditBase::Loaded {
                    updated_at: plan.updated_at,
                },
            )
            .await,
        Err(NotebookError::Conflict)
    );
    let stored_plan = store.get_training_plan().await.unwrap().plan.unwrap();
    assert_eq!(stored_plan.goal, "Second");

    let material_input = |id: &str, note: &str| UpdateTrainingMaterialInput {
        id: id.into(),
        title: "Woodpecker".into(),
        kind: None,
        area_id: None,
        location: None,
        note: note.into(),
        source: None,
        series: None,
        status: None,
    };
    let material = store
        .create_material(CreateTrainingMaterialInput {
            title: "Woodpecker".into(),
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
    let loaded = EditBase::Loaded {
        updated_at: material.updated_at,
    };
    store
        .update_material(material_input(&material.id, "Other window."), loaded)
        .await
        .unwrap();
    assert_eq!(
        store
            .update_material(material_input(&material.id, "Mine."), loaded)
            .await,
        Err(NotebookError::Conflict)
    );

    let session_input = |id: &str, text: &str| UpdateTrainingSessionNoteInput {
        id: id.into(),
        date: "2026-11-26".into(),
        minutes: 30,
        area_id: None,
        material_id: None,
        text: text.into(),
        task_id: None,
    };
    let session = store
        .create_session_note(CreateTrainingSessionNoteInput {
            date: "2026-11-26".into(),
            minutes: 30,
            area_id: None,
            material_id: None,
            text: "Lucena drill".into(),
            task_id: None,
        })
        .await
        .unwrap();
    let loaded = EditBase::Loaded {
        updated_at: session.updated_at,
    };
    store
        .update_session_note(session_input(&session.id, "Other window."), loaded)
        .await
        .unwrap();
    assert_eq!(
        store
            .update_session_note(session_input(&session.id, "Mine."), loaded)
            .await,
        Err(NotebookError::Conflict)
    );

    let answer = |text: &str| TrainingReviewAnswer {
        question: "What went well?".into(),
        answer: text.into(),
        writer: NotebookEntryWriter::User,
    };
    let review = store
        .create_training_review(
            CreateTrainingReviewInput {
                period_kind: TrainingReviewPeriodKind::Week,
                start_date: "2026-11-16".into(),
                end_date: "2026-11-22".into(),
                answers: vec![answer("Tactics")],
                ratings: Vec::new(),
                facts_json: None,
            },
            EditBase::Nothing,
        )
        .await
        .unwrap();
    let review_input = |text: &str| UpdateTrainingReviewInput {
        id: review.id.clone(),
        answers: vec![answer(text)],
        ratings: Vec::new(),
    };
    let loaded = EditBase::Loaded {
        updated_at: review.updated_at,
    };
    store
        .update_training_review(review_input("Tactics and a Coach addition."), loaded)
        .await
        .unwrap();
    assert_eq!(
        store
            .update_training_review(review_input("Mine."), loaded)
            .await,
        Err(NotebookError::Conflict)
    );
    let stored_review = store.get_training_review(review.id.clone()).await.unwrap();
    assert_eq!(
        stored_review.answers[0].answer,
        "Tactics and a Coach addition."
    );
}

/// Area 1: the Coach creates a note (its own), adds to it, a repeated write changes and records
/// nothing, and both changes undo in order back to no note.
#[tokio::test]
async fn the_coach_creates_and_adds_to_a_game_note_and_a_retry_records_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let (note, created) = created_change(
        store
            .coach_write_game_note(coach_note_write("t1", "a", "Played too fast."))
            .await
            .unwrap(),
    );
    assert_eq!(note.writer, NotebookEntryWriter::Coach);
    assert!(!note.coach_changed);
    let mut more = coach_note_write("t1", "a", "Played too fast.\n\nMissed 21...g4.");
    more.takeaways = vec![coach_takeaway(Some(0), "Think first.")];
    let (note, added) = created_change(store.coach_write_game_note(more.clone()).await.unwrap());
    assert_eq!(note.conclusion, "Played too fast.\n\nMissed 21...g4.");
    assert_eq!(note.takeaways.len(), 1);
    assert!(matches!(
        store.coach_write_game_note(more).await.unwrap(),
        CoachGameNoteOutcome::Unchanged { .. }
    ));
    let changes = store.list_coach_changes(Some("t1".into())).await.unwrap();
    assert_eq!(changes.len(), 2, "the retry recorded nothing");
    assert_eq!(changes[0].entry_kind, CoachChangeKind::GameNote);
    assert_eq!(changes[0].entry_title, "Carlsen – Caruana, 2026.11.28");
    assert!(changes[0].can_undo);
    assert!(
        !changes[1].can_undo,
        "a later change blocks the earlier one"
    );

    store.undo_coach_change(added).await.unwrap();
    assert_eq!(
        stored_note(&store, "a").await.unwrap().conclusion,
        "Played too fast."
    );
    store.undo_coach_change(created).await.unwrap();
    assert!(stored_note(&store, "a").await.is_none());
}

/// f-20261224-74: a kind of mistake the Coach adds fills a takeaway that has none, also when its
/// text is there already; a stored kind stays.
#[tokio::test]
async fn an_added_kind_of_mistake_fills_only_a_takeaway_without_one() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let kinds = store
        .list_mistake_categories(default_cat_names())
        .await
        .unwrap();
    store
        .import_game_notes(vec![sheet_note(
            "e1",
            "",
            &[(Some(0), "Think first."), (None, "Too fast.")],
        )])
        .await
        .unwrap();
    let write = |kind: &str| {
        let mut write = coach_note_write("t1", "e1", "");
        write.header.analysis_key = sample_analysis_key("e1");
        write.takeaways = vec![
            coach_takeaway(Some(0), "Think first."),
            coach_takeaway(None, "Too fast."),
        ];
        for takeaway in &mut write.takeaways {
            takeaway.category = Some(kind.to_owned());
        }
        write
    };
    let kinds_of = |note: &GameNote| -> Vec<Option<String>> {
        let takeaways = note.takeaways.iter();
        takeaways.map(|t| t.category_id.clone()).collect()
    };
    let (note, change) = created_change(
        store
            .coach_write_game_note(write(&kinds[0].name))
            .await
            .unwrap(),
    );
    assert_eq!(kinds_of(&note), vec![Some(kinds[0].id.clone()); 2]);
    assert_eq!(note.takeaways[0].text, "Think first.");
    // Another kind does not replace the stored one.
    let again = store
        .coach_write_game_note(write(&kinds[1].name))
        .await
        .unwrap();
    assert_eq!(again, CoachGameNoteOutcome::Unchanged { note });
    store.undo_coach_change(change).await.unwrap();
    let before = store
        .get_game_note(sample_analysis_key("e1"))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(kinds_of(&before), vec![None, None]);
}

/// f-20261224-74: an addition the note has no room for is refused whole with the room there is;
/// one that fits is stored whole.
#[tokio::test]
async fn an_addition_that_does_not_fit_is_refused_and_never_cut() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let mut first = coach_note_write("t1", "a", &"c".repeat(3_900));
    first.takeaways = vec![coach_takeaway(
        Some(0),
        &"t".repeat(MAX_TAKEAWAY_TEXT_BYTES - 11),
    )];
    first.takeaways.extend(
        (1..MAX_TAKEAWAYS_PER_NOTE).map(|n| coach_takeaway(None, &format!("Takeaway {n:02}"))),
    );
    let (stored, _) = created_change(store.coach_write_game_note(first).await.unwrap());

    let conclusion = coach_note_write("t1", "a", &"d".repeat(900));
    let mut takeaway = coach_note_write("t1", "a", "");
    takeaway.takeaways = vec![coach_takeaway(Some(0), "Eleven char")];
    let mut takeaways = coach_note_write("t1", "a", "");
    takeaways.takeaways = vec![coach_takeaway(None, "One more")];
    for (write, left_out) in [
        (conclusion, GameNoteLeftOut::Conclusion { room: 194 }),
        (
            takeaway,
            GameNoteLeftOut::Takeaway {
                move_label: Some("1. e4".into()),
                room: 10,
            },
        ),
        (takeaways, GameNoteLeftOut::Takeaways),
    ] {
        assert_eq!(
            store.coach_write_game_note(write).await.unwrap(),
            CoachGameNoteOutcome::Refused(CoachGameNoteRefusal::DoesNotFit(left_out))
        );
    }
    assert_eq!(stored_note(&store, "a").await.unwrap(), stored);
    let changes = store.list_coach_changes(Some("t1".into())).await.unwrap();
    assert_eq!(changes.len(), 1, "a refusal records nothing");

    // Exactly the room that was named.
    let mut fits = coach_note_write("t1", "a", &"d".repeat(194));
    fits.takeaways = vec![coach_takeaway(Some(0), "Ten chars.")];
    let (note, _) = created_change(store.coach_write_game_note(fits).await.unwrap());
    assert_eq!(note.conclusion.len(), MAX_CONCLUSION_BYTES);
    assert!(note.conclusion.ends_with(&"d".repeat(194)));
    assert!(note.takeaways[0].text.ends_with("\nTen chars."));
}

/// f-20261224-74: a note with all its marks takes no further one from the Coach, and a mark it
/// holds already needs no room.
#[tokio::test]
async fn a_mark_beyond_a_full_note_is_refused_and_a_repeated_one_is_not() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let mut ids = Vec::new();
    for title in ["Calm", "Candidate moves"] {
        let principle = store.create_entry(principle_input(title)).await.unwrap();
        store
            .set_principle_focus(principle.id.clone(), true)
            .await
            .unwrap();
        ids.push(principle.id);
    }
    let mut full = sample_game_note_input(note_key("a"));
    full.principle_marks = (0..MAX_PRINCIPLE_MARKS_PER_NOTE)
        .map(|n| GameNotePrincipleMark {
            principle_id: if n == 0 {
                ids[0].clone()
            } else {
                format!("principle-{n}")
            },
            principle_title: format!("Principle {n}"),
            kept: true,
        })
        .collect();
    store.save_game_note(full, EditBase::Replace).await.unwrap();
    let write = |id: &String| {
        let mut write = coach_note_write("t1", "a", "New words.");
        write.principle_marks = vec![CoachGameNoteMark {
            principle_id: id.clone(),
            kept: false,
        }];
        write
    };
    assert_eq!(
        store.coach_write_game_note(write(&ids[1])).await.unwrap(),
        CoachGameNoteOutcome::Refused(CoachGameNoteRefusal::DoesNotFit(
            GameNoteLeftOut::PrincipleMarks
        ))
    );
    created_change(store.coach_write_game_note(write(&ids[0])).await.unwrap());
}

/// d-20261209-19: the player's own import keeps what fits; its review said before the save that
/// the rest is cut.
#[tokio::test]
async fn a_sheet_import_that_does_not_fit_is_cut_at_the_bound_and_saved() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let note = |letter: &str, length: usize| sheet_note("f1", &letter.repeat(length), &[]);
    store
        .import_game_notes(vec![note("a", 3_900)])
        .await
        .unwrap();
    let saved = store.import_game_notes(vec![note("b", 900)]).await.unwrap();
    assert_eq!((saved.merged, saved.unchanged), (1, 0));
    let stored = store
        .get_game_note(sample_analysis_key("f1"))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(stored.conclusion.len(), MAX_CONCLUSION_BYTES);
    assert!(stored.conclusion.ends_with(&"b".repeat(194)));
}

/// Area 1: undoing the creation of a note with takeaways and marks deletes them with it, and an
/// addition merges a mark of a principle the note does not mark yet beside the stored one.
#[tokio::test]
async fn undoing_a_created_note_deletes_its_takeaways_and_marks_and_adds_merge_marks() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let mut principle_ids = Vec::new();
    for title in ["Calm", "Candidate moves"] {
        let principle = store.create_entry(principle_input(title)).await.unwrap();
        store
            .set_principle_focus(principle.id.clone(), true)
            .await
            .unwrap();
        principle_ids.push(principle.id);
    }
    let mut first = coach_note_write("t1", "a", "Kept calm.");
    first.takeaways = vec![coach_takeaway(Some(0), "Think first.")];
    first.principle_marks = vec![CoachGameNoteMark {
        principle_id: principle_ids[0].clone(),
        kept: true,
    }];
    let (_, created) = created_change(store.coach_write_game_note(first).await.unwrap());
    let mut more = coach_note_write("t2", "a", "Kept calm.");
    more.principle_marks = vec![
        CoachGameNoteMark {
            principle_id: principle_ids[0].clone(),
            kept: false,
        },
        CoachGameNoteMark {
            principle_id: principle_ids[1].clone(),
            kept: false,
        },
    ];
    let (note, added) = created_change(store.coach_write_game_note(more).await.unwrap());
    assert_eq!(note.principle_marks.len(), 2);
    assert!(
        note.principle_marks[0].kept,
        "the stored mark is not overwritten"
    );
    assert_eq!(note.principle_marks[1].principle_id, principle_ids[1]);

    store.undo_coach_change(added).await.unwrap();
    store.undo_coach_change(created).await.unwrap();
    let conn = Connection::open(dir.path().join("coach").join(NOTEBOOK_FILE_NAME)).unwrap();
    for table in ["GameNoteTakeaways", "GameNotePrincipleMarks"] {
        let left: i64 = conn
            .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
            .unwrap();
        assert_eq!(left, 0, "{table} went with the note");
    }
}

/// Area 1: content outside a note's bounds or no content at all is refused, and a new note
/// does not fit a full notebook; neither stores anything.
#[tokio::test]
async fn an_empty_write_and_a_full_notebook_are_refused() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, 1);
    assert_eq!(
        store
            .coach_write_game_note(coach_note_write("t1", "a", "   "))
            .await
            .unwrap(),
        CoachGameNoteOutcome::Refused(CoachGameNoteRefusal::Invalid)
    );
    created_change(
        store
            .coach_write_game_note(coach_note_write("t1", "a", "One."))
            .await
            .unwrap(),
    );
    assert_eq!(
        store
            .coach_write_game_note(coach_note_write("t1", "b", "Two."))
            .await
            .unwrap(),
        CoachGameNoteOutcome::Refused(CoachGameNoteRefusal::Full)
    );
    assert!(stored_note(&store, "b").await.is_none());
}

/// A change that cannot be undone says why: the player saved over it, a later change of the Coach
/// builds on it, or no change has the id. Only the first names the player.
#[tokio::test]
async fn a_skipped_change_says_what_stands_in_the_way() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let write = |turn: &'static str, key: &'static str, text: &'static str| {
        let store = Arc::clone(&store);
        async move {
            created_change(
                store
                    .coach_write_game_note(coach_note_write(turn, key, text))
                    .await
                    .unwrap(),
            )
            .1
        }
    };
    let mut mine = sample_game_note_input(note_key("b"));
    mine.principle_marks.clear();
    store
        .save_game_note(mine.clone(), EditBase::Replace)
        .await
        .unwrap();
    let overtaken = write("t1", "b", "Added.").await;
    store.save_game_note(mine, EditBase::Replace).await.unwrap();
    let first = write("t1", "a", "First.").await;
    let second = write("t1", "a", "Second.").await;

    let outcome = store
        .undo_coach_changes(vec![
            overtaken.clone(),
            first.clone(),
            "missing-change".into(),
        ])
        .await
        .unwrap();
    let reasons: std::collections::HashMap<&str, &CoachUndoResult> = outcome
        .items
        .iter()
        .map(|item| (item.change_id.as_str(), &item.result))
        .collect();
    let skipped = CoachUndoResult::Skipped;
    assert_eq!(
        reasons[overtaken.as_str()],
        &skipped(CoachUndoReason::ChangedByPlayer)
    );
    assert_eq!(
        reasons[first.as_str()],
        &skipped(CoachUndoReason::LaterCoachChange(second))
    );
    assert_eq!(
        reasons["missing-change"],
        &skipped(CoachUndoReason::UnknownChange)
    );
}

/// Area 1: the player's note takes additions (staying the player's, marked as changed by the
/// Coach); a replace needs the player's agreement and keeps the note the player's; a save of
/// the player clears the mark and the undo.
#[tokio::test]
async fn a_players_note_is_added_to_and_replaced_only_with_agreement() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let mut mine = sample_game_note_input(note_key("b"));
    mine.principle_marks.clear();
    store
        .save_game_note(mine.clone(), EditBase::Replace)
        .await
        .unwrap();

    let (note, added) = created_change(
        store
            .coach_write_game_note(coach_note_write("t1", "b", "The Coach adds this."))
            .await
            .unwrap(),
    );
    assert_eq!(note.writer, NotebookEntryWriter::User);
    assert!(note.coach_changed);
    assert!(note
        .conclusion
        .starts_with("Calculate forcing lines to the end."));

    let mut replace = coach_note_write("t1", "b", "Only this.");
    replace.mode = GameNoteWriteMode::Replace;
    assert_eq!(
        store.coach_write_game_note(replace.clone()).await.unwrap(),
        CoachGameNoteOutcome::Refused(CoachGameNoteRefusal::PlayersNote)
    );
    replace.player_agreed = true;
    let (note, replaced) =
        created_change(store.coach_write_game_note(replace.clone()).await.unwrap());
    assert_eq!(note.conclusion, "Only this.");
    assert_eq!(
        note.writer,
        NotebookEntryWriter::User,
        "a replace keeps it the player's"
    );
    replace.player_agreed = false;
    replace.conclusion = "Again.".into();
    assert_eq!(
        store.coach_write_game_note(replace).await.unwrap(),
        CoachGameNoteOutcome::Refused(CoachGameNoteRefusal::PlayersNote),
        "every later replace needs agreement again"
    );

    store.undo_coach_change(replaced).await.unwrap();
    let back = stored_note(&store, "b").await.unwrap();
    assert!(back.conclusion.ends_with("The Coach adds this."));
    assert!(
        back.coach_changed,
        "the mark of the earlier change came back"
    );

    store.save_game_note(mine, EditBase::Replace).await.unwrap();
    let saved = stored_note(&store, "b").await.unwrap();
    assert!(!saved.coach_changed);
    assert_eq!(saved.writer, NotebookEntryWriter::User);
    assert_eq!(
        store.undo_coach_change(added).await,
        Err(NotebookError::InvalidInput),
        "the player's save ends the Coach's undo"
    );
}

/// Area 1: a note the Coach wrote is replaced freely; identical content is unchanged.
#[tokio::test]
async fn a_coach_note_is_replaced_freely_and_identical_content_is_unchanged() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    store
        .coach_write_game_note(coach_note_write("t1", "c", "First."))
        .await
        .unwrap();
    let mut replace = coach_note_write("t1", "c", "Second.");
    replace.mode = GameNoteWriteMode::Replace;
    let (note, _) = created_change(store.coach_write_game_note(replace.clone()).await.unwrap());
    assert_eq!(note.conclusion, "Second.");
    assert_eq!(note.writer, NotebookEntryWriter::Coach);
    assert!(matches!(
        store.coach_write_game_note(replace).await.unwrap(),
        CoachGameNoteOutcome::Unchanged { .. }
    ));
}

/// Area 1: kinds of mistake and principle marks are checked on the incoming items only: a mark
/// the note holds of a principle no longer in focus does not stop an addition; an incoming
/// unfocused principle or unknown kind is refused and stores nothing.
#[tokio::test]
async fn only_incoming_marks_and_kinds_are_checked() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let principle = store.create_entry(principle_input("Calm")).await.unwrap();
    store
        .set_principle_focus(principle.id.clone(), true)
        .await
        .unwrap();
    let mut marked = coach_note_write("t1", "d", "Kept calm.");
    marked.principle_marks = vec![CoachGameNoteMark {
        principle_id: principle.id.clone(),
        kept: true,
    }];
    let (note, _) = created_change(store.coach_write_game_note(marked).await.unwrap());
    assert_eq!(note.principle_marks[0].principle_title, "Calm");
    store
        .set_principle_focus(principle.id.clone(), false)
        .await
        .unwrap();

    let (note, _) = created_change(
        store
            .coach_write_game_note(coach_note_write("t1", "d", "More."))
            .await
            .unwrap(),
    );
    assert_eq!(note.principle_marks.len(), 1, "the stored mark stays");

    let mut unfocused = coach_note_write("t1", "d", "Even more.");
    unfocused.principle_marks = vec![CoachGameNoteMark {
        principle_id: principle.id,
        kept: false,
    }];
    assert_eq!(
        store.coach_write_game_note(unfocused).await.unwrap(),
        CoachGameNoteOutcome::Refused(CoachGameNoteRefusal::PrincipleNotInFocus)
    );
    let mut unknown = coach_note_write("t1", "d", "Even more.");
    let mut takeaway = coach_takeaway(None, "Time trouble.");
    takeaway.category = Some("No such kind".into());
    unknown.takeaways = vec![takeaway];
    assert_eq!(
        store.coach_write_game_note(unknown).await.unwrap(),
        CoachGameNoteOutcome::Refused(CoachGameNoteRefusal::UnknownCategory)
    );
    assert!(!stored_note(&store, "d")
        .await
        .unwrap()
        .conclusion
        .contains("Even more"));
}

/// Area 1: a kind of mistake is named case-insensitively; one deleted after a Coach change is
/// dropped from the restored note on undo instead of coming back dangling.
#[tokio::test]
async fn an_undo_drops_a_kind_of_mistake_deleted_since() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let kind = store
        .create_mistake_category("Rushed decision".into())
        .await
        .unwrap();
    let mut first = coach_note_write("t1", "e", "First.");
    let mut takeaway = coach_takeaway(Some(0), "Too fast.");
    takeaway.category = Some("rushed DECISION".into());
    first.takeaways = vec![takeaway];
    let (note, _) = created_change(store.coach_write_game_note(first).await.unwrap());
    assert_eq!(
        note.takeaways[0].category_id.as_deref(),
        Some(kind.id.as_str())
    );
    let (_, second) = created_change(
        store
            .coach_write_game_note(coach_note_write("t2", "e", "Second."))
            .await
            .unwrap(),
    );
    store.delete_mistake_category(kind.id).await.unwrap();
    store.undo_coach_change(second).await.unwrap();
    let restored = stored_note(&store, "e").await.unwrap();
    assert_eq!(restored.conclusion, "First.");
    assert_eq!(restored.takeaways[0].category_id, None);
}

/// Area 1: game notes have their own per-turn cap; six of them do not block a note of the
/// Coach in the same turn, and the turn's list holds all its changes beyond the list limit.
#[tokio::test]
async fn game_notes_have_their_own_turn_cap_and_the_turn_list_holds_them_all() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    for i in 0..MAX_COACH_GAME_NOTE_CHANGES_PER_TURN {
        let key = format!("{i:02x}");
        created_change(
            store
                .coach_write_game_note(coach_note_write("t1", &key, "Note."))
                .await
                .unwrap(),
        );
    }
    assert_eq!(
        store
            .coach_write_game_note(coach_note_write("t1", "ff", "One too many."))
            .await
            .unwrap(),
        CoachGameNoteOutcome::Refused(CoachGameNoteRefusal::TurnLimit)
    );
    store
        .coach_write_entry(CoachWriteEntryInput {
            turn_id: "t1".into(),
            kind: NotebookEntryKind::CoachNote,
            title: "Plays fast".into(),
            body: "Seen in many games.".into(),
            group: None,
            when_to_use: None,

            ..Default::default()
        })
        .await
        .unwrap();
    let changes = store.list_coach_changes(Some("t1".into())).await.unwrap();
    assert_eq!(changes.len(), MAX_COACH_GAME_NOTE_CHANGES_PER_TURN + 1);
    assert!(changes.len() > MAX_COACH_CHANGES_LIST_LIMIT);
    assert_eq!(
        store.list_coach_changes(None).await.unwrap().len(),
        MAX_COACH_CHANGES_LIST_LIMIT
    );
}

/// Area 1: "Undo all" over a turn with every kind: newest first, a change the player has
/// overtaken skipped, the material's file removed after the commit.
#[tokio::test]
async fn undoing_a_turn_reverts_every_kind_newest_first_and_skips_the_overtaken() {
    use crate::coach::material_parts::{parts_from_text, MaterialFileKind};
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let files = MaterialFileStore::for_test(AppDataDir::for_test(dir.path()));
    let entry = store
        .coach_write_entry(CoachWriteEntryInput {
            turn_id: "t1".into(),
            kind: NotebookEntryKind::CoachNote,
            title: "Plays fast".into(),
            body: "Seen often.".into(),
            group: None,
            when_to_use: None,

            ..Default::default()
        })
        .await
        .unwrap()
        .entry;
    store
        .coach_update_profile("t1".into(), ProfileField::Style, "Positional".into())
        .await
        .unwrap();
    let material = store
        .coach_create_material(coach_material_input("t1", "Pasted"))
        .await
        .unwrap();
    files
        .store_file(
            material.material.id.clone(),
            "Pasted.txt".into(),
            5,
            parts_from_text("# One\nText", MaterialFileKind::Text),
        )
        .await
        .unwrap();
    store
        .coach_write_game_note(coach_note_write("t1", "a", "First."))
        .await
        .unwrap();
    store
        .coach_write_game_note(coach_note_write("t1", "a", "Second."))
        .await
        .unwrap();
    let mut mine = sample_game_note_input(note_key("b"));
    mine.principle_marks.clear();
    store
        .save_game_note(mine.clone(), EditBase::Replace)
        .await
        .unwrap();
    store
        .coach_write_game_note(coach_note_write("t1", "b", "Added."))
        .await
        .unwrap();
    store.save_game_note(mine, EditBase::Replace).await.unwrap();

    let outcome = crate::coach::game_comments::undo_everywhere(
        &store,
        &files,
        None,
        &[],
        CoachUndoSelection::Turn("t1".into()),
        &CancellationToken::new(),
    )
    .await
    .unwrap();
    assert_eq!(outcome.undone(), 5);
    assert_eq!(
        outcome.skipped(),
        1,
        "the change the player saved over stays"
    );
    assert!(
        stored_note(&store, "a").await.is_none(),
        "both changes of one note undone"
    );
    assert!(stored_note(&store, "b").await.is_some());
    assert!(store
        .list_entries_for_test(NotebookEntryKind::CoachNote)
        .await
        .iter()
        .all(|e| e.id != entry.id));
    assert!(files.file_summaries(&store, None).await.unwrap().is_empty());
    assert_eq!(store.material_titles().await.unwrap().len(), 0);
}

/// Area 1: an undo by ids takes them in any order and repeated, newest first; an id without a
/// record is skipped.
#[tokio::test]
async fn an_undo_by_ids_given_oldest_first_undoes_both_changes_of_a_note() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let (_, first) = created_change(
        store
            .coach_write_game_note(coach_note_write("t1", "a", "First."))
            .await
            .unwrap(),
    );
    let (_, second) = created_change(
        store
            .coach_write_game_note(coach_note_write("t2", "a", "Second."))
            .await
            .unwrap(),
    );
    let outcome = store
        .undo_coach_changes(vec![first.clone(), second, first, "missing-change".into()])
        .await
        .unwrap();
    assert_eq!(outcome.undone(), 2);
    assert_eq!(outcome.skipped(), 1);
    assert!(stored_note(&store, "a").await.is_none());
    assert_eq!(
        store.undo_coach_changes(Vec::new()).await,
        Err(NotebookError::InvalidInput)
    );
}

/// Area 1: "undo the last batch" takes the most recent other turn that still has a change to
/// undo, never the current turn; with nothing left it undoes nothing.
#[tokio::test]
async fn undoing_the_last_answer_takes_the_most_recent_other_turn() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    store
        .coach_write_game_note(coach_note_write("t1", "a", "Older."))
        .await
        .unwrap();
    store
        .coach_write_game_note(coach_note_write("t2", "b", "Newer."))
        .await
        .unwrap();
    store
        .coach_write_game_note(coach_note_write("t3", "c", "Current."))
        .await
        .unwrap();
    let files = MaterialFileStore::for_test(AppDataDir::for_test(dir.path()));
    let undo_last = || async {
        crate::coach::game_comments::undo_everywhere(
            &store,
            &files,
            None,
            &[],
            CoachUndoSelection::LastAnswer {
                current_turn_id: "t3".into(),
            },
            &CancellationToken::new(),
        )
        .await
        .unwrap()
    };
    let turn = |outcome: &CoachUndoOutcome| outcome.answer.as_ref().map(|a| a.turn_id.clone());
    let outcome = undo_last().await;
    assert_eq!(turn(&outcome).as_deref(), Some("t2"));
    assert_eq!(outcome.earlier, None, "a whole undo offers nothing more");
    assert!(stored_note(&store, "a").await.is_some());
    assert!(stored_note(&store, "b").await.is_none());
    assert!(stored_note(&store, "c").await.is_some());
    assert_eq!(turn(&undo_last().await).as_deref(), Some("t1"));
    let nothing = undo_last().await;
    assert_eq!((nothing.undone(), turn(&nothing)), (0, None));
}

/// Area 1: a game-note change without its previous note is corrupt; the turn's undo rolls back
/// as a whole instead of skipping it.
#[tokio::test]
async fn a_corrupt_change_rolls_the_turn_undo_back() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    for (key, conclusion) in [("a", "Note a."), ("b", "First."), ("b", "Second.")] {
        store
            .coach_write_game_note(coach_note_write("t1", key, conclusion))
            .await
            .unwrap();
    }
    // The newest change is undone first, before the corrupt one is reached.
    store
        .coach_write_game_note(coach_note_write("t1", "c", "Newest."))
        .await
        .unwrap();
    {
        let conn = Connection::open(dir.path().join("coach").join(NOTEBOOK_FILE_NAME)).unwrap();
        conn.execute(
            "UPDATE CoachChanges SET PreviousGameNote = NULL WHERE Action = 'changed'",
            [],
        )
        .unwrap();
    }
    assert_eq!(
        store.undo_coach_turn_for_test("t1").await,
        Err(NotebookError::Storage)
    );
    assert!(
        stored_note(&store, "c").await.is_some(),
        "the newest undo rolled back"
    );
    assert!(
        stored_note(&store, "a").await.is_some(),
        "nothing was undone"
    );
    let changes = store.list_coach_changes(Some("t1".into())).await.unwrap();
    assert!(changes.iter().all(|change| !change.undone));
}

/// Area 1: a v9 notebook migrates to v10: notes become the player's, the log keeps its records
/// and admits game-note changes with their previous note.
#[tokio::test]
async fn migrates_a_v9_notebook_keeping_notes_and_the_change_log() {
    let dir = tempfile::tempdir().unwrap();
    let coach_dir = dir.path().join("coach");
    fs::create_dir_all(&coach_dir).unwrap();
    let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(&notebook_schema_sql(9)).unwrap();
        conn.execute_batch(&format!(
            "INSERT INTO GameNotes ( \
                AnalysisKey, White, Black, Date, DateKey, Result, Event, MainlinePlies, \
                StartFen, Orientation, MainlineSan, Conclusion, SearchText, CreatedAt, \
                UpdatedAt \
             ) VALUES ('{key}', 'A', 'B', '2026.01.01', '20260101', '1-0', 'Club', 2, \
                'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', 'white', \
                'e4 e5', 'Mine.', 'mine', 1000, 1000); \
             INSERT INTO Entries ( \
                Id, Kind, Writer, Title, Body, GroupName, Source, InFocus, Archived, \
                PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt \
             ) VALUES ('e-v9', 'coachNote', 'coach', 'Kept', 'Body', NULL, NULL, 0, 0, \
                NULL, NULL, NULL, 'kept', 1000, 1000); \
             INSERT INTO CoachChanges ( \
                Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, Undone \
             ) VALUES ('c-v9', 1000, 'turn-v9', 'written', 'e-v9', 'coachNote', 'Kept', 0);",
            key = note_key("9")
        ))
        .unwrap();
    }
    let store = make_store(&dir, true, MAX_ENTRIES);
    let note = stored_note(&store, "9").await.unwrap();
    assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
    assert_eq!(note.writer, NotebookEntryWriter::User);
    assert!(!note.coach_changed);
    let changes = store
        .list_coach_changes(Some("turn-v9".into()))
        .await
        .unwrap();
    assert!(changes[0].can_undo, "a v9 Coach entry keeps its undo");
    let (_, added) = created_change(
        store
            .coach_write_game_note(coach_note_write("t1", "9", "The Coach adds."))
            .await
            .unwrap(),
    );
    store.undo_coach_change(added).await.unwrap();
    assert_eq!(stored_note(&store, "9").await.unwrap().conclusion, "Mine.");
    let backup = coach_dir
        .join(BACKUPS_DIR_NAME)
        .join(migration_backup_name(10));
    assert_eq!(read_user_version(&backup), 9);
}

/// Area 2: a v10 notebook (the released area 1) migrates to v11: the log keeps its records
/// and their undo, and admits game-comment changes with their previous game.
#[tokio::test]
async fn migrates_a_v10_notebook_keeping_the_change_log() {
    let dir = tempfile::tempdir().unwrap();
    let coach_dir = dir.path().join("coach");
    fs::create_dir_all(&coach_dir).unwrap();
    let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(&notebook_schema_sql(10)).unwrap();
        conn.execute_batch(
            "INSERT INTO Entries ( \
                Id, Kind, Writer, Title, Body, GroupName, Source, InFocus, Archived, \
                PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt \
             ) VALUES ('e-v10', 'coachNote', 'coach', 'Kept', 'Body', NULL, NULL, 0, 0, \
                NULL, NULL, NULL, 'kept', 1000, 1000); \
             INSERT INTO CoachChanges ( \
                Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, Undone \
             ) VALUES ('c-v10', 1000, 'turn-v10', 'written', 'e-v10', 'coachNote', 'Kept', \
                0);",
        )
        .unwrap();
    }
    let store = make_store(&dir, true, MAX_ENTRIES);
    let changes = store
        .list_coach_changes(Some("turn-v10".into()))
        .await
        .unwrap();
    assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
    assert_eq!(changes.len(), 1);
    assert!(changes[0].can_undo, "a v10 Coach entry keeps its undo");
    let recorded = store
        .record_coach_game_change(CoachGameRecord {
            turn_id: "turn-v11".into(),
            entry_id: "database:games.db3#7".into(),
            title: "A - B".into(),
            action: CoachChangeAction::Changed,
            kind: CoachChangeKind::GameComment,
            previous_game: Some("{}".into()),
        })
        .await
        .unwrap();
    let written = store
        .list_coach_changes(Some("turn-v11".into()))
        .await
        .unwrap();
    assert_eq!(written[0].id, recorded.id());
    assert_eq!(written[0].entry_kind, CoachChangeKind::GameComment);
    let backup = coach_dir
        .join(BACKUPS_DIR_NAME)
        .join(migration_backup_name(11));
    assert_eq!(read_user_version(&backup), 10);
}

/// Area 3: a v11 notebook migrates to v12: the change log keeps its records, every training
/// row becomes the player's, and a material the Coach created stays the Coach's.
#[tokio::test]
async fn migrates_a_v11_notebook_keeping_the_change_log_and_writers() {
    let dir = tempfile::tempdir().unwrap();
    let coach_dir = dir.path().join("coach");
    fs::create_dir_all(&coach_dir).unwrap();
    let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(&notebook_schema_sql(11)).unwrap();
        conn.execute_batch(
            "INSERT INTO TrainingMaterials ( \
                Id, Title, Kind, AreaId, Location, Note, Finished, CreatedAt, UpdatedAt, \
                CoachChangeId \
             ) VALUES ('m-coach', 'Coach book', NULL, NULL, NULL, '', 0, 1, 1, 'c-v11'), \
                ('m-player', 'My book', NULL, NULL, NULL, '', 0, 1, 1, NULL); \
             INSERT INTO TrainingTasks ( \
                Id, Date, Title, Minutes, AreaId, MaterialId, Done, Comment, SeriesId, \
                SortOrder, CreatedAt, UpdatedAt \
             ) VALUES ('t-1', '2026-12-17', 'Tactics', NULL, NULL, NULL, 0, '', NULL, 0, 1, 1); \
             INSERT INTO CoachChanges ( \
                Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, Undone \
             ) VALUES ('c-v11', 1000, 'turn-v11', 'written', 'm-coach', 'material', \
                'Coach book', 0);",
        )
        .unwrap();
    }
    let store = make_store(&dir, true, MAX_ENTRIES);
    let changes = store
        .list_coach_changes(Some("turn-v11".into()))
        .await
        .unwrap();
    assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
    assert!(changes[0].can_undo, "a v11 Coach material keeps its undo");
    let writers: Vec<(String, String)> = store
        .run_db("test", |open, _, _| {
            let mut stmt = open.connection.prepare(
                "SELECT Id, Writer FROM TrainingMaterials \
                 UNION ALL SELECT Id, Writer FROM TrainingTasks ORDER BY 1",
            )?;
            let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
            Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
        })
        .await
        .unwrap();
    assert_eq!(
        writers,
        vec![
            ("m-coach".to_owned(), "coach".to_owned()),
            ("m-player".to_owned(), "user".to_owned()),
            ("t-1".to_owned(), "user".to_owned()),
        ]
    );
    let backup = coach_dir
        .join(BACKUPS_DIR_NAME)
        .join(migration_backup_name(12));
    assert_eq!(read_user_version(&backup), 11);
}

fn sample_origin() -> (String, String, u32) {
    ("database:mine.db3".into(), sample_analysis_key("c1"), 4)
}

#[tokio::test]
async fn migrates_a_v12_notebook_adding_null_origin_columns() {
    let dir = tempfile::tempdir().unwrap();
    let coach_dir = dir.path().join("coach");
    fs::create_dir_all(&coach_dir).unwrap();
    let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
    let key = sample_analysis_key("a1");
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(&notebook_schema_sql(12)).unwrap();
        conn.execute(
            "INSERT INTO GameNotes ( \
                AnalysisKey, White, Black, Date, DateKey, Result, Event, MainlinePlies, \
                StartFen, Orientation, MainlineSan, Conclusion, SearchText, CreatedAt, \
                UpdatedAt, Writer, CoachChangeId \
             ) VALUES (?1, 'White', 'Black', '2026.12.01', '20261201', '1-0', 'Club', 2, \
                'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', 'white', \
                'e4 e5', 'Keep calculating.', 'White\nBlack\nKeep calculating.', 1, 1, \
                'user', NULL)",
            params![&key],
        )
        .unwrap();
    }
    let store = make_store(&dir, true, MAX_ENTRIES);
    let note = store.get_game_note(key).await.unwrap().unwrap();
    assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
    assert_eq!(note.source_id, None);
    assert_eq!(note.content_id, None);
    assert_eq!(note.row_number_hint, None);
    let backup = coach_dir
        .join(BACKUPS_DIR_NAME)
        .join(migration_backup_name(13));
    assert_eq!(read_user_version(&backup), 12);
}

#[tokio::test]
async fn a_failed_v13_migration_leaves_the_notebook_at_v12() {
    let dir = tempfile::tempdir().unwrap();
    let coach_dir = dir.path().join("coach");
    fs::create_dir_all(&coach_dir).unwrap();
    let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(&notebook_schema_sql(12)).unwrap();
    }
    let store = make_store(&dir, true, MAX_ENTRIES);
    store.set_migration_fault(Some(MigrationFault::FailMigrationSql));
    assert_eq!(
        store
            .list_game_notes(GameNoteListQuery {
                include_archived: false,
                search: None,
                category_id: None,
                limit: 10,
                offset: 0,
            })
            .await,
        Err(NotebookError::Unavailable)
    );
    assert_eq!(read_user_version(&db_path), 12);
    assert!(coach_dir
        .join(BACKUPS_DIR_NAME)
        .join(migration_backup_name(13))
        .exists());
}

#[tokio::test]
async fn migrates_a_v13_notebook_adding_procedure_kind_and_null_when_to_use() {
    let dir = tempfile::tempdir().unwrap();
    let coach_dir = dir.path().join("coach");
    fs::create_dir_all(&coach_dir).unwrap();
    let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(&notebook_schema_sql(13)).unwrap();
        conn.execute(
            "INSERT INTO Entries ( \
                Id, Kind, Writer, Title, Body, GroupName, Source, InFocus, Archived, \
                PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt, \
                PictureId, CoachChangeId \
             ) VALUES ('e-v13', 'note', 'user', 'Old note', 'Body', NULL, NULL, 0, 0, \
                NULL, NULL, NULL, 'old note body', 1000, 1000, NULL, NULL)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO CoachChanges ( \
                Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, \
                PreviousTitle, PreviousBody, PreviousGroup, PreviousWriter, \
                PreviousCoachChangeId, PreviousGameNote, PreviousGame, PreviousRow, Undone \
             ) VALUES ('chg-v13', 1000, 't-v13', 'written', 'e-v13', 'note', 'Old note', \
                NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 0)",
            [],
        )
        .unwrap();
    }
    let store = make_store(&dir, true, MAX_ENTRIES);
    let listed = store
        .list_entries(default_query(NotebookEntryKind::Note))
        .await
        .unwrap();
    assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
    assert_eq!(listed.entries.len(), 1);
    assert_eq!(listed.entries[0].when_to_use, None);
    assert_eq!(listed.counts.procedures, 0);
    let migrated_change = store
        .list_coach_changes(Some("t-v13".into()))
        .await
        .unwrap();
    assert_eq!(migrated_change.len(), 1);
    assert_eq!(migrated_change[0].id, "chg-v13");
    assert_eq!(migrated_change[0].entry_kind, CoachChangeKind::Note);

    let procedure = store
        .create_entry(procedure_input("Review games"))
        .await
        .unwrap();
    assert_eq!(procedure.kind, NotebookEntryKind::Procedure);
    assert_eq!(
        procedure.when_to_use.as_deref(),
        Some("When the player asks for a review.")
    );
    let backup = coach_dir
        .join(BACKUPS_DIR_NAME)
        .join(migration_backup_name(14));
    assert_eq!(read_user_version(&backup), 13);
}

#[tokio::test]
async fn a_failed_v14_migration_leaves_the_notebook_at_v13() {
    let dir = tempfile::tempdir().unwrap();
    let coach_dir = dir.path().join("coach");
    fs::create_dir_all(&coach_dir).unwrap();
    let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(&notebook_schema_sql(13)).unwrap();
    }
    let store = make_store(&dir, true, MAX_ENTRIES);
    store.set_migration_fault(Some(MigrationFault::FailMigrationSql));
    assert_eq!(
        store
            .list_entries(default_query(NotebookEntryKind::Note))
            .await,
        Err(NotebookError::Unavailable)
    );
    assert_eq!(read_user_version(&db_path), 13);
    assert!(coach_dir
        .join(BACKUPS_DIR_NAME)
        .join(migration_backup_name(14))
        .exists());
}

#[tokio::test]
async fn procedure_when_to_use_is_required_and_refused_on_other_kinds() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);

    let mut missing = procedure_input("No when");
    missing.when_to_use = None;
    assert_eq!(
        store.create_entry(missing).await,
        Err(NotebookError::InvalidInput)
    );

    let mut empty = procedure_input("Empty when");
    empty.when_to_use = Some("   ".into());
    assert_eq!(
        store.create_entry(empty).await,
        Err(NotebookError::InvalidInput)
    );

    let mut too_long = procedure_input("Long when");
    too_long.when_to_use = Some("w".repeat(MAX_WHEN_TO_USE_CHARS + 1));
    assert_eq!(
        store.create_entry(too_long).await,
        Err(NotebookError::InvalidInput)
    );

    let mut note = note_input("Not a procedure");
    note.when_to_use = Some("Should refuse".into());
    assert_eq!(
        store.create_entry(note).await,
        Err(NotebookError::InvalidInput)
    );

    let created = store
        .create_entry(procedure_input("Keep the king active"))
        .await
        .unwrap();
    assert_eq!(
        created.when_to_use.as_deref(),
        Some("When the player asks for a review.")
    );

    let mut update = update_input(created.id.clone(), "Keep the king active");
    update.body = created.body.clone();
    update.when_to_use = None;
    assert_eq!(
        store.update_entry(update, EditBase::Replace).await,
        Err(NotebookError::InvalidInput)
    );
}

#[tokio::test]
async fn coach_write_change_and_undo_of_a_procedure_restores_when_to_use() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let written = store
        .coach_write_entry(CoachWriteEntryInput {
            turn_id: "turn-proc".into(),
            kind: NotebookEntryKind::Procedure,
            title: "Annotate first".into(),
            body: "Read the game before commenting.".into(),
            group: None,
            when_to_use: Some("Before writing game comments.".into()),

            ..Default::default()
        })
        .await
        .unwrap()
        .entry;
    assert_eq!(written.kind, NotebookEntryKind::Procedure);
    assert_eq!(
        written.when_to_use.as_deref(),
        Some("Before writing game comments.")
    );

    let changed = store
        .coach_change_entry(CoachChangeEntryInput {
            turn_id: "turn-proc".into(),
            id: written.id.clone(),
            title: "Annotate first".into(),
            body: "Read the game, then comment.".into(),
            group: None,
            when_to_use: Some("When the player asks for comments.".into()),

            ..Default::default()
        })
        .await
        .unwrap()
        .done();
    assert_eq!(
        changed.when_to_use.as_deref(),
        Some("When the player asks for comments.")
    );

    let change = store
        .list_coach_changes(Some("turn-proc".into()))
        .await
        .unwrap()
        .into_iter()
        .find(|row| row.action == CoachChangeAction::Changed)
        .unwrap();
    assert_eq!(change.entry_kind, CoachChangeKind::Procedure);
    assert!(
        change.can_undo,
        "a Coach procedure change is undoable from the change list"
    );
    store.undo_coach_change(change.id).await.unwrap();
    let restored = store
        .list_entries_for_test(NotebookEntryKind::Procedure)
        .await
        .remove(0);
    assert_eq!(
        restored.when_to_use.as_deref(),
        Some("Before writing game comments.")
    );
    assert_eq!(restored.body, "Read the game before commenting.");
}

#[tokio::test]
async fn search_notebook_finds_procedures_filtered_and_unfiltered() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let procedure = store
        .create_entry(procedure_input("Endgame reviews"))
        .await
        .unwrap();
    store.create_entry(note_input("Other")).await.unwrap();

    let filtered = store
        .search_notebook_for_coach(
            Some("asks for a review".into()),
            Some(PersonalSearchKind::Procedure),
            20,
            0,
        )
        .await
        .unwrap()
        .hits;
    assert_eq!(filtered.len(), 1);
    assert_eq!(filtered[0].id, procedure.id);
    assert_eq!(filtered[0].kind, PersonalSearchKind::Procedure);

    let unfiltered = store
        .search_notebook_for_coach(None, None, 20, 0)
        .await
        .unwrap()
        .hits;
    assert!(unfiltered.iter().any(|hit| hit.id == procedure.id));
    assert!(unfiltered
        .iter()
        .any(|hit| hit.kind == PersonalSearchKind::Note));
}

/// f-20261224-69: entries and game notes are paged as one list by creation, with one total, and a
/// change between two pages moves nothing.
#[tokio::test]
async fn search_notebook_pages_through_entries_and_game_notes_together() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    // Created in turns, so both kinds stand on every page.
    let mut created = Vec::new();
    for (i, key) in ["a1", "b2", "c3"].into_iter().enumerate() {
        let entry = store
            .create_entry(note_input(&format!("Note {i}")))
            .await
            .unwrap();
        created.push((entry.id, false));
        // The Coach wrote the first game note, the player the others.
        let note_key = if i == 0 {
            created_change(
                store
                    .coach_write_game_note(coach_note_write("t1", key, "Coach text."))
                    .await
                    .unwrap(),
            )
            .0
            .analysis_key
        } else {
            let input = sample_game_note_input(sample_analysis_key(key));
            store
                .save_game_note(input, EditBase::Nothing)
                .await
                .unwrap()
                .analysis_key
        };
        created.push((note_key, i == 0));
    }
    created.reverse();

    let mut seen = Vec::new();
    for page in 0..3 {
        let found = store
            .search_notebook_for_coach(None, None, 2, page * 2)
            .await
            .unwrap();
        assert_eq!(found.total, 6);
        seen.extend(
            found
                .hits
                .into_iter()
                .map(|hit| (hit.id, hit.coach_written)),
        );
        if page == 0 {
            // The oldest game note is saved again: it stays the last one but one.
            let (key, _) = &created[4];
            let conclusion = "Saved by the player.".to_owned();
            let mut input = sample_game_note_input(key.clone());
            input.conclusion = conclusion;
            store
                .save_game_note(input, EditBase::Replace)
                .await
                .unwrap();
            created[4].1 = false;
        }
    }
    assert_eq!(seen, created);

    // Game notes alone, one per page: the query's own order decides what a page holds.
    let mut game_notes = Vec::new();
    for page in 0..3 {
        let found = store
            .search_notebook_for_coach(None, Some(PersonalSearchKind::GameNote), 1, page)
            .await
            .unwrap();
        assert_eq!(found.total, 3);
        game_notes.extend(found.hits.into_iter().map(|hit| hit.id));
        if page == 0 {
            let mut input = sample_game_note_input(created[4].0.clone());
            input.conclusion = "Saved once more.".into();
            store
                .save_game_note(input, EditBase::Replace)
                .await
                .unwrap();
        }
    }
    assert_eq!(
        game_notes,
        [&created[0], &created[2], &created[4]].map(|(id, _)| id.clone())
    );

    let coach = store
        .coach_write_game_note(coach_note_write("t2", "d4", "Coach text."))
        .await
        .unwrap();
    let newest = store
        .search_notebook_for_coach(None, None, 1, 0)
        .await
        .unwrap();
    assert_eq!(newest.hits[0].id, created_change(coach).0.analysis_key);
    assert!(newest.hits[0].coach_written);
}

#[tokio::test]
async fn write_game_note_round_trips_origin_including_null() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let (source_id, content_id, row) = sample_origin();
    let mut input = sample_game_note_input(sample_analysis_key("a1"));
    input.source_id = Some(source_id.clone());
    input.content_id = Some(content_id.clone());
    input.row_number_hint = Some(row);
    let saved = store
        .save_game_note(input, EditBase::Replace)
        .await
        .unwrap();
    assert_eq!(saved.source_id.as_deref(), Some(source_id.as_str()));
    assert_eq!(saved.content_id.as_deref(), Some(content_id.as_str()));
    assert_eq!(saved.row_number_hint, Some(row));

    let mut without = sample_game_note_input(sample_analysis_key("a2"));
    without.conclusion = "No origin.".into();
    let saved = store
        .save_game_note(without, EditBase::Replace)
        .await
        .unwrap();
    assert_eq!(saved.source_id, None);
    assert_eq!(saved.content_id, None);
    assert_eq!(saved.row_number_hint, None);
}

#[tokio::test]
async fn player_save_omitting_origin_preserves_stored_origin() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let (source_id, content_id, row) = sample_origin();
    let mut input = sample_game_note_input(sample_analysis_key("a1"));
    input.source_id = Some(source_id.clone());
    input.content_id = Some(content_id.clone());
    input.row_number_hint = Some(row);
    store
        .save_game_note(input, EditBase::Replace)
        .await
        .unwrap();
    let mut later = sample_game_note_input(sample_analysis_key("a1"));
    later.conclusion = "Updated conclusion.".into();
    let saved = store
        .save_game_note(later, EditBase::Replace)
        .await
        .unwrap();
    assert_eq!(saved.conclusion, "Updated conclusion.");
    assert_eq!(saved.source_id.as_deref(), Some(source_id.as_str()));
    assert_eq!(saved.content_id.as_deref(), Some(content_id.as_str()));
    assert_eq!(saved.row_number_hint, Some(row));
}

#[tokio::test]
async fn native_rejects_partial_or_malformed_origin() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let (source_id, content_id, row) = sample_origin();
    let mut partial = sample_game_note_input(sample_analysis_key("a1"));
    partial.source_id = Some(source_id.clone());
    assert_eq!(
        store
            .save_game_note(partial, EditBase::Replace)
            .await
            .unwrap_err(),
        NotebookError::InvalidInput
    );
    let mut bad_content = sample_game_note_input(sample_analysis_key("a1"));
    bad_content.source_id = Some(source_id.clone());
    bad_content.content_id = Some("not-hex".into());
    bad_content.row_number_hint = Some(row);
    assert_eq!(
        store
            .save_game_note(bad_content, EditBase::Replace)
            .await
            .unwrap_err(),
        NotebookError::InvalidInput
    );
    let mut zero_row = sample_game_note_input(sample_analysis_key("a1"));
    zero_row.source_id = Some(source_id);
    zero_row.content_id = Some(content_id);
    zero_row.row_number_hint = Some(0);
    assert_eq!(
        store
            .save_game_note(zero_row, EditBase::Replace)
            .await
            .unwrap_err(),
        NotebookError::InvalidInput
    );
}

#[tokio::test]
async fn merge_and_coach_writes_preserve_or_replace_origin() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let (source_id, content_id, row) = sample_origin();
    let mut stored = sample_game_note_input(sample_analysis_key("a1"));
    stored.source_id = Some(source_id.clone());
    stored.content_id = Some(content_id.clone());
    stored.row_number_hint = Some(row);
    stored.principle_marks.clear();
    store
        .save_game_note(stored, EditBase::Replace)
        .await
        .unwrap();

    let mut incoming = sample_game_note_input(sample_analysis_key("a1"));
    incoming.principle_marks.clear();
    incoming.conclusion = "Imported extra.".into();
    incoming.takeaways.clear();
    let result = store.import_game_notes(vec![incoming]).await.unwrap();
    assert_eq!(result.merged, 1);
    let note = stored_note(&store, "a1").await.unwrap();
    assert_eq!(note.source_id.as_deref(), Some(source_id.as_str()));

    let mut incoming_origin = sample_game_note_input(sample_analysis_key("a1"));
    incoming_origin.principle_marks.clear();
    incoming_origin.conclusion = note.conclusion.clone();
    incoming_origin.takeaways.clear();
    incoming_origin.source_id = Some("database:imported.db3".into());
    incoming_origin.content_id = Some(sample_analysis_key("d9"));
    incoming_origin.row_number_hint = Some(4);
    let origin_merge = store
        .import_game_notes(vec![incoming_origin])
        .await
        .unwrap();
    assert_eq!(origin_merge.merged, 1);
    let note = stored_note(&store, "a1").await.unwrap();
    assert_eq!(note.source_id.as_deref(), Some("database:imported.db3"));
    assert_eq!(note.row_number_hint, Some(4));

    let mut add = coach_note_write("t1", "a1", "Coach adds this.");
    add.takeaways = vec![coach_takeaway(None, "Another takeaway.")];
    store.coach_write_game_note(add).await.unwrap();
    let note = stored_note(&store, "a1").await.unwrap();
    assert_eq!(note.source_id.as_deref(), Some("database:imported.db3"));

    let mut replace = coach_note_write("t1", "a1", "Replaced.");
    replace.mode = GameNoteWriteMode::Replace;
    replace.player_agreed = true;
    store.coach_write_game_note(replace).await.unwrap();
    let note = stored_note(&store, "a1").await.unwrap();
    assert_eq!(note.conclusion, "Replaced.");
    assert_eq!(note.source_id.as_deref(), Some("database:imported.db3"));

    let current = stored_note(&store, "a1").await.unwrap();
    let mut origin_only = coach_note_write("t-origin", "a1", &current.conclusion);
    origin_only.mode = GameNoteWriteMode::Replace;
    origin_only.player_agreed = true;
    origin_only.source_id = Some("database:origin-only.db3".into());
    origin_only.content_id = Some(sample_analysis_key("d8"));
    origin_only.row_number_hint = Some(3);
    let (origin_only_note, _) =
        created_change(store.coach_write_game_note(origin_only).await.unwrap());
    assert_eq!(
        origin_only_note.source_id.as_deref(),
        Some("database:origin-only.db3")
    );
    assert_eq!(origin_only_note.conclusion, current.conclusion);

    let mut with_origin = coach_note_write("t2", "a1", "New origin.");
    with_origin.mode = GameNoteWriteMode::Replace;
    with_origin.player_agreed = true;
    with_origin.source_id = Some("database:other.db3".into());
    with_origin.content_id = Some(sample_analysis_key("d2"));
    with_origin.row_number_hint = Some(9);
    let (note, change_id) = created_change(store.coach_write_game_note(with_origin).await.unwrap());
    assert_eq!(note.source_id.as_deref(), Some("database:other.db3"));
    assert_eq!(note.row_number_hint, Some(9));

    store.undo_coach_change(change_id).await.unwrap();
    let back = stored_note(&store, "a1").await.unwrap();
    assert_eq!(back.source_id.as_deref(), Some("database:origin-only.db3"));
    assert_eq!(
        back.content_id.as_deref(),
        Some(sample_analysis_key("d8").as_str())
    );
    assert_eq!(back.row_number_hint, Some(3));
}

#[test]
fn lesson_position_fen_matches_validate_lesson_position_parity_cases() {
    let accepted = [
        (
            "brkbqrnn/pppppppp/8/8/8/8/PPPPPPPP/BRKBQRNN w FBfb - 0 1",
            "brkbqrnn/pppppppp/8/8/8/8/PPPPPPPP/BRKBQRNN w KQkq - 0 1",
        ),
        (
            "4k3/8/8/8/8/8/8/4K3 w K - 0 1",
            "4k3/8/8/8/8/8/8/4K3 w - - 0 1",
        ),
        (
            "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e6 0 1",
            "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
        ),
        (
            "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
            "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        ),
        (
            "2Nq4/2K5/1b6/8/7R/3k4/7P/8 w - - 0 1",
            "2Nq4/2K5/1b6/8/7R/3k4/7P/8 w - - 0 1",
        ),
        (
            "4k3/8/8/8/8/8/8/R3KR1R w F - 0 1",
            "4k3/8/8/8/8/8/8/R3KR1R w F - 0 1",
        ),
        (
            "4k3/8/8/8/8/8/8/4K3 w - - 200 1",
            "4k3/8/8/8/8/8/8/4K3 w - - 150 1",
        ),
        (
            "4k3/8/8/8/8/8/8/4K3 w - - 0 10000",
            "4k3/8/8/8/8/8/8/4K3 w - - 0 9999",
        ),
        (
            "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1",
            "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
        ),
    ];
    for (raw, stored) in accepted {
        assert_eq!(validate_lesson_position_fen(raw).as_deref(), Ok(stored));
    }
    for refused in [
        "8/8/8/8/8/8/8/8 w - - 0 1",
        "8/8/8/8/8/8/8/4K3 w - - 0 1",
        "4k3/8/8/8/8/8/4R3/4K3 w - - 0 1",
        "4k2P/8/8/8/8/8/8/4K3 w - - 0 1",
        "",
    ] {
        assert!(
            validate_lesson_position_fen(refused).is_err(),
            "expected refusal for {refused}"
        );
    }
    assert_eq!(
        replay_lesson_line(
            "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
            &["Nf3".into()],
        )
        .unwrap_err(),
        "Illegal move 1 in the line: Nf3."
    );
}

#[tokio::test]
async fn coach_lesson_origin_round_trips_through_change_and_restore() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let content_id = "a".repeat(64);
    let origin = CoachLessonOrigin {
        source_id: "database:club.db3".into(),
        content_id: content_id.clone(),
        row_number_hint: 7,
        origin_label: Some("Doe – Roe, Club 2026".into()),
        origin_white: Some("Doe".into()),
    };
    let written = store
        .coach_write_entry(CoachWriteEntryInput {
            turn_id: "turn-origin".into(),
            kind: NotebookEntryKind::Lesson,
            title: "From a game".into(),
            body: "The opening.".into(),
            lesson: CoachLessonFields {
                source: Some("Club games".into()),
                position_fen: Some(
                    "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1".into(),
                ),
                orientation: Some(BoardOrientation::Black),
                line_san: vec!["c5".into()],
                source_id: Some(origin.source_id.clone()),
                content_id: Some(origin.content_id.clone()),
                row_number_hint: Some(origin.row_number_hint),
                origin_label: origin.origin_label.clone(),
                origin_white: origin.origin_white.clone(),
                picture_id: None,
            },
            ..Default::default()
        })
        .await
        .unwrap()
        .entry;
    assert_eq!(written.source_id.as_deref(), Some("database:club.db3"));
    assert_eq!(written.content_id.as_deref(), Some(content_id.as_str()));
    assert_eq!(written.row_number_hint, Some(7));
    assert_eq!(
        written.origin_label.as_deref(),
        Some("Doe – Roe, Club 2026")
    );
    assert_eq!(written.origin_white.as_deref(), Some("Doe"));

    let changed = store
        .coach_change_entry(CoachChangeEntryInput {
            turn_id: "turn-origin".into(),
            id: written.id.clone(),
            title: "Rewritten".into(),
            body: "New body.".into(),
            source: Some("Other".into()),
            position_fen: Some(String::new()),
            orientation: None,
            line_san: Some(Vec::new()),
            clear_origin: true,
            origin: None,
            ..Default::default()
        })
        .await
        .unwrap()
        .done();
    assert_eq!(changed.position_fen, None);
    assert_eq!(changed.orientation, None);
    assert_eq!(changed.source_id, None);

    let changes = store
        .list_coach_changes(Some("turn-origin".into()))
        .await
        .unwrap();
    let change_id = changes
        .iter()
        .find(|change| change.action == CoachChangeAction::Changed)
        .unwrap()
        .id
        .clone();
    store.undo_coach_change(change_id).await.unwrap();
    let restored = store.get_entry(written.id.clone()).await.unwrap().unwrap();
    assert_eq!(restored.title, "From a game");
    assert_eq!(restored.body, "The opening.");
    assert_eq!(restored.source.as_deref(), Some("Club games"));
    assert_eq!(
        restored.position_fen.as_deref(),
        Some("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1")
    );
    assert_eq!(restored.orientation, Some(BoardOrientation::Black));
    assert_eq!(restored.line_san, vec!["c5".to_string()]);
    assert_eq!(restored.source_id.as_deref(), Some("database:club.db3"));
    assert_eq!(restored.content_id.as_deref(), Some(content_id.as_str()));
    assert_eq!(restored.row_number_hint, Some(7));
    assert_eq!(
        restored.origin_label.as_deref(),
        Some("Doe – Roe, Club 2026")
    );
    assert_eq!(restored.origin_white.as_deref(), Some("Doe"));

    let positionless = store
        .coach_write_entry(CoachWriteEntryInput {
            turn_id: "turn-none".into(),
            kind: NotebookEntryKind::Lesson,
            title: "No board".into(),
            body: "Text only.".into(),
            ..Default::default()
        })
        .await
        .unwrap()
        .entry;
    assert_eq!(positionless.orientation, None);
    store
        .coach_change_entry(CoachChangeEntryInput {
            turn_id: "turn-none".into(),
            id: positionless.id.clone(),
            title: "Now a position".into(),
            body: "Text only.".into(),
            position_fen: Some("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1".into()),
            orientation: Some(BoardOrientation::White),
            ..Default::default()
        })
        .await
        .unwrap()
        .done();
    let none_change = store
        .list_coach_changes(Some("turn-none".into()))
        .await
        .unwrap()
        .into_iter()
        .find(|change| change.action == CoachChangeAction::Changed)
        .unwrap();
    store.undo_coach_change(none_change.id).await.unwrap();
    let back = store
        .get_entry(positionless.id.clone())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(back.title, "No board");
    assert_eq!(back.position_fen, None);
    assert_eq!(back.orientation, None);
}

#[tokio::test]
async fn restoring_a_schema14_lesson_change_keeps_lesson_fields_and_fails_closed_on_bad_snapshot() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let written = store
        .coach_write_entry(CoachWriteEntryInput {
            turn_id: "turn-v14".into(),
            kind: NotebookEntryKind::Lesson,
            title: "Old title".into(),
            body: "Old body.".into(),
            lesson: CoachLessonFields {
                position_fen: Some(
                    "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1".into(),
                ),
                orientation: Some(BoardOrientation::Black),
                line_san: vec!["c5".into()],
                ..Default::default()
            },
            ..Default::default()
        })
        .await
        .unwrap()
        .entry;
    store
        .coach_change_entry(CoachChangeEntryInput {
            turn_id: "turn-v14".into(),
            id: written.id.clone(),
            title: "New title".into(),
            body: "New body.".into(),
            position_fen: Some(String::new()),
            line_san: Some(Vec::new()),
            ..Default::default()
        })
        .await
        .unwrap()
        .done();
    let change_id = store
        .list_coach_changes(Some("turn-v14".into()))
        .await
        .unwrap()
        .into_iter()
        .find(|change| change.action == CoachChangeAction::Changed)
        .unwrap()
        .id;
    let db_path = dir.path().join("coach").join(NOTEBOOK_FILE_NAME);
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.execute(
            "UPDATE CoachChanges SET PreviousLesson = NULL WHERE Id = ?1",
            params![&change_id],
        )
        .unwrap();
    }
    store.undo_coach_change(change_id.clone()).await.unwrap();
    let kept = store.get_entry(written.id.clone()).await.unwrap().unwrap();
    assert_eq!(kept.title, "Old title");
    assert_eq!(kept.body, "Old body.");
    assert_eq!(kept.position_fen, None);
    assert_eq!(kept.orientation, None);
    assert!(kept.line_san.is_empty());

    let again = store
        .coach_write_entry(CoachWriteEntryInput {
            turn_id: "turn-bad".into(),
            kind: NotebookEntryKind::Lesson,
            title: "Snap".into(),
            body: "Body.".into(),
            ..Default::default()
        })
        .await
        .unwrap()
        .entry;
    store
        .coach_change_entry(CoachChangeEntryInput {
            turn_id: "turn-bad".into(),
            id: again.id.clone(),
            title: "Changed".into(),
            body: "Body.".into(),
            ..Default::default()
        })
        .await
        .unwrap()
        .done();
    let bad_id = store
        .list_coach_changes(Some("turn-bad".into()))
        .await
        .unwrap()
        .into_iter()
        .find(|change| change.action == CoachChangeAction::Changed)
        .unwrap()
        .id;
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.execute(
            "UPDATE CoachChanges SET PreviousLesson = ?1 WHERE Id = ?2",
            params!["{not-json", &bad_id],
        )
        .unwrap();
    }
    assert_eq!(
        store.undo_coach_change(bad_id.clone()).await,
        Err(NotebookError::Storage)
    );
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.execute(
            "UPDATE CoachChanges SET PreviousLesson = ?1 WHERE Id = ?2",
            params![
                r#"{"positionFen":"8/8/8/8/8/8/8/8 w - - 0 1","orientation":null,"lineSan":[],"source":null,"sourceId":null,"contentId":null,"rowNumberHint":null,"originLabel":null,"originWhite":null}"#,
                &bad_id
            ],
        )
        .unwrap();
    }
    assert_eq!(
        store.undo_coach_change(bad_id).await,
        Err(NotebookError::Storage)
    );
}

#[tokio::test]
async fn migrates_a_v14_notebook_dropping_lesson_writer_check_and_adding_origin() {
    let dir = tempfile::tempdir().unwrap();
    let coach_dir = dir.path().join("coach");
    fs::create_dir_all(&coach_dir).unwrap();
    let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(&notebook_schema_sql(14)).unwrap();
        conn.execute(
            "INSERT INTO Entries ( \
                Id, Kind, Writer, Title, Body, GroupName, Source, InFocus, Archived, \
                PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt, \
                PictureId, CoachChangeId, WhenToUse \
             ) VALUES ('e-v14', 'lesson', 'user', 'Old lesson', 'Body', NULL, NULL, 0, 0, \
                NULL, NULL, NULL, 'old lesson body', 1000, 1000, NULL, NULL, NULL)",
            [],
        )
        .unwrap();
    }
    let store = make_store(&dir, true, MAX_ENTRIES);
    let listed = store
        .list_entries(default_query(NotebookEntryKind::Lesson))
        .await
        .unwrap();
    assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
    assert_eq!(listed.entries.len(), 1);
    assert_eq!(listed.entries[0].source_id, None);
    assert_eq!(listed.entries[0].origin_label, None);

    let written = store
        .coach_write_entry(CoachWriteEntryInput {
            turn_id: "turn-lesson".into(),
            kind: NotebookEntryKind::Lesson,
            title: "Coach lesson".into(),
            body: "A lesson the Coach wrote.".into(),
            ..Default::default()
        })
        .await
        .unwrap()
        .entry;
    assert_eq!(written.kind, NotebookEntryKind::Lesson);
    assert_eq!(written.writer, NotebookEntryWriter::Coach);
    let backup = coach_dir
        .join(BACKUPS_DIR_NAME)
        .join(migration_backup_name(15));
    assert_eq!(read_user_version(&backup), 14);
}

pub(super) fn review_input(entry_id: &str, reps: u32) -> RecordLessonReviewInput {
    RecordLessonReviewInput {
        entry_id: entry_id.into(),
        due: 1_700_086_400_000.0,
        stability: 3.2,
        difficulty: 5.1,
        elapsed_days: 0,
        scheduled_days: 1,
        reps,
        lapses: 0,
        state: LessonReviewState::Review,
        last_review: Some(1_700_000_000_000.0),
    }
}

fn lesson_review_rows(dir: &tempfile::TempDir) -> i64 {
    let conn = Connection::open(dir.path().join("coach").join(NOTEBOOK_FILE_NAME)).unwrap();
    conn.query_row("SELECT COUNT(*) FROM LessonReviews", [], |row| row.get(0))
        .unwrap()
}

#[tokio::test]
async fn lesson_training_items_list_only_active_lessons_with_a_position() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let mut grouped = lesson_input("Grouped");
    grouped.group = Some("Endgames".into());
    let grouped = store.create_entry(grouped).await.unwrap();
    let plain = store.create_entry(lesson_input("Plain")).await.unwrap();
    let mut same_group = lesson_input("Same group");
    same_group.group = Some("Endgames".into());
    let same_group = store.create_entry(same_group).await.unwrap();
    let mut capitalised = lesson_input("Capitalised");
    capitalised.group = Some("attack".into());
    let capitalised = store.create_entry(capitalised).await.unwrap();
    let mut no_position = lesson_input("No position");
    no_position.position_fen = None;
    no_position.line_san = Vec::new();
    no_position.orientation = None;
    no_position.group = Some("Unplayable".into());
    store.create_entry(no_position).await.unwrap();
    let mut archived = lesson_input("Archived");
    archived.group = Some("Archived group".into());
    let archived = store.create_entry(archived).await.unwrap();
    store
        .set_entry_archived(archived.id.clone(), true)
        .await
        .unwrap();
    store
        .create_entry(principle_input("Principle"))
        .await
        .unwrap();

    let listed = store.lesson_training_items().await.unwrap();
    let ids: Vec<&str> = listed
        .items
        .iter()
        .map(|item| item.entry.id.as_str())
        .collect();
    assert_eq!(
        ids,
        vec![
            grouped.id.as_str(),
            plain.id.as_str(),
            same_group.id.as_str(),
            capitalised.id.as_str()
        ]
    );
    assert!(listed.items.iter().all(|item| item.review.is_none()));
    // Sorted case-insensitively, each once; archived and position-less lessons add none.
    assert_eq!(
        listed.groups,
        vec!["attack".to_string(), "Endgames".to_string()]
    );
}

#[tokio::test]
async fn record_lesson_review_stores_and_guards_the_schedule() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let lesson = store.create_entry(lesson_input("Lesson")).await.unwrap();

    let first = store
        .record_lesson_review(review_input(&lesson.id, 1), EditBase::Nothing)
        .await
        .unwrap();
    assert_eq!(first.reps, 1);
    assert_eq!(first.state, LessonReviewState::Review);
    assert_eq!(first.last_review, Some(1_700_000_000_000.0));

    // A second window that also started from "never rated" is refused.
    assert_eq!(
        store
            .record_lesson_review(review_input(&lesson.id, 1), EditBase::Nothing)
            .await,
        Err(NotebookError::Conflict)
    );
    let second = store
        .record_lesson_review(
            review_input(&lesson.id, 2),
            EditBase::Loaded {
                updated_at: first.updated_at,
            },
        )
        .await
        .unwrap();
    assert_eq!(second.reps, 2);
    // Same clock millisecond: the stored time still moves, so the old base is stale now.
    assert!(second.updated_at > first.updated_at);
    assert_eq!(
        store
            .record_lesson_review(
                review_input(&lesson.id, 3),
                EditBase::Loaded {
                    updated_at: first.updated_at,
                },
            )
            .await,
        Err(NotebookError::Conflict)
    );

    let listed = store.lesson_training_items().await.unwrap();
    assert_eq!(listed.items[0].review.as_ref(), Some(&second));
}

#[tokio::test]
async fn record_lesson_review_round_trips_every_state_and_a_missing_last_review() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let lesson = store.create_entry(lesson_input("Lesson")).await.unwrap();
    let mut base = EditBase::Nothing;
    for state in [
        LessonReviewState::New,
        LessonReviewState::Learning,
        LessonReviewState::Review,
        LessonReviewState::Relearning,
    ] {
        let stored = store
            .record_lesson_review(
                RecordLessonReviewInput {
                    state,
                    last_review: None,
                    ..review_input(&lesson.id, 1)
                },
                base,
            )
            .await
            .unwrap();
        assert_eq!(stored.state, state);
        assert_eq!(stored.last_review, None);
        let listed = store.lesson_training_items().await.unwrap();
        assert_eq!(listed.items[0].review.as_ref(), Some(&stored));
        base = EditBase::Loaded {
            updated_at: stored.updated_at,
        };
    }
}

#[tokio::test]
async fn record_lesson_review_refuses_other_kinds_missing_entries_and_bad_values() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let lesson = store.create_entry(lesson_input("Lesson")).await.unwrap();
    let principle = store
        .create_entry(principle_input("Principle"))
        .await
        .unwrap();

    assert_eq!(
        store
            .record_lesson_review(review_input(&principle.id, 1), EditBase::Nothing)
            .await,
        Err(NotebookError::NotFound)
    );
    assert_eq!(
        store
            .record_lesson_review(review_input("missing-id", 1), EditBase::Nothing)
            .await,
        Err(NotebookError::NotFound)
    );
    for bad in [
        RecordLessonReviewInput {
            due: f64::NAN,
            ..review_input(&lesson.id, 1)
        },
        RecordLessonReviewInput {
            stability: -1.0,
            ..review_input(&lesson.id, 1)
        },
        RecordLessonReviewInput {
            difficulty: f64::INFINITY,
            ..review_input(&lesson.id, 1)
        },
        RecordLessonReviewInput {
            last_review: Some(MAX_LESSON_REVIEW_TIME_MS + 1.0),
            ..review_input(&lesson.id, 1)
        },
    ] {
        assert_eq!(
            store.record_lesson_review(bad, EditBase::Nothing).await,
            Err(NotebookError::InvalidInput)
        );
    }
    assert_eq!(lesson_review_rows(&dir), 0);
}

#[tokio::test]
async fn deleting_a_lesson_deletes_its_schedule() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let lesson = store.create_entry(lesson_input("Lesson")).await.unwrap();
    let kept = store.create_entry(lesson_input("Kept")).await.unwrap();
    for id in [&lesson.id, &kept.id] {
        store
            .record_lesson_review(review_input(id, 1), EditBase::Nothing)
            .await
            .unwrap();
    }
    store.delete_entry(lesson.id.clone()).await.unwrap();
    assert_eq!(lesson_review_rows(&dir), 1);
    let listed = store.lesson_training_items().await.unwrap();
    assert_eq!(listed.items.len(), 1);
    assert!(listed.items[0].review.is_some());
}

#[tokio::test]
async fn undoing_a_coach_written_lesson_deletes_its_schedule() {
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let lesson = store
        .coach_write_entry(CoachWriteEntryInput {
            turn_id: "turn-lesson-review".into(),
            kind: NotebookEntryKind::Lesson,
            title: "Coach lesson".into(),
            body: String::new(),
            lesson: CoachLessonFields {
                position_fen: Some(
                    "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1".into(),
                ),
                line_san: vec!["c5".into()],
                ..Default::default()
            },
            ..Default::default()
        })
        .await
        .unwrap()
        .entry;
    store
        .record_lesson_review(review_input(&lesson.id, 1), EditBase::Nothing)
        .await
        .unwrap();
    let change_id: String = {
        let conn = Connection::open(dir.path().join("coach").join(NOTEBOOK_FILE_NAME)).unwrap();
        conn.query_row(
            "SELECT Id FROM CoachChanges WHERE EntryId = ?1",
            params![&lesson.id],
            |row| row.get(0),
        )
        .unwrap()
    };
    store.undo_coach_change(change_id).await.unwrap();
    assert_eq!(store.get_entry(lesson.id.clone()).await.unwrap(), None);
    assert_eq!(lesson_review_rows(&dir), 0);
}

#[tokio::test]
async fn migrates_a_v15_notebook_adding_lesson_reviews() {
    let dir = tempfile::tempdir().unwrap();
    let coach_dir = dir.path().join("coach");
    fs::create_dir_all(&coach_dir).unwrap();
    let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(&notebook_schema_sql(15)).unwrap();
    }
    let store = make_store(&dir, true, MAX_ENTRIES);
    let lesson = store.create_entry(lesson_input("Lesson")).await.unwrap();
    assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
    store
        .record_lesson_review(review_input(&lesson.id, 1), EditBase::Nothing)
        .await
        .unwrap();
    let backup = coach_dir
        .join(BACKUPS_DIR_NAME)
        .join(migration_backup_name(16));
    assert_eq!(read_user_version(&backup), 15);
}

#[tokio::test]
async fn migrates_a_v14_notebook_through_to_lesson_reviews() {
    let dir = tempfile::tempdir().unwrap();
    let coach_dir = dir.path().join("coach");
    fs::create_dir_all(&coach_dir).unwrap();
    let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(&notebook_schema_sql(14)).unwrap();
    }
    let store = make_store(&dir, true, MAX_ENTRIES);
    assert!(store
        .lesson_training_items()
        .await
        .unwrap()
        .items
        .is_empty());
    assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
    assert_eq!(lesson_review_rows(&dir), 0);
}

#[tokio::test]
async fn a_failed_v16_migration_leaves_the_notebook_at_v15() {
    let dir = tempfile::tempdir().unwrap();
    let coach_dir = dir.path().join("coach");
    fs::create_dir_all(&coach_dir).unwrap();
    let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(&notebook_schema_sql(15)).unwrap();
    }
    let store = make_store(&dir, true, MAX_ENTRIES);
    store.set_migration_fault(Some(MigrationFault::FailMigrationSql));
    assert_eq!(
        store.lesson_training_items().await,
        Err(NotebookError::Unavailable)
    );
    assert_eq!(read_user_version(&db_path), 15);
}

#[tokio::test]
async fn a_failed_v15_migration_leaves_the_notebook_at_v14() {
    let dir = tempfile::tempdir().unwrap();
    let coach_dir = dir.path().join("coach");
    fs::create_dir_all(&coach_dir).unwrap();
    let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(&notebook_schema_sql(14)).unwrap();
    }
    let store = make_store(&dir, true, MAX_ENTRIES);
    store.set_migration_fault(Some(MigrationFault::FailMigrationSql));
    assert_eq!(
        store
            .list_entries(default_query(NotebookEntryKind::Note))
            .await,
        Err(NotebookError::Unavailable)
    );
    assert_eq!(read_user_version(&db_path), 14);
    assert!(coach_dir
        .join(BACKUPS_DIR_NAME)
        .join(migration_backup_name(15))
        .exists());
}

/// Schema 17: `Finished` becomes `Status` in the materials and in the snapshots an undo puts
/// back; a finished material is completed, every other one starts without a status.
#[tokio::test]
async fn migrates_a_v16_notebook_to_material_statuses_and_keeps_earlier_undos() {
    let dir = tempfile::tempdir().unwrap();
    let coach_dir = dir.path().join("coach");
    fs::create_dir_all(&coach_dir).unwrap();
    let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(&notebook_schema_sql(16)).unwrap();
        conn.execute_batch(
            r#"INSERT INTO TrainingMaterials (
                    Id, Title, Kind, AreaId, Location, Note, Finished, CreatedAt, UpdatedAt,
                    CoachChangeId, Writer
                 ) VALUES
                    ('m-open', 'Open', 'course', NULL, 'shelf', 'Series · 2h', 0, 1, 5, NULL, 'user'),
                    ('m-done', 'Done', NULL, NULL, NULL, '', 1, 1, 4, NULL, 'user'),
                    ('m-edited', 'New title', NULL, NULL, NULL, '', 0, 1, 3, 'c-edit', 'user'),
                    ('m-broken', 'Broken', NULL, NULL, NULL, '', 0, 1, 2, 'c-broken', 'user'),
                    ('m-reopened', 'Reopened', NULL, NULL, NULL, '', 1, 1, 1, 'c-open', 'user');
                 INSERT INTO CoachChanges (
                    Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, PreviousRow, Undone
                 ) VALUES
                    ('c-edit', 3, 't-edit', 'changed', 'm-edited', 'material', 'New title',
                     '{"Id":"m-edited","Title":"Old title","Kind":null,"AreaId":null,"Location":null,"Note":"","Finished":1,"CreatedAt":1,"UpdatedAt":2,"CoachChangeId":null,"Writer":"user","_undoKey":"k"}', 0),
                    ('c-open', 1, 't-open', 'changed', 'm-reopened', 'material', 'Reopened',
                     '{"Id":"m-reopened","Title":"Reopened","Note":"","Finished":0,"CreatedAt":1,"UpdatedAt":1,"CoachChangeId":null,"Writer":"user"}', 0),
                    ('c-broken', 2, 't-broken', 'changed', 'm-broken', 'material', 'Broken', '{not json', 0),
                    ('c-task', 1, 't-task', 'changed', 't-1', 'task', 'Task', '{"Id":"t-1","Finished":1}', 0),
                    ('c-none', 1, 't-none', 'changed', 'm-gone', 'material', 'Gone', '{"Id":"m-gone"}', 0),
                    ('c-array', 1, 't-array', 'changed', 'm-gone', 'material', 'Gone', '[1]', 0);"#,
        )
        .unwrap();
    }
    let store = make_store(&dir, true, MAX_ENTRIES);
    let materials = store.all_materials().await.unwrap().materials;
    assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
    let shown: Vec<_> = materials
        .iter()
        .map(|m| (m.id.as_str(), m.status, &m.source, &m.series))
        .collect();
    assert_eq!(
        shown,
        vec![
            ("m-open", None, &None, &None),
            ("m-edited", None, &None, &None),
            ("m-broken", None, &None, &None),
            (
                "m-done",
                Some(TrainingMaterialStatus::Completed),
                &None,
                &None
            ),
            (
                "m-reopened",
                Some(TrainingMaterialStatus::Completed),
                &None,
                &None
            ),
        ]
    );
    // The player's own words are untouched.
    assert_eq!(materials[0].note, "Series · 2h");
    assert_eq!(materials[0].location.as_deref(), Some("shelf"));
    assert_eq!(materials[0].updated_at, 5.0);

    let snapshot = |id: &str| -> String {
        Connection::open(&db_path)
            .unwrap()
            .query_row(
                "SELECT PreviousRow FROM CoachChanges WHERE Id = ?1",
                [id],
                |row| row.get(0),
            )
            .unwrap()
    };
    assert_eq!(snapshot("c-broken"), "{not json");
    assert_eq!(snapshot("c-task"), r#"{"Id":"t-1","Finished":1}"#);
    assert_eq!(snapshot("c-none"), r#"{"Id":"m-gone"}"#);
    assert_eq!(snapshot("c-array"), "[1]");

    // An edit from before the update is still undone, its finished mark included.
    store.undo_coach_change("c-edit".into()).await.unwrap();
    let restored = store.all_materials().await.unwrap().materials;
    let restored = restored.iter().find(|m| m.id == "m-edited").unwrap();
    assert_eq!(restored.title, "Old title");
    assert_eq!(restored.status, Some(TrainingMaterialStatus::Completed));
    store.undo_coach_change("c-open".into()).await.unwrap();
    let restored = store.all_materials().await.unwrap().materials;
    let reopened = restored.iter().find(|m| m.id == "m-reopened").unwrap();
    assert_eq!(reopened.status, None);
    // A broken snapshot still refuses only its own undo.
    assert_eq!(
        store.undo_coach_change("c-broken".into()).await,
        Err(NotebookError::Storage)
    );

    let backup = coach_dir
        .join(BACKUPS_DIR_NAME)
        .join(migration_backup_name(17));
    assert_eq!(read_user_version(&backup), 16);
}

#[tokio::test]
async fn a_failed_v17_migration_leaves_the_notebook_at_v16() {
    let dir = tempfile::tempdir().unwrap();
    let coach_dir = dir.path().join("coach");
    fs::create_dir_all(&coach_dir).unwrap();
    let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
    Connection::open(&db_path)
        .unwrap()
        .execute_batch(&notebook_schema_sql(16))
        .unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    store.set_migration_fault(Some(MigrationFault::FailMigrationSql));
    assert_eq!(store.all_materials().await, Err(NotebookError::Unavailable));
    assert_eq!(read_user_version(&db_path), 16);
}

#[tokio::test]
async fn migrates_a_v17_notebook_and_takes_the_time_classes_of_its_notes_from_the_reviews() {
    use crate::coach::game_note_tools::tests::{reviewed_cache, stored_note_of};
    let dir = tempfile::tempdir().unwrap();
    let coach_dir = dir.path().join("coach");
    fs::create_dir_all(&coach_dir).unwrap();
    let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
    // The review cache's game is classical; its note's event says otherwise.
    let key = stored_note_of(&"a".repeat(64)).analysis_key;
    let insert = "INSERT INTO GameNotes (AnalysisKey, White, Black, Date, DateKey, Result, \
         Event, MainlinePlies, StartFen, Orientation, Conclusion, SearchText, CreatedAt, \
         UpdatedAt) VALUES (?1, 'Me', 'Boos', '2026.10.29', '20261029', '1-0', \
         'Club rapid', 4, 'fen', 'white', 'Mine.', 'mine.', 1, 2)";
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(&notebook_schema_sql(17)).unwrap();
        conn.execute(insert, [&key]).unwrap();
        conn.execute(insert, ["b".repeat(64)]).unwrap();
    }
    let store = make_store(&dir, true, MAX_ENTRIES);
    let classes = |store: &Arc<NotebookStore>| {
        let store = Arc::clone(store);
        async move {
            store
                .mistake_tally(MistakeTallyWindow::All, vec![])
                .await
                .unwrap()
                .time_classes
        }
    };
    assert_eq!(classes(&store).await, vec![ReviewTimeClass::Rapid]);
    assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);

    let (reviews, _cache_dir) = reviewed_cache().await;
    store.fill_note_time_classes(&reviews).await.unwrap();
    assert_eq!(
        classes(&store).await,
        vec![ReviewTimeClass::Rapid, ReviewTimeClass::Classical]
    );
    let classical = store
        .mistake_tally(MistakeTallyWindow::All, vec![ReviewTimeClass::Classical])
        .await
        .unwrap();
    assert_eq!(classical.rows.len(), 1);
    assert_eq!(classical.rows[0].analysis_key, key);
    // Only the class is new: the note keeps its content and its edit time.
    let note = store.get_game_note(key).await.unwrap().unwrap();
    assert_eq!((note.conclusion.as_str(), note.updated_at), ("Mine.", 2.0));

    let backup = coach_dir
        .join(BACKUPS_DIR_NAME)
        .join(migration_backup_name(18));
    assert_eq!(read_user_version(&backup), 17);
}

#[tokio::test]
async fn a_failed_v18_migration_leaves_the_notebook_at_v17() {
    let dir = tempfile::tempdir().unwrap();
    let coach_dir = dir.path().join("coach");
    fs::create_dir_all(&coach_dir).unwrap();
    let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
    Connection::open(&db_path)
        .unwrap()
        .execute_batch(&notebook_schema_sql(17))
        .unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    store.set_migration_fault(Some(MigrationFault::FailMigrationSql));
    assert_eq!(store.all_materials().await, Err(NotebookError::Unavailable));
    assert_eq!(read_user_version(&db_path), 17);
}

/// Schema 19 widens the change log: the records of version 18 and their undo stay.
#[tokio::test]
async fn migrates_a_v18_notebook_and_keeps_its_change_log() {
    let dir = tempfile::tempdir().unwrap();
    let coach_dir = dir.path().join("coach");
    fs::create_dir_all(&coach_dir).unwrap();
    let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(&notebook_schema_sql(18)).unwrap();
        // An archive of version 18 kept no flags.
        conn.execute_batch(
            "INSERT INTO Entries (Id, Kind, Writer, Title, Body, Archived, SearchText, CreatedAt, \
                 UpdatedAt, CoachChangeId) \
             VALUES ('e-1', 'principle', 'user', 'Old', 'Body', 1, 'old', 1, 2, 'c-1'); \
             INSERT INTO CoachChanges (Id, ChangedAt, TurnId, Action, EntryId, EntryKind, \
                 EntryTitle, PreviousLesson) \
             VALUES ('c-1', 3, 't-1', 'archived', 'e-1', 'principle', 'Old', 'kept');",
        )
        .unwrap();
    }
    let store = make_store(&dir, true, MAX_ENTRIES);
    let changes = store.list_coach_changes(Some("t-1".into())).await.unwrap();
    assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
    assert_eq!(changes.len(), 1);
    assert!(changes[0].can_undo);
    let kept: String = Connection::open(&db_path)
        .unwrap()
        .query_row("SELECT PreviousLesson FROM CoachChanges", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(kept, "kept");
    store.undo_coach_change("c-1".into()).await.unwrap();
    assert!(
        !store
            .search_notebook_for_coach(None, None, 5, 0)
            .await
            .unwrap()
            .hits[0]
            .archived
    );
    let backup = coach_dir
        .join(BACKUPS_DIR_NAME)
        .join(migration_backup_name(19));
    assert_eq!(read_user_version(&backup), 18);
}

/// Schema 21 adds the notes on puzzles and widens the change log once more.
#[tokio::test]
async fn migrates_a_v20_notebook_and_keeps_its_change_log() {
    let dir = tempfile::tempdir().unwrap();
    let coach_dir = dir.path().join("coach");
    fs::create_dir_all(&coach_dir).unwrap();
    let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
    Connection::open(&db_path)
        .unwrap()
        .execute_batch(&format!(
            "{} INSERT INTO CoachChanges (Id, ChangedAt, TurnId, Action, EntryId, EntryKind, \
                 EntryTitle, PreviousRow) \
             VALUES ('c-1', 3, 't-1', 'deleted', 'task-1', 'task', 'Old', '[]');",
            notebook_schema_sql(20)
        ))
        .unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let changes = store.list_coach_changes(Some("t-1".into())).await.unwrap();
    assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
    assert_eq!(changes.len(), 1);
    assert!(store
        .puzzle_notes_between(0, i64::MAX)
        .await
        .unwrap()
        .is_empty());
    let kept: String = Connection::open(&db_path)
        .unwrap()
        .query_row("SELECT PreviousRow FROM CoachChanges", [], |row| row.get(0))
        .unwrap();
    assert_eq!(kept, "[]");
    let backup = coach_dir
        .join(BACKUPS_DIR_NAME)
        .join(migration_backup_name(21));
    assert_eq!(read_user_version(&backup), 20);
}

/// Schema 25 adds the moves kept on purpose; the change log takes any action and kind from now on.
#[tokio::test]
async fn migrates_a_v24_notebook_and_keeps_its_change_log() {
    let dir = tempfile::tempdir().unwrap();
    let coach_dir = dir.path().join("coach");
    fs::create_dir_all(&coach_dir).unwrap();
    let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
    let insert = "INSERT INTO CoachChanges (Id, ChangedAt, TurnId, Action, EntryId, EntryKind, \
         EntryTitle, PreviousRow)";
    let old = Connection::open(&db_path).unwrap();
    old.execute_batch(&format!(
        "{} {insert} VALUES ('c-1', 3, 't-1', 'deleted', 'task-1', 'task', 'Old', '[]');",
        notebook_schema_sql(24)
    ))
    .unwrap();
    let new_kind =
        format!("{insert} VALUES ('c-2', 4, 't-2', 'new', 'x', 'newKind', 'New', NULL);");
    assert!(old.execute_batch(&new_kind).is_err());
    drop(old);
    let store = make_store(&dir, true, MAX_ENTRIES);
    let changes = store.list_coach_changes(Some("t-1".into())).await.unwrap();
    assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
    assert_eq!(changes.len(), 1);
    assert!(store.kept_repertoire_moves().await.unwrap().is_empty());
    store.shutdown().await;
    let migrated = Connection::open(&db_path).unwrap();
    let kept: String = migrated
        .query_row("SELECT PreviousRow FROM CoachChanges", [], |row| row.get(0))
        .unwrap();
    assert_eq!(kept, "[]");
    migrated.execute_batch(&new_kind).unwrap();
}

/// Rapid notes neither count in a classical statistic nor push classical ones out of its
/// window; a note saved again without a time control keeps the class it has.
#[tokio::test]
async fn the_statistics_count_only_the_chosen_time_classes() {
    use ReviewTimeClass::{Classical, Rapid};
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let key = |index: usize| format!("{index:064x}");
    let note = |index: usize, class, kept| {
        let mut input = sample_game_note_input(key(index));
        input.date_key = Some(format!("202611{:02}", index + 1));
        input.event = "Club".into();
        input.time_class = class;
        input.principle_marks[0].kept = kept;
        input
    };
    // Eleven classical games, the oldest without a time control, then twelve rapid ones.
    for index in 0..23 {
        let class = match index {
            0 => None,
            1..=10 => Some(Classical),
            _ => Some(Rapid),
        };
        store
            .save_game_note(note(index, class, index < 11), EditBase::Nothing)
            .await
            .unwrap();
    }
    let tally = |window, classes: Vec<ReviewTimeClass>| {
        let store = Arc::clone(&store);
        async move { store.mistake_tally(window, classes).await.unwrap() }
    };
    let all = tally(MistakeTallyWindow::All, vec![]).await;
    assert_eq!(
        (all.total_notes_in_window, all.uncategorized_total),
        (23, 23)
    );
    assert_eq!(all.time_classes, vec![Rapid, Classical]);
    let classical = tally(MistakeTallyWindow::All, vec![Classical]).await;
    assert_eq!(
        (
            classical.total_notes_in_window,
            classical.uncategorized_total
        ),
        (11, 11)
    );
    assert_eq!(classical.time_classes, vec![Rapid, Classical]);
    let newest = tally(MistakeTallyWindow::Last10, vec![Classical]).await;
    assert_eq!(
        newest
            .rows
            .iter()
            .map(|row| row.analysis_key.clone())
            .collect::<Vec<_>>(),
        (1..=10).rev().map(key).collect::<Vec<_>>()
    );
    assert_eq!(newest.uncategorized_total, 10);
    let none = tally(MistakeTallyWindow::All, vec![ReviewTimeClass::Blitz]).await;
    assert_eq!(
        (none.total_notes_in_window, none.uncategorized_total),
        (0, 0)
    );

    let counts = |classes| {
        let store = Arc::clone(&store);
        async move {
            let counts = store
                .principle_counts(vec!["p-1".into()], classes)
                .await
                .unwrap();
            (counts[0].kept, counts[0].rated)
        }
    };
    assert_eq!(counts(vec![]).await, (0, 10));
    assert_eq!(counts(vec![Classical]).await, (10, 10));
    assert_eq!(counts(vec![Classical, Rapid]).await, (0, 10));

    let facts = |classes| {
        let store = Arc::clone(&store);
        async move {
            let facts = store
                .game_note_facts_summary(GameNoteFactsQuery {
                    start_date_key: "20261101".into(),
                    end_date_key: "20261130".into(),
                    time_classes: classes,
                })
                .await
                .unwrap();
            (
                facts.note_count,
                facts.takeaways_by_category[0].count,
                facts.principles_kept,
                facts.principles_broken,
            )
        }
    };
    assert_eq!(facts(vec![]).await, (23, 23, 11, 12));
    assert_eq!(facts(vec![Rapid]).await, (12, 12, 0, 12));
    assert_eq!(facts(vec![Classical]).await, (11, 11, 11, 0));

    let stored = store.get_game_note(key(22)).await.unwrap().unwrap();
    store
        .save_game_note(
            note(22, None, false),
            EditBase::Loaded {
                updated_at: stored.updated_at,
            },
        )
        .await
        .unwrap();
    let rapid = tally(MistakeTallyWindow::All, vec![Rapid]).await;
    assert_eq!(rapid.total_notes_in_window, 12);
}

#[tokio::test]
async fn materials_are_listed_active_first_then_unsorted_library_and_completed() {
    use TrainingMaterialStatus::{Active, Completed, Library};
    let dir = tempfile::tempdir().unwrap();
    let store = make_store(&dir, true, MAX_ENTRIES);
    let input = |title: &str, status| CreateTrainingMaterialInput {
        title: title.into(),
        kind: None,
        area_id: None,
        location: None,
        note: String::new(),
        source: Some("  ChessMood ".into()),
        series: Some("   ".into()),
        status,
    };
    for (title, status) in [
        ("done", Some(Completed)),
        ("active", Some(Active)),
        ("shelf", Some(Library)),
        ("new", None),
    ] {
        let created = store.create_material(input(title, status)).await.unwrap();
        assert_eq!(created.source.as_deref(), Some("ChessMood"));
        assert_eq!(created.series, None);
        assert_eq!(created.status, status);
    }
    let titles = |list: TrainingMaterialListResult| -> Vec<String> {
        list.materials.into_iter().map(|m| m.title).collect()
    };
    assert_eq!(
        titles(store.all_materials().await.unwrap()),
        ["active", "new", "shelf", "done"]
    );
    let open = store
        .list_materials(TrainingMaterialListQuery {
            include_completed: false,
            limit: 10,
            offset: 0,
        })
        .await
        .unwrap();
    assert_eq!(open.total, 3);
    assert_eq!(titles(open), ["active", "new", "shelf"]);
    for (source, series) in [
        (Some("s".repeat(MAX_MATERIAL_GROUP_CHARS + 1)), None),
        (None, Some("two\nlines".to_owned())),
    ] {
        assert_eq!(
            store
                .create_material(CreateTrainingMaterialInput {
                    source,
                    series,
                    ..input("bad", None)
                })
                .await,
            Err(NotebookError::InvalidInput)
        );
    }
}

/// Every table, index and view of a notebook with its SQL.
fn notebook_structure(db_path: &Path) -> Vec<(String, String, String)> {
    let conn = Connection::open(db_path).unwrap();
    let mut statement = conn
        .prepare(
            "SELECT type, name, COALESCE(sql, '') FROM sqlite_master \
             WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name",
        )
        .unwrap();
    let rows = statement
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .unwrap();
    rows.map(Result::unwrap).collect()
}

/// A notebook of every version opens, ends with the structure of a fresh one and leaves one copy
/// per step; each version holds exactly the tables its step table names.
#[tokio::test]
async fn a_notebook_of_every_version_ends_with_the_structure_of_a_fresh_one() {
    let query = || default_query(NotebookEntryKind::Note);
    let fresh_dir = tempfile::tempdir().unwrap();
    let fresh_store = make_store(&fresh_dir, true, MAX_ENTRIES);
    fresh_store.list_entries(query()).await.unwrap();
    let fresh_path = fresh_dir.path().join("coach").join(NOTEBOOK_FILE_NAME);
    let fresh = notebook_structure(&fresh_path);
    assert_eq!(read_user_version(&fresh_path), SCHEMA_VERSION);

    for version in 1..=SCHEMA_VERSION {
        let dir = tempfile::tempdir().unwrap();
        let coach_dir = dir.path().join("coach");
        fs::create_dir_all(&coach_dir).unwrap();
        let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
        Connection::open(&db_path)
            .unwrap()
            .execute_batch(&notebook_schema_sql(version))
            .unwrap();
        let tables: HashSet<String> = notebook_structure(&db_path)
            .into_iter()
            .filter(|(kind, _, _)| kind == "table")
            .map(|(_, name, _)| name)
            .collect();
        let named: HashSet<String> = required_tables(version)
            .into_iter()
            .map(String::from)
            .collect();
        assert_eq!(tables, named, "tables of version {version}");

        let store = make_store(&dir, true, MAX_ENTRIES);
        store.list_entries(query()).await.unwrap();
        assert_eq!(read_user_version(&db_path), SCHEMA_VERSION);
        assert_eq!(
            notebook_structure(&db_path),
            fresh,
            "from version {version}"
        );
        for step in 2..=SCHEMA_VERSION {
            let backup = coach_dir
                .join(BACKUPS_DIR_NAME)
                .join(migration_backup_name(step));
            assert_eq!(backup.exists(), step > version, "copy before {step}");
            if step > version {
                assert_eq!(read_user_version(&backup), step - 1);
            }
        }
    }
}

/// The names are on players' disks, so they stay as they are.
#[test]
fn the_copy_before_a_migration_keeps_its_name() {
    assert_eq!(migration_backup_name(20), "notebook-before-v20.db3");
    assert_eq!(migration_tmp_name(20), "notebook-before-v20.tmp");
}

/// A file of version 0 is no notebook: it is neither migrated nor taken as a backup.
#[tokio::test]
async fn a_database_without_a_version_is_damaged_and_stays_as_it_is() {
    let dir = tempfile::tempdir().unwrap();
    let coach_dir = dir.path().join("coach");
    fs::create_dir_all(&coach_dir).unwrap();
    let db_path = coach_dir.join(NOTEBOOK_FILE_NAME);
    Connection::open(&db_path)
        .unwrap()
        .execute_batch("CREATE TABLE Other (Id TEXT);")
        .unwrap();
    let before = fs::read(&db_path).unwrap();
    let authorized = open_coach_dir(&AppDataDir::for_test(dir.path())).unwrap();
    assert!(matches!(
        validate_backup_version(&authorized, NOTEBOOK_FILE_NAME),
        Err(OpenExistingError::WrongVersion { found: 0, .. })
    ));

    let store = make_store(&dir, true, MAX_ENTRIES);
    assert_eq!(
        store
            .list_entries(default_query(NotebookEntryKind::Note))
            .await
            .unwrap_err(),
        NotebookError::Damaged
    );
    assert_eq!(fs::read(&db_path).unwrap(), before);
}

/// Version 19 is the first whose change log is read for the pictures of deleted lessons.
#[test]
fn the_sweep_reads_the_picture_of_a_deleted_lesson_in_a_v19_notebook() {
    let dir = tempfile::tempdir().unwrap();
    let coach_dir = dir.path().join("coach");
    fs::create_dir_all(&coach_dir).unwrap();
    Connection::open(coach_dir.join(NOTEBOOK_FILE_NAME))
        .unwrap()
        .execute_batch(&format!(
            "{} INSERT INTO CoachChanges (Id, ChangedAt, TurnId, Action, EntryId, EntryKind, \
                 EntryTitle, PreviousRow) \
             VALUES ('c', 1, 't', 'deleted', 'l', 'lesson', 'Old', \
                 '{{\"entry\":{{\"PictureId\":\"{}\"}}}}');",
            notebook_schema_sql(19),
            photo_id('c')
        ))
        .unwrap();
    assert_eq!(
        lesson_picture_ids_for_sweep(&AppDataDir::for_test(dir.path()), &CancellationToken::new()),
        Ok(vec![photo_id('c')])
    );
}
