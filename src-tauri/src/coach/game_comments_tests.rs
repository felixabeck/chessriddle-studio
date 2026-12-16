//! The write and undo flows of the Coach's game comments over the change log, with an in-memory
//! game store (the real stores are tested in `db::coach_game_write_tests`).

use std::sync::{
    atomic::{AtomicI64, Ordering},
    Arc, Mutex,
};

use async_trait::async_trait;
use shakmaty::{Chess, Color, Position};
use tokio_util::sync::CancellationToken;

use super::{
    game_comment_edit::{Author, CommentOperation, MoveRef},
    game_comments::{
        is_busy, undo_everywhere, undo_one_everywhere, write_game_comments, BusyGameInput,
        CoachGameStore, CommentWrite, CommentWriteOutcome,
    },
    game_note_tools::ReviewSourceInput,
    material_file::MaterialFileStore,
    notebook::{
        CoachChangeKind, CoachGameCommentRecord, CoachUndoSelection, NotebookError, NotebookStore,
        MAX_COACH_GAME_COMMENT_CHANGES_PER_TURN, MAX_COACH_GAME_COMMENT_CONTENTS,
    },
};
use crate::{
    db::{
        coach_game_write::{
            CoachGameRef, GameForEdit, GameLocation, PreparedWrite, ReadOutcome, RestoreOutcome,
            RestoreTarget,
        },
        encoding::encode_move,
    },
    error::Error,
    infra::path_authority::{AppDataDir, DatabaseHandle, FileWorkspaceHandle, PathRef},
};

const TURN: &str = "turn-1";
const SOURCE: &str = "database:games.db3";

/// How the store's next commit or restore answers.
#[derive(Clone, Copy, PartialEq)]
enum Answer {
    Normal,
    Stale,
    Uncertain,
    Fails,
}

/// One plain game in memory; a commit installs the prepared moves under the stamp check.
struct MemoryGames {
    database: DatabaseHandle,
    moves: Mutex<Vec<u8>>,
    commit: Mutex<Answer>,
    restore: Mutex<Answer>,
    changed: Mutex<usize>,
}

impl MemoryGames {
    fn new(moves: Vec<u8>) -> Arc<Self> {
        Arc::new(Self {
            database: database(),
            moves: Mutex::new(moves),
            commit: Mutex::new(Answer::Normal),
            restore: Mutex::new(Answer::Normal),
            changed: Mutex::new(0),
        })
    }

    fn game(&self) -> GameForEdit {
        GameForEdit::plain_for_test(self.database.clone(), 7, self.moves.lock().unwrap().clone())
    }

    fn moves(&self) -> Vec<u8> {
        self.moves.lock().unwrap().clone()
    }

    fn changed(&self) -> usize {
        *self.changed.lock().unwrap()
    }
}

#[async_trait]
impl CoachGameStore for MemoryGames {
    async fn read(
        &self,
        _game: CoachGameRef,
        _token: &CancellationToken,
    ) -> Result<ReadOutcome, Error> {
        Ok(ReadOutcome::Found(Box::new(self.game())))
    }

    async fn commit(
        &self,
        write: &PreparedWrite,
        _token: &CancellationToken,
    ) -> Result<String, Error> {
        match *self.commit.lock().unwrap() {
            Answer::Stale => return Err(Error::StaleGame),
            Answer::Fails => return Err(Error::Conflict("disk".into())),
            // The write is installed, but a later step fails.
            Answer::Uncertain => {
                *self.moves.lock().unwrap() = write.content().to_vec();
                return Err(Error::CommittedDurabilityUncertain(
                    crate::error::DurabilityStage::PgnEdit,
                ));
            }
            Answer::Normal => {}
        }
        if self.game().stamp != write.expected_stamp {
            return Err(Error::StaleGame);
        }
        *self.moves.lock().unwrap() = write.content().to_vec();
        Ok(self.game().stamp)
    }

    async fn restore(
        &self,
        _target: RestoreTarget,
        written_stamp: &str,
        previous_stamp: &str,
        previous: Vec<u8>,
        _token: &CancellationToken,
    ) -> Result<RestoreOutcome, Error> {
        if *self.restore.lock().unwrap() == Answer::Fails {
            return Err(Error::Conflict("disk".into()));
        }
        let current = self.game().stamp;
        if current == previous_stamp {
            return Ok(RestoreOutcome::AlreadyRestored);
        }
        if current != written_stamp {
            return Ok(RestoreOutcome::Changed);
        }
        *self.moves.lock().unwrap() = previous;
        Ok(RestoreOutcome::Restored {
            location: GameLocation::Plain {
                database: self.database.clone(),
                game_id: 7,
            },
        })
    }

