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
    folder_tools::CoachFolderRenamed,
    game_comment_edit::{edit_game, mainline_uci, CommentOperation, EditRefusal, MoveAnnotations},
    game_note_game::stored_line_key,
    game_note_tools::ReviewSourceInput,
    material_file::MaterialFileStore,
    notebook::{
        list_coach_changes_with_files, undo_coach_change_with_file, undo_coach_changes_with_files,
        undo_material_text_change, CoachAnswerRef, CoachChangeAction, CoachChangeKind,
        CoachGameRecord, CoachUndoFailure, CoachUndoItem, CoachUndoOutcome, CoachUndoReason,
        CoachUndoResult, CoachUndoSelection, EarlierCoachAnswer, LaterGameChange, MaterialTextUndo,
        NotebookError, NotebookStore, PlannedCoachChange, RecordedGameChange,
    },
    personal_bridge::{BridgeFailure, PersonalToolBridge, PersonalToolCall, PersonalToolOutcome},
};
use crate::{
    db::{
        coach_game_details::{
            append_to_collection, collection_end, insert_game, prepare_details, DetailsChange,
            DetailsOutcome,
        },
        coach_game_write::{
            commit_write, prepare_write, read_game_for_edit, restore_game, CoachGameRef,
            GameForEdit, GameLocation, PreparedWrite, ReadOutcome, RestoreOutcome, RestoreTarget,
        },
        coach_repertoire::{append_chapter, read_chapters, FileChapters},
        linked_collections::CollectionEnd,
    },
    error::{Error, WORKSPACE_FILE_NAME_TAKEN},
    file_workspace::FolderRename,
    infra::path_authority::{DatabaseHandle, FileWorkspaceHandle},
    pgn::game_stamp,
    StudioState,
};

/// A Coach write or restore changed a stored game: open views of it read it again. A plain
/// database's game names its database and id; a game of a PGN file names the file and its
/// position, and the search index when the file is a linked collection's.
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
    /// The end of the PGN file a new game goes to when the database is a linked collection's.
    async fn collection_end(
        &self,
        database: &DatabaseHandle,
        token: &CancellationToken,
    ) -> Result<Option<CollectionEnd>, Error>;
    /// Adds one game: to a plain database, or after the last game of a PGN file.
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
    /// Renames a Library folder that is still called `from`.
    async fn rename_folder(
        &self,
        workspace: &FileWorkspaceHandle,
        folder: &FileWorkspaceHandle,
        from: &str,
        to: &str,
    ) -> Result<FolderRename, Error>;
    /// Tells the Library that a folder of `workspace` has another name.
    fn folder_renamed(&self, workspace: &FileWorkspaceHandle);
}

/// The app's game stores, with the app to tell open views.
pub(crate) struct NativeCoachGames<R: tauri::Runtime> {
    state: StudioState,
    app: tauri::AppHandle<R>,
}

impl<R: tauri::Runtime> NativeCoachGames<R> {
    pub(crate) fn new(state: StudioState, app: tauri::AppHandle<R>) -> Self {
        Self { state, app }
    }

    /// The app's stores, when the app state is managed.
    pub(crate) fn of(app: &tauri::AppHandle<R>) -> Option<Arc<dyn CoachGameStore>> {
        let state = tauri::Manager::try_state::<StudioState>(app)?;
        Some(Arc::new(Self::new(state.inner().clone(), app.clone())))
    }

