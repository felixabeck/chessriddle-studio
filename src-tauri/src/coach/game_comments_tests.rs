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
        BusyGameInput, CoachGameStore, CreatedGame, GameCreateOutcome, GameCreation, GameEdit,
        GameWrite, GameWriteFailure, GameWriteOutcome, NewGamePlace, WriteBlock, MAX_BUSY_GAMES,
    },
    game_note_tools::ReviewSourceInput,
    material_file::MaterialFileStore,
    notebook::{
        CoachChangeAction, CoachChangeKind, CoachGameRecord, CoachUndoFailure, CoachUndoOutcome,
        CoachUndoReason, CoachUndoResult, CoachUndoSelection, CoachWriteEntryInput,
        NotebookEntryKind, NotebookError, NotebookStore, MAX_COACH_GAME_CHANGES_PER_TURN,
        MAX_COACH_GAME_CONTENTS,
    },
    personal_bridge::{
        tests::FakeBridge, BridgeFailure, PersonalToolBridge, PersonalToolCall,
        PersonalToolErrorCode, PersonalToolOutcome,
    },
};
use crate::{
    db::{
        coach_game_details::{DetailsChange, DetailsOutcome, PreparedDetails},
        coach_game_write::{
            prepare_write, CoachGameRef, GameForEdit, GameLocation, PreparedWrite, ReadOutcome,
            ReadRefusal, RestoreOutcome, RestoreTarget,
        },
        coach_repertoire::FileChapters,
        encoding::{encode_comment, encode_move, VARIATION_END_MARKER, VARIATION_START_MARKER},
        linked_collections::CollectionEnd,
    },
    error::Error,
    infra::path_authority::{
        AppDataDir, DatabaseHandle, FileWorkspaceHandle, FileWorkspaceHandleKind, PathRef,
    },
};

const TURN: &str = "turn-1";
const SOURCE: &str = "database:games.db3";
const COLLECTION: uuid::Uuid = uuid::Uuid::from_u128(7);

fn collection_file() -> FileWorkspaceHandle {
    FileWorkspaceHandle::new(PathRef { id: "club".into() })
}

/// How the store's next commit or restore answers.
#[derive(Clone, Copy, PartialEq)]
enum Answer {
    Normal,
    Stale,
    Uncertain,
    Fails,
}

/// One plain game in memory; a commit installs the prepared moves under the stamp check.
pub(super) struct MemoryGames {
    database: DatabaseHandle,
    moves: Mutex<Vec<u8>>,
    commit: Mutex<Answer>,
    restore: Mutex<Answer>,
    changed: Mutex<usize>,
    /// The database is a linked collection's with this many games.
    linked: Mutex<Option<i32>>,
    /// The PGN texts `create` took.
    created: Mutex<Vec<String>>,
    targets: Mutex<Vec<RestoreTarget>>,
    /// Takes the open record away during the write, so it cannot be completed.
    loses_record: Mutex<Option<Arc<NotebookStore>>>,
    /// Reads during the write whether the open record offers its undo.
    watches: Mutex<Option<Arc<NotebookStore>>>,
    offered_during_write: Mutex<Option<bool>>,
    /// What `chapters` reads.
    chapters: Mutex<FileChapters>,
    /// The text a file's game reads as; a file game reads as the database game without it.
    file_text: Mutex<Option<String>>,
    /// An appended chapter's stamp is not told back.
    chapter_stamp_unknown: Mutex<bool>,
    /// `chapters` fails with this.
    chapters_fail: Mutex<Option<fn() -> Error>>,
    /// A file's game reads as this instead.
    file_read: Mutex<Option<fn() -> ReadOutcome>>,
    /// Where `changed` was told a game changed.
    changed_at: Mutex<Vec<GameLocation>>,
}

impl MemoryGames {
    pub(super) fn new(moves: Vec<u8>) -> Arc<Self> {
        Arc::new(Self {
            database: database(),
            moves: Mutex::new(moves),
            commit: Mutex::new(Answer::Normal),
            restore: Mutex::new(Answer::Normal),
            changed: Mutex::new(0),
            linked: Mutex::new(None),
            created: Mutex::new(Vec::new()),
            targets: Mutex::new(Vec::new()),
            loses_record: Mutex::new(None),
            watches: Mutex::new(None),
            offered_during_write: Mutex::new(None),
            chapters: Mutex::new(FileChapters::default()),
            file_text: Mutex::new(None),
            chapter_stamp_unknown: Mutex::new(false),
            chapters_fail: Mutex::new(None),
            file_read: Mutex::new(None),
            changed_at: Mutex::new(Vec::new()),
        })
    }

    fn game(&self) -> GameForEdit {
        GameForEdit::plain_for_test(self.database.clone(), 7, self.moves.lock().unwrap().clone())
    }

    pub(super) fn moves(&self) -> Vec<u8> {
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
        game: CoachGameRef,
        _token: &CancellationToken,
    ) -> Result<ReadOutcome, Error> {
        if let (CoachGameRef::File { .. }, Some(read)) = (&game, *self.file_read.lock().unwrap()) {
            return Ok(read());
        }
        let text = self.file_text.lock().unwrap().clone();
        Ok(ReadOutcome::Found(Box::new(match (game, text) {
            (CoachGameRef::File { file, ordinal }, Some(text)) => {
                GameForEdit::file_for_test(file, ordinal, &text)
            }
            _ => self.game(),
        })))
    }

    /// Any change adds one comment, so the write shows and the main line stays; White named "bad" is out of bounds.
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
        encode_comment("details", &mut moves);
        let mut write = prepare_write(game, moves, token)?.expect("a write");
        // As for a plain database: only the write tells the stamp.
        write.written_stamp = String::new();
        Ok(DetailsOutcome::Prepared(Box::new(PreparedDetails {
            write,
            previous: game.previous.clone(),
        })))
    }

    async fn collection_end(
        &self,
        _database: &DatabaseHandle,
        _token: &CancellationToken,
    ) -> Result<Option<CollectionEnd>, Error> {
        let games = *self.linked.lock().unwrap();
        Ok(games.map(|games| CollectionEnd {
            collection: COLLECTION,
            file: collection_file(),
            ordinal: games,
            revision: "r".into(),
        }))
    }

    async fn create(
        &self,
        place: &NewGamePlace,
        pgn: String,
        _token: &CancellationToken,
    ) -> Result<CreatedGame, Error> {
        match *self.commit.lock().unwrap() {
            Answer::Fails => return Err(Error::Conflict("disk".into())),
            Answer::Uncertain => {
                return Err(Error::CommittedDurabilityUncertain(
                    crate::error::DurabilityStage::PgnEdit,
                ))
            }
            Answer::Stale => return Err(Error::StaleGame),
            Answer::Normal => {}
        }
        let (location, stamp) = match place {
            NewGamePlace::Database { database, .. } => (
                GameLocation::Plain {
                    database: database.clone(),
                    game_id: 12,
                },
                self.game().stamp,
            ),
            NewGamePlace::Collection(end) => (
                GameLocation::File {
                    file: end.file.clone(),
                    ordinal: end.ordinal,
                },
                crate::pgn::game_stamp(pgn.as_bytes()),
            ),
            NewGamePlace::File { file, ordinal, .. } => (
                GameLocation::File {
                    file: file.clone(),
                    ordinal: *ordinal,
                },
                crate::pgn::game_stamp(pgn.as_bytes()),
            ),
        };
        self.created.lock().unwrap().push(pgn);
        self.lose_record().await;
        let unknown = matches!(place, NewGamePlace::File { .. })
            && *self.chapter_stamp_unknown.lock().unwrap();
        Ok(CreatedGame {
            // A collection's index could not tell the id.
            game_id: match &location {
                GameLocation::Plain { game_id, .. } => Some(*game_id),
                _ => None,
            },
            location,
            stamp: (!unknown).then_some(stamp),
        })
    }

    async fn chapters(
        &self,
        _file: &FileWorkspaceHandle,
        _token: &CancellationToken,
    ) -> Result<FileChapters, Error> {
        if let Some(fail) = *self.chapters_fail.lock().unwrap() {
            return Err(fail());
        }
        Ok(self.chapters.lock().unwrap().clone())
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
        // A file's game is written as text.
        let mut file_text = self.file_text.lock().unwrap();
        if let Some(text) = file_text.as_mut() {
            if crate::pgn::game_stamp(text.as_bytes()) == write.expected_stamp {
                *text = String::from_utf8(write.content().to_vec()).unwrap();
                *self.moves.lock().unwrap() = write.content().to_vec();
                return Ok(crate::pgn::game_stamp(write.content()));
            }
        }
        drop(file_text);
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
        if let RestoreTarget::Chapter { file, ordinal } = &target {
            // The chapters as they were appended.
            let appended: Vec<String> = self
                .created
                .lock()
                .unwrap()
                .iter()
                .map(|pgn| crate::pgn::game_stamp(pgn.as_bytes()))
                .collect();
            let location = GameLocation::File {
                file: file.clone(),
                ordinal: *ordinal,
            };
            self.targets.lock().unwrap().push(target);
            if !previous_stamp.is_empty() || !appended.iter().any(|stamp| stamp == written_stamp) {
                return Ok(RestoreOutcome::Changed);
            }
            if appended.last().map(String::as_str) != Some(written_stamp) {
                return Ok(RestoreOutcome::NotLast);
            }
            return Ok(RestoreOutcome::Restored { location });
        }
        if let RestoreTarget::File { file, ordinal } = &target {
            let mut file_text = self.file_text.lock().unwrap();
            if let Some(text) = file_text.as_mut() {
                let current = crate::pgn::game_stamp(text.as_bytes());
                let location = GameLocation::File {
                    file: file.clone(),
                    ordinal: *ordinal,
                };
                self.targets.lock().unwrap().push(target.clone());
                if current == previous_stamp {
                    return Ok(RestoreOutcome::AlreadyRestored);
                }
                if current != written_stamp {
                    return Ok(RestoreOutcome::Changed);
                }
                *text = String::from_utf8(previous).unwrap();
                return Ok(RestoreOutcome::Restored { location });
            }
        }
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

    fn changed(&self, location: &GameLocation) {
        *self.changed.lock().unwrap() += 1;
        self.changed_at.lock().unwrap().push(location.clone());
    }

    async fn rename_folder(
        &self,
        _workspace: &FileWorkspaceHandle,
        _folder: &FileWorkspaceHandle,
        _from: &str,
        _to: &str,
    ) -> Result<crate::file_workspace::FolderRename, Error> {
        Err(Error::InvalidInput("no folders here".into()))
    }

    fn folder_renamed(&self, _workspace: &FileWorkspaceHandle) {}
}

/// A window with `busy` games open with unsaved changes; `other` answers every other call.
struct Window {
    busy: Vec<BusyGameInput>,
    other: Option<Arc<dyn PersonalToolBridge>>,
}

impl Window {
    fn with(busy: &[BusyGameInput]) -> Self {
        Self {
            busy: busy.to_vec(),
            other: None,
        }
    }
}

#[async_trait]
impl PersonalToolBridge for Window {
    async fn ask(
        &self,
        call: PersonalToolCall,
        token: &CancellationToken,
    ) -> Result<PersonalToolOutcome, BridgeFailure> {
        match (call, &self.other) {
            (PersonalToolCall::BusyGames, _) => Ok(PersonalToolOutcome::BusyGames {
                games: self.busy.clone(),
            }),
            (call, Some(other)) => other.ask(call, token).await,
            _ => Err(BridgeFailure::Unavailable),
        }
    }
}