    fn changed(&self, _location: &GameLocation) {
        *self.changed.lock().unwrap() += 1;
    }
}

fn database() -> DatabaseHandle {
    DatabaseHandle::new(PathRef {
        id: "db-handle".into(),
    })
}

fn sources() -> Vec<ReviewSourceInput> {
    vec![ReviewSourceInput {
        source_id: SOURCE.into(),
        database: database(),
    }]
}

/// `1. e4 e5` as a stored move stream.
fn e4_e5() -> Vec<u8> {
    encoded(&["e4", "e5"])
}

/// Main-line moves in SAN as a stored move stream.
fn encoded(line: &[&str]) -> Vec<u8> {
    let mut position = Chess::default();
    let mut moves = Vec::new();
    for san in line {
        let mv = san
            .parse::<shakmaty::san::San>()
            .unwrap()
            .to_move(&position)
            .unwrap();
        moves.push(encode_move(&mv, &position).unwrap());
        position.play_unchecked(&mv);
    }
    moves
}

fn stores() -> (
    Arc<NotebookStore>,
    Arc<MaterialFileStore>,
    tempfile::TempDir,
) {
    let dir = tempfile::tempdir().unwrap();
    let counter = Arc::new(AtomicI64::new(1_700_000_000_000));
    let clock = Arc::new(move || counter.fetch_add(1_000, Ordering::SeqCst));
    let notebook = NotebookStore::for_test(AppDataDir::for_test(dir.path()), true, 5_000, clock);
    let files = MaterialFileStore::for_test(AppDataDir::for_test(dir.path()));
    (notebook, files, dir)
}

fn comment(text: &str) -> Vec<CommentOperation> {
    vec![CommentOperation::SetComment {
        at: MoveRef {
            move_number: 1,
            side: Color::White,
            san: "e4".into(),
            line: Vec::new(),
        },
        author: Author::Coach,
        text: text.into(),
    }]
}

async fn write(
    games: &MemoryGames,
    notebook: &Arc<NotebookStore>,
    operations: &[CommentOperation],
    busy: &[BusyGameInput],
) -> CommentWriteOutcome {
    write_game_comments(
        games,
        notebook,
        CommentWrite {
            turn_id: TURN,
            game: CoachGameRef::Database {
                database: database(),
                game_id: 7,
            },
            plain_source_key: Some(SOURCE),
            title: "White – Black".into(),
            operations,
            busy,
            reviewed_key: None,
        },
        &CancellationToken::new(),
    )
    .await
    .unwrap()
}

#[tokio::test]
async fn a_write_is_recorded_and_undo_restores_the_game_exactly() {
    let (notebook, files, _dir) = stores();
    let games = MemoryGames::new(e4_e5());
    let outcome = write(&games, &notebook, &comment("Centre."), &[]).await;
    assert!(
        matches!(outcome, CommentWriteOutcome::Written { .. }),
        "{outcome:?}"
    );
    assert_ne!(games.moves(), e4_e5());
    assert_eq!(games.changed(), 1);
    let changes = notebook
        .list_coach_changes(Some(TURN.into()))
        .await
        .unwrap();
    assert_eq!(changes.len(), 1);
    assert_eq!(changes[0].entry_kind, CoachChangeKind::GameComment);
    assert_eq!(changes[0].entry_id, format!("{SOURCE}#7"));
    assert_eq!(changes[0].entry_title, "White – Black");
    assert!(changes[0].can_undo);

    let undone = undo_everywhere(
        &notebook,
        &files,
        Some(&*games),
        &sources(),
        CoachUndoSelection::Turn(TURN.into()),
        &CancellationToken::new(),
    )
    .await
    .unwrap();
    assert_eq!(
        (undone.undone(), undone.skipped(), undone.failed()),
        (1, 0, 0)
    );
    assert_eq!(games.moves(), e4_e5());
    assert_eq!(games.changed(), 2);
    let changes = notebook
        .list_coach_changes(Some(TURN.into()))
        .await
        .unwrap();
    assert!(changes[0].undone && !changes[0].can_undo);
}

