//! The Coach's changes of the player's stored games (Coach write access, area 2): comments,
//! symbols, variations, details, and games it creates; the write and the undo across the change log
//! and the game's store.
//!
//! A write is recorded before the game is written: the change holds the content its undo
//! restores, the stamp the game had and the stamp it will have. The record is removed only when
//! the write failed before anything was installed; otherwise it stays, and an undo reconciles a
//! game that still holds the previous content. Undo restores the kept content only while the
//! game holds the written stamp; a game changed since is skipped, a failing store is reported as
//! failed, never as skipped. Every write and restore tells open views through
//! [`CoachGameChanged`].
//!
//! Two writes learn the written stamp only from the write: a plain database's details and a created
//! game. Their record is completed afterwards; when that fails, the change stays and is reported as
//! one that cannot be undone.

use std::sync::Arc;

use async_trait::async_trait;
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use specta::Type;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use super::{
    game_comment_edit::{edit_game, mainline_uci, CommentOperation, EditRefusal, MoveAnnotations},
    game_note_game::NoteGame,
    game_note_tools::{ReviewSourceInput, NOT_WHERE_REVIEWED},
    material_file::MaterialFileStore,
    notebook::{
        undo_coach_change_with_file, undo_coach_changes_with_files, undo_material_text_change,
        CoachChangeAction, CoachChangeKind, CoachGameRecord, CoachUndoItem, CoachUndoOutcome,
        CoachUndoSelection, MaterialTextUndo, NotebookError, NotebookStore, PlannedCoachChange,
    },
};
use crate::{
    db::{
        coach_game_details::{
            insert_game, is_linked_collection, prepare_details, DetailsChange, DetailsOutcome,
        },
        coach_game_write::{
            commit_write, prepare_write, read_game_for_edit, restore_game, CoachGameRef,
            GameForEdit, GameLocation, PreparedWrite, ReadOutcome, RestoreOutcome, RestoreTarget,
        },
        coach_repertoire::{append_chapter, read_chapters, FileChapters},
    },
    error::Error,
    infra::path_authority::{DatabaseHandle, FileWorkspaceHandle},
    pgn::game_stamp,
    AppState,
};

/// A Coach write or restore changed a stored game: open views of it read it again. A plain
/// database's game names its database and id; a linked collection's game names its PGN file and
/// position, as does a game of any other PGN file.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CoachGameChanged {
    pub database: Option<DatabaseHandle>,
    pub game_id: Option<i32>,
    pub file: Option<FileWorkspaceHandle>,
    pub game_number: Option<i32>,
}

impl CoachGameChanged {
    fn of(location: &GameLocation) -> Self {
        match location {
            GameLocation::Plain { database, game_id } => Self {
                database: Some(database.clone()),
                game_id: Some(*game_id),
                file: None,
                game_number: None,
            },
            GameLocation::Linked { file, ordinal, .. } | GameLocation::File { file, ordinal } => {
                Self {
                    database: None,
                    game_id: None,
                    file: Some(file.clone()),
                    game_number: Some(*ordinal),
                }
            }
        }
    }
}

/// The stored games the Coach writes and restores.
#[async_trait]
pub(crate) trait CoachGameStore: Send + Sync {
    async fn read(
        &self,
        game: CoachGameRef,
        token: &CancellationToken,
    ) -> Result<ReadOutcome, Error>;
    /// Checks a change of the game's details and builds its write.
    async fn prepare_details(
        &self,
        game: &GameForEdit,
        change: &DetailsChange,
        token: &CancellationToken,
    ) -> Result<DetailsOutcome, Error>;
    /// Whether the database's games live in the PGN files of a linked collection.
    async fn is_linked(
        &self,
        database: &DatabaseHandle,
        token: &CancellationToken,
    ) -> Result<bool, Error>;
    /// Adds one game: to a plain database, or after the last game of a Library file.
    async fn create(
        &self,
        place: &NewGamePlace,
        pgn: String,
        token: &CancellationToken,
    ) -> Result<CreatedGame, Error>;
    /// What a repertoire file's chapters are called and start from.
    async fn chapters(
        &self,
        file: &FileWorkspaceHandle,
        token: &CancellationToken,
    ) -> Result<FileChapters, Error>;
    async fn commit(
        &self,
        write: &PreparedWrite,
        token: &CancellationToken,
    ) -> Result<String, Error>;
    async fn restore(
        &self,
        target: RestoreTarget,
        written_stamp: &str,
        previous_stamp: &str,
        previous: Vec<u8>,
        token: &CancellationToken,
    ) -> Result<RestoreOutcome, Error>;
    /// Tells open views that the game changed.
    fn changed(&self, location: &GameLocation);
}