    /// The search index of the linked collection whose PGN file this is; its game lists show the
    /// change too.
    fn collection_index(&self, file: &FileWorkspaceHandle) -> Option<DatabaseHandle> {
        let found = self
            .state
            .pgn_path_authority
            .collections()
            .and_then(|service| match service {
                Some(service) => service.database_of_source(file, &CancellationToken::new()),
                None => Ok(None),
            });
        found.unwrap_or_else(|error| {
            log::warn!(
                "personal_coach: the changed file's collection could not be read: {}",
                error.diagnostic()
            );
            None
        })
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

    async fn collection_end(
        &self,
        database: &DatabaseHandle,
        token: &CancellationToken,
    ) -> Result<Option<CollectionEnd>, Error> {
        collection_end(&self.state, database, token).await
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
                    game_id: Some(game.id),
                    stamp: Some(game.stamp),
                })
            }
            NewGamePlace::Collection(end) => {
                let added = append_to_collection(&self.state, end, pgn, token).await?;
                Ok(CreatedGame {
                    location: GameLocation::File {
                        file: end.file.clone(),
                        ordinal: end.ordinal,
                    },
                    game_id: added.game_id,
                    stamp: added.stamp,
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
                    game_id: None,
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
        let mut change = CoachGameChanged::of(location);
        if let Some(file) = &change.file {
            change.database = self.collection_index(file);
        }
        if let Err(error) = change.emit(&self.app) {
            log::warn!("personal_coach: the game change could not be announced: {error}");
        }
    }

    async fn rename_folder(
        &self,
        workspace: &FileWorkspaceHandle,
        folder: &FileWorkspaceHandle,
        from: &str,
        to: &str,
    ) -> Result<FolderRename, Error> {
        crate::file_workspace::rename_folder(
            &self.state,
            workspace.clone(),
            folder.clone(),
            Some(from.to_owned()),
            to.to_owned(),
        )
        .await
    }

    fn folder_renamed(&self, workspace: &FileWorkspaceHandle) {
        use tauri_specta::Event as _;
        let renamed = CoachFolderRenamed {
            workspace: workspace.clone(),
        };
        if let Err(error) = renamed.emit(&self.app) {
            log::warn!("personal_coach: the folder's new name could not be announced: {error}");
        }
    }
}

/// How a game change finds its game again and what its undo writes back, as recorded in
/// `CoachChanges.PreviousGame`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PreviousGame {
    /// The game source's stable key (`collection:<uuid>` / `database:<fileName>`), or `file` for a
    /// game of any other PGN file; a renamed folder's is `file:<handle id>`.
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
    /// A chapter, or a linked collection's game, the Coach added at the end of a PGN file; the undo
    /// deletes it while it is the file's last.
    #[serde(rename_all = "camelCase")]
    Chapter {
        file: FileWorkspaceHandle,
        ordinal: i32,
    },
    /// A Library folder the Coach renamed: the stamps are its names, and there is no content.
    #[serde(rename_all = "camelCase")]
    Folder {
        workspace: FileWorkspaceHandle,
        folder: FileWorkspaceHandle,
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
        /// The stamp the game has now.
        stamp: String,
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
    /// Nothing was written, for a reason that holds for every further write of the game as well.
    Blocked(WriteBlock),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum WriteBlock {
    /// The game is open in a tab with unsaved changes.
    Unsaved,
    /// The job of the turn keeps as many earlier contents as its undo may.
    JobIsFull,
}

impl WriteBlock {
    pub(super) fn text(self) -> &'static str {
        match self {
            Self::Unsaved => BUSY,
            Self::JobIsFull => {
                "This job keeps as many earlier contents as its undo may, so it can change nothing \
                 more. Nothing was changed."
            }
        }
    }
}

/// A failure that ends the whole call.
#[derive(Debug)]
pub(crate) enum GameWriteFailure {
    Cancelled,
    Notebook(NotebookError),
    /// The window did not tell which games are open with unsaved changes; it is not asked again
    /// for the rest of the call.
    OpenGamesUnknown,
}

/// A stored game open in a tab with unsaved changes, in conflict, or unreadable: the Coach does
/// not write it. A linked game blocks by its file and position whatever the stamp, and by its
/// stamp.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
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

/// The most busy games the window names; with more, the Coach writes none.
pub(crate) const MAX_BUSY_GAMES: usize = 64;

/// The stored games open with unsaved work, as the window that started the turn has them now. Asked
/// right before each write, because the player goes on editing while the Coach answers.
pub(super) async fn busy_games(
    window: Option<&dyn PersonalToolBridge>,
    turn_id: &str,
    token: &CancellationToken,
) -> Result<Vec<BusyGameInput>, GameWriteFailure> {
    let answer = match window {
        Some(window) => window.ask(PersonalToolCall::BusyGames, token).await,
        None => Err(BridgeFailure::Unavailable),
    };
    match answer {
        Ok(PersonalToolOutcome::BusyGames { games }) => Ok(games),
        Err(BridgeFailure::Cancelled) => Err(GameWriteFailure::Cancelled),
        other => {
            log::warn!(
                "personal_coach: no game was written, the games open with unsaved changes are not \
                 known (turn_id={turn_id}): {other:?}"
            );
            Err(GameWriteFailure::OpenGamesUnknown)
        }
    }
}

/// Whether any tab with unsaved work shows a game of `file`: a chapter or game is not added to the
/// file then, as a save of that tab would meet a changed file.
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
/// database's game (a linked game's key is its collection), the change's title, the window
/// that knows the games open with unsaved changes and, for a game known by its moves, the main
/// line it must still have.
pub(crate) struct GameWrite<'a> {
    pub turn_id: &'a str,
    pub game: CoachGameRef,
    pub plain_source_key: Option<&'a str>,
    pub title: String,
    pub edit: &'a GameEdit,
    pub window: Option<&'a dyn PersonalToolBridge>,
    /// The stored game must still have this main line.
    pub expected_line: Option<&'a ExpectedLine>,
    /// The stored game must still be exactly the one the edit was decided on.
    pub expected_stamp: Option<&'a str>,
}

