//! The write and undo flows of the Coach's changes of stored games over the change log, with an in-memory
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
        create_stored_game, is_busy, undo_everywhere, undo_one_everywhere, write_stored_game,
        BusyGameInput, CoachGameStore, GameCreateOutcome, GameCreation, GameEdit, GameWrite,
        GameWriteOutcome,
    },
    game_note_tools::ReviewSourceInput,
    material_file::MaterialFileStore,
    notebook::{
        CoachChangeAction, CoachChangeKind, CoachGameRecord, CoachUndoSelection,
        CoachWriteEntryInput, NotebookEntryKind, NotebookError, NotebookStore,
        MAX_COACH_GAME_CHANGES_PER_TURN, MAX_COACH_GAME_CONTENTS,
    },
};
use crate::{
    db::{
        coach_game_details::{DetailsChange, DetailsOutcome, PreparedDetails},
        coach_game_write::{
            prepare_write, CoachGameRef, GameForEdit, GameLocation, PreparedWrite, ReadOutcome,
            RestoreOutcome, RestoreTarget,
        },
        encoding::encode_move,
        InsertedDbGame,
    },
    error::Error,
    infra::path_authority::{
        AppDataDir, DatabaseHandle, FileWorkspaceHandle, FileWorkspaceHandleKind, PathRef,
    },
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
    linked: Mutex<bool>,
    /// The PGN texts `create` took.
    created: Mutex<Vec<String>>,
    targets: Mutex<Vec<RestoreTarget>>,
    /// Takes the open record away during the write, so it cannot be completed.
    loses_record: Mutex<Option<Arc<NotebookStore>>>,
    /// Reads during the write whether the open record offers its undo.
    watches: Mutex<Option<Arc<NotebookStore>>>,
    offered_during_write: Mutex<Option<bool>>,
}