#[tokio::test]
async fn a_write_refused_as_stale_leaves_no_record() {
    let (notebook, _files, _dir) = stores();
    let games = MemoryGames::new(e4_e5());
    *games.commit.lock().unwrap() = Answer::Stale;
    let outcome = write(&games, &notebook, &comment("Late."), &[]).await;
    assert!(
        matches!(outcome, CommentWriteOutcome::Refused(_)),
        "{outcome:?}"
    );
    assert!(notebook
        .list_coach_changes(Some(TURN.into()))
        .await
        .unwrap()
        .is_empty());
    assert_eq!(games.changed(), 0);
    // A failure before anything was installed is no record either.
    *games.commit.lock().unwrap() = Answer::Fails;
    let outcome = write(&games, &notebook, &comment("Late."), &[]).await;
    assert!(
        matches!(outcome, CommentWriteOutcome::Refused(_)),
        "{outcome:?}"
    );
    assert!(notebook
        .list_coach_changes(Some(TURN.into()))
        .await
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn an_unconfirmed_write_keeps_its_record_and_undo_still_works() {
    let (notebook, files, _dir) = stores();
    let games = MemoryGames::new(e4_e5());
    *games.commit.lock().unwrap() = Answer::Uncertain;
    let outcome = write(&games, &notebook, &comment("Maybe."), &[]).await;
    let CommentWriteOutcome::Unconfirmed { change_id } = outcome else {
        panic!("{outcome:?}");
    };
    assert_eq!(games.changed(), 1);
    undo_one_everywhere(
        &notebook,
        &files,
        Some(&*games),
        &sources(),
        change_id,
        &CancellationToken::new(),
    )
    .await
    .unwrap();
    assert_eq!(games.moves(), e4_e5());
}

#[tokio::test]
async fn a_record_whose_write_never_landed_is_reconciled_by_undo() {
    let (notebook, files, _dir) = stores();
    let games = MemoryGames::new(e4_e5());
    let outcome = write(&games, &notebook, &comment("Gone."), &[]).await;
    let CommentWriteOutcome::Written { change_id, .. } = outcome else {
        panic!("{outcome:?}");
    };
    // As if the app had stopped between the record and the write: the game holds the original.
    *games.moves.lock().unwrap() = e4_e5();
    undo_one_everywhere(
        &notebook,
        &files,
        Some(&*games),
        &sources(),
        change_id,
        &CancellationToken::new(),
    )
    .await
    .unwrap();
    let changes = notebook
        .list_coach_changes(Some(TURN.into()))
        .await
        .unwrap();
    assert!(changes[0].undone);
}

#[tokio::test]
async fn undo_after_the_player_changed_the_game_is_skipped_and_a_failing_store_is_failed() {
    let (notebook, files, _dir) = stores();
    let games = MemoryGames::new(e4_e5());
    let CommentWriteOutcome::Written { change_id, .. } =
        write(&games, &notebook, &comment("Mine."), &[]).await
    else {
        panic!("not written");
    };
    let theirs = {
        let mut moves = games.moves();
        crate::db::encoding::encode_comment("the player's", &mut moves);
        moves
    };
    *games.moves.lock().unwrap() = theirs.clone();
    assert_eq!(
        undo_one_everywhere(
            &notebook,
            &files,
            Some(&*games),
            &sources(),
            change_id.clone(),
            &CancellationToken::new()
        )
        .await,
        Err(NotebookError::InvalidInput)
    );
    assert_eq!(games.moves(), theirs);
    *games.restore.lock().unwrap() = Answer::Fails;
    assert_eq!(
        undo_one_everywhere(
            &notebook,
            &files,
            Some(&*games),
            &sources(),
            change_id,
            &CancellationToken::new()
        )
        .await,
        Err(NotebookError::GameNotRestored)
    );
    let outcome = undo_everywhere(
        &notebook,
        &files,
        Some(&*games),
        &sources(),
        CoachUndoSelection::Turn(TURN.into()),
        &CancellationToken::new(),
    )
    .await
    .unwrap();
    assert_eq!(
        (outcome.undone(), outcome.skipped(), outcome.failed()),
        (0, 0, 1)
    );
    // Without the game's source the change cannot be undone now: skipped, never failed.
    *games.restore.lock().unwrap() = Answer::Normal;
    let outcome = undo_everywhere(
        &notebook,
        &files,
        Some(&*games),
        &[],
        CoachUndoSelection::Turn(TURN.into()),
        &CancellationToken::new(),
    )
    .await
    .unwrap();
    assert_eq!(
        (outcome.undone(), outcome.skipped(), outcome.failed()),
        (0, 1, 0)
    );
}

#[tokio::test]
async fn busy_games_unknown_sources_and_the_turn_cap_refuse() {
    let (notebook, _files, _dir) = stores();
    let games = MemoryGames::new(e4_e5());
    let busy = [BusyGameInput::Database {
        database: database(),
        game_id: 7,
    }];
    let outcome = write(&games, &notebook, &comment("Busy."), &busy).await;
    assert!(
        matches!(outcome, CommentWriteOutcome::Refused(_)),
        "{outcome:?}"
    );
    assert_eq!(games.moves(), e4_e5());

    let unknown = write_game_comments(
        &*games,
        &notebook,
        CommentWrite {
            turn_id: TURN,
            game: CoachGameRef::Database {
                database: database(),
                game_id: 7,
            },
            plain_source_key: None,
            title: "x".into(),
            operations: &comment("No source."),
            busy: &[],
            reviewed_key: None,
        },
        &CancellationToken::new(),
    )
    .await
    .unwrap();
    assert!(
        matches!(unknown, CommentWriteOutcome::Refused(_)),
        "{unknown:?}"
    );

    for index in 0..MAX_COACH_GAME_COMMENT_CHANGES_PER_TURN {
        let outcome = write(&games, &notebook, &comment(&format!("Note {index}.")), &[]).await;
        assert!(
            matches!(outcome, CommentWriteOutcome::Written { .. }),
            "{index}: {outcome:?}"
        );
    }
    let before = games.moves();
    let outcome = write(&games, &notebook, &comment("One too many."), &[]).await;
    assert!(
        matches!(outcome, CommentWriteOutcome::Refused(_)),
        "{outcome:?}"
    );
    assert_eq!(games.moves(), before);
}

#[test]
fn the_write_tool_is_offered_only_while_the_player_allows_it() {
    use super::game_comment_tools::{tool_specs, WRITE_GAME_COMMENTS};
    assert!(tool_specs(false).is_empty());
    let specs = tool_specs(true);
    assert_eq!(specs.len(), 1);
    assert_eq!(specs[0].name, WRITE_GAME_COMMENTS);
}

#[test]
fn a_linked_game_is_busy_by_its_file_and_position_or_by_its_stamp() {
    let file = FileWorkspaceHandle::new(PathRef { id: "file".into() });
    let other = FileWorkspaceHandle::new(PathRef { id: "other".into() });
    let linked = GameLocation::Linked {
        collection: uuid::Uuid::nil(),
        file: file.clone(),
        ordinal: 3,
        generation: "g".into(),
    };
    let stamp = "a".repeat(64);
    let by_position = BusyGameInput::File {
        file: file.clone(),
        game_number: 3,
        stamp: None,
    };
    let by_stamp = BusyGameInput::File {
        file: other,
        game_number: 9,
        stamp: Some(stamp.clone()),
    };
    for busy in [&by_position, &by_stamp] {
        assert!(
            is_busy(std::slice::from_ref(busy), &linked, &stamp),
            "{busy:?}"
        );
    }
    let elsewhere = [
        BusyGameInput::File {
            file: file.clone(),
            game_number: 4,
            stamp: Some("b".repeat(64)),
        },
        BusyGameInput::Database {
            database: database(),
            game_id: 3,
        },
    ];
    assert!(!is_busy(&elsewhere, &linked, &stamp));
    // A plain game is busy by its database and id only.
    let plain = GameLocation::Plain {
        database: database(),
        game_id: 3,
    };
    assert!(is_busy(&elsewhere[1..], &plain, "x"));
    assert!(!is_busy(&[by_position, by_stamp], &plain, &stamp));
}

#[tokio::test]
async fn two_writes_to_one_game_undo_newest_first_back_to_the_original() {
    let (notebook, files, _dir) = stores();
    let games = MemoryGames::new(e4_e5());
    let first = write(&games, &notebook, &comment("Centre."), &[]).await;
    assert!(
        matches!(first, CommentWriteOutcome::Written { .. }),
        "{first:?}"
    );
    let second = write(&games, &notebook, &comment("The centre, again."), &[]).await;
    assert!(
        matches!(second, CommentWriteOutcome::Written { .. }),
        "{second:?}"
    );
    // The same text again changes nothing and records nothing.
    let same = write(&games, &notebook, &comment("The centre, again."), &[]).await;
    assert!(
        matches!(same, CommentWriteOutcome::Unchanged { .. }),
        "{same:?}"
    );
    assert_eq!(
        notebook
            .list_coach_changes(Some(TURN.into()))
            .await
            .unwrap()
            .len(),
        2
    );
    // Oldest first, the first restore would meet the second write's stamp and be skipped.
    let undone = undo_everywhere(
        &notebook,
        &files,
        Some(&*games),
        &sources(),
        CoachUndoSelection::Turn(TURN.into()),
        &CancellationToken::new(),
    )
    .await
    .unwrap();
    assert_eq!(
        (undone.undone(), undone.skipped(), undone.failed()),
        (2, 0, 0)
    );
    assert_eq!(games.moves(), e4_e5());
}

#[tokio::test]
async fn the_last_answer_whose_restore_failed_is_reported_not_skipped() {
    let (notebook, files, _dir) = stores();
    let games = MemoryGames::new(e4_e5());
    let outcome = write(&games, &notebook, &comment("Centre."), &[]).await;
    assert!(
        matches!(outcome, CommentWriteOutcome::Written { .. }),
        "{outcome:?}"
    );
    *games.restore.lock().unwrap() = Answer::Fails;
    let undone = undo_everywhere(
        &notebook,
        &files,
        Some(&*games),
        &sources(),
        CoachUndoSelection::LastAnswer {
            current_turn_id: "turn-2".into(),
        },
        &CancellationToken::new(),
    )
    .await
    .unwrap();
    assert_eq!(
        (undone.undone(), undone.skipped(), undone.failed()),
        (0, 0, 1)
    );
    *games.restore.lock().unwrap() = Answer::Normal;
    let retried = undo_everywhere(
        &notebook,
        &files,
        Some(&*games),
        &sources(),
        CoachUndoSelection::LastAnswer {
            current_turn_id: "turn-2".into(),
        },
        &CancellationToken::new(),
    )
    .await
    .unwrap();
    assert_eq!(retried.undone(), 1);
    assert_eq!(games.moves(), e4_e5());
}

#[tokio::test]
async fn only_the_newest_game_comment_changes_keep_the_content_their_undo_needs() {
    let (notebook, _files, _dir) = stores();
    let mut ids = Vec::new();
    for index in 0..=MAX_COACH_GAME_COMMENT_CONTENTS {
        ids.push(
            notebook
                .record_coach_game_comment(CoachGameCommentRecord {
                    turn_id: format!("turn-{index}"),
                    entry_id: format!("{SOURCE}#{index}"),
                    title: "White – Black".into(),
                    previous_game: "{}".into(),
                })
                .await
                .unwrap(),
        );
    }
    let can_undo = |index: usize| {
        let notebook = notebook.clone();
        async move {
            let changes = notebook
                .list_coach_changes(Some(format!("turn-{index}")))
                .await
                .unwrap();
            changes[0].can_undo
        }
    };
    assert_eq!(ids.len(), MAX_COACH_GAME_COMMENT_CONTENTS + 1);
    assert!(!can_undo(0).await, "the oldest lost its content");
    assert!(can_undo(1).await);
    assert!(can_undo(MAX_COACH_GAME_COMMENT_CONTENTS).await);
}

mod tool {
    use serde_json::{json, Value};

    use super::*;
    use crate::coach::{
        backend::ToolCall,
        game_comment_tools::{BoardStoredGameInput, CommentWriteTools, WRITE_GAME_COMMENTS},
        game_note_tools::tests::{
            add_twin, note_former_id, notebook, parse_result, review_id, reviewed_cache, RULES,
        },
        personal_databases::{
            validate_lookup, LookupDatabaseInput, LookupList, PersonalLookupInput,
        },
        review_cache::ReviewCache,
    };

    /// The reviewed game of `reviewed_cache` (source `src`, row 7): `1. e4 e5 2. Nf3 Nc6`.
    fn reviewed_moves() -> Vec<u8> {
        encoded(&["e4", "e5", "Nf3", "Nc6"])
    }

    struct Setup {
        notebook: Arc<NotebookStore>,
        cache: Arc<ReviewCache>,
        games: Arc<MemoryGames>,
        list: LookupList,
        sources: Vec<ReviewSourceInput>,
        board: BoardStoredGameInput,
        _dirs: Vec<tempfile::TempDir>,
    }

    async fn setup(moves: Vec<u8>) -> Setup {
        let (notebook, notebook_dir) = notebook(true);
        let (cache, cache_dir) = reviewed_cache().await;
        let list = validate_lookup(Some(PersonalLookupInput::List {
            databases: vec![LookupDatabaseInput {
                handle: database(),
                title: "My games".into(),
                source_key: Some("database:my-games.db3".into()),
                games: None,
                reference: false,
                own_games: true,
            }],
        }))
        .unwrap();
        Setup {
            notebook,
            cache,
            games: MemoryGames::new(moves),
            list,
            sources: vec![ReviewSourceInput {
                source_id: "src".into(),
                database: database(),
            }],
            board: BoardStoredGameInput::Database {
                database: database(),
                game_id: 7,
            },
            _dirs: vec![notebook_dir, cache_dir],
        }
    }

    impl Setup {
        fn tools(&self, writes: bool, board: bool) -> CommentWriteTools<'_> {
            CommentWriteTools::new(
                Arc::clone(&self.notebook),
                Some(self.games.clone() as Arc<dyn CoachGameStore>),
                Arc::clone(&self.cache),
                RULES,
                TURN.into(),
                writes,
                &self.list,
                &self.sources,
                None,
                board.then_some((&self.board, None)),
                &[],
                CancellationToken::new(),
            )
        }

        fn alias(&self) -> String {
            match &self.list {
                LookupList::Listed(databases) => databases[0].alias.clone(),
                _ => panic!("listed"),
            }
        }
    }

    async fn call(tools: &CommentWriteTools<'_>, arguments: Value) -> Value {
        let result = tools
            .execute(
                &ToolCall {
                    id: "c".into(),
                    name: WRITE_GAME_COMMENTS.into(),
                    arguments: arguments.to_string(),
                    extra_content: None,
                },
                &mut |_| {},
            )
            .await
            .expect("the comment tool")
            .unwrap();
        parse_result(&result)
    }

    fn on_e4(game: &str, text: &str) -> Value {
        json!({ "game": game, "comments": [
            { "move_number": 1, "side": "white", "move": "e4", "coach_comment": text }
        ] })
    }

    #[tokio::test]
    async fn the_switch_and_the_call_bound_refuse_before_any_write() {
        let s = setup(reviewed_moves()).await;
        let off = call(
            &s.tools(false, true),
            json!({ "games": [on_e4("board", "X.")] }),
        )
        .await;
        assert!(off.to_string().contains("switched off"), "{off}");
        let six: Vec<Value> = (0..6).map(|_| on_e4("board", "X.")).collect();
        let many = call(&s.tools(true, true), json!({ "games": six })).await;
        assert!(many.to_string().contains("Give 1 to 5 games"), "{many}");
        assert_eq!(s.games.moves(), reviewed_moves());
    }

    #[tokio::test]
    async fn board_library_and_reviewed_games_are_written_and_named() {
        let s = setup(reviewed_moves()).await;
        let alias = s.alias();
        let result = call(
            &s.tools(true, true),
            json!({ "games": [
                on_e4("board", "Board."),
                on_e4(&format!("{alias}:7"), "Library."),
                on_e4(&review_id(), "Reviewed."),
            ] }),
        )
        .await;
        let games = result["games"].as_array().unwrap();
        assert_eq!(games.len(), 3, "{result}");
        for game in games {
            assert_eq!(game["outcome"], "written", "{game}");
        }
        assert_eq!(games[2]["link"], format!("[[game:{}]]", review_id()));
        assert!(games[0].get("link").is_none());
        assert_eq!(
            s.notebook
                .list_coach_changes(Some(TURN.into()))
                .await
                .unwrap()
                .len(),
            3
        );
    }

    #[tokio::test]
    async fn a_replaced_identifier_is_written_only_when_it_means_one_game() {
        let s = setup(reviewed_moves()).await;
        let former = note_former_id(&s.cache).await;
        let write = json!({ "games": [on_e4(&former, "By the old identifier.")] });
        let result = call(&s.tools(true, false), write.clone()).await;
        assert_eq!(result["games"][0]["outcome"], "written", "{result}");
        assert_eq!(
            result["games"][0]["link"],
            format!("[[game:{}]]", review_id())
        );

        let s = setup(reviewed_moves()).await;
        note_former_id(&s.cache).await;
        add_twin(&s.cache).await;
        let result = call(&s.tools(true, false), write.clone()).await;
        assert_eq!(result["games"][0]["outcome"], "refused", "{result}");
        assert_eq!(
            result["games"][0]["reason"],
            crate::coach::personal_games::AMBIGUOUS_GAME_ID_LINE
        );
        assert_eq!(s.games.moves(), reviewed_moves());

        // The row no longer holds the reviewed main line.
        let s = setup(e4_e5()).await;
        note_former_id(&s.cache).await;
        let result = call(&s.tools(true, false), write).await;
        assert_eq!(result["games"][0]["outcome"], "refused", "{result}");
        assert_eq!(s.games.moves(), e4_e5());
    }

    #[tokio::test]
    async fn a_board_without_a_clean_stored_game_and_a_changed_review_are_refused() {
        // The stored game is no longer the one reviewed: another main line.
        let s = setup(e4_e5()).await;
        let result = call(
            &s.tools(true, false),
            json!({ "games": [on_e4("board", "X."), on_e4(&review_id(), "Y.")] }),
        )
        .await;
        let games = result["games"].as_array().unwrap();
        assert_eq!(games[0]["outcome"], "refused", "{result}");
        assert!(games[0]["reason"]
            .as_str()
            .unwrap()
            .contains("unsaved changes"));
        assert_eq!(games[1]["outcome"], "refused", "{result}");
        assert!(games[1]["reason"]
            .as_str()
            .unwrap()
            .contains("no longer where it was reviewed"));
        assert_eq!(s.games.moves(), e4_e5());
    }

    /// Full control: the player's game comment, both kinds of comment and symbols on a move, a
    /// Coach variation and a comment inside it in one call, read back under `now`; the same call
    /// again changes nothing; an item without text or symbols is refused before any write.
    #[tokio::test]
    async fn every_kind_of_annotation_is_written_and_read_back() {
        let s = setup(reviewed_moves()).await;
        let game = json!({
            "game": "board",
            "game_comment": "A quiet opening.",
            "comments": [
                { "move_number": 1, "side": "white", "move": "e4", "player_comment": "Centre.",
                  "coach_comment": "Good choice.", "symbols": ["!"] },
                { "move_number": 1, "side": "black", "move": "e5", "symbols": ["?!"] }
            ],
            "variations": [
                { "move_number": 1, "side": "black", "move": "e5", "action": "add",
                  "moves": ["c5", "Nf3"], "comments": [{ "index": 0, "text": "Sharper." }] }
            ]
        });
        let first = call(&s.tools(true, true), json!({ "games": [game.clone()] })).await;
        let written = &first["games"][0];
        assert_eq!(written["outcome"], "written", "{first}");
        assert_eq!(
            written["now"],
            json!([
                { "at": "start", "player_comment": "A quiet opening.", "coach_comment": null,
                  "symbols": [], "variations": [] },
                { "at": "1. e4", "player_comment": "Centre.", "coach_comment": "Good choice.",
                  "symbols": ["!"], "variations": [] },
                { "at": "1... e5", "player_comment": "", "coach_comment": null,
                  "symbols": ["?!"], "variations": ["c5 Nf3"] }
            ]),
            "{first}"
        );
        // The same comments again change nothing; the same variation again is refused, since a
        // line is never overwritten.
        let mut same = game.clone();
        same.as_object_mut().unwrap().remove("variations");
        let again = call(&s.tools(true, true), json!({ "games": [same] })).await;
        assert_eq!(again["games"][0]["outcome"], "unchanged", "{again}");
        assert_eq!(again["games"][0]["now"][0], written["now"][0]);
        let twice = call(&s.tools(true, true), json!({ "games": [game] })).await;
        assert_eq!(twice["games"][0]["outcome"], "refused", "{twice}");
        assert!(twice.to_string().contains("already there"), "{twice}");
        // A comment inside the new variation, reached by its line.
        let inside = call(
            &s.tools(true, true),
            json!({ "games": [{ "game": "board", "comments": [
                { "move_number": 1, "side": "black", "move": "e5", "line": ["c5", "Nf3"],
                  "player_comment": "My idea." }
            ] }] }),
        )
        .await;
        assert_eq!(
            inside["games"][0]["now"],
            json!([{ "at": "1... e5", "line": ["c5", "Nf3"], "line_continues": "",
                     "player_comment": "My idea.", "coach_comment": null, "symbols": [],
                     "variations": [] }]),
            "{inside}"
        );
        let before = s.games.moves();
        let bare = call(
            &s.tools(true, true),
            json!({ "games": [{ "game": "board", "comments": [
                { "move_number": 1, "side": "white", "move": "e4" }
            ] }] }),
        )
        .await;
        assert_eq!(bare["games"][0]["outcome"], "refused", "{bare}");
        assert!(
            bare.to_string()
                .contains("player_comment, coach_comment, symbols"),
            "{bare}"
        );
        // Empty text deletes that kind of comment and keeps the other.
        let cleared = call(
            &s.tools(true, true),
            json!({ "games": [on_e4("board", "")] }),
        )
        .await;
        assert_eq!(
            cleared["games"][0]["now"][0]["coach_comment"],
            Value::Null,
            "{cleared}"
        );
        assert_eq!(
            cleared["games"][0]["now"][0]["player_comment"], "Centre.",
            "{cleared}"
        );
        assert_ne!(s.games.moves(), before);
    }

    /// The variation actions through the tool: a dictated line, continued by the Coach, then
    /// deleted; a delete with moves is refused before any write.
    #[tokio::test]
    async fn a_variation_is_added_continued_and_deleted_through_the_tool() {
        let s = setup(reviewed_moves()).await;
        let variation = |action: &str, line: Value, extra: Value| {
            let mut item = json!({ "move_number": 1, "side": "black", "move": "e5",
                                   "line": line, "action": action });
            for (key, value) in extra.as_object().unwrap() {
                item[key] = value.clone();
            }
            json!({ "games": [{ "game": "board", "variations": [item] }] })
        };
        let added = call(
            &s.tools(true, true),
            variation(
                "add",
                json!([]),
                json!({ "moves": ["c5"], "by_player": true,
                                                "comments": [{ "index": 0, "text": "Mine." }] }),
            ),
        )
        .await;
        assert_eq!(
            added["games"][0]["now"][0]["variations"],
            json!(["c5"]),
            "{added}"
        );
        let continued = call(
            &s.tools(true, true),
            variation("continue", json!(["c5"]), json!({ "moves": ["Nf3"] })),
        )
        .await;
        assert_eq!(
            continued["games"][0]["now"][0]["line_continues"], "Nf3",
            "{continued}"
        );
        let refused = call(
            &s.tools(true, true),
            variation("delete", json!(["c5"]), json!({ "moves": ["Nf3"] })),
        )
        .await;
        assert_eq!(refused["games"][0]["outcome"], "refused", "{refused}");
        let deleted = call(
            &s.tools(true, true),
            variation("delete", json!(["c5"]), json!({})),
        )
        .await;
        assert_eq!(
            deleted["games"][0]["now"][0]["variations"],
            json!([]),
            "{deleted}"
        );
    }

    #[tokio::test]
    async fn a_failing_change_log_stops_the_call_and_names_the_rest_not_attempted() {
        let mut s = setup(reviewed_moves()).await;
        let (unavailable, dir) = notebook(false);
        s.notebook = unavailable;
        s._dirs.push(dir);
        let result = call(
            &s.tools(true, true),
            json!({ "games": [on_e4("board", "A."), on_e4("board", "B.")] }),
        )
        .await;
        let games = result["games"].as_array().unwrap();
        assert_eq!(games.len(), 2, "{result}");
        assert_eq!(games[0]["outcome"], "notAttempted");
        assert_eq!(games[1]["outcome"], "notAttempted");
        assert_eq!(s.games.moves(), reviewed_moves());
    }
}