/// The app's game stores, with the app to tell open views.
pub(crate) struct NativeCoachGames<R: tauri::Runtime> {
    state: AppState,
    app: tauri::AppHandle<R>,
}

impl<R: tauri::Runtime> NativeCoachGames<R> {
    pub(crate) fn new(state: AppState, app: tauri::AppHandle<R>) -> Self {
        Self { state, app }
    }

    /// The app's stores, when the app state is managed.
    pub(crate) fn of(app: &tauri::AppHandle<R>) -> Option<Arc<dyn CoachGameStore>> {
        let state = tauri::Manager::try_state::<AppState>(app)?;
        Some(Arc::new(Self::new(state.inner().clone(), app.clone())))
    }
}

#[async_trait]
impl<R: tauri::Runtime> CoachGameStore for NativeCoachGames<R> {
    async fn read(
        &self,
        game: CoachGameRef,
        token: &CancellationToken,
    ) -> Result<ReadOutcome, Error> {
        read_game_for_edit(&self.state, game, token).await
    }

    async fn prepare_details(
        &self,
        game: &GameForEdit,
        change: &DetailsChange,
        token: &CancellationToken,
    ) -> Result<DetailsOutcome, Error> {
        prepare_details(&self.state, game, change, token).await
    }

    async fn is_linked(
        &self,
        database: &DatabaseHandle,
        token: &CancellationToken,
    ) -> Result<bool, Error> {
        is_linked_collection(&self.state, database, token).await
    }

    async fn create(
        &self,
        place: &NewGamePlace,
        pgn: String,
        token: &CancellationToken,
    ) -> Result<CreatedGame, Error> {
        match place {
            NewGamePlace::Database { database, .. } => {
                let game = insert_game(&self.state, database.clone(), pgn, token).await?;
                Ok(CreatedGame {
                    location: GameLocation::Plain {
                        database: database.clone(),
                        game_id: game.id,
                    },
                    stamp: Some(game.stamp),
                })
            }
            NewGamePlace::File {
                file,
                ordinal,
                revision,
            } => {
                let stamp =
                    append_chapter(&self.state, file, *ordinal, revision.clone(), pgn, token)
                        .await?;
                Ok(CreatedGame {
                    location: GameLocation::File {
                        file: file.clone(),
                        ordinal: *ordinal,
                    },
                    stamp,
                })
            }
        }
    }

    async fn chapters(
        &self,
        file: &FileWorkspaceHandle,
        token: &CancellationToken,
    ) -> Result<FileChapters, Error> {
        read_chapters(&self.state, file, token).await
    }

    async fn commit(
        &self,
        write: &PreparedWrite,
        token: &CancellationToken,
    ) -> Result<String, Error> {
        commit_write(&self.state, write, token).await
    }

    async fn restore(
        &self,
        target: RestoreTarget,
        written_stamp: &str,
        previous_stamp: &str,
        previous: Vec<u8>,
        token: &CancellationToken,
    ) -> Result<RestoreOutcome, Error> {
        restore_game(
            &self.state,
            target,
            written_stamp,
            previous_stamp,
            previous,
            token,
        )
        .await
    }

    fn changed(&self, location: &GameLocation) {
        use tauri_specta::Event as _;
        if let Err(error) = CoachGameChanged::of(location).emit(&self.app) {
            log::warn!("personal_coach: the game change could not be announced: {error}");
        }
    }
}

/// How a game change finds its game again and what its undo writes back, as recorded in
/// `CoachChanges.PreviousGame`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PreviousGame {
    /// The game source's stable key (`collection:<uuid>` / `database:<fileName>`), or `file` for a
    /// game of any other PGN file.
    pub source: String,
    #[serde(flatten)]
    pub game: KeptGame,
    pub previous_stamp: String,
    pub written_stamp: String,
    /// The content the undo writes back, base64.
    pub previous: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "store", rename_all = "camelCase")]
pub(crate) enum KeptGame {
    #[serde(rename_all = "camelCase")]
    Plain { game_id: i32 },
    #[serde(rename_all = "camelCase")]
    Linked { collection: String },
    /// A game of a PGN file that is no linked collection.
    #[serde(rename_all = "camelCase")]
    File {
        file: FileWorkspaceHandle,
        ordinal: i32,
    },
    /// The details of a plain database's game; its moves are not part of the undo.
    #[serde(rename_all = "camelCase")]
    PlainDetails { game_id: i32 },
    /// A game the Coach created; the undo deletes it.
    #[serde(rename_all = "camelCase")]
    Created { game_id: i32 },
    /// A chapter the Coach added at the end of a Library file; the undo deletes it while it is
    /// the file's last.
    #[serde(rename_all = "camelCase")]
    Chapter {
        file: FileWorkspaceHandle,
        ordinal: i32,
    },
}