impl MemoryGames {
    fn new(moves: Vec<u8>) -> Arc<Self> {
        Arc::new(Self {
            database: database(),
            moves: Mutex::new(moves),
            commit: Mutex::new(Answer::Normal),
            restore: Mutex::new(Answer::Normal),
            changed: Mutex::new(0),
            linked: Mutex::new(false),
            created: Mutex::new(Vec::new()),
            targets: Mutex::new(Vec::new()),
            loses_record: Mutex::new(None),
            watches: Mutex::new(None),
            offered_during_write: Mutex::new(None),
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

    async fn lose_record(&self) {
        let watching = self.watches.lock().unwrap().take();
        if let Some(notebook) = watching {
            let changes = notebook
                .list_coach_changes(Some(TURN.into()))
                .await
                .unwrap();
            *self.offered_during_write.lock().unwrap() = Some(changes[0].can_undo);
        }
        let notebook = self.loses_record.lock().unwrap().take();
        if let Some(notebook) = notebook {
            let changes = notebook
                .list_coach_changes(Some(TURN.into()))
                .await
                .unwrap();
            notebook
                .void_coach_game_change(changes[0].id.clone())
                .await
                .unwrap();
        }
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

    /// Any change adds one move, so the write shows; White named "bad" is out of bounds.
    async fn prepare_details(
        &self,
        game: &GameForEdit,
        change: &DetailsChange,
        token: &CancellationToken,
    ) -> Result<DetailsOutcome, Error> {
        if change.white.as_deref() == Some("bad") {
            return Err(Error::InvalidInput("White cannot be bad".into()));
        }
        let mut moves = game.moves.clone();
        moves.extend(encoded(&["e4"]));
        let mut write = prepare_write(game, moves, token)?.expect("a write");
        // As for a plain database: only the write tells the stamp.
        write.written_stamp = String::new();
        Ok(DetailsOutcome::Prepared(Box::new(PreparedDetails {
            write,
            previous: game.previous.clone(),
        })))
    }

    async fn is_linked(
        &self,
        _database: &DatabaseHandle,
        _token: &CancellationToken,
    ) -> Result<bool, Error> {
        Ok(*self.linked.lock().unwrap())
    }

    async fn create(
        &self,
        _database: DatabaseHandle,
        pgn: String,
        _token: &CancellationToken,
    ) -> Result<InsertedDbGame, Error> {
        match *self.commit.lock().unwrap() {
            Answer::Fails => return Err(Error::Conflict("disk".into())),
            Answer::Uncertain => {
                return Err(Error::CommittedDurabilityUncertain(
                    crate::error::DurabilityStage::PgnEdit,
                ))
            }
            Answer::Stale | Answer::Normal => {}
        }
        self.created.lock().unwrap().push(pgn);
        self.lose_record().await;
        Ok(InsertedDbGame {
            id: 12,
            stamp: self.game().stamp,
        })
    }

    async fn commit(
        &self,
        write: &PreparedWrite,
        _token: &CancellationToken,
    ) -> Result<String, Error> {
        self.lose_record().await;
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
        target: RestoreTarget,
        written_stamp: &str,
        previous_stamp: &str,
        previous: Vec<u8>,
        _token: &CancellationToken,
    ) -> Result<RestoreOutcome, Error> {
        if *self.restore.lock().unwrap() == Answer::Fails {
            return Err(Error::Conflict("disk".into()));
        }
        let created = matches!(target, RestoreTarget::Created { .. });
        self.targets.lock().unwrap().push(target);
        if created {
            return Ok(RestoreOutcome::Restored {
                location: GameLocation::Plain {
                    database: self.database.clone(),
                    game_id: 12,
                },
            });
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
) -> GameWriteOutcome {
    let edit = GameEdit::Comments(operations.to_vec());
    write_edit(games, notebook, &edit, busy).await
}

async fn write_edit(
    games: &MemoryGames,
    notebook: &Arc<NotebookStore>,
    edit: &GameEdit,
    busy: &[BusyGameInput],
) -> GameWriteOutcome {
    write_stored_game(
        games,
        notebook,
        GameWrite {
            turn_id: TURN,
            game: CoachGameRef::Database {
                database: database(),
                game_id: 7,
            },
            plain_source_key: Some(SOURCE),
            title: "White – Black".into(),
            edit,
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
        matches!(outcome, GameWriteOutcome::Written { .. }),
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
        matches!(outcome, GameWriteOutcome::Refused(_)),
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
        matches!(outcome, GameWriteOutcome::Refused(_)),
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
    let GameWriteOutcome::Unconfirmed {
        change_id,
        undoable: true,
    } = outcome
    else {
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
    let GameWriteOutcome::Written { change_id, .. } = outcome else {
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
    let GameWriteOutcome::Written { change_id, .. } =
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
        matches!(outcome, GameWriteOutcome::Refused(_)),
        "{outcome:?}"
    );
    assert_eq!(games.moves(), e4_e5());

    let unknown = write_stored_game(
        &*games,
        &notebook,
        GameWrite {
            turn_id: TURN,
            game: CoachGameRef::Database {
                database: database(),
                game_id: 7,
            },
            plain_source_key: None,
            title: "x".into(),
            edit: &GameEdit::Comments(comment("No source.")),
            busy: &[],
            reviewed_key: None,
        },
        &CancellationToken::new(),
    )
    .await
    .unwrap();
    assert!(
        matches!(unknown, GameWriteOutcome::Refused(_)),
        "{unknown:?}"
    );

    for index in 0..MAX_COACH_GAME_CHANGES_PER_TURN {
        let outcome = write(&games, &notebook, &comment(&format!("Note {index}.")), &[]).await;
        assert!(
            matches!(outcome, GameWriteOutcome::Written { .. }),
            "{index}: {outcome:?}"
        );
    }
    let before = games.moves();
    let outcome = write(&games, &notebook, &comment("One too many."), &[]).await;
    assert!(
        matches!(outcome, GameWriteOutcome::Refused(_)),
        "{outcome:?}"
    );
    assert_eq!(games.moves(), before);
}

#[test]
fn the_write_tools_are_offered_only_while_the_player_allows_it() {
    use super::{
        game_comment_tools::{tool_specs, WRITE_GAME_COMMENTS},
        game_detail_tools::{CREATE_GAME, WRITE_GAME_DETAILS},
    };
    assert!(tool_specs(false).is_empty());
    let names: Vec<&str> = tool_specs(true).iter().map(|spec| spec.name).collect();
    assert_eq!(
        names,
        [WRITE_GAME_COMMENTS, WRITE_GAME_DETAILS, CREATE_GAME]
    );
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
        matches!(first, GameWriteOutcome::Written { .. }),
        "{first:?}"
    );
    let second = write(&games, &notebook, &comment("The centre, again."), &[]).await;
    assert!(
        matches!(second, GameWriteOutcome::Written { .. }),
        "{second:?}"
    );
    // The same text again changes nothing and records nothing.
    let same = write(&games, &notebook, &comment("The centre, again."), &[]).await;
    assert!(
        matches!(same, GameWriteOutcome::Unchanged { .. }),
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
        matches!(outcome, GameWriteOutcome::Written { .. }),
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
async fn only_the_newest_game_changes_keep_the_content_their_undo_needs() {
    let (notebook, _files, _dir) = stores();
    let mut ids = Vec::new();
    for index in 0..=MAX_COACH_GAME_CONTENTS {
        ids.push(
            notebook
                .record_coach_game_change(CoachGameRecord {
                    turn_id: format!("turn-{index}"),
                    entry_id: format!("{SOURCE}#{index}"),
                    title: "White – Black".into(),
                    action: CoachChangeAction::Changed,
                    kind: if index % 2 == 0 {
                        CoachChangeKind::GameComment
                    } else {
                        CoachChangeKind::Game
                    },
                    previous_game: Some("{}".into()),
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
    assert_eq!(ids.len(), MAX_COACH_GAME_CONTENTS + 1);
    assert!(!can_undo(0).await, "the oldest lost its content");
    assert!(can_undo(1).await);
    assert!(can_undo(MAX_COACH_GAME_CONTENTS).await);
}

fn renamed(white: &str) -> GameEdit {
    GameEdit::Details(DetailsChange {
        white: Some(white.into()),
        ..DetailsChange::default()
    })
}

async fn undo_turn(games: &MemoryGames, notebook: &Arc<NotebookStore>) -> (u32, u32, u32) {
    let dir = tempfile::tempdir().unwrap();
    let files = MaterialFileStore::for_test(AppDataDir::for_test(dir.path()));
    let undone = undo_everywhere(
        notebook,
        &files,
        Some(games),
        &sources(),
        CoachUndoSelection::Turn(TURN.into()),
        &CancellationToken::new(),
    )
    .await
    .unwrap();
    (undone.undone(), undone.skipped(), undone.failed())
}

#[tokio::test]
async fn changed_details_are_recorded_with_the_stamp_the_write_tells_and_undone() {
    let (notebook, _files, _dir) = stores();
    let games = MemoryGames::new(e4_e5());
    let outcome = write_edit(&games, &notebook, &renamed("Anna"), &[]).await;
    assert!(
        matches!(outcome, GameWriteOutcome::Written { undoable: true, .. }),
        "{outcome:?}"
    );
    let changes = notebook
        .list_coach_changes(Some(TURN.into()))
        .await
        .unwrap();
    assert_eq!(changes[0].entry_kind, CoachChangeKind::Game);
    assert_eq!(changes[0].action, CoachChangeAction::Changed);
    assert!(changes[0].can_undo);
    assert_eq!(undo_turn(&games, &notebook).await, (1, 0, 0));
    assert_eq!(games.moves(), e4_e5());
    assert!(matches!(
        games.targets.lock().unwrap()[0],
        RestoreTarget::PlainDetails { game_id: 7, .. }
    ));
}

#[tokio::test]
async fn details_out_of_bounds_and_a_busy_game_are_refused_with_the_reason() {
    let (notebook, _files, _dir) = stores();
    let games = MemoryGames::new(e4_e5());
    let outcome = write_edit(&games, &notebook, &renamed("bad"), &[]).await;
    let GameWriteOutcome::Refused(reason) = outcome else {
        panic!("{outcome:?}");
    };
    assert!(reason.contains("White cannot be bad"), "{reason}");
    let busy = [BusyGameInput::Database {
        database: database(),
        game_id: 7,
    }];
    let outcome = write_edit(&games, &notebook, &renamed("Anna"), &busy).await;
    assert!(matches!(outcome, GameWriteOutcome::Refused(_)));
    assert_eq!(games.moves(), e4_e5());
    assert!(notebook
        .list_coach_changes(Some(TURN.into()))
        .await
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn a_change_whose_record_cannot_be_completed_says_it_cannot_be_undone() {
    let (notebook, _files, _dir) = stores();
    let games = MemoryGames::new(e4_e5());
    *games.loses_record.lock().unwrap() = Some(Arc::clone(&notebook));
    let outcome = write_edit(&games, &notebook, &renamed("Anna"), &[]).await;
    assert!(
        matches!(
            outcome,
            GameWriteOutcome::Written {
                undoable: false,
                ..
            }
        ),
        "{outcome:?}"
    );
    *games.loses_record.lock().unwrap() = Some(Arc::clone(&notebook));
    let outcome = create(&games, &notebook, "1. e4 *").await;
    assert!(
        matches!(
            outcome,
            GameCreateOutcome::Created {
                undoable: false,
                ..
            }
        ),
        "{outcome:?}"
    );
}

async fn create(
    games: &MemoryGames,
    notebook: &Arc<NotebookStore>,
    pgn: &str,
) -> GameCreateOutcome {
    create_stored_game(
        games,
        notebook,
        GameCreation {
            turn_id: TURN,
            database: database(),
            source_key: SOURCE,
            title: "Anna – Ben".into(),
            pgn: pgn.into(),
        },
        &CancellationToken::new(),
    )
    .await
    .unwrap()
}

#[tokio::test]
async fn a_created_game_is_undone_by_its_id_and_not_created_twice_in_one_answer() {
    let (notebook, _files, _dir) = stores();
    let games = MemoryGames::new(e4_e5());
    let outcome = create(&games, &notebook, "1. e4 *").await;
    assert!(
        matches!(
            outcome,
            GameCreateOutcome::Created {
                game_id: 12,
                undoable: true,
                ..
            }
        ),
        "{outcome:?}"
    );
    assert_eq!(games.changed(), 1);
    let again = create(&games, &notebook, "1. e4 *").await;
    assert!(
        matches!(&again, GameCreateOutcome::Refused(reason) if reason.contains("already created")),
        "{again:?}"
    );
    create(&games, &notebook, "1. d4 *").await;
    assert_eq!(*games.created.lock().unwrap(), ["1. e4 *", "1. d4 *"]);
    let changes = notebook
        .list_coach_changes(Some(TURN.into()))
        .await
        .unwrap();
    assert_eq!(changes.len(), 2);
    assert!(changes.iter().all(|change| change.can_undo
        && change.action == CoachChangeAction::Written
        && change.entry_kind == CoachChangeKind::Game));
    assert_eq!(undo_turn(&games, &notebook).await, (2, 0, 0));
    let targets = games.targets.lock().unwrap();
    assert_eq!(targets.len(), 2);
    assert!(targets
        .iter()
        .all(|target| matches!(target, RestoreTarget::Created { game_id: 12, .. })));
}

#[tokio::test]
async fn a_game_that_was_not_or_may_not_be_created_leaves_no_undo() {
    let (notebook, _files, _dir) = stores();
    let games = MemoryGames::new(e4_e5());
    let listed = || async {
        notebook
            .list_coach_changes(Some(TURN.into()))
            .await
            .unwrap()
    };
    *games.linked.lock().unwrap() = true;
    let linked = create(&games, &notebook, "1. e4 *").await;
    assert!(
        matches!(&linked, GameCreateOutcome::Refused(reason) if reason.contains("linked")),
        "{linked:?}"
    );
    *games.linked.lock().unwrap() = false;
    *games.commit.lock().unwrap() = Answer::Fails;
    assert!(matches!(
        create(&games, &notebook, "1. e4 *").await,
        GameCreateOutcome::Refused(_)
    ));
    assert!(listed().await.is_empty());
    *games.commit.lock().unwrap() = Answer::Uncertain;
    assert_eq!(
        create(&games, &notebook, "1. e4 *").await,
        GameCreateOutcome::Unconfirmed
    );
    let changes = listed().await;
    assert_eq!(changes.len(), 1);
    assert!(!changes[0].can_undo);
}

#[tokio::test]
async fn details_offer_no_undo_before_the_write_told_their_stamp_and_none_when_unconfirmed() {
    let (notebook, _files, _dir) = stores();
    let games = MemoryGames::new(e4_e5());
    *games.watches.lock().unwrap() = Some(Arc::clone(&notebook));
    write_edit(&games, &notebook, &renamed("Anna"), &[]).await;
    assert_eq!(*games.offered_during_write.lock().unwrap(), Some(false));

    *games.commit.lock().unwrap() = Answer::Uncertain;
    let outcome = write_edit(&games, &notebook, &renamed("Ben"), &[]).await;
    assert!(
        matches!(
            outcome,
            GameWriteOutcome::Unconfirmed {
                undoable: false,
                ..
            }
        ),
        "{outcome:?}"
    );
    let changes = notebook
        .list_coach_changes(Some(TURN.into()))
        .await
        .unwrap();
    assert!(!changes[0].can_undo && changes[1].can_undo);
}

#[tokio::test]
async fn only_a_live_change_of_a_stored_game_is_updated_voided_or_marked() {
    let (notebook, _files, _dir) = stores();
    let other = notebook
        .coach_write_entry(CoachWriteEntryInput {
            turn_id: TURN.into(),
            kind: NotebookEntryKind::Note,
            title: "Note".into(),
            body: "Body".into(),
            ..CoachWriteEntryInput::default()
        })
        .await
        .unwrap();
    assert_eq!(other.title, "Note");
    let note_change = notebook
        .list_coach_changes(Some(TURN.into()))
        .await
        .unwrap()
        .remove(0)
        .id;
    for id in ["gone".to_owned(), note_change] {
        let update = notebook.update_coach_game_change(id.clone(), "{}".into());
        assert_eq!(update.await, Err(NotebookError::NotFound));
        let void = notebook.void_coach_game_change(id.clone());
        assert_eq!(void.await, Err(NotebookError::NotFound));
        let mark = notebook.mark_coach_game_change_undone(id);
        assert_eq!(mark.await, Err(NotebookError::NotFound));
    }

    let games = MemoryGames::new(e4_e5());
    create(&games, &notebook, "1. e4 *").await;
    let id = notebook
        .list_coach_changes(Some(TURN.into()))
        .await
        .unwrap()
        .remove(0)
        .id;
    let mark = notebook.mark_coach_game_change_undone(id.clone());
    assert_eq!(mark.await, Ok(()));
    let update = notebook.update_coach_game_change(id.clone(), "{}".into());
    assert_eq!(update.await, Err(NotebookError::NotFound));
    let void = notebook.void_coach_game_change(id);
    assert_eq!(void.await, Err(NotebookError::NotFound));
}

#[test]
fn a_library_files_game_blocks_by_its_place_like_a_linked_one() {
    let file = FileWorkspaceHandle {
        id: PathRef {
            id: "repertoire".into(),
        },
        kind: FileWorkspaceHandleKind::FileWorkspace,
    };
    let busy = [BusyGameInput::File {
        file: file.clone(),
        game_number: 2,
        stamp: None,
    }];
    let at = |ordinal| GameLocation::File {
        file: file.clone(),
        ordinal,
    };
    assert!(is_busy(&busy, &at(2), "s"));
    assert!(!is_busy(&busy, &at(1), "s"));
}

mod tool {
    use serde_json::{json, Value};

    use super::*;
    use crate::coach::{
        backend::ToolCall,
        game_comment_tools::{BoardStoredGameInput, CommentWriteTools, WRITE_GAME_COMMENTS},
        game_detail_tools::{CREATE_GAME, MAX_DETAILS_PER_CALL, WRITE_GAME_DETAILS},
        game_note_tools::tests::{
            add_twin, note_former_id, notebook, parse_result, review_id, reviewed_cache, RULES,
        },
        personal_databases::{
            tests::{game as library_game, Fake},
            validate_lookup, LookupDatabaseInput, LookupList, PersonalLookupInput,
        },
        personal_game_links::{new_resolved_turn_games, snapshot_resolved_games},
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
        parse_result(&call_text(tools, WRITE_GAME_COMMENTS, arguments).await)
    }

    async fn call_text(tools: &CommentWriteTools<'_>, name: &str, arguments: Value) -> String {
        tools
            .execute(
                &ToolCall {
                    id: "c".into(),
                    name: name.into(),
                    arguments: arguments.to_string(),
                    extra_content: None,
                },
                &mut |_| {},
            )
            .await
            .expect("a tool of these")
            .unwrap()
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

    #[tokio::test]
    async fn details_are_written_per_game_and_a_wrong_one_refuses_only_itself() {
        let s = setup(reviewed_moves()).await;
        let tools = s.tools(true, true);
        let answer = call_text(
            &tools,
            WRITE_GAME_DETAILS,
            json!({ "games": [
                { "game": "board", "white": "Anna", "result": "1-0", "white_elo": 1900 },
                { "game": "board" },
                { "game": "board", "moves": ["e4"] },
                { "game": "board", "white_elo": "high" },
            ] }),
        )
        .await;
        let answer = parse_result(&answer);
        let games = answer["games"].as_array().unwrap();
        assert_eq!(games[0]["outcome"], "written", "{answer}");
        assert!(games[0].get("now").is_none());
        let reason = |index: usize| games[index]["reason"].as_str().unwrap();
        assert!(reason(1).contains("at least one detail"));
        assert!(reason(2).contains("nothing else"));
        assert!(reason(3).contains("whole numbers"));

        let many = vec![json!({ "game": "board", "white": "A" }); MAX_DETAILS_PER_CALL + 1];
        let many = call_text(&tools, WRITE_GAME_DETAILS, json!({ "games": many })).await;
        assert!(many.contains("Invalid arguments"), "{many}");
        for name in [WRITE_GAME_DETAILS, CREATE_GAME] {
            let off = call_text(&s.tools(false, true), name, json!({})).await;
            assert!(off.contains("switched off"), "{off}");
        }
    }

    #[tokio::test]
    async fn a_game_is_created_from_its_moves_and_a_wrong_argument_creates_nothing() {
        let s = setup(reviewed_moves()).await;
        let tools = s.tools(true, false);
        // The turn's write source is the same database under its review key.
        let alias = s.alias();
        let create = |arguments: Value| call_text(&tools, CREATE_GAME, arguments);
        let answer = create(json!({
            "database": alias, "white": "Anna \"The\" One", "date": "2026.12.20",
            "result": "0-1", "moves": ["1.", "e4", "e5", "0-0-0"],
        }))
        .await;
        assert!(answer.contains("2. O-O-O is not legal there"), "{answer}");
        for (arguments, problem) in [
            (
                json!({ "database": "nope", "moves": ["e4"] }),
                "no database 'nope'",
            ),
            (
                json!({ "database": alias, "moves": [] }),
                "at least one move",
            ),
            (json!({ "database": alias }), "moves is a list"),
            (
                json!({ "database": alias, "moves": ["e4"], "date": "yesterday" }),
                "ate",
            ),
            (
                json!({ "database": alias, "moves": ["e4"], "fen": "nothing" }),
                "FEN",
            ),
            (
                json!({ "database": alias, "moves": ["e4"], "elo": 3 }),
                "nothing else",
            ),
        ] {
            let answer = create(arguments.clone()).await;
            assert!(
                answer.contains("Nothing was created") && answer.contains(problem),
                "{arguments}: {answer}"
            );
        }
        assert!(s.games.created.lock().unwrap().is_empty());

        let answer = create(json!({
            "database": alias, "white": "Anna \"The\" One", "date": "2026.12.20",
            "result": "0-1", "black_elo": 2100,
            "fen": "r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 3 20",
            "moves": ["0-0", "O-O-O+"],
        }))
        .await;
        assert!(answer.contains("\"created\""), "{answer}");
        assert!(answer.contains(&format!("{alias}:12")), "{answer}");
        assert_eq!(
            s.games.created.lock().unwrap()[0],
            "[White \"Anna \\\"The\\\" One\"]\n[Black \"?\"]\n[Event \"?\"]\n[Site \"?\"]\n\
             [Round \"?\"]\n[Date \"2026.12.20\"]\n[Result \"0-1\"]\n[BlackElo \"2100\"]\n\
             [SetUp \"1\"]\n[FEN \"r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 3 20\"]\n\n\
             20... O-O 21. O-O-O 0-1\n"
        );
    }

    #[tokio::test]
    async fn a_created_game_can_be_linked_and_a_failed_look_up_costs_only_the_link() {
        let s = setup(reviewed_moves()).await;
        let alias = s.alias();
        let arguments = json!({ "database": alias, "moves": ["e4"] });
        let failed: fn() -> Error = || Error::InvalidInput("database busy".into());
        for (game, fail, links) in [
            (Some(library_game(12)), None, 1),
            (None, None, 0),
            (Some(library_game(12)), Some(failed), 0),
        ] {
            let resolved = new_resolved_turn_games();
            let mut tools = s.tools(true, false).with_resolved_games(resolved.clone());
            tools.access = Some(Arc::new(Fake {
                game,
                fail,
                ..Fake::default()
            }));
            tools.turn_id = format!("turn-{links}-{}", fail.is_some());
            let answer = call_text(&tools, CREATE_GAME, arguments.clone()).await;
            assert!(answer.contains("\"created\""), "{answer}");
            let linkable = snapshot_resolved_games(&resolved);
            assert_eq!(linkable.len(), links);
            assert_eq!(linkable.contains_key(&format!("{alias}:12")), links == 1);
        }
    }

    #[tokio::test]
    async fn the_answer_says_what_cannot_be_undone_or_confirmed() {
        let s = setup(reviewed_moves()).await;
        let tools = s.tools(true, true);
        let lose = || *s.games.loses_record.lock().unwrap() = Some(Arc::clone(&s.notebook));
        let details = json!({ "games": [{ "game": "board", "white": "Anna" }] });
        let creation = json!({ "database": s.alias(), "moves": ["e4"] });
        lose();
        let answer = call_text(&tools, WRITE_GAME_DETAILS, details.clone()).await;
        assert!(answer.contains("it cannot be undone"), "{answer}");
        lose();
        let answer = call_text(&tools, CREATE_GAME, creation.clone()).await;
        assert!(answer.contains("it cannot be undone"), "{answer}");

        *s.games.commit.lock().unwrap() = Answer::Uncertain;
        let answer = call_text(&tools, WRITE_GAME_DETAILS, details).await;
        assert!(answer.contains("cannot be undone from here"), "{answer}");
        let answer = call_text(&tools, CREATE_GAME, creation).await;
        assert!(
            answer.contains("\"unconfirmed\"") && answer.contains("cannot be undone from here"),
            "{answer}"
        );
        let comment = call(&tools, json!({ "games": [on_e4("board", "Maybe.")] })).await;
        assert!(
            comment.to_string().contains("or undo this change"),
            "{comment}"
        );
    }

    #[tokio::test]
    async fn a_chess960_game_is_created_from_its_own_start() {
        let s = setup(reviewed_moves()).await;
        let answer = call_text(
            &s.tools(true, false),
            CREATE_GAME,
            json!({ "database": s.alias(), "moves": ["O-O", "0-0-0"],
                    "fen": "1rk3r1/pppppppp/8/8/8/8/PPPPPPPP/1RK3R1 w GBgb - 0 1" }),
        )
        .await;
        assert!(answer.contains("\"created\""), "{answer}");
        let pgn = s.games.created.lock().unwrap()[0].clone();
        assert!(pgn.ends_with("1. O-O O-O-O *\n"), "{pgn}");
        assert!(pgn.contains("[FEN \"1rk3r1/"), "{pgn}");
    }

    #[tokio::test]
    async fn an_empty_result_creates_a_game_without_one() {
        let s = setup(reviewed_moves()).await;
        let answer = call_text(
            &s.tools(true, false),
            CREATE_GAME,
            json!({ "database": s.alias(), "moves": ["e4"], "result": "  " }),
        )
        .await;
        assert!(answer.contains("\"created\""), "{answer}");
        let pgn = s.games.created.lock().unwrap()[0].clone();
        assert!(
            pgn.contains("[Result \"*\"]") && pgn.ends_with("1. e4 *\n"),
            "{pgn}"
        );
    }
}