/// The main line a stored game must have to be written: numbers name another game after a sync
/// download or a restored version.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ExpectedLine {
    /// The analysis key of the start position and main line.
    pub key: String,
    /// What the model reads when the stored game has another one.
    pub refusal: &'static str,
}

const BUSY: &str = "The game is open in a tab with unsaved changes; ask the player to save or \
                    close it first. Nothing was written.";
const FILE_BUSY: &str =
    "The file is open in a tab with unsaved changes; ask the player to save or \
                         close it first. Nothing was added.";
/// What the model reads for [`GameWriteFailure::OpenGamesUnknown`].
pub(super) const OPEN_GAMES_UNKNOWN: &str =
    "Studio could not tell which games are open with unsaved changes; nothing more was written. \
     Ask the player to save or close edited games, then try once more.";
const NO_SOURCE: &str = "This database is not available for Coach writes right now.";

pub(super) const TURN_LIMIT: &str =
    "This answer has changed as many games and folders as one answer may; nothing more was \
     changed.";
const STALE: &str = "The game changed while it was being written; nothing was changed. Read it \
                     again.";
const CHANGED_SINCE_READ: &str =
    "The game changed after it was read; nothing was changed. Try the call once more.";
const STALE_PLACE: &str =
    "The file changed while the game was being added; nothing was added. Try \
                           it once more.";

/// The source of a game of a PGN file that is no linked collection.
const FILE_SOURCE: &str = "file";

/// The source of a linked collection's games.
fn collection_source(collection: Uuid) -> String {
    format!("collection:{collection}")
}

/// The entry source of a Library file's games.
pub(super) fn file_source(file: &FileWorkspaceHandle) -> String {
    format!("file:{}", file.path_ref().id)
}

/// What the entry id of every game created in `entry_source` begins with.
fn new_game_prefix(entry_source: &str) -> String {
    format!("{entry_source}#new:")
}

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