/// The source key of a database among the turn's sources.
pub(crate) fn source_key_of<'a>(
    sources: &'a [ReviewSourceInput],
    database: &DatabaseHandle,
) -> Option<&'a str> {
    sources
        .iter()
        .find(|source| &source.database == database)
        .map(|source| source.source_id.as_str())
}

/// What a write changes in its game.
#[derive(Clone, Debug)]
pub(crate) enum GameEdit {
    Comments(Vec<CommentOperation>),
    Details(DetailsChange),
}

impl GameEdit {
    fn kind(&self) -> CoachChangeKind {
        match self {
            // Lines added from a chapter's start are a change of the repertoire.
            Self::Comments(operations)
                if !operations.is_empty()
                    && operations
                        .iter()
                        .all(|operation| matches!(operation, CommentOperation::AddLine { .. })) =>
            {
                CoachChangeKind::Repertoire
            }
            Self::Comments(_) => CoachChangeKind::GameComment,
            Self::Details(_) => CoachChangeKind::Game,
        }
    }
}

/// What one game's write came to. `touched` reads back the places a comment edit changed.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum GameWriteOutcome {
    Written {
        change_id: String,
        touched: Vec<MoveAnnotations>,
        /// `false` when the change is stored but its record could not be completed.
        undoable: bool,
    },
    /// The game already held exactly this.
    Unchanged {
        touched: Vec<MoveAnnotations>,
    },
    /// The write may have happened (a step after installing it failed); its record stays.
    Unconfirmed {
        change_id: String,
        undoable: bool,
    },
    Refused(String),
}

/// A failure that ends the whole call.
#[derive(Debug)]
pub(crate) enum GameWriteFailure {
    Cancelled,
    Notebook(NotebookError),
}

/// A stored game open in a tab with unsaved changes, in conflict, or unreadable: the Coach does
/// not write it. A linked game blocks by its file and position whatever the stamp, and by its
/// stamp.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum BusyGameInput {
    #[serde(rename_all = "camelCase")]
    Database {
        database: DatabaseHandle,
        game_id: i32,
    },
    #[serde(rename_all = "camelCase")]
    File {
        file: FileWorkspaceHandle,
        game_number: i32,
        #[serde(default)]
        #[specta(optional)]
        stamp: Option<String>,
    },
    /// A tab showing a whole file, such as a repertoire's tree: every game of the file, and a
    /// chapter added to it, wait.
    #[serde(rename_all = "camelCase")]
    WholeFile { file: FileWorkspaceHandle },
}

/// The most busy games a turn names.
pub(crate) const MAX_BUSY_GAMES: usize = 64;

/// Whether any tab with unsaved work shows a game of `file`: a chapter added to the file waits
/// for it, as a save of that tab would meet a changed file.
fn file_is_busy(busy: &[BusyGameInput], file: &FileWorkspaceHandle) -> bool {
    busy.iter().any(|game| match game {
        BusyGameInput::Database { .. } => false,
        BusyGameInput::File { file: at, .. } | BusyGameInput::WholeFile { file: at } => at == file,
    })
}

pub(super) fn is_busy(busy: &[BusyGameInput], location: &GameLocation, stamp: &str) -> bool {
    busy.iter().any(|game| match game {
        BusyGameInput::Database { database, game_id } => matches!(
            location,
            GameLocation::Plain { database: at, game_id: id } if database == at && game_id == id
        ),
        BusyGameInput::File {
            file,
            game_number,
            stamp: busy_stamp,
        } => location.file().is_some_and(|(at, ordinal)| {
            (file == at && *game_number == ordinal) || busy_stamp.as_deref() == Some(stamp)
        }),
        BusyGameInput::WholeFile { file } => location.file().is_some_and(|(at, _)| file == at),
    })
}

/// What a write needs besides the edit: the turn, the game, the source key of a plain
/// database's game (a linked game's key is its collection), the change's title, the games open
/// with unsaved changes and, for a reviewed game, its analysis key.
pub(crate) struct GameWrite<'a> {
    pub turn_id: &'a str,
    pub game: CoachGameRef,
    pub plain_source_key: Option<&'a str>,
    pub title: String,
    pub edit: &'a GameEdit,
    pub busy: &'a [BusyGameInput],
    /// A reviewed game's analysis key: the stored game must still be the one reviewed.
    pub reviewed_key: Option<&'a str>,
}

const BUSY: &str = "The game is open in a tab with unsaved changes; ask the player to save or \
                    close it first. Nothing was written.";