pub(super) fn database() -> DatabaseHandle {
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
pub(super) fn e4_e5() -> Vec<u8> {
    encoded(&["e4", "e5"])
}

/// Main-line moves in SAN as a stored move stream.
pub(super) fn encoded(line: &[&str]) -> Vec<u8> {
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
            window: Some(&Window::with(busy)),
            expected_line: None,
            expected_stamp: None,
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

/// A rewritten label before a variation comes back with one undo, the comments of its moves too.
#[tokio::test]
async fn undo_restores_the_comment_before_a_variation() {
    let (notebook, files, _dir) = stores();
    // 1. e4 e5 ({spez. Vorb} 1... c5 {[%crpause] sharp})
    let mut original = e4_e5();
    let c5 = encoded(&["e4", "c5"])[1..].to_vec();
    original.push(VARIATION_START_MARKER);
    encode_comment("spez. Vorb", &mut original);
    original.extend(c5);
    encode_comment("[%crpause] sharp", &mut original);
    original.push(VARIATION_END_MARKER);
    let games = MemoryGames::new(original.clone());
    let label = [CommentOperation::SetCommentBefore {
        at: MoveRef {
            move_number: 1,
            side: Color::Black,
            san: "e5".into(),
            line: vec!["c5".into()],
        },
        text: Some("Specific preparation:".into()),
    }];
    let outcome = write(&games, &notebook, &label, &[]).await;
    assert!(
        matches!(outcome, GameWriteOutcome::Written { .. }),
        "{outcome:?}"
    );
    assert_ne!(games.moves(), original);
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
    assert_eq!(undone.undone(), 1);
    assert_eq!(games.moves(), original);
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
    // Without the game's source the change cannot be undone now: failed, so it is tried again.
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
        outcome.items[0].result,
        CoachUndoResult::Failed(CoachUndoFailure::SourceUnavailable)
    );
}

async fn undo_selected(
    games: &MemoryGames,
    notebook: &Arc<NotebookStore>,
    files: &MaterialFileStore,
    selection: CoachUndoSelection,
) -> Result<CoachUndoOutcome, NotebookError> {
    undo_everywhere(
        notebook,
        files,
        Some(games),
        &sources(),
        selection,
        &CancellationToken::new(),
    )
    .await
}

/// A note the Coach writes in `turn`; the change's id.
async fn note_in_turn(notebook: &Arc<NotebookStore>, turn: &str, title: &str) -> String {
    notebook
        .coach_write_entry(CoachWriteEntryInput {
            turn_id: turn.into(),
            kind: NotebookEntryKind::Note,
            title: title.into(),
            body: "Body".into(),
            ..CoachWriteEntryInput::default()
        })
        .await
        .unwrap();
    let changes = notebook
        .list_coach_changes(Some(turn.into()))
        .await
        .unwrap();
    changes[0].id.clone()
}

/// The last answer whose game changed since is reported as such; an older answer is named, with
/// its ids, and stays.
#[tokio::test]
async fn the_last_answer_that_was_overtaken_is_never_passed_over_for_an_older_one() {
    let (notebook, files, _dir) = stores();
    let games = MemoryGames::new(e4_e5());
    let older = note_in_turn(&notebook, "turn-0", "Principle").await;
    let outcome = write(&games, &notebook, &comment("Centre."), &[]).await;
    assert!(
        matches!(outcome, GameWriteOutcome::Written { .. }),
        "{outcome:?}"
    );
    crate::db::encoding::encode_comment("the player's", &mut games.moves.lock().unwrap());

    let last = CoachUndoSelection::LastAnswer {
        current_turn_id: "turn-2".into(),
    };
    for _ in 0..2 {
        let outcome = undo_selected(&games, &notebook, &files, last.clone())
            .await
            .unwrap();
        assert_eq!(outcome.answer.unwrap().turn_id, TURN);
        assert_eq!(outcome.items.len(), 1);
        assert_eq!(
            outcome.items[0].result,
            CoachUndoResult::Skipped(CoachUndoReason::ChangedSince)
        );
        let earlier = outcome.earlier.unwrap();
        assert_eq!(earlier.changes.len(), 1);
        assert_eq!(earlier.changes[0].id, older);
        assert_eq!(earlier.changes[0].entry_title, "Principle");
    }
    let named = CoachUndoSelection::Ids(vec![older]);
    let outcome = undo_selected(&games, &notebook, &files, named)
        .await
        .unwrap();
    assert_eq!(outcome.undone(), 1, "the older one is undone by its id");
}

#[tokio::test]
async fn an_earlier_change_of_a_game_or_an_added_chapter_names_the_later_one() {
    let (notebook, files, _dir) = stores();
    let games = MemoryGames::new(e4_e5());
    let mut written = Vec::new();
    for text in ["Centre.", "The centre, again."] {
        let GameWriteOutcome::Written { change_id, .. } =
            write(&games, &notebook, &comment(text), &[]).await
        else {
            panic!("not written");
        };
        written.push(change_id);
    }
    let chapters = FileWorkspaceHandle::new(PathRef { id: "file".into() });
    for (ordinal, pgn) in [(1, "1. e4 c6 *"), (2, "1. e4 c6 2. d4 *")] {
        let created = create_stored_game(
            &*games,
            &notebook,
            GameCreation {
                turn_id: TURN,
                place: NewGamePlace::File {
                    file: chapters.clone(),
                    ordinal,
                    revision: "r".into(),
                },
                title: "Chapter".into(),
                pgn: pgn.into(),
                window: Some(&Window::with(&[])),
            },
            &CancellationToken::new(),
        )
        .await
        .unwrap();
        let GameCreateOutcome::Created { change_id, .. } = created else {
            panic!("{created:?}");
        };
        written.push(change_id);
    }
    for (first, later) in [(0, 1), (2, 3)] {
        let named = CoachUndoSelection::Ids(vec![written[first].clone()]);
        let outcome = undo_selected(&games, &notebook, &files, named)
            .await
            .unwrap();
        assert_eq!(
            outcome.items[0].result,
            CoachUndoResult::Skipped(CoachUndoReason::LaterCoachChange(written[later].clone()))
        );
        assert_eq!(outcome.earlier, None, "named changes offer no other answer");
    }
    let reason = |change: usize| {
        let named = CoachUndoSelection::Ids(vec![written[change].clone()]);
        let undo = undo_selected(&games, &notebook, &files, named);
        async move { undo.await.unwrap().items.remove(0).result }
    };
    let changed_since = CoachUndoResult::Skipped(CoachUndoReason::ChangedSince);
    // The player edits the first chapter: the later one is not what stands in the way.
    games.created.lock().unwrap()[0] = "1. e4 c6 2. Nc3 *".into();
    assert_eq!(reason(2).await, changed_since);
    // The later write is undone, then the player changes the game: only live changes are named,
    // and none of another game.
    assert_eq!(reason(1).await, CoachUndoResult::Undone);
    crate::db::encoding::encode_comment("the player's", &mut games.moves.lock().unwrap());
    assert_eq!(reason(0).await, changed_since);
}

/// One answer wrote a game twice and the player changed it after: the later write says so, and
/// the earlier one names the later one, whose own reason stands beside it.
#[tokio::test]
async fn a_game_written_twice_and_changed_after_keeps_both_writes_with_their_reasons() {
    let (notebook, files, _dir) = stores();
    let games = MemoryGames::new(e4_e5());
    for text in ["Centre.", "The centre, again."] {
        write(&games, &notebook, &comment(text), &[]).await;
    }
    crate::db::encoding::encode_comment("the player's", &mut games.moves.lock().unwrap());
    let turn = CoachUndoSelection::Turn(TURN.into());
    let outcome = undo_selected(&games, &notebook, &files, turn)
        .await
        .unwrap();
    let changed_since = CoachUndoResult::Skipped(CoachUndoReason::ChangedSince);
    assert_eq!(outcome.items[0].result, changed_since);
    let later = CoachUndoReason::LaterCoachChange(outcome.items[0].change_id.clone());
    assert_eq!(outcome.items[1].result, CoachUndoResult::Skipped(later));
}

/// An older answer with nothing left to undo is no help: the next one that has is named, also
/// beside a failed or partial undo, and then with only what can still be undone.
#[tokio::test]
async fn the_earlier_answer_named_is_one_that_can_be_undone() {
    let (notebook, files, _dir) = stores();
    let games = MemoryGames::new(e4_e5());
    let kept = note_in_turn(&notebook, "turn-a", "Kept").await;
    for turn in ["turn-a", "turn-b"] {
        note_in_turn(&notebook, turn, "Archived").await;
        let changes = notebook
            .list_coach_changes(Some(turn.into()))
            .await
            .unwrap();
        notebook
            .set_entry_archived(changes[0].entry_id.clone(), true)
            .await
            .unwrap();
    }
    note_in_turn(&notebook, TURN, "Newest").await;
    write(&games, &notebook, &comment("Centre."), &[]).await;
    *games.restore.lock().unwrap() = Answer::Fails;
    let last = CoachUndoSelection::LastAnswer {
        current_turn_id: "turn-2".into(),
    };
    let outcome = undo_selected(&games, &notebook, &files, last)
        .await
        .unwrap();
    assert_eq!((outcome.undone(), outcome.failed()), (1, 1));
    let earlier = outcome.earlier.unwrap().changes;
    let ids: Vec<_> = earlier.iter().map(|change| &change.id).collect();
    assert_eq!(ids, [&kept]);
}

/// A notebook that fails after a game was restored: the restore is reported, the rest is not
/// reached. A failure before anything was undone stays an error.
#[tokio::test]
async fn an_error_after_a_restore_reports_the_restore() {
    let (notebook, files, dir) = stores();
    let games = MemoryGames::new(e4_e5());
    // Newest first: a game, a note whose record is corrupt, the game's earlier write.
    write(&games, &notebook, &comment("First."), &[]).await;
    let first_write = games.moves();
    let note = note_in_turn(&notebook, TURN, "Note").await;
    let outcome = write(&games, &notebook, &comment("Centre."), &[]).await;
    assert!(
        matches!(outcome, GameWriteOutcome::Written { .. }),
        "{outcome:?}"
    );
    rusqlite::Connection::open(dir.path().join("coach").join("notebook.db3"))
        .unwrap()
        .execute(
            "UPDATE CoachChanges SET Action = 'changed' WHERE Id = ?1",
            [&note],
        )
        .unwrap();
    let turn = CoachUndoSelection::Turn(TURN.into());
    let mut ids = vec!["missing-change".to_owned(), note.clone()];
    ids.extend(
        notebook
            .list_coach_changes(Some(TURN.into()))
            .await
            .unwrap()
            .into_iter()
            .filter(|change| change.id != note)
            .map(|change| change.id),
    );
    let outcome = undo_selected(&games, &notebook, &files, CoachUndoSelection::Ids(ids))
        .await
        .unwrap();
    assert_eq!(outcome.stopped, Some(NotebookError::Storage));
    assert!(outcome.items.iter().any(|item| {
        item.change_id == "missing-change"
            && item.result == CoachUndoResult::Skipped(CoachUndoReason::UnknownChange)
    }));
    assert_eq!(outcome.turn_result().err(), Some(NotebookError::Storage));
    assert_eq!((outcome.undone(), outcome.failed()), (1, 2));
    assert!(outcome.items.iter().any(|item| {
        item.change_id == note
            && item.result == CoachUndoResult::Failed(CoachUndoFailure::NotReached)
    }));
    assert_eq!(games.moves(), first_write);
    assert_eq!(
        undo_selected(&games, &notebook, &files, turn).await,
        Err(NotebookError::Storage)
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
    assert_eq!(outcome, GameWriteOutcome::Blocked(WriteBlock::Unsaved));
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
            window: Some(&Window::with(&[])),
            expected_line: None,
            expected_stamp: None,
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

/// The list of the turn's start says nothing about an edit made since: the window is asked right
/// before the write, and a window that cannot tell stops it.
#[tokio::test]
async fn a_game_is_written_only_while_the_window_says_it_has_no_unsaved_changes() {
    let (notebook, _files, _dir) = stores();
    let games = MemoryGames::new(e4_e5());
    let edit = GameEdit::Comments(comment("Asked first."));
    let write_with = |window: Option<Arc<FakeBridge>>| {
        let (games, notebook, edit) = (&games, &notebook, &edit);
        async move {
            write_stored_game(
                &**games,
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
                    window: window
                        .as_deref()
                        .map(|window| window as &dyn PersonalToolBridge),
                    expected_line: None,
                    expected_stamp: None,
                },
                &CancellationToken::new(),
            )
            .await
        }
    };
    let window = |answer| {
        Some(Arc::new(FakeBridge {
            answer,
            asked: Mutex::default(),
        }))
    };
    let busy = |game_id| {
        Ok(PersonalToolOutcome::BusyGames {
            games: vec![BusyGameInput::Database {
                database: database(),
                game_id,
            }],
        })
    };
    let outcome = write_with(window(busy(7))).await.unwrap();
    assert_eq!(outcome, GameWriteOutcome::Blocked(WriteBlock::Unsaved));
    assert!(WriteBlock::Unsaved.text().contains("unsaved changes"));
    let too_many = Ok(PersonalToolOutcome::Error {
        code: PersonalToolErrorCode::Unavailable,
    });
    for silent in [
        window(Err(BridgeFailure::TooSlow)),
        window(Err(BridgeFailure::Lost)),
        window(too_many),
        None,
    ] {
        let outcome = write_with(silent).await;
        assert!(
            matches!(outcome, Err(GameWriteFailure::OpenGamesUnknown)),
            "{outcome:?}"
        );
    }
    let cancelled = write_with(window(Err(BridgeFailure::Cancelled))).await;
    assert!(matches!(cancelled, Err(GameWriteFailure::Cancelled)));
    assert_eq!(games.moves(), e4_e5());
    assert!(notebook
        .list_coach_changes(Some(TURN.into()))
        .await
        .unwrap()
        .is_empty());

    let other_game_open = window(busy(8)).unwrap();
    let outcome = write_with(Some(Arc::clone(&other_game_open)))
        .await
        .unwrap();
    assert!(
        matches!(outcome, GameWriteOutcome::Written { .. }),
        "{outcome:?}"
    );
    assert_eq!(
        *other_game_open.asked.lock().unwrap(),
        [PersonalToolCall::BusyGames]
    );
}

#[test]
fn a_window_names_no_more_busy_games_than_the_bound() {
    let named = |count| PersonalToolOutcome::BusyGames {
        games: vec![
            BusyGameInput::Database {
                database: database(),
                game_id: 7,
            };
            count
        ],
    };
    assert!(named(MAX_BUSY_GAMES).fits());
    assert!(!named(MAX_BUSY_GAMES + 1).fits());
}

#[test]
fn the_write_tools_are_offered_only_while_the_player_allows_it() {
    use super::{
        game_comment_tools::{tool_specs, WRITE_GAME_COMMENTS},
        game_detail_tools::{CREATE_GAME, WRITE_GAME_DETAILS},
        repertoire_tools::{CREATE_REPERTOIRE, READ_REPERTOIRE, TRAIN_ONE_MOVE, WRITE_REPERTOIRE},
    };
    let names = |writes| -> Vec<&str> { tool_specs(writes).iter().map(|spec| spec.name).collect() };
    assert!(super::prompt::PERSONAL_COACH_SYSTEM_PROMPT.contains(TRAIN_ONE_MOVE));
    assert!(super::prompt::PERSONAL_COACH_SYSTEM_PROMPT.contains(super::job_tools::START_JOB));
    // Reading the repertoire files writes nothing.
    assert_eq!(names(false), [READ_REPERTOIRE]);
    assert_eq!(
        names(true),
        [
            READ_REPERTOIRE,
            WRITE_GAME_COMMENTS,
            WRITE_GAME_DETAILS,
            CREATE_GAME,
            WRITE_REPERTOIRE,
            CREATE_REPERTOIRE,
            TRAIN_ONE_MOVE,
            super::folder_tools::RENAME_FOLDER,
            super::job_tools::START_JOB,
            super::job_tools::JOB_STATUS,
            super::job_tools::CONTROL_JOB,
        ]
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
                .unwrap()
                .id(),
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
    assert_eq!(outcome, GameWriteOutcome::Blocked(WriteBlock::Unsaved));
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
    create_beside(games, notebook, pgn, &[]).await
}

async fn create_beside(
    games: &MemoryGames,
    notebook: &Arc<NotebookStore>,
    pgn: &str,
    busy: &[BusyGameInput],
) -> GameCreateOutcome {
    create_stored_game(
        games,
        notebook,
        GameCreation {
            turn_id: TURN,
            place: NewGamePlace::Database {
                database: database(),
                source_key: SOURCE.into(),
            },
            title: "Anna – Ben".into(),
            pgn: pgn.into(),
            window: Some(&Window::with(busy)),
        },
        &CancellationToken::new(),
    )
    .await
    .unwrap()
}

/// A new game in a plain database touches no open tab, so no window has to answer for it.
#[tokio::test]
async fn a_game_is_created_in_a_plain_database_without_a_window() {
    let (notebook, _files, _dir) = stores();
    let games = MemoryGames::new(e4_e5());
    let creation = |games: &Arc<MemoryGames>| {
        let games = Arc::clone(games);
        let notebook = Arc::clone(&notebook);
        async move {
            create_stored_game(
                &*games,
                &notebook,
                GameCreation {
                    turn_id: TURN,
                    place: NewGamePlace::Database {
                        database: database(),
                        source_key: SOURCE.into(),
                    },
                    title: "Anna – Ben".into(),
                    pgn: "1. e4 *".into(),
                    window: None,
                },
                &CancellationToken::new(),
            )
            .await
        }
    };
    // A linked collection's file may be open: without an answer it takes no game.
    *games.linked.lock().unwrap() = Some(3);
    let linked = creation(&games).await;
    assert!(
        matches!(linked, Err(GameWriteFailure::OpenGamesUnknown)),
        "{linked:?}"
    );
    *games.linked.lock().unwrap() = None;
    let plain = creation(&games).await;
    assert!(
        matches!(plain, Ok(GameCreateOutcome::Created { .. })),
        "{plain:?}"
    );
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
                game_id: Some(12),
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
    *games.commit.lock().unwrap() = Answer::Stale;
    let stale = create(&games, &notebook, "1. e4 *").await;
    assert!(
        matches!(&stale, GameCreateOutcome::Refused(reason) if reason.contains("file changed")),
        "{stale:?}"
    );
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

/// A linked collection's games live in its PGN file: a new one is refused while a tab of it has
/// unsaved work, is added at its end, and an earlier one names the later one that stands in its
/// undo's way.
#[tokio::test]
async fn a_game_created_in_a_linked_collection_goes_to_the_end_of_its_file() {
    let (notebook, files, _dir) = stores();
    let games = MemoryGames::new(e4_e5());
    *games.linked.lock().unwrap() = Some(3);
    let busy = [BusyGameInput::File {
        file: collection_file(),
        game_number: 0,
        stamp: None,
    }];
    let outcome = create_beside(&games, &notebook, "1. e4 *", &busy).await;
    assert!(
        matches!(&outcome, GameCreateOutcome::Refused(reason) if reason.contains("unsaved")),
        "{outcome:?}"
    );
    assert!(games.created.lock().unwrap().is_empty());

    let mut written = Vec::new();
    for (count, pgn) in [(3, "1. e4 *"), (4, "1. d4 *")] {
        *games.linked.lock().unwrap() = Some(count);
        let outcome = create(&games, &notebook, pgn).await;
        let GameCreateOutcome::Created {
            change_id,
            undoable: true,
            ..
        } = outcome
        else {
            panic!("{outcome:?}");
        };
        written.push(change_id);
    }
    assert!(matches!(
        games.changed_at.lock().unwrap()[0],
        GameLocation::File { ordinal: 3, .. }
    ));
    let changes = notebook
        .list_coach_changes(Some(TURN.into()))
        .await
        .unwrap();
    assert!(changes
        .iter()
        .all(|change| change.entry_kind == CoachChangeKind::Game));
    let first = CoachUndoSelection::Ids(vec![written[0].clone()]);
    let outcome = undo_selected(&games, &notebook, &files, first)
        .await
        .unwrap();
    assert_eq!(
        outcome.items[0].result,
        CoachUndoResult::Skipped(CoachUndoReason::LaterCoachChange(written[1].clone()))
    );

    // Added or not: open views of the file look again.
    *games.commit.lock().unwrap() = Answer::Uncertain;
    let told = games.changed();
    assert_eq!(
        create(&games, &notebook, "1. c4 *").await,
        GameCreateOutcome::Unconfirmed
    );
    assert_eq!(games.changed(), told + 1);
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
        .unwrap()
        .entry;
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
        game_comment_edit::mainline_uci,
        game_comment_tools::{BoardStoredGameInput, CommentWriteTools, WRITE_GAME_COMMENTS},
        game_detail_tools::{CREATE_GAME, MAX_DETAILS_PER_CALL, WRITE_GAME_DETAILS},
        game_note_game::stored_line_key,
        game_note_tools::tests::{
            add_twin, note_former_id, notebook, parse_result, review_id, reviewed_cache, RULES,
        },
        personal_databases::{
            tests::{game as library_game, Fake},
            validate_lookup, LookupDatabaseInput, LookupList, PersonalLookupInput,
        },
        personal_game_links::{new_resolved_turn_games, snapshot_resolved_games},
        review_cache::ReviewCache,
        tool_result::{next_offset, MAX_TOOL_RESULT_BYTES},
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

    /// The key the renderer sends for a board showing `moves` from the standard start.
    fn line_key(moves: &[u8]) -> String {
        stored_line_key("", &mainline_uci(moves, &Chess::default()).unwrap()).unwrap()
    }

    async fn setup(moves: Vec<u8>) -> Setup {
        let board_key = line_key(&moves);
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
                mainline_key: board_key,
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
                Some(Arc::new(Window::with(&[]))),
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

    /// Answers the first question with no busy game and the later ones with `later`.
    struct ChangesMind {
        later: Result<PersonalToolOutcome, BridgeFailure>,
        asked: Mutex<usize>,
    }

    #[async_trait]
    impl PersonalToolBridge for ChangesMind {
        async fn ask(
            &self,
            call: PersonalToolCall,
            _token: &CancellationToken,
        ) -> Result<PersonalToolOutcome, BridgeFailure> {
            assert_eq!(call, PersonalToolCall::BusyGames);
            let mut asked = self.asked.lock().unwrap();
            *asked += 1;
            if *asked == 1 {
                return Ok(PersonalToolOutcome::BusyGames { games: Vec::new() });
            }
            self.later.clone()
        }
    }

    /// Three writes of one call in such a window: the outcomes, and how often it was asked.
    async fn three_writes(later: Result<PersonalToolOutcome, BridgeFailure>) -> (Value, usize) {
        let s = setup(reviewed_moves()).await;
        let window = Arc::new(ChangesMind {
            later,
            asked: Mutex::new(0),
        });
        let mut tools = s.tools(true, true);
        tools.bridge = Some(window.clone());
        let games = ["First.", "Second.", "Third."].map(|text| on_e4("board", text));
        let answer = call(&tools, json!({ "games": games })).await;
        let asked = *window.asked.lock().unwrap();
        (answer["games"].clone(), asked)
    }

    #[tokio::test]
    async fn the_window_is_asked_again_before_each_game_of_a_call() {
        let (games, asked) = three_writes(Ok(PersonalToolOutcome::BusyGames {
            games: vec![BusyGameInput::Database {
                database: database(),
                game_id: 7,
            }],
        }))
        .await;
        assert_eq!(games[0]["outcome"], "written", "{games}");
        for later in [&games[1], &games[2]] {
            assert_eq!(later["outcome"], "refused", "{games}");
            assert!(later.to_string().contains("unsaved changes"), "{games}");
        }
        assert_eq!(asked, 3);
    }

    /// A window that hangs holds up one game, not every game of the call.
    #[tokio::test]
    async fn a_window_that_stops_answering_ends_the_call() {
        let (games, asked) = three_writes(Err(BridgeFailure::TooSlow)).await;
        assert_eq!(games[0]["outcome"], "written", "{games}");
        assert_eq!(games[1]["outcome"], "notAttempted", "{games}");
        assert!(games.to_string().contains("could not tell"), "{games}");
        assert_eq!(games[2]["outcome"], "notAttempted", "{games}");
        assert_eq!(asked, 2);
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

    /// f-20261224-64: the reason of the last game stands in the answer beside long comments.
    #[tokio::test]
    async fn a_refused_last_game_keeps_its_reason_beside_long_comments() {
        let s = setup(reviewed_moves()).await;
        let long = |letter: &str| {
            let comments: Vec<Value> =
                [("white", "e4", 1), ("black", "e5", 1), ("white", "Nf3", 2)]
                    .iter()
                    .map(|(side, san, number)| {
                        json!({ "move_number": number, "side": side, "move": san,
                            "coach_comment": letter.repeat(1_900) })
                    })
                    .collect();
            json!({ "game": "board", "comments": comments })
        };
        let result = call(
            &s.tools(true, true),
            json!({ "games": [long("a"), long("b"), long("c"), long("d"),
                              on_e4("nothing-has-this-name", "X.")] }),
        )
        .await;
        let games = result["games"].as_array().unwrap();
        assert_eq!(games.len(), 5, "{result}");
        assert!(
            games[..4].iter().all(|game| game["change_id"].is_string()),
            "{result}"
        );
        assert!(games[0]["now"].is_array(), "{result}");
        assert!(games[3]["now"].is_string(), "{result}");
        assert_eq!(games[4]["outcome"], "refused");
        assert!(games[4]["reason"].is_string(), "{result}");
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
        // The comment before the variation is written and read back apart from the one after its
        // first move, which stays.
        let label = call(
            &s.tools(true, true),
            json!({ "games": [{ "game": "board", "comments": [
                { "move_number": 1, "side": "black", "move": "e5", "line": ["c5"],
                  "comment_before": "Specific preparation:" }
            ] }] }),
        )
        .await;
        assert_eq!(
            label["games"][0]["now"],
            json!([{ "at": "1... e5", "line": ["c5"], "line_continues": "Nf3",
                     "comment_before": "Specific preparation:", "player_comment": "",
                     "coach_comment": "Sharper.", "symbols": [], "variations": [] }]),
            "{label}"
        );
        let unlabelled = call(
            &s.tools(true, true),
            json!({ "games": [{ "game": "board", "comments": [
                { "move_number": 1, "side": "black", "move": "e5", "line": ["c5"],
                  "comment_before": "" }
            ] }] }),
        )
        .await;
        assert_eq!(
            unlabelled["games"][0]["now"][0]["comment_before"], "",
            "{unlabelled}"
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
        // A comment before a new variation holds the player's words: only a dictated line has one.
        let own = call(
            &s.tools(true, true),
            variation(
                "add",
                json!([]),
                json!({ "moves": ["e6"], "comment_before": "Solid:" }),
            ),
        )
        .await;
        assert_eq!(own["games"][0]["outcome"], "refused", "{own}");
        assert!(own.to_string().contains("by_player true"), "{own}");
        // Nor does an action that would drop it: only a new variation takes one.
        for (action, moves) in [("continue", json!(["d4"])), ("delete", json!([]))] {
            let dropped = call(
                &s.tools(true, true),
                variation(
                    action,
                    json!(["c5", "Nf3"]),
                    json!({ "moves": moves, "comment_before": "Solid:", "by_player": true }),
                ),
            )
            .await;
            assert_eq!(dropped["games"][0]["outcome"], "refused", "{dropped}");
            assert!(
                dropped.to_string().contains("needs action add"),
                "{dropped}"
            );
        }
        // A move that starts no variation has no comment before it, and the answer says where to
        // write instead.
        let not_first = call(
            &s.tools(true, true),
            json!({ "games": [{ "game": "board", "comments": [
                { "move_number": 1, "side": "black", "move": "e5", "line": ["c5", "Nf3"],
                  "comment_before": "Solid:" }
            ] }] }),
        )
        .await;
        assert_eq!(not_first["games"][0]["outcome"], "refused", "{not_first}");
        assert!(
            not_first.to_string().contains("does not start a variation"),
            "{not_first}"
        );
        let dictated = call(
            &s.tools(true, true),
            variation(
                "add",
                json!([]),
                json!({ "moves": ["e6"], "comment_before": "Solid:", "by_player": true }),
            ),
        )
        .await;
        assert_eq!(dictated["games"][0]["outcome"], "written", "{dictated}");
        let relabelled = call(
            &s.tools(true, true),
            json!({ "games": [{ "game": "board", "comments": [
                { "move_number": 1, "side": "black", "move": "e5", "line": ["e6"],
                  "comment_before": "Solid:" }
            ] }] }),
        )
        .await;
        assert_eq!(
            relabelled["games"][0]["outcome"], "unchanged",
            "{relabelled}"
        );
        call(
            &s.tools(true, true),
            variation("delete", json!(["e6"]), json!({})),
        )
        .await;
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

    /// f-20261229-02: after a sync download the board's number can name another game.
    #[tokio::test]
    async fn a_board_whose_row_holds_other_moves_is_not_written() {
        for (stored, shown) in [
            (e4_e5(), reviewed_moves()),
            (encoded(&["d4", "d5"]), e4_e5()),
            (e4_e5(), Vec::new()),
        ] {
            let mut s = setup(stored.clone()).await;
            s.board = BoardStoredGameInput::Database {
                database: database(),
                game_id: 7,
                mainline_key: line_key(&shown),
            };
            let tools = s.tools(true, true);
            let details = json!({ "games": [{ "game": "board", "event": "Club Championship" }] });
            let details = parse_result(&call_text(&tools, WRITE_GAME_DETAILS, details).await);
            let comments = call(&tools, json!({ "games": [on_e4("board", "X.")] })).await;
            for answer in [details, comments] {
                assert_eq!(answer["games"][0]["outcome"], "refused", "{answer}");
                assert!(answer["games"][0]["reason"]
                    .as_str()
                    .unwrap()
                    .contains("no longer has the moves on the board"));
            }
            assert_eq!(s.games.moves(), stored);
            assert_eq!(s.games.changed(), 0);
            assert!(s
                .notebook
                .list_coach_changes(Some(TURN.into()))
                .await
                .unwrap()
                .is_empty());
        }
    }

    /// The same check for a board tab of a PGN file, whose number is the game's place in it.
    #[tokio::test]
    async fn a_file_board_is_written_only_while_its_place_holds_its_moves() {
        let mut s = setup(e4_e5()).await;
        s.board = BoardStoredGameInput::File {
            file: collection_file(),
            game_number: 0,
            mainline_key: line_key(&e4_e5()),
        };
        for (text, outcome) in [("1. d4 d5 *\n", "refused"), ("1. e4 e5 *\n", "written")] {
            *s.games.file_text.lock().unwrap() = Some(text.into());
            let answer = call(
                &s.tools(true, true),
                json!({ "games": [on_e4("board", "X.")] }),
            )
            .await;
            assert_eq!(answer["games"][0]["outcome"], outcome, "{answer}");
            let refused = answer
                .to_string()
                .contains("no longer has the moves on the board");
            assert_eq!(refused, outcome == "refused", "{answer}");
        }
    }

    /// Comments and details leave the main line alone, so one answer writes the board's game
    /// repeatedly; a game without moves is written too.
    #[tokio::test]
    async fn a_board_with_its_own_game_is_written_twice_and_without_moves() {
        let s = setup(e4_e5()).await;
        let twice = call(
            &s.tools(true, true),
            json!({ "games": [on_e4("board", "One."), on_e4("board", "Two.")] }),
        )
        .await;
        for game in twice["games"].as_array().unwrap() {
            assert_eq!(game["outcome"], "written", "{twice}");
        }
        let empty = setup(Vec::new()).await;
        let details = json!({ "games": [{ "game": "board", "white": "Anna" }] });
        let answer = call_text(&empty.tools(true, true), WRITE_GAME_DETAILS, details).await;
        assert_eq!(
            parse_result(&answer)["games"][0]["outcome"],
            "written",
            "{answer}"
        );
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
        assert!(many.contains("games per call."), "{many}");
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
    async fn a_created_game_without_a_number_is_said_to_be_stored() {
        let s = setup(reviewed_moves()).await;
        *s.games.linked.lock().unwrap() = Some(3);
        let creation = json!({ "database": s.alias(), "moves": ["e4"] });
        let answer = call_text(&s.tools(true, false), CREATE_GAME, creation).await;
        let answer = parse_result(&answer);
        assert_eq!(answer["outcome"], "created", "{answer}");
        assert!(answer.get("game").is_none(), "{answer}");
        assert!(
            answer["game_unknown"].as_str().unwrap().contains("stored"),
            "{answer}"
        );
    }

    /// The tools over the app's own stores, on a collection linked to a PGN file.
    #[cfg(unix)]
    mod linked {
        use tauri_specta::Event as _;

        use super::*;
        use crate::{
            coach::{
                folder_tools::{CoachFolderRenamed, LibraryFolder, RENAME_FOLDER},
                game_comments::{CoachGameChanged, NativeCoachGames},
                personal_databases::NativeLookupDatabases,
            },
            db::linked_collections::fixture::{game as source_game, Fixture},
            file_workspace::WorkspaceFileType,
        };

        struct Club {
            // Declared first: the fixture's pools close before its directory goes.
            fixture: Fixture,
            setup: Setup,
            database: DatabaseHandle,
            file: FileWorkspaceHandle,
            store: Arc<dyn CoachGameStore>,
            app: tauri::App<tauri::test::MockRuntime>,
            told: Arc<Mutex<Vec<CoachGameChanged>>>,
            renamed: Arc<Mutex<Vec<CoachFolderRenamed>>>,
        }

        async fn club() -> Club {
            let mut setup = setup(reviewed_moves()).await;
            let fixture = Fixture::new();
            let body = format!(
                "{}{}",
                source_game(None, "e4 e5", "first"),
                source_game(None, "d4 d5", "second")
            );
            let file = fixture.create("club", &body, WorkspaceFileType::Game);
            let collection = fixture.list().pop().unwrap();
            let database = collection.database.unwrap();
            let source = format!("collection:{}", collection.id);
            setup.list = validate_lookup(Some(PersonalLookupInput::List {
                databases: vec![LookupDatabaseInput {
                    handle: database.clone(),
                    title: "Club games".into(),
                    source_key: Some(source.clone()),
                    games: Some(2),
                    reference: false,
                    own_games: true,
                }],
            }))
            .unwrap();
            setup.sources = vec![ReviewSourceInput {
                source_id: source,
                database: database.clone(),
            }];
            let app = tauri::test::mock_app();
            tauri_specta::Builder::<tauri::test::MockRuntime>::new()
                .events(tauri_specta::collect_events!(
                    CoachGameChanged,
                    CoachFolderRenamed
                ))
                .mount_events(&app);
            let told = Arc::new(Mutex::new(Vec::new()));
            let heard = Arc::clone(&told);
            CoachGameChanged::listen(app.handle(), move |event| {
                heard.lock().unwrap().push(event.payload);
            });
            let renamed = Arc::new(Mutex::new(Vec::new()));
            let heard = Arc::clone(&renamed);
            CoachFolderRenamed::listen(app.handle(), move |event| {
                heard.lock().unwrap().push(event.payload);
            });
            let store = Arc::new(NativeCoachGames::new(
                crate::StudioState::over(fixture.state.clone()),
                app.handle().clone(),
            ));
            Club {
                fixture,
                setup,
                database,
                file,
                store,
                app,
                told,
                renamed,
            }
        }

        impl Club {
            fn text(&self) -> String {
                std::fs::read_to_string(self.fixture.path("club")).unwrap()
            }

            fn tools(&self, busy: &[BusyGameInput]) -> CommentWriteTools<'_> {
                let mut tools = CommentWriteTools::new(
                    Arc::clone(&self.setup.notebook),
                    Some(Arc::clone(&self.store)),
                    Arc::clone(&self.setup.cache),
                    RULES,
                    TURN.into(),
                    true,
                    &self.setup.list,
                    &self.setup.sources,
                    None,
                    None,
                    Some(Arc::new(Window::with(busy))),
                    CancellationToken::new(),
                );
                tools.access = Some(Arc::new(NativeLookupDatabases::new(
                    crate::StudioState::over(self.fixture.state.clone()),
                    self.app.handle().clone(),
                    "test".into(),
                )));
                tools
            }

            /// Creates `1. c4` and `reply` by Anna; the answer.
            async fn create(&self, tools: &CommentWriteTools<'_>, reply: &str) -> Value {
                let creation = json!({
                    "database": self.setup.alias(), "white": "Anna", "moves": ["c4", reply],
                });
                parse_result(&call_text(tools, CREATE_GAME, creation).await)
            }

            async fn undo(&self, selection: CoachUndoSelection) -> Vec<CoachUndoResult> {
                let dir = tempfile::tempdir().unwrap();
                let files = MaterialFileStore::for_test(AppDataDir::for_test(dir.path()));
                let outcome = undo_everywhere(
                    &self.setup.notebook,
                    &files,
                    Some(&*self.store),
                    &self.setup.sources,
                    selection,
                    &CancellationToken::new(),
                )
                .await
                .unwrap();
                outcome.items.into_iter().map(|item| item.result).collect()
            }
        }

        fn change(answer: &Value) -> CoachUndoSelection {
            CoachUndoSelection::Ids(vec![answer["change_id"].as_str().unwrap().into()])
        }

        /// Fails every rename halfway.
        struct Halfway(Mutex<usize>);

        #[async_trait]
        impl CoachGameStore for Halfway {
            async fn read(
                &self,
                _game: CoachGameRef,
                _token: &CancellationToken,
            ) -> Result<ReadOutcome, Error> {
                unreachable!()
            }
            async fn prepare_details(
                &self,
                _game: &GameForEdit,
                _change: &DetailsChange,
                _token: &CancellationToken,
            ) -> Result<DetailsOutcome, Error> {
                unreachable!()
            }
            async fn collection_end(
                &self,
                _database: &DatabaseHandle,
                _token: &CancellationToken,
            ) -> Result<Option<CollectionEnd>, Error> {
                unreachable!()
            }
            async fn create(
                &self,
                _place: &NewGamePlace,
                _pgn: String,
                _token: &CancellationToken,
            ) -> Result<CreatedGame, Error> {
                unreachable!()
            }
            async fn chapters(
                &self,
                _file: &FileWorkspaceHandle,
                _token: &CancellationToken,
            ) -> Result<FileChapters, Error> {
                unreachable!()
            }
            async fn commit(
                &self,
                _write: &PreparedWrite,
                _token: &CancellationToken,
            ) -> Result<String, Error> {
                unreachable!()
            }
            async fn restore(
                &self,
                _target: RestoreTarget,
                _written_stamp: &str,
                _previous_stamp: &str,
                _previous: Vec<u8>,
                _token: &CancellationToken,
            ) -> Result<RestoreOutcome, Error> {
                unreachable!()
            }
            fn changed(&self, _location: &GameLocation) {}
            async fn rename_folder(
                &self,
                _workspace: &FileWorkspaceHandle,
                _folder: &FileWorkspaceHandle,
                _from: &str,
                _to: &str,
            ) -> Result<crate::file_workspace::FolderRename, Error> {
                Err(Error::OperationAndCleanup {
                    primary: "registry".into(),
                    cleanup: "rename back".into(),
                })
            }
            fn folder_renamed(&self, _workspace: &FileWorkspaceHandle) {
                *self.0.lock().unwrap() += 1;
            }
        }

        #[tokio::test]
        async fn a_folder_rename_that_failed_halfway_keeps_its_record() {
            let mut club = club().await;
            let folders = [club.folder("Schwarz")];
            let store = Arc::new(Halfway(Mutex::new(0)));
            club.store = store.clone();
            let answer = club.rename(&folders, "Schwarz", "Black").await;
            assert_eq!(answer["outcome"], "unconfirmed", "{answer}");
            assert_eq!(*store.0.lock().unwrap(), 1);
            let failed = [CoachUndoResult::Failed(CoachUndoFailure::RestoreFailed)];
            assert_eq!(club.undo(change(&answer)).await, failed);
            assert_eq!(*store.0.lock().unwrap(), 2);
        }

        /// Answers with the folders the listing of the fixture's workspace has now.
        struct Folders {
            workspace: FileWorkspaceHandle,
            folders: Vec<LibraryFolder>,
        }

        #[async_trait]
        impl PersonalToolBridge for Folders {
            async fn ask(
                &self,
                call: PersonalToolCall,
                _token: &CancellationToken,
            ) -> Result<PersonalToolOutcome, BridgeFailure> {
                assert_eq!(call, PersonalToolCall::LibraryFolders);
                Ok(PersonalToolOutcome::LibraryFolders {
                    workspace: self.workspace.clone(),
                    folders: self.folders.clone(),
                })
            }
        }

        impl Club {
            fn folder(&self, path: &str) -> LibraryFolder {
                let folder = self.fixture.folder(path);
                LibraryFolder {
                    folder,
                    path: path.into(),
                }
            }

            async fn rename(&self, folders: &[LibraryFolder], folder: &str, to: &str) -> Value {
                let mut tools = self.tools(&[]);
                tools.bridge = Some(Arc::new(Folders {
                    workspace: self.fixture.workspace.clone(),
                    folders: folders.to_vec(),
                }));
                let arguments = json!({ "folder": folder, "new_name": to });
                serde_json::from_str(&call_text(&tools, RENAME_FOLDER, arguments).await).unwrap()
            }

            fn has(&self, path: &str) -> bool {
                self.fixture
                    .directory
                    .path()
                    .join("library")
                    .join(path)
                    .is_dir()
            }
        }

        #[tokio::test]
        async fn a_folder_is_renamed_announced_and_undone_in_order() {
            let club = club().await;
            let folders = [club.folder("Schwarz"), club.folder("Online games")];
            let first = club.rename(&folders, "schwarz", "Black").await;
            assert_eq!(first["outcome"], "renamed", "{first}");
            assert!(club.has("Black") && !club.has("Schwarz"));
            let workspace = club.fixture.workspace.clone();
            let told = CoachFolderRenamed { workspace };
            assert_eq!(*club.renamed.lock().unwrap(), [told]);

            // The window's list is older than the folder's name: nothing happens to the folder.
            let stale = club.rename(&folders, "Schwarz", "Dark").await;
            assert!(
                stale["error"].as_str().unwrap().contains("in the meantime"),
                "{stale}"
            );
            let own = club.rename(&folders, "Online games", "Mine").await;
            assert!(
                own["error"].as_str().unwrap().contains("keeps its name"),
                "{own}"
            );
            assert!(club.has("Black") && club.has("Online games"));

            let other = [club.folder("Other")];
            let taken = club.rename(&other, "Other", "Online games").await;
            assert!(
                taken["error"].as_str().unwrap().contains("no other folder"),
                "{taken}"
            );
            let taken = club.rename(&other, "Other", "Black").await;
            assert!(
                taken["error"].as_str().unwrap().contains("already there"),
                "{taken}"
            );
            let same = club.rename(&other, "Other", " Other ").await;
            assert_eq!(same["outcome"], "unchanged", "{same}");

            let now = [LibraryFolder {
                path: "Black".into(),
                ..folders[0].clone()
            }];
            let second = club.rename(&now, "Black", "Dark").await;
            let changes = club
                .setup
                .notebook
                .list_coach_changes(Some(TURN.into()))
                .await
                .unwrap();
            // The refused renames left no record.
            let titles: Vec<_> = changes
                .iter()
                .map(|change| change.entry_title.as_str())
                .collect();
            assert_eq!(titles, ["Black → Dark", "Schwarz → Black"]);
            assert!(changes.iter().all(|change| change.can_undo));

            let later = second["change_id"].as_str().unwrap().to_owned();
            assert_eq!(
                club.undo(change(&first)).await,
                [CoachUndoResult::Skipped(CoachUndoReason::LaterCoachChange(
                    later
                ))]
            );
            assert!(club.has("Dark"));
            let turn = CoachUndoSelection::Turn(TURN.into());
            assert_eq!(
                club.undo(turn).await,
                [CoachUndoResult::Undone, CoachUndoResult::Undone]
            );
            assert!(club.has("Schwarz") && !club.has("Black") && !club.has("Dark"));
            assert_eq!(club.renamed.lock().unwrap().len(), 4);
        }

        #[tokio::test]
        async fn a_folder_rename_is_not_undone_over_another_folder_or_a_later_name() {
            let club = club().await;
            let folders = [club.folder("Schwarz")];
            let answer = club.rename(&folders, "Schwarz", "Black").await;
            std::fs::create_dir(club.fixture.directory.path().join("library/Schwarz")).unwrap();
            let changed = [CoachUndoResult::Skipped(CoachUndoReason::ChangedSince)];
            assert_eq!(club.undo(change(&answer)).await, changed);
            assert!(club.has("Black") && club.has("Schwarz"));
            // The player gives it a name of their own.
            let state = &club.fixture.state;
            let (workspace, folder) = (club.fixture.workspace.clone(), folders[0].folder.clone());
            crate::file_workspace::rename_folder(state, workspace, folder, None, "Mine".into())
                .await
                .unwrap();
            assert_eq!(club.undo(change(&answer)).await, changed);
            assert!(club.has("Mine"));
            // Another folder took its place: it keeps its name. Then nothing is there.
            let place = club.fixture.directory.path().join("library/Mine");
            std::fs::rename(&place, place.with_file_name("Away")).unwrap();
            std::fs::create_dir(&place).unwrap();
            let failed = [CoachUndoResult::Failed(CoachUndoFailure::RestoreFailed)];
            assert_eq!(club.undo(change(&answer)).await, failed);
            assert!(club.has("Mine") && club.has("Away"));
            std::fs::remove_dir(&place).unwrap();
            let gone = [CoachUndoResult::Skipped(CoachUndoReason::ItemGone)];
            assert_eq!(club.undo(change(&answer)).await, gone);
        }

        #[tokio::test]
        async fn a_dictated_game_is_added_to_the_file_named_linked_and_undone() {
            let club = club().await;
            let original = club.text();
            let busy = [BusyGameInput::File {
                file: club.file.clone(),
                game_number: 0,
                stamp: None,
            }];
            let refused = club.create(&club.tools(&busy), "c5").await;
            assert!(refused.to_string().contains("unsaved changes"), "{refused}");
            assert_eq!(club.text(), original);

            let resolved = new_resolved_turn_games();
            let tools = club.tools(&[]).with_resolved_games(resolved.clone());
            let answer = club.create(&tools, "c5").await;
            assert_eq!(answer["outcome"], "created", "{answer}");
            assert!(answer.get("note").is_none(), "{answer}");
            let written = club.text();
            let added = written.strip_prefix(&original).expect("the rest stays");
            assert!(
                added.starts_with("[White \"Anna\"]") && added.ends_with("1. c4 c5 *\n"),
                "{added}"
            );
            let name = answer["game"].as_str().unwrap().to_owned();
            let link = snapshot_resolved_games(&resolved)
                .remove(&name)
                .expect("the answer can link the game");
            assert_eq!(link.players, "Anna – Unknown");
            let told = club.told.lock().unwrap().pop().unwrap();
            assert_eq!(
                told,
                CoachGameChanged {
                    database: Some(club.database.clone()),
                    game_id: None,
                    file: Some(club.file.clone()),
                    game_number: Some(2),
                }
            );

            // The name the answer gives is the game: a comment goes into it, and stands in the way
            // of the creation's undo until it is undone too.
            let comment = json!({ "games": [{
                "game": name,
                "comments": [{ "move_number": 1, "side": "white", "move": "c4",
                               "coach_comment": "Club evening." }],
            }] });
            let commented = call(&tools, comment).await;
            let game = &commented["games"][0];
            assert_eq!(game["outcome"], "written", "{commented}");
            assert!(club.text().contains("Club evening."));
            assert_eq!(
                club.undo(change(&answer)).await,
                [CoachUndoResult::Skipped(CoachUndoReason::LaterCoachChange(
                    game["change_id"].as_str().unwrap().into()
                ))]
            );
            assert_eq!(
                club.undo(CoachUndoSelection::Turn(TURN.into())).await,
                [CoachUndoResult::Undone, CoachUndoResult::Undone]
            );
            assert_eq!(club.text(), original);
        }

        #[tokio::test]
        async fn an_added_game_whose_file_was_deleted_is_gone() {
            let club = club().await;
            let added = club.create(&club.tools(&[]), "c5").await;
            std::fs::remove_file(club.fixture.path("club")).unwrap();
            assert_eq!(
                club.undo(change(&added)).await,
                [CoachUndoResult::Skipped(CoachUndoReason::ItemGone)]
            );
        }

        #[tokio::test]
        async fn a_collection_in_the_trash_takes_no_game_and_keeps_an_added_one() {
            let club = club().await;
            let tools = club.tools(&[]);
            let added = club.create(&tools, "c5").await;
            crate::file_workspace::trash_entry(
                &club.fixture.state.pgn_path_authority,
                &club.fixture.state.workspace_mutation,
                &club.fixture.workspace,
                &club.file,
                &CancellationToken::new(),
            )
            .unwrap();
            assert_eq!(
                club.undo(change(&added)).await,
                [CoachUndoResult::Skipped(CoachUndoReason::ItemGone)]
            );
            let refused = club.create(&tools, "e5").await;
            assert!(
                refused.to_string().contains("nothing was created"),
                "{refused}"
            );
        }

        #[tokio::test]
        async fn the_undo_finds_the_game_and_leaves_one_changed_or_followed_since() {
            let club = club().await;
            let tools = club.tools(&[]);
            let path = club.fixture.path("club");
            let changed_since = [CoachUndoResult::Skipped(CoachUndoReason::ChangedSince)];

            let answer = club.create(&tools, "c5").await;
            let written = club.text();
            let edited = written.replace("1. c4 c5 *", "1. c4 c5 {Mine.} *");
            std::fs::write(&path, &edited).unwrap();
            assert_eq!(club.undo(change(&answer)).await, changed_since);
            assert_eq!(club.text(), edited);

            let followed = format!("{written}{}", source_game(None, "f4 f5", "third"));
            std::fs::write(&path, &followed).unwrap();
            assert_eq!(club.undo(change(&answer)).await, changed_since);
            assert_eq!(club.text(), followed);

            // A game before it was deleted: the added one is one place up, and still the last.
            let second = source_game(None, "d4 d5", "second");
            let first = source_game(None, "e4 e5", "first");
            // Edited there, its place says nothing: it is not reported as undone.
            let moved = edited.replace(&first, "");
            std::fs::write(&path, &moved).unwrap();
            assert_eq!(club.undo(change(&answer)).await, changed_since);
            assert_eq!(club.text(), moved);
            let shorter = written.replace(&first, "");
            std::fs::write(&path, &shorter).unwrap();
            club.told.lock().unwrap().clear();
            assert_eq!(club.undo(change(&answer)).await, [CoachUndoResult::Undone]);
            assert_eq!(club.text(), second);
            // The collection's lists lose the game too.
            assert_eq!(
                *club.told.lock().unwrap(),
                [CoachGameChanged {
                    database: Some(club.database.clone()),
                    game_id: None,
                    file: Some(club.file.clone()),
                    game_number: Some(1),
                }]
            );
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

    mod repertoire {
        use std::sync::Mutex as StdMutex;

        use super::*;
        use crate::{
            coach::game_comment_edit::MAX_VARIATION_PLIES,
            coach::{
                personal_bridge::{
                    tests::FakeBridge, BridgeFailure, ChapterPauses, KeptMove, PauseMove,
                    PersonalColor, PersonalToolBridge, PersonalToolCall, PersonalToolErrorCode,
                    PersonalToolOutcome, TrainOneMoveRequest,
                },
                repertoire_files::{
                    validate_repertoire_files, RepertoireFile, RepertoireFileInput,
                },
                repertoire_tools::{
                    write_specs, CREATE_REPERTOIRE, READ_REPERTOIRE, TRAIN_ONE_MOVE,
                    WRITE_REPERTOIRE,
                },
            },
            db::coach_repertoire::ChapterHead,
        };

        const SICILIAN: &str = "rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2";
        const CARO: &str = "rnbqkbnr/pp1ppppp/2p5/8/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2";

        fn files() -> Vec<RepertoireFile> {
            validate_repertoire_files(vec![RepertoireFileInput {
                handle: FileWorkspaceHandle::new(PathRef { id: "rep".into() }),
                name: "Against 1. e4".into(),
                color: Some(PersonalColor::Black),
                chapters: 2,
            }])
            .unwrap()
        }

        fn head(title: &str, fen: Option<&str>) -> ChapterHead {
            ChapterHead {
                title: Some(title.into()),
                idea: None,
                fen: fen.map(str::to_owned),
            }
        }

        fn holds(s: &Setup, heads: Vec<ChapterHead>) {
            *s.games.chapters.lock().unwrap() = FileChapters {
                revision: "rev".into(),
                heads,
                last: Some("[White \"Old\"]\n\n1. e4 *".into()),
            };
        }

        #[tokio::test]
        async fn a_repertoire_is_read_and_gets_lines_by_its_chapters() {
            let s = setup(e4_e5()).await;
            let files = files();
            let alias = files[0].alias.clone();
            holds(
                &s,
                vec![head("Open games", None), head("Sicilian", Some(SICILIAN))],
            );
            let tools = s.tools(false, false).with_repertoire(&files);
            let listing = call_text(&tools, READ_REPERTOIRE, json!({ "file": alias })).await;
            assert!(
                listing.contains(&format!("{alias}:1 Open games")),
                "{listing}"
            );
            assert!(
                listing.contains(&format!("{alias}:2 Sicilian [from {SICILIAN}]")),
                "{listing}"
            );
            // Reading needs no write switch; writing does.
            let off = call_text(
                &tools,
                WRITE_REPERTOIRE,
                json!({ "file": alias, "add_lines": [{ "chapter": 1, "line": ["e4"] }] }),
            )
            .await;
            assert!(off.contains("switched off"), "{off}");

            *s.games.file_text.lock().unwrap() =
                Some("[White \"Open games\"]\n\n1. e4 e5 *\n".into());
            let tools = s.tools(true, false).with_repertoire(&files);
            let answer = call_text(
                &tools,
                WRITE_REPERTOIRE,
                json!({ "file": alias, "add_lines": [
                    { "chapter": 1, "line": ["1.", "e4", "e5", "2.", "Nf3"] },
                    { "chapter": 1, "line": ["e4", "e5", "Nf3", "Nc6"], "comments": [{ "index": 1, "text": "Old." }] },
                ] }),
            )
            .await;
            // One chapter is one write: a refused line refuses its chapter, nothing is written.
            assert!(
                answer.contains("\"refused\"") && answer.contains("there already"),
                "{answer}"
            );
            assert_eq!(s.games.moves(), e4_e5());
            let answer = call_text(
                &tools,
                WRITE_REPERTOIRE,
                json!({ "file": alias, "add_lines": [
                    { "chapter": 1, "line": ["1.", "e4", "e5", "2.", "Nf3"] },
                    { "chapter": 1, "line": ["e4", "e5", "Nf3", "Nc6"], "comments": [{ "index": 3, "text": "Main." }] },
                ] }),
            )
            .await;
            assert!(answer.contains("\"written\""), "{answer}");
            assert_eq!(answer.matches("change_id").count(), 1, "{answer}");
            let written = String::from_utf8(s.games.moves()).unwrap();
            assert_eq!(
                written,
                "[White \"Open games\"]\n\n1. e4 e5 2. Nf3 Nc6 {[%crcoach Main.]} *\n"
            );
            for wrong in [
                json!({ "file": "r000" }),
                json!({ "file": alias, "chapter": 0 }),
            ] {
                let answer = call_text(&tools, READ_REPERTOIRE, wrong.clone()).await;
                assert!(answer.contains("error"), "{wrong}: {answer}");
            }
        }

        /// A move's training pause goes into a chapter by its alias, reads back and comes off; a
        /// stored game of a database takes none.
        #[tokio::test]
        async fn a_move_of_a_chapter_is_paused_and_resumed_and_no_other_game_is() {
            let s = setup(e4_e5()).await;
            let files = files();
            let chapter = format!("{}:1", files[0].alias);
            let tools = s.tools(true, true).with_repertoire(&files);
            let file = "[White \"Open games\"]\n\n1. e4 e5 {Old.} 2. Nf3 *\n";
            *s.games.file_text.lock().unwrap() = Some(file.into());
            let set = |game: &str, training: &str| {
                json!({ "games": [{ "game": game, "comments": [
                    { "move_number": 1, "side": "black", "move": "e5", "training": training }
                ] }] })
            };
            let refused = call(&tools, set("board", "paused")).await;
            assert_eq!(refused["games"][0]["outcome"], "refused", "{refused}");
            assert!(
                refused.to_string().contains("only in a repertoire"),
                "{refused}"
            );
            assert_eq!(s.games.moves(), e4_e5());

            let paused = call(&tools, set(&chapter, "paused")).await;
            assert_eq!(paused["games"][0]["outcome"], "written", "{paused}");
            assert_eq!(paused["games"][0]["now"][0]["training"], "paused");
            let written = String::from_utf8(s.games.moves()).unwrap();
            assert!(written.contains("e5 {[%crpause] Old.}"), "{written}");

            *s.games.file_text.lock().unwrap() = Some(written.clone());
            let again = call(&tools, set(&chapter, "paused")).await;
            assert_eq!(again["games"][0]["outcome"], "unchanged", "{again}");
            let resumed = call(&tools, set(&chapter, "active")).await;
            assert_eq!(resumed["games"][0]["outcome"], "written", "{resumed}");
            assert!(!String::from_utf8(s.games.moves())
                .unwrap()
                .contains("crpause"));
        }

        /// The label before a variation is read in its place and translated there; the rest of the
        /// chapter's text stays.
        #[tokio::test]
        async fn a_label_before_a_variation_is_translated_in_its_place() {
            let s = setup(e4_e5()).await;
            let files = files();
            let chapter = format!("{}:1", files[0].alias);
            let tools = s.tools(true, true).with_repertoire(&files);
            let file = "[White \"Open games\"]\n\n1. e4 e5 ({spez. Vorb} 1... c5 {[%crpause] \
                        [%cal Gc7c5] [%eval 0.30] sharp} 2. Nf3) 2. Nf3 *\n";
            *s.games.file_text.lock().unwrap() = Some(file.into());
            let read = call_text(
                &tools,
                READ_REPERTOIRE,
                json!({ "file": files[0].alias, "chapter": 1 }),
            )
            .await;
            assert!(read.contains("({spez. Vorb} 1... c5"), "{read}");
            let answer = call(
                &tools,
                json!({ "games": [{ "game": chapter, "comments": [
                    { "move_number": 1, "side": "black", "move": "e5", "line": ["c5"],
                      "comment_before": "Specific preparation:" }
                ] }] }),
            )
            .await;
            assert_eq!(answer["games"][0]["outcome"], "written", "{answer}");
            assert_eq!(
                String::from_utf8(s.games.moves())
                    .unwrap()
                    .split_whitespace()
                    .collect::<Vec<_>>(),
                file.replace("spez. Vorb", "Specific preparation:")
                    .split_whitespace()
                    .collect::<Vec<_>>()
            );
        }

        /// f-20261231-14: of two variations with the same first move, the refusal of the bare move
        /// lists both, and the number it gives reaches the label before the second.
        #[tokio::test]
        async fn a_label_before_the_second_of_two_same_variations_is_translated() {
            let s = setup(e4_e5()).await;
            let files = files();
            let chapter = format!("{}:1", files[0].alias);
            let tools = s.tools(true, true).with_repertoire(&files);
            let file = "[White \"Open games\"]\n\n1. e4 e5 (1... c5 2. Nf3 d6 (2... e6)) \
                        ({Vorgänger:} 1... c5 2. Nf3 Nc6 {Tregubov}) 2. Nf3 *\n";
            *s.games.file_text.lock().unwrap() = Some(file.into());
            let translate = |step: &str| {
                json!({ "games": [{ "game": chapter, "comments": [
                    { "move_number": 1, "side": "black", "move": "e5", "line": [step],
                      "comment_before": "Predecessor:" }
                ] }] })
            };
            let refused = call(&tools, translate("c5")).await;
            assert_eq!(refused["games"][0]["outcome"], "refused", "{refused}");
            assert!(
                refused.to_string().contains("c5[1] Nf3 d6; c5[2] Nf3 Nc6."),
                "{refused}"
            );
            let answer = call(&tools, translate("c5[2]")).await;
            assert_eq!(answer["games"][0]["outcome"], "written", "{answer}");
            assert_eq!(
                answer["games"][0]["now"][0]["line"],
                json!(["c5[2]"]),
                "{answer}"
            );
            assert_eq!(
                String::from_utf8(s.games.moves())
                    .unwrap()
                    .split_whitespace()
                    .collect::<Vec<_>>(),
                file.replace("Vorgänger:", "Predecessor:")
                    .split_whitespace()
                    .collect::<Vec<_>>()
            );
        }

        /// f-20261224-67: a call takes as many lines as it offers, and a refusal names the line.
        #[tokio::test]
        async fn twelve_lines_go_into_one_chapter_and_a_wrong_one_is_named() {
            let s = setup(e4_e5()).await;
            let files = files();
            let alias = files[0].alias.clone();
            let tools = s.tools(true, false).with_repertoire(&files);
            let seconds = [
                "a3", "a4", "b3", "b4", "c3", "c4", "d3", "d4", "f3", "f4", "g3", "g4",
            ];
            let lines = |seconds: &[&str]| -> Vec<Value> {
                seconds
                    .iter()
                    .map(|san| json!({ "chapter": 1, "line": ["e4", "e5", san] }))
                    .collect()
            };
            let write = |lines: Vec<Value>| json!({ "file": alias, "add_lines": lines });
            let file = "[White \"Open games\"]\n\n1. e4 e5 *\n";
            *s.games.file_text.lock().unwrap() = Some(file.into());
            // The second line of the call is wrong, the first of its chapter.
            let mut wrong = lines(&["d4", "Ke3", "Nf3"]);
            wrong[0]["chapter"] = json!(2);
            let answer = call_text(&tools, WRITE_REPERTOIRE, write(wrong)).await;
            assert!(
                answer.contains("Line 2 of add_lines: Move 3 of the line (Ke3)"),
                "{answer}"
            );
            let mut empty = lines(&["d4", "d3"]);
            empty[1]["line"] = json!(["1."]);
            let answer = call_text(&tools, WRITE_REPERTOIRE, write(empty)).await;
            assert!(
                answer.contains("Line 2 of add_lines: A line needs"),
                "{answer}"
            );

            let many = vec![lines(&["d4"])[0].clone(); 21];
            let answer = call_text(&tools, WRITE_REPERTOIRE, write(many)).await;
            assert!(answer.contains("add up to 20 lines"), "{answer}");
            let chapters = vec![json!({ "title": "T", "line": ["e4"] }); 21];
            let chapters = json!({ "file": alias, "add_chapters": chapters });
            let answer = call_text(&tools, WRITE_REPERTOIRE, chapters).await;
            assert!(answer.contains("and 20 chapters per call"), "{answer}");
            let none = call_text(&tools, WRITE_REPERTOIRE, write(Vec::new())).await;
            assert!(
                none.contains("give add_lines, add_chapters or both"),
                "{none}"
            );
            let none = json!({ "name": "New", "color": "white", "chapters": [] });
            let none = call_text(&tools, CREATE_REPERTOIRE, none).await;
            assert!(none.contains("give 1 to 20 chapters"), "{none}");

            *s.games.file_text.lock().unwrap() = Some(file.into());
            let answer = call_text(&tools, WRITE_REPERTOIRE, write(lines(&seconds))).await;
            assert!(answer.contains("\"written\""), "{answer}");
            assert_eq!(answer.matches("change_id").count(), 1, "{answer}");
            let written = String::from_utf8(s.games.moves()).unwrap();
            for san in &seconds[1..] {
                assert!(written.contains(&format!("(2. {san} ")), "{san}: {written}");
            }
        }

        /// f-20261224-64: every chapter of a batch keeps its outcome, however long its title is.
        #[tokio::test]
        async fn a_batch_of_refused_chapters_names_every_one() {
            let s = setup(e4_e5()).await;
            let files = files();
            let alias = files[0].alias.clone();
            let tools = s.tools(true, false).with_repertoire(&files);
            let chapters: Vec<Value> = (0..20)
                .map(|n| json!({ "title": format!("{n} {}", "x".repeat(1_500)), "line": ["e4"] }))
                .collect();
            let write = json!({ "file": alias, "add_chapters": chapters });
            let answer = call_text(&tools, WRITE_REPERTOIRE, write).await;
            let result = parse_result(&answer);
            let items = result["items"].as_array().unwrap();
            assert_eq!(items.len(), 20, "{answer}");
            for (n, item) in items.iter().enumerate() {
                assert!(item["title"]
                    .as_str()
                    .unwrap()
                    .starts_with(&format!("{n} x")));
                assert_eq!(item["reason"], "A title has 1 to 200 characters.");
            }
        }

        /// f-20261224-67: a long list and a long chapter go on from an offset.
        #[tokio::test]
        async fn a_long_list_and_a_long_chapter_are_read_whole_in_parts() {
            let s = setup(e4_e5()).await;
            let files = files();
            let alias = files[0].alias.clone();
            let heads = (1..=700)
                .map(|n| head(&format!("Chapter {n} {}", "x".repeat(40)), None))
                .collect();
            holds(&s, heads);
            let tools = s.tools(false, false).with_repertoire(&files);
            let mut next = Some(0);
            let mut seen = 0;
            while let Some(offset) = next {
                let args = json!({ "file": alias, "offset": offset });
                let page = call_text(&tools, READ_REPERTOIRE, args).await;
                assert!(page.contains("(700 chapters):\n"), "{page}");
                for line in page.lines().filter(|line| line.contains("Chapter ")) {
                    seen += 1;
                    assert!(line.starts_with(&format!("{alias}:{seen} ")), "{line}");
                }
                next = next_offset(&page);
            }
            assert_eq!(seen, 700);
            let beyond = json!({ "file": alias, "offset": 700 });
            let beyond = call_text(&tools, READ_REPERTOIRE, beyond).await;
            assert!(beyond.contains("from 0 to 699"), "{beyond}");
            holds(&s, Vec::new());
            let none = json!({ "file": alias });
            let none = call_text(&tools, READ_REPERTOIRE, none).await;
            assert!(none.contains("(0 chapters):"), "{none}");

            let chapter = json!({ "file": alias, "chapter": 1 });
            let whole = call_text(&tools, READ_REPERTOIRE, chapter.clone()).await;
            assert!(
                whole.contains("1. e4 e5") && !whole.contains("goes on"),
                "{whole}"
            );
            let long = format!(
                "[White \"Main\"]\n\n1. e4 {{{}}} e5 *\n",
                "z ".repeat(20_000)
            );
            *s.games.file_text.lock().unwrap() = Some(long);
            // Every part fits, and together they hold the chapter.
            let mut next = Some(0);
            let mut words = 0;
            let mut last = String::new();
            while let Some(offset) = next {
                let args = json!({ "file": alias, "chapter": 1, "offset": offset });
                last = call_text(&tools, READ_REPERTOIRE, args).await;
                assert!(last.len() <= MAX_TOOL_RESULT_BYTES);
                words += last.split_whitespace().filter(|word| *word == "z").count();
                next = next_offset(&last);
            }
            // The first and the last word touch the braces of the comment.
            assert_eq!(words, 19_998);
            assert!(last.contains("e5"), "{last}");
            let beyond = json!({ "file": alias, "chapter": 1, "offset": 100_000 });
            let beyond = call_text(&tools, READ_REPERTOIRE, beyond).await;
            assert!(beyond.contains("offset is less"), "{beyond}");
        }

        #[tokio::test]
        async fn a_chapter_takes_the_files_start_and_waits_for_an_unsaved_tree() {
            let s = setup(e4_e5()).await;
            let files = files();
            let alias = files[0].alias.clone();
            let add = |tools, chapter| add_chapter(tools, &alias, chapter);
            let line = json!({ "title": "Panov", "line": ["d4", "d5", "exd5"] });
            // The file's chapters start from two positions: a chapter names one of them.
            holds(
                &s,
                vec![head("Sicilian", Some(SICILIAN)), head("Caro", Some(CARO))],
            );
            let tools = s.tools(true, false).with_repertoire(&files);
            let answer = add(&tools, line.clone()).await;
            assert!(answer.contains("Give one of these as fen"), "{answer}");
            assert!(
                answer.contains(SICILIAN) && answer.contains(CARO),
                "{answer}"
            );
            let mut named = line.clone();
            // The same position with another move count is the same start.
            named["fen"] = json!(CARO.replace(" 0 2", " 3 9"));
            let answer = add(&tools, named).await;
            assert!(
                answer.contains("\"added\"") && answer.contains(&format!("{alias}:3")),
                "{answer}"
            );
            let pgn = s.games.created.lock().unwrap()[0].clone();
            assert!(pgn.starts_with("[White \"Panov\"]\n"), "{pgn}");
            assert!(
                pgn.contains("[Orientation \"black\"]\n[SetUp \"1\"]\n"),
                "{pgn}"
            );
            assert!(pgn.ends_with("2. d4 d5 3. exd5 *\n"), "{pgn}");
            // A start that is none of the file's is refused, whatever it is.
            let mut elsewhere = line.clone();
            elsewhere["fen"] = json!(CARO.replace("KQkq", "Qkq"));
            let answer = add(&tools, elsewhere).await;
            assert!(answer.contains("\"refused\""), "{answer}");

            // An unsaved tree of the file holds every chapter, a new one too.
            let busy = [BusyGameInput::WholeFile {
                file: files[0].handle.clone(),
            }];
            let busy_tools = CommentWriteTools::new(
                Arc::clone(&s.notebook),
                Some(s.games.clone() as Arc<dyn CoachGameStore>),
                Arc::clone(&s.cache),
                RULES,
                TURN.into(),
                true,
                &s.list,
                &s.sources,
                None,
                None,
                Some(Arc::new(Window::with(&busy))),
                CancellationToken::new(),
            )
            .with_repertoire(&files);
            let mut named = line;
            named["fen"] = json!(CARO);
            let answer = add(&busy_tools, named).await;
            assert!(answer.contains("unsaved changes"), "{answer}");
            assert_eq!(s.games.created.lock().unwrap().len(), 1);
        }

        async fn add_chapter(tools: &CommentWriteTools<'_>, alias: &str, chapter: Value) -> String {
            let arguments = json!({ "file": alias, "add_chapters": [chapter] });
            call_text(tools, WRITE_REPERTOIRE, arguments).await
        }

        /// The tools in a window without unsaved changes, whose other calls `other` answers.
        fn in_window<'a>(
            mut tools: CommentWriteTools<'a>,
            other: Arc<dyn PersonalToolBridge>,
        ) -> CommentWriteTools<'a> {
            tools.bridge = Some(Arc::new(Window {
                busy: Vec::new(),
                other: Some(other),
            }));
            tools
        }

        fn bridge(answer: Result<PersonalToolOutcome, BridgeFailure>) -> Arc<FakeBridge> {
            Arc::new(FakeBridge {
                answer,
                asked: StdMutex::default(),
            })
        }

        const TWO_REPLIES: &str = "[White \"Open games\"]\n\n1. e4 e5 2. Nf3 (2. Nc3) *\n";

        /// What the window decided for a chapter: 2. Nc3 leaves training.
        fn pause_nc3(chapter: i32, stamp: String) -> ChapterPauses {
            ChapterPauses {
                chapter,
                stamp,
                moves: vec![PauseMove {
                    move_number: 2,
                    side: PersonalColor::White,
                    san: "Nf3".into(),
                    line: vec!["Nc3".into()],
                    paused: true,
                }],
            }
        }

        /// The window decides; each chapter is one undoable change, written only on the chapter the
        /// window read, and the first that is not written ends the call.
        #[tokio::test]
        async fn one_move_per_position_is_written_chapter_by_chapter_until_one_fails() {
            let s = setup(e4_e5()).await;
            let files = files();
            let alias = files[0].alias.clone();
            *s.games.file_text.lock().unwrap() = Some(TWO_REPLIES.into());
            let stamp = crate::pgn::game_stamp(TWO_REPLIES.as_bytes());
            let fake = bridge(Ok(PersonalToolOutcome::TrainingPauses {
                text: "after 1.e4 e5: Nf3 kept, Nc3 paused".into(),
                chapters: vec![
                    pause_nc3(1, stamp.clone()),
                    pause_nc3(2, "read before a change".into()),
                    pause_nc3(3, stamp),
                ],
            }));
            let window: Arc<dyn PersonalToolBridge> = fake.clone();
            let tools = in_window(s.tools(true, false).with_repertoire(&files), window);
            let apply = json!({ "file": alias, "action": "apply",
                "keep": [{ "fen": "f", "move": "Nf3" }], "leave": ["g"] });
            let answer = call_text(&tools, TRAIN_ONE_MOVE, apply).await;
            assert_eq!(
                fake.asked.lock().unwrap().as_slice(),
                [PersonalToolCall::TrainOneMove {
                    file: files[0].handle.clone(),
                    request: TrainOneMoveRequest::Apply {
                        keep: vec![KeptMove {
                            fen: "f".into(),
                            san: "Nf3".into()
                        }],
                        leave: vec!["g".into()],
                    },
                }]
            );
            assert!(answer.contains("Nf3 kept, Nc3 paused"), "{answer}");
            assert_eq!(answer.matches("change_id").count(), 1, "{answer}");
            assert!(answer.contains(&format!("{alias}:1")), "{answer}");
            assert!(answer.contains("changed after it was read"), "{answer}");
            // Each item has an outcome or a change id, so a shortened answer keeps them all.
            let json = &answer[answer.find('{').unwrap()..=answer.rfind('}').unwrap()];
            let json: Value = serde_json::from_str(json).unwrap();
            let items = json["chapters"].as_array().unwrap();
            assert_eq!(items.len(), 4, "{answer}");
            assert!(items.iter().all(|item| item.get("outcome").is_some()));
            assert!(!answer.contains(&format!("{alias}:3")), "{answer}");
            assert!(
                answer.contains("\"notAttempted\"") && answer.contains("\"chapters\": 1"),
                "{answer}"
            );
            let written = String::from_utf8(s.games.moves()).unwrap();
            assert_eq!(
                written,
                "[White \"Open games\"]\n\n1. e4 e5 2. Nf3 (2. Nc3 {[%crpause]}) *\n"
            );
            let undone = undo_turn(&s.games, &s.notebook).await;
            assert_eq!(undone, (1, 0, 0));
            let restored = s.games.file_text.lock().unwrap().clone();
            assert_eq!(restored.as_deref(), Some(TWO_REPLIES));

            // The last chapter failing leaves none that was not tried.
            let stale = bridge(Ok(PersonalToolOutcome::TrainingPauses {
                text: "t".into(),
                chapters: vec![pause_nc3(1, "read before a change".into())],
            }));
            let window: Arc<dyn PersonalToolBridge> = stale;
            let tools = in_window(s.tools(true, false).with_repertoire(&files), window);
            let apply = json!({ "file": alias, "action": "apply" });
            let answer = call_text(&tools, TRAIN_ONE_MOVE, apply).await;
            assert!(answer.contains("changed after it was read"), "{answer}");
            assert!(!answer.contains("notAttempted"), "{answer}");
        }

        /// Marks that are there already do not end the call: repeating it is safe.
        #[tokio::test]
        async fn one_move_per_position_goes_on_after_an_unchanged_chapter() {
            let s = setup(e4_e5()).await;
            let files = files();
            let marked = TWO_REPLIES.replace("2. Nc3", "2. Nc3 {[%crpause]}");
            *s.games.file_text.lock().unwrap() = Some(marked.clone());
            let stamp = crate::pgn::game_stamp(marked.as_bytes());
            let black = ChapterPauses {
                chapter: 2,
                stamp: stamp.clone(),
                moves: vec![PauseMove {
                    move_number: 1,
                    side: PersonalColor::Black,
                    san: "e5".into(),
                    line: Vec::new(),
                    paused: true,
                }],
            };
            let fake = bridge(Ok(PersonalToolOutcome::TrainingPauses {
                text: "t".into(),
                chapters: vec![pause_nc3(1, stamp), black],
            }));
            let window: Arc<dyn PersonalToolBridge> = fake;
            let tools = in_window(s.tools(true, false).with_repertoire(&files), window);
            let apply = json!({ "file": files[0].alias, "action": "apply" });
            let answer = call_text(&tools, TRAIN_ONE_MOVE, apply).await;
            assert!(answer.contains("\"unchanged\""), "{answer}");
            assert!(answer.contains("\"written\""), "{answer}");
            assert!(!answer.contains("notAttempted"), "{answer}");
            assert!(String::from_utf8(s.games.moves())
                .unwrap()
                .contains("e5 {[%crpause]}"));
        }

        /// Text from the window (a list, a refusal) and every failure to ask it write nothing.
        #[tokio::test]
        async fn one_move_per_position_writes_nothing_without_the_windows_marks() {
            let s = setup(e4_e5()).await;
            let files = files();
            let alias = files[0].alias.clone();
            *s.games.file_text.lock().unwrap() = Some(TWO_REPLIES.into());
            let list = json!({ "file": alias, "action": "list", "offset": 40 });
            for (answer, expected) in [
                (
                    Ok(PersonalToolOutcome::Ok {
                        text: "Positions 41 to 50".into(),
                    }),
                    "Positions 41 to 50",
                ),
                (
                    Ok(PersonalToolOutcome::Error {
                        code: PersonalToolErrorCode::Unavailable,
                    }),
                    "Nothing was written: the repertoire file could not be read",
                ),
                (Err(BridgeFailure::Lost), "Nothing was written"),
                (Err(BridgeFailure::Unavailable), "Nothing was written"),
                (
                    Err(BridgeFailure::TooSlow),
                    "Nothing was written: the repertoire took too long",
                ),
            ] {
                let fake = bridge(answer);
                let window: Arc<dyn PersonalToolBridge> = fake.clone();
                let tools = in_window(s.tools(true, false).with_repertoire(&files), window);
                let text = call_text(&tools, TRAIN_ONE_MOVE, list.clone()).await;
                assert!(text.contains(expected), "{expected}: {text}");
                assert!(matches!(
                    fake.asked.lock().unwrap().as_slice(),
                    [PersonalToolCall::TrainOneMove {
                        request: TrainOneMoveRequest::List { offset: 40 },
                        ..
                    }]
                ));
            }
            // Refused before the window is asked: another file, keep with list, the switch off.
            let fake = bridge(Err(BridgeFailure::Lost));
            for (writes, arguments, expected) in [
                (
                    true,
                    json!({ "file": "r000", "action": "apply" }),
                    "no repertoire file",
                ),
                (
                    true,
                    json!({ "file": alias, "action": "list", "leave": ["f"] }),
                    "belong to apply",
                ),
                (false, list.clone(), "switched off"),
            ] {
                let window: Arc<dyn PersonalToolBridge> = fake.clone();
                let tools = in_window(s.tools(writes, false).with_repertoire(&files), window);
                let text = call_text(&tools, TRAIN_ONE_MOVE, arguments).await;
                assert!(text.contains(expected), "{expected}: {text}");
            }
            assert!(fake.asked.lock().unwrap().is_empty());
            assert_eq!(s.games.moves(), e4_e5());
        }

        #[tokio::test]
        async fn a_new_repertoire_is_made_by_the_window_and_a_lost_answer_is_unconfirmed() {
            let s = setup(e4_e5()).await;
            let create = json!({ "name": "Caro-Kann", "color": "black", "chapters": [
                { "title": "Main", "line": ["e4", "c6"] },
                { "title": "Advance", "line": ["e4", "c6", "d4", "d5", "e5"], "by_player": true,
                  "comments": [{ "index": 4, "text": "My line." }] },
            ] });
            for (answer, expected) in [
                (
                    Ok(PersonalToolOutcome::Ok {
                        text: "Caro-Kann".into(),
                    }),
                    "\"created\"",
                ),
                (
                    Ok(PersonalToolOutcome::Error {
                        code: PersonalToolErrorCode::NameTaken,
                    }),
                    "already there",
                ),
                (Err(BridgeFailure::Lost), "\"unconfirmed\""),
                (Err(BridgeFailure::TooSlow), "\"unconfirmed\""),
                (
                    Ok(PersonalToolOutcome::Error {
                        code: PersonalToolErrorCode::Unconfirmed,
                    }),
                    "\"unconfirmed\"",
                ),
                (
                    Ok(PersonalToolOutcome::Error {
                        code: PersonalToolErrorCode::TooSlow,
                    }),
                    "\"unconfirmed\"",
                ),
                (
                    Ok(PersonalToolOutcome::Error {
                        code: PersonalToolErrorCode::Unavailable,
                    }),
                    "could not be created",
                ),
                (Err(BridgeFailure::Unavailable), "cannot be reached"),
            ] {
                let fake = bridge(answer);
                let window: Arc<dyn PersonalToolBridge> = fake.clone();
                let tools = in_window(s.tools(true, false).with_repertoire(&[]), window);
                let text = call_text(&tools, CREATE_REPERTOIRE, create.clone()).await;
                assert!(text.contains(expected), "{expected}: {text}");
                let asked = fake.asked.lock().unwrap();
                let [PersonalToolCall::CreateRepertoire { name, color, pgn }] = asked.as_slice()
                else {
                    panic!("one creation asked: {asked:?}");
                };
                assert_eq!((name.as_str(), *color), ("Caro-Kann", PersonalColor::Black));
                assert_eq!(pgn.matches("[Orientation \"black\"]").count(), 2, "{pgn}");
                assert!(pgn.contains("3. e5 {My line.} *"), "{pgn}");
            }
            // Chapters from two starts make no file, and nothing is asked.
            let fake = bridge(Ok(PersonalToolOutcome::Ok { text: "x".into() }));
            let window: Arc<dyn PersonalToolBridge> = fake.clone();
            let tools = in_window(s.tools(true, false).with_repertoire(&[]), window);
            let two = json!({ "name": "Mixed", "color": "white", "chapters": [
                { "title": "A", "line": ["e4"] },
                { "title": "B", "line": ["d5"], "fen": CARO.replace(" w ", " b ") },
            ] });
            let text = call_text(&tools, CREATE_REPERTOIRE, two).await;
            assert!(text.contains("Nothing was created"), "{text}");
            assert!(fake.asked.lock().unwrap().is_empty());
        }

        #[tokio::test]
        async fn lines_and_chapters_are_repertoire_changes_and_a_chapter_is_undone_by_its_place() {
            let s = setup(e4_e5()).await;
            let files = files();
            let alias = files[0].alias.clone();
            holds(&s, vec![head("Open games", None)]);
            *s.games.file_text.lock().unwrap() =
                Some("[White \"Open games\"]\n\n1. e4 e5 *\n".into());
            let tools = s.tools(true, false).with_repertoire(&files);
            let chapter = format!("{alias}:1");
            let read = call_text(
                &tools,
                READ_REPERTOIRE,
                json!({ "file": alias, "chapter": 1 }),
            )
            .await;
            assert!(
                read.contains(&chapter) && read.contains("1. e4 e5"),
                "{read}"
            );
            // A chapter's comments go through the game tools by its name; that is a comment change.
            let comment = call(&tools, json!({ "games": [on_e4(&chapter, "Centre.")] })).await;
            assert_eq!(comment["games"][0]["outcome"], "written", "{comment}");
            let answer = call_text(
                &tools,
                WRITE_REPERTOIRE,
                json!({ "file": alias,
                        "add_lines": [{ "chapter": 1, "line": ["e4", "e5", "Nf3"] }],
                        "add_chapters": [{ "title": "Scotch", "line": ["e4", "e5", "Nf3", "Nc6", "d4"] }] }),
            )
            .await;
            assert!(
                answer.contains("\"written\"") && answer.contains("\"added\""),
                "{answer}"
            );
            let changes = s
                .notebook
                .list_coach_changes(Some(TURN.into()))
                .await
                .unwrap();
            let kinds: Vec<_> = changes.iter().map(|change| change.entry_kind).collect();
            assert_eq!(
                kinds
                    .iter()
                    .filter(|kind| **kind == CoachChangeKind::Repertoire)
                    .count(),
                2,
                "{kinds:?}"
            );
            assert!(kinds.contains(&CoachChangeKind::GameComment), "{kinds:?}");
            assert!(changes.iter().all(|change| change.can_undo));
            let (undone, skipped, failed) = undo_turn(&s.games, &s.notebook).await;
            assert_eq!((undone, failed), (3, 0), "skipped {skipped}");
            assert!(s
                .games
                .targets
                .lock()
                .unwrap()
                .iter()
                .any(|target| matches!(target, RestoreTarget::Chapter { ordinal: 1, .. })));
        }

        #[tokio::test]
        async fn a_chapter_waits_for_any_unsaved_tab_of_its_file_and_is_not_added_twice() {
            let s = setup(e4_e5()).await;
            let files = files();
            let alias = files[0].alias.clone();
            holds(&s, vec![head("Open games", None)]);
            let other_file = FileWorkspaceHandle::new(PathRef { id: "other".into() });
            let line = json!({ "title": "Scotch", "line": ["e4", "e5", "Nf3", "Nc6", "d4"] });
            let tools_with_busy = |busy: &[BusyGameInput]| {
                CommentWriteTools::new(
                    Arc::clone(&s.notebook),
                    Some(s.games.clone() as Arc<dyn CoachGameStore>),
                    Arc::clone(&s.cache),
                    RULES,
                    TURN.into(),
                    true,
                    &s.list,
                    &s.sources,
                    None,
                    None,
                    Some(Arc::new(Window::with(busy))),
                    CancellationToken::new(),
                )
                .with_repertoire(&files)
            };
            // A dirty tab of the first chapter holds the file; another file's tree does not.
            let busy = [BusyGameInput::File {
                file: files[0].handle.clone(),
                game_number: 0,
                stamp: None,
            }];
            let answer = add_chapter(&tools_with_busy(&busy), &alias, line.clone()).await;
            assert!(answer.contains("unsaved changes"), "{answer}");
            let elsewhere = [BusyGameInput::WholeFile { file: other_file }];
            let answer = add_chapter(&tools_with_busy(&elsewhere), &alias, line.clone()).await;
            assert!(answer.contains("\"added\""), "{answer}");
            // The file's last chapter is this one now, written with other line endings.
            let created = s.games.created.lock().unwrap()[0].clone();
            *s.games.chapters.lock().unwrap() = FileChapters {
                revision: "rev2".into(),
                heads: vec![head("Open games", None), head("Scotch", None)],
                last: Some(created.replace('\n', "\r\n")),
            };
            let answer = add_chapter(&tools_with_busy(&[]), &alias, line).await;
            assert!(answer.contains("exactly this one"), "{answer}");
            assert_eq!(s.games.created.lock().unwrap().len(), 1);
        }

        /// As with games: a window that hangs is asked for the first chapter only.
        #[tokio::test]
        async fn a_window_that_does_not_answer_ends_the_adding_of_chapters() {
            let s = setup(e4_e5()).await;
            let files = files();
            holds(&s, vec![head("Open games", None)]);
            let silent = bridge(Err(BridgeFailure::TooSlow));
            let mut tools = s.tools(true, false).with_repertoire(&files);
            tools.bridge = Some(silent.clone());
            let arguments = json!({ "file": files[0].alias, "add_chapters": [
                { "title": "Scotch", "line": ["e4", "e5", "Nf3", "Nc6", "d4"] },
                { "title": "Italian", "line": ["e4", "e5", "Nf3", "Nc6", "Bc4"] },
            ] });
            let answer = call_text(&tools, WRITE_REPERTOIRE, arguments).await;
            assert_eq!(answer.matches("notAttempted").count(), 2, "{answer}");
            assert!(answer.contains("could not tell"), "{answer}");
            assert_eq!(*silent.asked.lock().unwrap(), [PersonalToolCall::BusyGames]);
            assert!(s.games.created.lock().unwrap().is_empty());
        }

        #[tokio::test]
        async fn a_chapter_without_a_known_stamp_or_confirmation_offers_no_undo() {
            let s = setup(e4_e5()).await;
            let files = files();
            let alias = files[0].alias.clone();
            holds(&s, vec![head("Open games", None)]);
            let tools = s.tools(true, false).with_repertoire(&files);
            *s.games.chapter_stamp_unknown.lock().unwrap() = true;
            let line = json!({ "title": "Scotch", "line": ["e4", "e5", "Nf3", "Nc6", "d4"] });
            let answer = add_chapter(&tools, &alias, line).await;
            assert!(
                answer.contains("\"added\"") && answer.contains("cannot be undone"),
                "{answer}"
            );
            let changes = s
                .notebook
                .list_coach_changes(Some(TURN.into()))
                .await
                .unwrap();
            assert!(!changes[0].can_undo);
            // A write that may have happened: unconfirmed, and the file's views look again.
            *s.games.commit.lock().unwrap() = Answer::Uncertain;
            let changed = s.games.changed();
            let line = json!({ "title": "Italian", "line": ["e4", "e5", "Nf3", "Nc6", "Bc4"] });
            let answer = add_chapter(&tools, &alias, line).await;
            assert!(answer.contains("\"unconfirmed\""), "{answer}");
            assert_eq!(s.games.changed(), changed + 1);
            assert_eq!(
                s.games.changed_at.lock().unwrap().last(),
                Some(&GameLocation::File {
                    file: files[0].handle.clone(),
                    ordinal: 1
                })
            );
        }

        #[tokio::test]
        async fn a_file_that_cannot_be_read_says_why_and_a_bad_file_name_makes_nothing() {
            let s = setup(e4_e5()).await;
            let files = files();
            let alias = files[0].alias.clone();
            let tools = s.tools(true, false).with_repertoire(&files);
            for (fail, words) in [
                ((|| Error::FileTrashed) as fn() -> Error, "in the trash"),
                (|| Error::ResourceLimit("big".into()), "too large"),
                (|| Error::Conflict("odd".into()), "could not be read"),
                (
                    || Error::Io(Box::new(std::io::ErrorKind::NotFound.into())),
                    "no longer there",
                ),
            ] {
                *s.games.chapters_fail.lock().unwrap() = Some(fail);
                let listing = call_text(&tools, READ_REPERTOIRE, json!({ "file": alias })).await;
                assert!(listing.contains(words), "{words}: {listing}");
                let line = json!({ "title": "Scotch", "line": ["e4"] });
                let answer = add_chapter(&tools, &alias, line).await;
                assert!(answer.contains(words), "{words}: {answer}");
            }
            // A chapter of a file that is gone says so, to read and to write.
            *s.games.file_read.lock().unwrap() =
                Some(|| ReadOutcome::Refused(ReadRefusal::FileGone));
            let read = call_text(
                &tools,
                READ_REPERTOIRE,
                json!({ "file": alias, "chapter": 1 }),
            )
            .await;
            assert!(read.contains("no longer in the Library"), "{read}");
            let comment = call(
                &tools,
                json!({ "games": [on_e4(&format!("{alias}:1"), "x")] }),
            )
            .await;
            assert_eq!(comment["games"][0]["outcome"], "refused", "{comment}");
            let reason = comment["games"][0]["reason"].as_str().unwrap();
            assert!(reason.contains("no longer in the Library"), "{reason}");
            // A file that is there but ends earlier has no such chapter; the file is not read
            // again for it (reading its chapters fails here).
            *s.games.file_read.lock().unwrap() = Some(|| ReadOutcome::Missing);
            let read = call_text(
                &tools,
                READ_REPERTOIRE,
                json!({ "file": alias, "chapter": 9 }),
            )
            .await;
            assert!(read.contains("no such chapter"), "{read}");
            let fake = bridge(Ok(PersonalToolOutcome::Ok { text: "x".into() }));
            let window: Arc<dyn PersonalToolBridge> = fake.clone();
            let tools = in_window(s.tools(true, false).with_repertoire(&[]), window);
            for name in ["Caro/Kann", "e4: main", ".hidden", "a|b"] {
                let create = json!({ "name": name, "color": "black",
                                     "chapters": [{ "title": "Main", "line": ["e4", "c6"] }] });
                let text = call_text(&tools, CREATE_REPERTOIRE, create).await;
                assert!(text.contains("Nothing was created"), "{name}: {text}");
            }
            assert!(fake.asked.lock().unwrap().is_empty());
        }

        #[test]
        fn lines_and_chapters_say_whose_comments_they_carry() {
            let specs = write_specs();
            let write = specs
                .iter()
                .find(|spec| spec.name == WRITE_REPERTOIRE)
                .unwrap();
            let properties = &write.parameters["properties"];
            for part in ["add_lines", "add_chapters"] {
                assert!(
                    properties[part]["items"]["properties"]["by_player"].is_object(),
                    "{part}"
                );
            }
            // A new chapter's line is as long as a variation may be; a line added later is longer.
            let max =
                |part: &str| properties[part]["items"]["properties"]["line"]["maxItems"].clone();
            assert_eq!(max("add_chapters"), json!(MAX_VARIATION_PLIES));
            assert!(max("add_lines").as_u64() > max("add_chapters").as_u64());
            let create = specs
                .iter()
                .find(|spec| spec.name == CREATE_REPERTOIRE)
                .unwrap();
            let fen = &create.parameters["properties"]["chapters"]["items"]["properties"]["fen"];
            assert!(
                fen["description"]
                    .as_str()
                    .unwrap()
                    .contains("the same for every chapter"),
                "{fen}"
            );
        }
    }
}

/// More changes that cannot be undone than one batch takes never hide the ones before them, and a
/// second undo finds nothing left of what the first gave back.
#[tokio::test]
async fn the_undo_of_a_job_reaches_every_change_and_can_be_repeated() {
    use super::notebook::{job_tests::job_of, JobAction, JobPause, JobStepEnd, JOB_UNDO_BATCH};
    let (notebook, files, _dir) = stores();
    let games = MemoryGames::new(e4_e5());
    let id = notebook.create_coach_job(job_of(1)).await.unwrap().id;
    notebook
        .begin_job_step(id.clone(), 0, TURN.into())
        .await
        .unwrap();
    let outcome = write(&games, &notebook, &comment("Centre."), &[]).await;
    assert!(matches!(outcome, GameWriteOutcome::Written { .. }));
    for index in 0..JOB_UNDO_BATCH {
        notebook
            .record_coach_game_change(CoachGameRecord {
                turn_id: TURN.into(),
                entry_id: format!("{SOURCE}#{index}"),
                title: "Edited since".into(),
                action: CoachChangeAction::Changed,
                kind: CoachChangeKind::GameComment,
                previous_game: None,
            })
            .await
            .unwrap();
    }
    notebook
        .end_job_step(
            id.clone(),
            0,
            TURN.into(),
            JobStepEnd::More("".into()),
            None,
        )
        .await
        .unwrap();
    let batch = |before| {
        undo_selected(
            &games,
            &notebook,
            &files,
            CoachUndoSelection::Job {
                job: id.clone(),
                before,
            },
        )
    };
    assert_eq!(batch(None).await, Err(NotebookError::Conflict));
    notebook
        .change_coach_job(
            id.clone(),
            JobAction::Pause {
                reason: JobPause::Player,
            },
        )
        .await
        .unwrap();
    // Paused is not enough: the job could go on into what was just restored.
    assert_eq!(batch(None).await, Err(NotebookError::Conflict));
    notebook.end_coach_job(id.clone()).await.unwrap();
    for undone_now in [1, 0] {
        let mut before = None;
        let (mut undone, mut skipped) = (0, 0);
        loop {
            let outcome = batch(before).await.unwrap();
            undone += outcome.undone();
            skipped += outcome.skipped();
            before = outcome.next;
            if before.is_none() {
                break;
            }
        }
        assert_eq!((undone, skipped as usize), (undone_now, JOB_UNDO_BATCH));
        assert_eq!(games.moves(), e4_e5());
    }
}

/// A batch that ends with an error names no place to go on from: what it did not reach would be
/// passed over.
#[tokio::test]
async fn a_batch_of_a_jobs_undo_that_ends_early_has_no_next_one() {
    use super::notebook::{job_tests::job_of, JobAction, JOB_UNDO_BATCH};
    let (notebook, files, dir) = stores();
    let games = MemoryGames::new(e4_e5());
    let id = notebook.create_coach_job(job_of(1)).await.unwrap().id;
    // The oldest changes of a full batch are notes whose record is corrupt, the newest is a game.
    let note = note_in_turn(&notebook, TURN, "Note").await;
    rusqlite::Connection::open(dir.path().join("coach").join("notebook.db3"))
        .unwrap()
        .execute(
            "UPDATE CoachChanges SET Action = 'changed' WHERE Id = ?1",
            [&note],
        )
        .unwrap();
    for index in 0..JOB_UNDO_BATCH {
        notebook
            .record_coach_game_change(CoachGameRecord {
                turn_id: TURN.into(),
                entry_id: format!("{SOURCE}#{index}"),
                title: "Edited since".into(),
                action: CoachChangeAction::Changed,
                kind: CoachChangeKind::GameComment,
                previous_game: None,
            })
            .await
            .unwrap();
    }
    let outcome = write(&games, &notebook, &comment("Centre."), &[]).await;
    assert!(matches!(outcome, GameWriteOutcome::Written { .. }));
    notebook.give_changes_to_job(TURN, &id).await;
    notebook
        .change_coach_job(id.clone(), JobAction::Stop)
        .await
        .unwrap();
    // The first batch has no error and names the next one; the second meets the corrupt record.
    let batch = |before| CoachUndoSelection::Job {
        job: id.clone(),
        before,
    };
    let first = undo_selected(&games, &notebook, &files, batch(None))
        .await
        .unwrap();
    assert_eq!((first.undone(), first.stopped), (1, None));
    assert!(first.next.is_some());
    // Written again, the game is undone in the batch that then fails: 1 game, 48 others, the note.
    write(&games, &notebook, &comment("Again."), &[]).await;
    notebook.give_changes_to_job(TURN, &id).await;
    rusqlite::Connection::open(dir.path().join("coach").join("notebook.db3"))
        .unwrap()
        .execute(
            "DELETE FROM CoachChanges WHERE Seq IN (SELECT Seq FROM CoachChanges \
             WHERE EntryTitle = 'Edited since' ORDER BY Seq LIMIT 2)",
            [],
        )
        .unwrap();
    let ended = undo_selected(&games, &notebook, &files, batch(None))
        .await
        .unwrap();
    assert_eq!(ended.items.len(), JOB_UNDO_BATCH);
    assert_eq!(ended.stopped, Some(NotebookError::Storage));
    assert_eq!(ended.next, None);
}