/// Writes one change into one game: read, edit, ask for unsaved work, record, write, confirm.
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
        GameLocation::Linked { collection, .. } => collection_source(*collection),
        GameLocation::File { .. } => FILE_SOURCE.to_owned(),
    };
    if let Some(expected) = write.expected_line {
        let stored = mainline_uci(&game.moves, &game.start)
            .ok()
            .and_then(|uci| stored_line_key(game.start_fen().unwrap_or(""), &uci).ok());
        if stored.as_deref() != Some(expected.key.as_str()) {
            return refused(expected.refusal);
        }
    }
    if write
        .expected_stamp
        .is_some_and(|stamp| stamp != game.stamp)
    {
        return refused(CHANGED_SINCE_READ);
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
    // Asked last, so that an edit the player begins meanwhile is seen.
    let busy = busy_games(write.window, write.turn_id, token).await?;
    if is_busy(&busy, &game.location, &game.stamp) {
        return Ok(GameWriteOutcome::Blocked(WriteBlock::Unsaved));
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
        Ok(RecordedGameChange::Recorded(change_id)) => change_id,
        Ok(RecordedGameChange::JobIsFull) => {
            return Ok(GameWriteOutcome::Blocked(WriteBlock::JobIsFull))
        }
        Err(NotebookError::Full) => return refused(TURN_LIMIT),
        Err(NotebookError::Cancelled) => return Err(GameWriteFailure::Cancelled),
        Err(error) => return Err(GameWriteFailure::Notebook(error)),
    };
    match store.commit(&prepared, token).await {
        Ok(stamp) => {
            store.changed(&game.location);
            let undoable = stamp == previous.written_stamp || {
                previous.written_stamp.clone_from(&stamp);
                complete_record(notebook, &change_id, &previous).await
            };
            Ok(GameWriteOutcome::Written {
                change_id,
                touched,
                undoable,
                stamp,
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
pub(super) async fn void_record(notebook: &Arc<NotebookStore>, change_id: String) {
    if let Err(error) = notebook.void_coach_game_change(change_id.clone()).await {
        log::warn!(
            "personal_coach: an unwritten game change's record stays (change={change_id}): {error:?}"
        );
    }
}

/// Where a game the Coach creates goes.
#[derive(Clone, Debug)]
pub(crate) enum NewGamePlace {
    /// A database, with its source key in the turn. [`create_stored_game`] turns the search index
    /// of a linked collection into the end of its PGN file.
    Database {
        database: DatabaseHandle,
        source_key: String,
    },
    /// After the last game of a linked collection's PGN file.
    Collection(CollectionEnd),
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
    /// The game's id in its database, when it is in one and the id could be read.
    pub game_id: Option<i32>,
    pub stamp: Option<String>,
}

/// A game the Coach creates.
pub(crate) struct GameCreation<'a> {
    pub turn_id: &'a str,
    pub place: NewGamePlace,
    pub title: String,
    pub pgn: String,
    pub window: Option<&'a dyn PersonalToolBridge>,
}

/// What creating one game came to.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum GameCreateOutcome {
    Created {
        change_id: String,
        /// As in [`CreatedGame`].
        game_id: Option<i32>,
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
    let mut place = creation.place;
    if let NewGamePlace::Database { database, .. } = &place {
        match store.collection_end(database, token).await {
            Ok(None) => {}
            Ok(Some(end)) => place = NewGamePlace::Collection(end),
            Err(Error::Cancellation) => return Err(GameWriteFailure::Cancelled),
            Err(error) => {
                log::warn!(
                    "personal_coach: a database could not be read for a new game (turn_id={}): {}",
                    creation.turn_id,
                    error.diagnostic()
                );
                return refused("The database could not be read; nothing was created.");
            }
        }
    }
    if let NewGamePlace::File { file, .. } | NewGamePlace::Collection(CollectionEnd { file, .. }) =
        &place
    {
        let busy = busy_games(creation.window, creation.turn_id, token).await?;
        if file_is_busy(&busy, file) {
            return refused(FILE_BUSY);
        }
    }
    let (source, entry_source) = match &place {
        NewGamePlace::Database { source_key, .. } => (source_key.clone(), source_key.clone()),
        NewGamePlace::Collection(end) => {
            let source = collection_source(end.collection);
            (source.clone(), source)
        }
        NewGamePlace::File { file, .. } => (FILE_SOURCE.to_owned(), file_source(file)),
    };
    let kind = match place {
        NewGamePlace::Database { .. } | NewGamePlace::Collection(_) => CoachChangeKind::Game,
        NewGamePlace::File { .. } => CoachChangeKind::Repertoire,
    };
    let record = CoachGameRecord {
        turn_id: creation.turn_id.to_owned(),
        action: CoachChangeAction::Written,
        kind,
        entry_id: format!(
            "{}{}",
            new_game_prefix(&entry_source),
            game_stamp(creation.pgn.as_bytes())
        ),
        title: creation.title,
        previous_game: None,
    };
    let change_id = match notebook.record_coach_game_change(record).await {
        Ok(RecordedGameChange::Recorded(change_id)) => change_id,
        Ok(RecordedGameChange::JobIsFull) => return refused(WriteBlock::JobIsFull.text()),
        Err(NotebookError::Full) => return refused(TURN_LIMIT),
        Err(NotebookError::Conflict) => {
            return refused("This answer has already created exactly this game.")
        }
        Err(NotebookError::Cancelled) => return Err(GameWriteFailure::Cancelled),
        Err(error) => return Err(GameWriteFailure::Notebook(error)),
    };
    match store.create(&place, creation.pgn, token).await {
        Ok(created) => {
            store.changed(&created.location);
            let kept = match &created.location {
                GameLocation::Plain { game_id, .. } => KeptGame::Created { game_id: *game_id },
                GameLocation::File { file, ordinal }
                | GameLocation::Linked { file, ordinal, .. } => KeptGame::Chapter {
                    file: file.clone(),
                    ordinal: *ordinal,
                },
            };
            // Without the stamp the undo could not tell the game from one changed since.
            let undoable = match created.stamp {
                Some(written_stamp) => {
                    let previous = PreviousGame {
                        source,
                        game: kept,
                        previous_stamp: String::new(),
                        written_stamp,
                        previous: String::new(),
                    };
                    complete_record(notebook, &change_id, &previous).await
                }
                None => false,
            };
            Ok(GameCreateOutcome::Created {
                change_id,
                game_id: created.game_id,
                undoable,
            })
        }
        Err(error) if installed_nothing(&error) || matches!(error, Error::NoMovesFound) => {
            void_record(notebook, change_id).await;
            match error {
                Error::Cancellation => return Err(GameWriteFailure::Cancelled),
                Error::StaleGame => return refused(STALE_PLACE),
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
            // The game may be in its file by now: open views of the file look again.
            if let NewGamePlace::File { file, ordinal, .. }
            | NewGamePlace::Collection(CollectionEnd { file, ordinal, .. }) = &place
            {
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
pub(super) fn installed_nothing(error: &Error) -> bool {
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

/// Undoes one change of a stored game: the previous content is written back while the game still
/// holds what the Coach wrote.
async fn undo_game_change(
    notebook: &Arc<NotebookStore>,
    store: Option<&dyn CoachGameStore>,
    sources: &[ReviewSourceInput],
    change: &PlannedCoachChange,
    token: &CancellationToken,
) -> Result<CoachUndoResult, NotebookError> {
    let kept = change.previous_game.as_deref().and_then(|json| {
        let previous = serde_json::from_str::<PreviousGame>(json).ok()?;
        let content = base64::engine::general_purpose::STANDARD
            .decode(&previous.previous)
            .ok()?;
        Some((previous, content))
    });
    let Some((previous, content)) = kept else {
        return Ok(CoachUndoResult::Skipped(CoachUndoReason::NoLongerKept));
    };
    let database = || {
        sources
            .iter()
            .find(|source| source.source_id == previous.source)
            .map(|source| source.database.clone())
    };
    let target = match &previous.game {
        KeptGame::Folder { workspace, folder } => {
            return undo_folder_rename(notebook, store, change, &previous, workspace, folder).await
        }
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
        KeptGame::Linked { collection } => {
            let Ok(collection) = Uuid::parse_str(collection) else {
                return Ok(CoachUndoResult::Skipped(CoachUndoReason::NoLongerKept));
            };
            Some(RestoreTarget::Linked { collection })
        }
        KeptGame::File { file, ordinal } => Some(RestoreTarget::File {
            file: file.clone(),
            ordinal: *ordinal,
        }),
        KeptGame::Chapter { file, ordinal } => Some(RestoreTarget::Chapter {
            file: file.clone(),
            ordinal: *ordinal,
        }),
    };
    // A Library that is not listed right now says nothing about the game: it can be tried again.
    let (Some(target), Some(store)) = (target, store) else {
        return Ok(CoachUndoResult::Failed(CoachUndoFailure::SourceUnavailable));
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
            mark_undone(notebook, change).await;
            Ok(CoachUndoResult::Undone)
        }
        Ok(RestoreOutcome::AlreadyRestored) => {
            mark_undone(notebook, change).await;
            Ok(CoachUndoResult::Undone)
        }
        Ok(RestoreOutcome::Changed) => {
            let later = LaterGameChange::Of {
                source: previous.source,
                written_stamp: previous.written_stamp,
            };
            skipped_for_a_later_change(notebook, change, later).await
        }
        Ok(RestoreOutcome::NotLast) => {
            let later = match &previous.game {
                KeptGame::Chapter { file, .. } => {
                    let entry_source = match previous.source.as_str() {
                        FILE_SOURCE => file_source(file),
                        collection => collection.to_owned(),
                    };
                    LaterGameChange::AddedTo(new_game_prefix(&entry_source))
                }
                _ => return Ok(CoachUndoResult::Skipped(CoachUndoReason::ChangedSince)),
            };
            skipped_for_a_later_change(notebook, change, later).await
        }
        Ok(RestoreOutcome::Missing) => Ok(CoachUndoResult::Skipped(CoachUndoReason::ItemGone)),
        Ok(RestoreOutcome::Ambiguous) => Ok(CoachUndoResult::Skipped(CoachUndoReason::Ambiguous)),
        Err(Error::Cancellation) => Err(NotebookError::Cancelled),
        Err(error) => {
            log::warn!(
                "personal_coach: a game could not be restored (change={}, source={}): {}",
                change.change_id,
                previous.source,
                error.diagnostic()
            );
            Ok(CoachUndoResult::Failed(CoachUndoFailure::RestoreFailed))
        }
    }
}

/// Gives a folder its old name back while it still has the one the Coach gave it.
async fn undo_folder_rename(
    notebook: &Arc<NotebookStore>,
    store: Option<&dyn CoachGameStore>,
    change: &PlannedCoachChange,
    previous: &PreviousGame,
    workspace: &FileWorkspaceHandle,
    folder: &FileWorkspaceHandle,
) -> Result<CoachUndoResult, NotebookError> {
    let Some(store) = store else {
        return Ok(CoachUndoResult::Failed(CoachUndoFailure::SourceUnavailable));
    };
    let renamed = store
        .rename_folder(
            workspace,
            folder,
            &previous.written_stamp,
            &previous.previous_stamp,
        )
        .await;
    match renamed {
        // The folder has its old name on disk; only the sync to it is uncertain.
        Ok(FolderRename::Renamed) | Err(Error::CommittedDurabilityUncertain(_)) => {
            store.folder_renamed(workspace);
            mark_undone(notebook, change).await;
            Ok(CoachUndoResult::Undone)
        }
        Ok(FolderRename::Unchanged) => {
            mark_undone(notebook, change).await;
            Ok(CoachUndoResult::Undone)
        }
        Ok(FolderRename::ChangedSince) => {
            let later = LaterGameChange::Of {
                source: previous.source.clone(),
                written_stamp: previous.written_stamp.clone(),
            };
            skipped_for_a_later_change(notebook, change, later).await
        }
        Err(Error::Cancellation) => Err(NotebookError::Cancelled),
        Err(error) if error.is_missing_or_replaced_file() => {
            Ok(CoachUndoResult::Skipped(CoachUndoReason::ItemGone))
        }
        // Something else has the old name by now.
        Err(Error::Conflict(message)) if message == WORKSPACE_FILE_NAME_TAKEN => {
            Ok(CoachUndoResult::Skipped(CoachUndoReason::ChangedSince))
        }
        Err(error) => {
            log::warn!(
                "personal_coach: a folder did not get its old name back (change={}): {}",
                change.change_id,
                error.diagnostic()
            );
            // Where it is now is only known by listing it again.
            store.folder_renamed(workspace);
            Ok(CoachUndoResult::Failed(CoachUndoFailure::RestoreFailed))
        }
    }
}

/// The skip of a game change something came after: a later change of the Coach by its id, else
/// nothing tells who it was.
async fn skipped_for_a_later_change(
    notebook: &Arc<NotebookStore>,
    change: &PlannedCoachChange,
    later: LaterGameChange,
) -> Result<CoachUndoResult, NotebookError> {
    let later = notebook.later_coach_game_change(change, later).await?;
    Ok(CoachUndoResult::Skipped(match later {
        Some(later) => CoachUndoReason::LaterCoachChange(later),
        None => CoachUndoReason::ChangedSince,
    }))
}

/// Marks a restored game's change undone. The game is back either way, so a mark that fails is
/// logged and the change reported undone; undoing it again finds the game restored and marks it
/// (an added game of a PGN file, gone from its end, then reads as changed since).
async fn mark_undone(notebook: &Arc<NotebookStore>, change: &PlannedCoachChange) {
    if let Err(error) = notebook
        .mark_coach_game_change_undone(change.change_id.clone())
        .await
    {
        log::warn!(
            "personal_coach: a restored game's change is not marked undone (change={}): {error:?}",
            change.change_id
        );
    }
}

/// Undoes a set of Coach changes of every kind: games are restored one by one, newest first,
/// each marked undone on its own; the notebook's own changes then go through their one
/// transaction. A [`CoachUndoSelection::LastAnswer`] takes the most recent other answer with a
/// change not undone and no other, so an answer that was overtaken is reported, never passed
/// over; the outcome names the next older one. An error after a change was undone ends the undo
/// and is part of the outcome; a cancelled undo is always an error.
pub(crate) async fn undo_everywhere(
    notebook: &Arc<NotebookStore>,
    files: &MaterialFileStore,
    store: Option<&dyn CoachGameStore>,
    sources: &[ReviewSourceInput],
    selection: CoachUndoSelection,
    token: &CancellationToken,
) -> Result<CoachUndoOutcome, NotebookError> {
    let plan = notebook.coach_undo_plan(selection).await?;
    let mut outcome = CoachUndoOutcome {
        answer: plan.answer,
        next: plan.next,
        ..CoachUndoOutcome::default()
    };
    let ended = undo_planned(
        notebook,
        files,
        store,
        sources,
        &plan.changes,
        token,
        &mut outcome,
    )
    .await;
    if let Err(error) = ended {
        if error == NotebookError::Cancelled || outcome.undone() == 0 {
            return Err(error);
        }
        outcome.stopped = Some(error);
        // What was not reached must not be passed over: the next batch starts from the newest again.
        outcome.next = None;
        let reached = outcome.items.len();
        for change in plan.changes.iter().filter(|change| !change.undone) {
            if !outcome
                .items
                .iter()
                .any(|item| item.change_id == change.change_id)
            {
                outcome.items.push(undo_item(
                    change,
                    match change.kind {
                        Some(_) => CoachUndoResult::Failed(CoachUndoFailure::NotReached),
                        None => CoachUndoResult::Skipped(CoachUndoReason::UnknownChange),
                    },
                ));
            }
        }
        log::warn!(
            "personal_coach: an undo ended after {reached} of {} changes (next change={:?}): {error:?}",
            outcome.items.len(),
            outcome.items.get(reached).map(|item| &item.change_id),
        );
    }
    if outcome.skipped() > 0 || outcome.failed() > 0 {
        outcome.earlier = earlier_answer(notebook, files, plan.earlier_answers).await;
    }
    Ok(outcome)
}

fn undo_item(change: &PlannedCoachChange, result: CoachUndoResult) -> CoachUndoItem {
    CoachUndoItem {
        change_id: change.change_id.clone(),
        entry_title: change.title.clone(),
        result,
    }
}

/// Undoes `changes`, newest first, and adds what each came to.
async fn undo_planned(
    notebook: &Arc<NotebookStore>,
    files: &MaterialFileStore,
    store: Option<&dyn CoachGameStore>,
    sources: &[ReviewSourceInput],
    changes: &[PlannedCoachChange],
    token: &CancellationToken,
    outcome: &mut CoachUndoOutcome,
) -> Result<(), NotebookError> {
    // Changes undone in one notebook transaction, collected until a change that restores another
    // store (a game, a material's text) comes up: the set runs newest first, so a later change of
    // the same item is always undone before an earlier one.
    let mut others = Vec::new();
    for change in changes {
        let restores_elsewhere = change.kind.is_some_and(CoachChangeKind::is_in_game_store)
            || change.material_text.is_some();
        if restores_elsewhere && !others.is_empty() {
            flush_notebook_undos(notebook, files, &mut others, outcome).await?;
        }
        match change.kind {
            Some(kind) if kind.is_in_game_store() => {
                if change.undone {
                    continue;
                }
                let result = undo_game_change(notebook, store, sources, change, token).await?;
                outcome.items.push(undo_item(change, result));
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
                let result = match result {
                    MaterialTextUndo::Undone => CoachUndoResult::Undone,
                    MaterialTextUndo::Skipped(reason) => CoachUndoResult::Skipped(reason),
                    MaterialTextUndo::Failed => {
                        CoachUndoResult::Failed(CoachUndoFailure::RestoreFailed)
                    }
                };
                outcome.items.push(undo_item(change, result));
            }
            Some(_) => others.push(change.change_id.clone()),
            None => outcome.items.push(undo_item(
                change,
                CoachUndoResult::Skipped(CoachUndoReason::UnknownChange),
            )),
        }
    }
    if !others.is_empty() {
        flush_notebook_undos(notebook, files, &mut others, outcome).await?;
    }
    Ok(())
}

/// The most recent of `answers` with a change that can still be undone. Only a hint beside an
/// undo that is done: a notebook that cannot be read now gives none.
async fn earlier_answer(
    notebook: &Arc<NotebookStore>,
    files: &MaterialFileStore,
    answers: Vec<CoachAnswerRef>,
) -> Option<EarlierCoachAnswer> {
    for answer in answers {
        let listed = list_coach_changes_with_files(notebook, files, Some(answer.turn_id)).await;
        let mut changes = match listed {
            Ok(changes) => changes,
            Err(error) => {
                log::warn!("personal_coach: the earlier answers could not be read: {error:?}");
                return None;
            }
        };
        changes.retain(|change| change.can_undo && !change.undone);
        if !changes.is_empty() {
            return Some(EarlierCoachAnswer {
                changed_at: answer.changed_at,
                changes,
            });
        }
    }
    None
}

/// Undoes the collected notebook changes in one transaction and adds their outcome.
async fn flush_notebook_undos(
    notebook: &Arc<NotebookStore>,
    files: &MaterialFileStore,
    others: &mut Vec<String>,
    outcome: &mut CoachUndoOutcome,
) -> Result<(), NotebookError> {
    let ids = std::mem::take(others);
    let rest = undo_coach_changes_with_files(notebook, files, ids).await?;
    outcome.items.extend(rest.items);
    outcome.material_ids.extend(rest.material_ids);
    Ok(())
}

/// Undoes one Coach change of any kind: one that can no longer be undone is the error of its
/// reason ([`CoachUndoReason::command_error`]), a game that could not be restored
/// `GameNotRestored`.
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
            MaterialTextUndo::Skipped(reason) => Err(reason.command_error()),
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
    match undo_game_change(notebook, store, sources, &change, token).await? {
        CoachUndoResult::Undone => Ok(()),
        CoachUndoResult::Skipped(reason) => Err(reason.command_error()),
        CoachUndoResult::Failed(_) => Err(NotebookError::GameNotRestored),
    }
}