const NO_SOURCE: &str = "This database is not available for Coach writes right now.";

const TURN_LIMIT: &str = "This answer has written as many games as one answer may; nothing more \
                          was written.";
const STALE: &str = "The game changed while it was being written; nothing was changed. Read it \
                     again.";

fn entry_id(source_key: &str, location: &GameLocation) -> String {
    match location {
        GameLocation::Plain { game_id, .. } => format!("{source_key}#{game_id}"),
        GameLocation::Linked { .. } => source_key.to_owned(),
        GameLocation::File { file, ordinal } => {
            format!("{source_key}:{}#{ordinal}", file.path_ref().id)
        }
    }
}

fn kept_game(location: &GameLocation, edit: &GameEdit) -> KeptGame {
    match (location, edit) {
        (GameLocation::Plain { game_id, .. }, GameEdit::Comments(_)) => {
            KeptGame::Plain { game_id: *game_id }
        }
        (GameLocation::Plain { game_id, .. }, GameEdit::Details(_)) => {
            KeptGame::PlainDetails { game_id: *game_id }
        }
        (GameLocation::Linked { collection, .. }, _) => KeptGame::Linked {
            collection: collection.to_string(),
        },
        (GameLocation::File { file, ordinal }, _) => KeptGame::File {
            file: file.clone(),
            ordinal: *ordinal,
        },
    }
}

/// Writes one change into one game: read, edit, record, write, confirm.
pub(crate) async fn write_stored_game(
    store: &dyn CoachGameStore,
    notebook: &Arc<NotebookStore>,
    write: GameWrite<'_>,
    token: &CancellationToken,
) -> Result<GameWriteOutcome, GameWriteFailure> {
    let refused = |text: &str| Ok(GameWriteOutcome::Refused(text.to_owned()));
    let game = match store.read(write.game.clone(), token).await {
        Ok(ReadOutcome::Found(game)) => game,
        Ok(ReadOutcome::Missing) => return refused("The game is not in its database."),
        Ok(ReadOutcome::Refused(refusal)) => return refused(refusal.text()),
        Err(Error::Cancellation) => return Err(GameWriteFailure::Cancelled),
        Err(error) => {
            log::warn!(
                "personal_coach: a game could not be read for a write (turn_id={}): {}",
                write.turn_id,
                error.diagnostic()
            );
            return refused("The game's database could not be read.");
        }
    };
    let source_key = match &game.location {
        GameLocation::Plain { .. } => match write.plain_source_key {
            Some(key) => key.to_owned(),
            None => return refused(NO_SOURCE),
        },
        GameLocation::Linked { collection, .. } => format!("collection:{collection}"),
        GameLocation::File { .. } => "file".to_owned(),
    };
    if let Some(reviewed) = write.reviewed_key {
        // The analysis key of the stored main line, as a review computes it.
        let stored = mainline_uci(&game.moves, &game.start)
            .ok()
            .and_then(|uci| NoteGame::from_line(game.start_fen().unwrap_or(""), &uci).ok())
            .map(|note_game| note_game.analysis_key());
        if stored.as_deref() != Some(reviewed) {
            return refused(NOT_WHERE_REVIEWED);
        }
    }
    if is_busy(write.busy, &game.location, &game.stamp) {
        return refused(BUSY);
    }
    let (prepared, previous, touched) = match write.edit {
        GameEdit::Comments(operations) => {
            let edited = match edit_game(&game.moves, &game.start, operations, token) {
                Ok(Ok(edited)) => edited,
                Ok(Err(refusal)) => return refused(&refusal.text()),
                Err(_) => return Err(GameWriteFailure::Cancelled),
            };
            if !edited.changed {
                return Ok(GameWriteOutcome::Unchanged {
                    touched: edited.touched,
                });
            }
            let prepared = match prepare_write(&game, edited.moves, token) {
                Ok(Some(prepared)) => prepared,
                Ok(None) => return refused(&EditRefusal::NotEditable.text()),
                Err(Error::Cancellation) => return Err(GameWriteFailure::Cancelled),
                Err(_) => return refused(&EditRefusal::NotEditable.text()),
            };
            (prepared, game.previous.clone(), edited.touched)
        }
        GameEdit::Details(change) => match store.prepare_details(&game, change, token).await {
            Ok(DetailsOutcome::Prepared(prepared)) => {
                (prepared.write, prepared.previous, Vec::new())
            }
            Ok(DetailsOutcome::Unchanged) => {
                return Ok(GameWriteOutcome::Unchanged {
                    touched: Vec::new(),
                })
            }
            Ok(DetailsOutcome::NotEditable) => return refused(&EditRefusal::NotEditable.text()),
            Err(Error::Cancellation) => return Err(GameWriteFailure::Cancelled),
            Err(Error::InvalidInput(problem)) => {
                return refused(&format!("{problem}. Nothing was changed."))
            }
            Err(Error::StaleGame) => return refused(STALE),
            Err(error) => {
                log::warn!(
                    "personal_coach: a game's details could not be prepared (turn_id={}): {}",
                    write.turn_id,
                    error.diagnostic()
                );
                return refused("The game's database could not be read.");
            }
        },
    };
    if token.is_cancelled() {
        return Err(GameWriteFailure::Cancelled);
    }
    let mut previous = PreviousGame {
        source: source_key.clone(),
        game: kept_game(&game.location, write.edit),
        previous_stamp: game.stamp.clone(),
        written_stamp: prepared.written_stamp.clone(),
        previous: base64::engine::general_purpose::STANDARD.encode(&previous),
    };
    let stamp_known = !previous.written_stamp.is_empty();
    let record = CoachGameRecord {
        turn_id: write.turn_id.to_owned(),
        action: CoachChangeAction::Changed,
        kind: write.edit.kind(),
        entry_id: entry_id(&source_key, &game.location),
        title: write.title,
        // Without the stamp the undo cannot know its game: the record is completed after the write.
        previous_game: stamp_known.then(|| kept_json(&previous)).transpose()?,
    };
    let change_id = match notebook.record_coach_game_change(record).await {
        Ok(change_id) => change_id,
        Err(NotebookError::Full) => return refused(TURN_LIMIT),
        Err(NotebookError::Cancelled) => return Err(GameWriteFailure::Cancelled),
        Err(error) => return Err(GameWriteFailure::Notebook(error)),
    };
    match store.commit(&prepared, token).await {
        Ok(stamp) => {
            store.changed(&game.location);
            let undoable = stamp == previous.written_stamp || {
                previous.written_stamp = stamp;
                complete_record(notebook, &change_id, &previous).await
            };
            Ok(GameWriteOutcome::Written {
                change_id,
                touched,
                undoable,
            })
        }
        Err(error) if installed_nothing(&error) => {
            void_record(notebook, change_id).await;
            match error {
                Error::Cancellation => Err(GameWriteFailure::Cancelled),
                Error::StaleGame => refused(STALE),
                _ => refused("The game could not be written; nothing was changed."),
            }
        }
        Err(error) => {
            log::warn!(
                "personal_coach: a game's write is unconfirmed (turn_id={}, source={}): {}",
                write.turn_id,
                source_key,
                error.diagnostic()
            );
            store.changed(&game.location);
            Ok(GameWriteOutcome::Unconfirmed {
                change_id,
                undoable: stamp_known,
            })
        }
    }
}

fn kept_json(previous: &PreviousGame) -> Result<String, GameWriteFailure> {
    serde_json::to_string(previous).map_err(|_| GameWriteFailure::Notebook(NotebookError::Storage))
}

/// Completes a record with what only the write could tell; `false` when the change cannot be
/// undone because that failed.
async fn complete_record(
    notebook: &Arc<NotebookStore>,
    change_id: &str,
    previous: &PreviousGame,
) -> bool {
    let completed = match serde_json::to_string(previous) {
        Ok(json) => {
            notebook
                .update_coach_game_change(change_id.to_owned(), json)
                .await
        }
        Err(_) => Err(NotebookError::Storage),
    };
    if let Err(error) = &completed {
        log::warn!(
            "personal_coach: a game change's record could not be completed (change={change_id}): {error:?}"
        );
    }
    completed.is_ok()
}

/// Removes the record of a write that did not happen.
async fn void_record(notebook: &Arc<NotebookStore>, change_id: String) {
    if let Err(error) = notebook.void_coach_game_change(change_id.clone()).await {
        log::warn!(
            "personal_coach: an unwritten game change's record stays (change={change_id}): {error:?}"
        );
    }
}

/// Where a game the Coach creates goes.
#[derive(Clone, Debug)]
pub(crate) enum NewGamePlace {
    /// A plain database, with its source key in the turn.
    Database {
        database: DatabaseHandle,
        source_key: String,
    },
    /// After the last game of a Library file: `ordinal` is the place after it and `revision` the
    /// file as it was read, so a file changed since is not written.
    File {
        file: FileWorkspaceHandle,
        ordinal: i32,
        revision: String,
    },
}

/// A game the store added, with its stamp when the write could tell it.
#[derive(Clone, Debug)]
pub(crate) struct CreatedGame {
    pub location: GameLocation,
    pub stamp: Option<String>,
}

/// A game the Coach creates.
pub(crate) struct GameCreation<'a> {
    pub turn_id: &'a str,
    pub place: NewGamePlace,
    pub title: String,
    pub pgn: String,
    pub busy: &'a [BusyGameInput],
}

/// What creating one game came to.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum GameCreateOutcome {
    Created {
        change_id: String,
        location: GameLocation,
        /// `false` when the game is stored but its record could not be completed.
        undoable: bool,
    },
    /// The game may have been added; the change cannot be undone, because where it went is not
    /// known.
    Unconfirmed,
    Refused(String),
}

/// Adds one game: record, write, complete the record with the place and the stamp. The same game
/// twice in one turn is refused.
pub(crate) async fn create_stored_game(
    store: &dyn CoachGameStore,
    notebook: &Arc<NotebookStore>,
    creation: GameCreation<'_>,
    token: &CancellationToken,
) -> Result<GameCreateOutcome, GameWriteFailure> {
    let refused = |text: &str| Ok(GameCreateOutcome::Refused(text.to_owned()));
    let (source, entry_source) = match &creation.place {
        NewGamePlace::Database {
            database,
            source_key,
        } => {
            match store.is_linked(database, token).await {
                Ok(false) => {}
                Ok(true) => {
                    return refused(
                        "This database is linked to PGN files, whose games Studio reads from \
                         there; name another database.",
                    )
                }
                Err(Error::Cancellation) => return Err(GameWriteFailure::Cancelled),
                Err(error) => {
                    log::warn!(
                        "personal_coach: a database could not be read for a new game \
                         (turn_id={}): {}",
                        creation.turn_id,
                        error.diagnostic()
                    );
                    return refused("The database could not be read; nothing was created.");
                }
            }
            (source_key.clone(), source_key.clone())
        }
        NewGamePlace::File { file, .. } => {
            if file_is_busy(creation.busy, file) {
                return refused(
                    "The file is open in a tab with unsaved changes; ask the player to save or \
                     close it first. Nothing was added.",
                );
            }
            ("file".to_owned(), format!("file:{}", file.path_ref().id))
        }
    };
    let kind = match creation.place {
        NewGamePlace::Database { .. } => CoachChangeKind::Game,
        NewGamePlace::File { .. } => CoachChangeKind::Repertoire,
    };
    let record = CoachGameRecord {
        turn_id: creation.turn_id.to_owned(),
        action: CoachChangeAction::Written,
        kind,
        entry_id: format!("{entry_source}#new:{}", game_stamp(creation.pgn.as_bytes())),
        title: creation.title,
        previous_game: None,
    };
    let change_id = match notebook.record_coach_game_change(record).await {
        Ok(change_id) => change_id,
        Err(NotebookError::Full) => return refused(TURN_LIMIT),
        Err(NotebookError::Conflict) => {
            return refused("This answer has already created exactly this game.")
        }
        Err(NotebookError::Cancelled) => return Err(GameWriteFailure::Cancelled),
        Err(error) => return Err(GameWriteFailure::Notebook(error)),
    };
    match store.create(&creation.place, creation.pgn, token).await {
        Ok(created) => {
            store.changed(&created.location);
            let kept = match &created.location {
                GameLocation::Plain { game_id, .. } => {
                    Some(KeptGame::Created { game_id: *game_id })
                }
                GameLocation::File { file, ordinal } => Some(KeptGame::Chapter {
                    file: file.clone(),
                    ordinal: *ordinal,
                }),
                GameLocation::Linked { .. } => None,
            };
            // Without the stamp the undo could not tell the game from one changed since.
            let undoable = match (kept, created.stamp) {
                (Some(game), Some(written_stamp)) => {
                    let previous = PreviousGame {
                        source,
                        game,
                        previous_stamp: String::new(),
                        written_stamp,
                        previous: String::new(),
                    };
                    complete_record(notebook, &change_id, &previous).await
                }
                _ => false,
            };
            Ok(GameCreateOutcome::Created {
                change_id,
                location: created.location,
                undoable,
            })
        }
        Err(error) if installed_nothing(&error) || matches!(error, Error::NoMovesFound) => {
            void_record(notebook, change_id).await;
            match error {
                Error::Cancellation => return Err(GameWriteFailure::Cancelled),
                Error::StaleGame => return refused(STALE),
                _ => {}
            }
            log::warn!(
                "personal_coach: a game could not be created (turn_id={}, source={source}): {}",
                creation.turn_id,
                error.diagnostic()
            );
            refused("The game could not be created; nothing was changed.")
        }
        Err(error) => {
            log::warn!(
                "personal_coach: a new game is unconfirmed (turn_id={}, source={source}): {}",
                creation.turn_id,
                error.diagnostic()
            );
            // A chapter may be in its file by now: open views of the file look again.
            if let NewGamePlace::File { file, ordinal, .. } = &creation.place {
                store.changed(&GameLocation::File {
                    file: file.clone(),
                    ordinal: *ordinal,
                });
            }
            Ok(GameCreateOutcome::Unconfirmed)
        }
    }
}

/// A write error raised before anything reached the database or the file.
fn installed_nothing(error: &Error) -> bool {
    matches!(
        error,
        Error::StaleGame
            | Error::Cancellation
            | Error::InvalidInput(_)
            | Error::GameNotFound(_)
            | Error::Conflict(_)
            | Error::ResourceLimit(_)
    )
}

/// What undoing one game change came to.
enum GameUndo {
    Undone,
    Skipped,
    Failed,
}

async fn undo_game_change(
    notebook: &Arc<NotebookStore>,
    store: &dyn CoachGameStore,
    sources: &[ReviewSourceInput],
    change: &PlannedCoachChange,
    token: &CancellationToken,
) -> Result<GameUndo, NotebookError> {
    let Some(previous) = change
        .previous_game
        .as_deref()
        .and_then(|json| serde_json::from_str::<PreviousGame>(json).ok())
    else {
        return Ok(GameUndo::Skipped);
    };
    let Ok(content) = base64::engine::general_purpose::STANDARD.decode(&previous.previous) else {
        return Ok(GameUndo::Skipped);
    };
    let database = || {
        sources
            .iter()
            .find(|source| source.source_id == previous.source)
            .map(|source| source.database.clone())
    };
    let target = match &previous.game {
        KeptGame::Plain { game_id } => database().map(|database| RestoreTarget::Plain {
            database,
            game_id: *game_id,
        }),
        KeptGame::PlainDetails { game_id } => {
            database().map(|database| RestoreTarget::PlainDetails {
                database,
                game_id: *game_id,
            })
        }
        KeptGame::Created { game_id } => database().map(|database| RestoreTarget::Created {
            database,
            game_id: *game_id,
        }),
        KeptGame::Linked { collection } => Uuid::parse_str(collection)
            .ok()
            .map(|collection| RestoreTarget::Linked { collection }),
        KeptGame::File { file, ordinal } => Some(RestoreTarget::File {
            file: file.clone(),
            ordinal: *ordinal,
        }),
        KeptGame::Chapter { file, ordinal } => Some(RestoreTarget::Chapter {
            file: file.clone(),
            ordinal: *ordinal,
        }),
    };
    let Some(target) = target else {
        return Ok(GameUndo::Skipped);
    };
    match store
        .restore(
            target,
            &previous.written_stamp,
            &previous.previous_stamp,
            content,
            token,
        )
        .await
    {
        Ok(RestoreOutcome::Restored { location }) => {
            store.changed(&location);
            notebook
                .mark_coach_game_change_undone(change.change_id.clone())
                .await?;
            Ok(GameUndo::Undone)
        }
        Ok(RestoreOutcome::AlreadyRestored) => {
            notebook
                .mark_coach_game_change_undone(change.change_id.clone())
                .await?;
            Ok(GameUndo::Undone)
        }
        Ok(RestoreOutcome::Changed | RestoreOutcome::Missing | RestoreOutcome::Ambiguous) => {
            Ok(GameUndo::Skipped)
        }
        Err(Error::Cancellation) => Err(NotebookError::Cancelled),
        Err(error) => {
            log::warn!(
                "personal_coach: a game could not be restored (change={}, source={}): {}",
                change.change_id,
                previous.source,
                error.diagnostic()
            );
            Ok(GameUndo::Failed)
        }
    }
}

/// Undoes a set of Coach changes of every kind: games are restored one by one, newest first,
/// each marked undone on its own; the notebook's own changes then go through their one
/// transaction. A [`CoachUndoSelection::LastAnswer`] tries earlier turns until one undoes
/// something.
pub(crate) async fn undo_everywhere(
    notebook: &Arc<NotebookStore>,
    files: &MaterialFileStore,
    store: Option<&dyn CoachGameStore>,
    sources: &[ReviewSourceInput],
    selection: CoachUndoSelection,
    token: &CancellationToken,
) -> Result<CoachUndoOutcome, NotebookError> {
    for group in notebook.coach_undo_plan(selection).await? {
        let mut outcome = CoachUndoOutcome {
            turn_id: group.turn_id.clone(),
            ..CoachUndoOutcome::default()
        };
        // Changes undone in one notebook transaction, collected until a change that restores
        // another store (a game, a material's text) comes up: the group runs newest first, so a
        // later change of the same item is always undone before an earlier one.
        let mut others = Vec::new();
        for change in &group.changes {
            let restores_elsewhere = change.kind.is_some_and(CoachChangeKind::is_in_game_store)
                || change.material_text.is_some();
            if restores_elsewhere && !others.is_empty() {
                flush_notebook_undos(notebook, files, &mut others, &mut outcome).await?;
            }
            match change.kind {
                Some(kind) if kind.is_in_game_store() => {
                    if change.undone {
                        continue;
                    }
                    let result = match store {
                        Some(store) => {
                            undo_game_change(notebook, store, sources, change, token).await?
                        }
                        None => GameUndo::Skipped,
                    };
                    outcome.items.push(CoachUndoItem {
                        change_id: change.change_id.clone(),
                        entry_kind: change.kind,
                        entry_title: change.title.clone(),
                        undone: matches!(result, GameUndo::Undone),
                        failed: matches!(result, GameUndo::Failed),
                    });
                }
                Some(CoachChangeKind::Material) if change.material_text.is_some() => {
                    let Some((material_id, key)) = change.material_text.clone() else {
                        continue;
                    };
                    if change.undone {
                        continue;
                    }
                    let result = undo_material_text_change(
                        notebook,
                        files,
                        change.change_id.clone(),
                        material_id,
                        key,
                    )
                    .await?;
                    outcome.items.push(CoachUndoItem {
                        change_id: change.change_id.clone(),
                        entry_kind: change.kind,
                        entry_title: change.title.clone(),
                        undone: result == MaterialTextUndo::Undone,
                        failed: result == MaterialTextUndo::Failed,
                    });
                }
                Some(_) => others.push(change.change_id.clone()),
                None => outcome.items.push(CoachUndoItem {
                    change_id: change.change_id.clone(),
                    entry_kind: None,
                    entry_title: None,
                    undone: false,
                    failed: false,
                }),
            }
        }
        if !others.is_empty() {
            flush_notebook_undos(notebook, files, &mut others, &mut outcome).await?;
        }
        // An answer whose restores failed is the answer the Coach meant: report it, never fall
        // through to an earlier one.
        if group.turn_id.is_none() || outcome.undone() > 0 || outcome.failed() > 0 {
            return Ok(outcome);
        }
    }
    Ok(CoachUndoOutcome::default())
}

/// Undoes the collected notebook changes in one transaction and adds their outcome.
async fn flush_notebook_undos(
    notebook: &Arc<NotebookStore>,
    files: &MaterialFileStore,
    others: &mut Vec<String>,
    outcome: &mut CoachUndoOutcome,
) -> Result<(), NotebookError> {
    let ids = std::mem::take(others);
    let rest = undo_coach_changes_with_files(notebook, files, CoachUndoSelection::Ids(ids)).await?;
    outcome.items.extend(rest.items);
    outcome.material_ids.extend(rest.material_ids);
    Ok(())
}

/// Undoes one Coach change of any kind: a game change that was skipped is `InvalidInput`
/// ("changed in the meantime"), one whose restore failed `GameNotRestored`.
pub(crate) async fn undo_one_everywhere(
    notebook: &Arc<NotebookStore>,
    files: &MaterialFileStore,
    store: Option<&dyn CoachGameStore>,
    sources: &[ReviewSourceInput],
    change_id: String,
    token: &CancellationToken,
) -> Result<(), NotebookError> {
    let Some(change) = notebook.planned_coach_change(change_id.clone()).await? else {
        return Err(NotebookError::NotFound);
    };
    if let (Some((material_id, key)), false) = (change.material_text.clone(), change.undone) {
        return match undo_material_text_change(notebook, files, change_id, material_id, key).await?
        {
            MaterialTextUndo::Undone => Ok(()),
            MaterialTextUndo::Skipped => Err(NotebookError::InvalidInput),
            // The text could not be put back; the change stays and can be undone later.
            MaterialTextUndo::Failed => Err(NotebookError::Storage),
        };
    }
    if !change.kind.is_some_and(CoachChangeKind::is_in_game_store) {
        return undo_coach_change_with_file(notebook, files, change_id).await;
    }
    if change.undone {
        return Ok(());
    }
    let Some(store) = store else {
        return Err(NotebookError::InvalidInput);
    };
    match undo_game_change(notebook, store, sources, &change, token).await? {
        GameUndo::Undone => Ok(()),
        GameUndo::Skipped => Err(NotebookError::InvalidInput),
        GameUndo::Failed => Err(NotebookError::GameNotRestored),
    }
}
