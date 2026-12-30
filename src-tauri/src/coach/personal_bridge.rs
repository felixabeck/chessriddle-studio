//! The personal Coach's renderer-served tools (step 18, G): the repertoire, the opponent
//! preparation, the practice results and the reviews on request live in the renderer, which owns
//! the repertoire index, the preparation matcher, the practice decks, and the player's own names,
//! game sources and review queue. The turn asks the window that started it with
//! a typed [`PersonalToolRequest`]; the window answers with `personal_tool_answer`.
//!
//! Lifecycle: every request holds one entry in [`ToolRequests`], removed on every exit (answered,
//! refused, timed out, cancelled, the turn's future dropped) by its guard. On a timeout or a
//! cancellation native code emits [`PersonalToolCancel`] to the same window; the renderer also
//! aborts its own handlers when the turn ends, so its cleanup never depends on that event.

use std::{
    collections::{hash_map::Entry, HashMap},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex, PoisonError,
    },
    time::Duration,
};

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use specta::Type;
use tauri_specta::Event;
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;

use super::{
    backend::{ToolCall, ToolSpec},
    error::CoachError,
    game_comments::{BusyGameInput, MAX_BUSY_GAMES},
    personal::{PersonalActivity, PersonalActivitySource},
    personal_databases::{resolve_position, LookupFailure, LookupList},
    personal_game_links::LinkingCancelled,
    personal_games::{date_key, search_text, DEFAULT_FOUND_GAMES},
    plain, prompt,
    repertoire_links::ResolvedRepertoireLink,
    review_cache::{normalized_game_id, GAME_ID_LENGTH, MAX_FOUND_GAMES},
    tool_result::{bound_tool_result, coded_error_result, invalid_arguments, tool_arguments},
};
use crate::infra::path_authority::{DatabaseHandle, FileWorkspaceHandle};

pub(crate) const REPERTOIRE_LOOKUP: &str = "repertoire_lookup";
pub(crate) const OPPONENT_PREPARATION: &str = "opponent_preparation";
pub(crate) const PRACTICE_RESULTS: &str = "practice_results";
pub(crate) const UNREVIEWED_GAMES: &str = "unreviewed_games";
pub(crate) const REQUEST_REVIEWS: &str = "request_reviews";
pub(crate) const OPENING_BOOKS: &str = "opening_books";

/// How long native code waits for the window's answer; the renderer answers `tooSlow` itself
/// after 20 s, before this.
pub(crate) const TOOL_ANSWER_DEADLINE: Duration = Duration::from_secs(25);
/// Most bytes of an answer's text or links; must match `MAX_TOOL_ANSWER_BYTES` in the renderer.
pub(crate) const MAX_TOOL_ANSWER_BYTES: usize = 24 * 1024;
/// Most bytes of an answer of help, whose largest topic is over [`MAX_TOOL_ANSWER_BYTES`]; must
/// match `MAX_HELP_ANSWER_BYTES` in the renderer.
pub(crate) const MAX_HELP_ANSWER_BYTES: usize = 64 * 1024;
/// Most bytes of the chapters in [`PersonalToolOutcome::TrainingPauses`], as JSON; must match
/// `MAX_PAUSE_CHAPTERS_BYTES` in the renderer. The model never reads them.
pub(crate) const MAX_PAUSE_CHAPTERS_BYTES: usize = 1024 * 1024;
/// Most bytes of the workspace's folders as JSON. The model never reads them all.
pub(crate) const MAX_FOLDERS_BYTES: usize = 1024 * 1024;
/// Most requests waiting for an answer across every window; a turn runs its calls one at a time.
const MAX_PENDING_REQUESTS: usize = 16;
/// Most characters of the player's name in `opponent_preparation`.
const MAX_PLAYER_NAME_CHARS: usize = 100;
/// Most days `practice_results` looks back, and its default.
const MAX_PRACTICE_DAYS: u32 = 90;
const DEFAULT_PRACTICE_DAYS: u32 = 30;
/// Most games a line may need in `opponent_preparation`, the Preparation tab's largest choice.
const MAX_PREPARATION_MIN_GAMES: u32 = 20;
/// Most characters of a file's name in `practice_results` and `opening_books`.
const MAX_FILE_NAME_CHARS: usize = 200;
/// Most games one `request_reviews` call takes.
const MAX_REQUESTED_REVIEWS: usize = 20;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum PersonalColor {
    White,
    Black,
}

/// One renderer-served tool call, with its arguments validated natively and a database alias
/// already resolved to its handle.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub(crate) enum PersonalToolCall {
    /// What the player's repertoire holds at a position: its FEN and, optionally, only files
    /// for one colour.
    #[serde(rename_all = "camelCase")]
    RepertoireLookup {
        fen: String,
        #[specta(optional)]
        color: Option<PersonalColor>,
    },
    /// The opponent preparation of the Preparation tab for one player of a look-up database.
    #[serde(rename_all = "camelCase")]
    OpponentPreparation {
        database: DatabaseHandle,
        /// The player's exact name in that database, as `find_player` gave it.
        player: String,
        /// The colour the opponent has in the games to prepare for.
        opponent_color: PersonalColor,
        /// 1, 3 or 5 years; all games when absent.
        #[specta(optional)]
        period_years: Option<u8>,
        #[specta(optional)]
        min_games: Option<u32>,
    },
    /// The practice state and results per repertoire file over the last `days`.
    #[serde(rename_all = "camelCase")]
    PracticeResults {
        days: u32,
        #[specta(optional)]
        file: Option<String>,
    },
    /// What the ChessBase opening books in the explorer's list hold at a position: every book, or
    /// only the ones called `book`.
    #[serde(rename_all = "camelCase")]
    OpeningBooks {
        fen: String,
        #[specta(optional)]
        book: Option<String>,
    },
    /// The player's own games that have no review, and why. Dates are keys (`YYYYMMDD`), the
    /// opponent's name is folded to lower case.
    #[serde(rename_all = "camelCase")]
    UnreviewedGames {
        #[specta(optional)]
        start_date_key: Option<String>,
        #[specta(optional)]
        end_date_key: Option<String>,
        #[specta(optional)]
        opponent_lower: Option<String>,
        limit: u32,
    },
    /// Puts own games, by their 12-character identifiers, at the front of the background review.
    #[serde(rename_all = "camelCase")]
    RequestReviews { games: Vec<String> },
    /// What the repertoire codes of a finished answer name (`repertoire_links.rs`). Asked by the
    /// turn itself, never by the model.
    #[serde(rename_all = "camelCase")]
    RepertoireLinks { codes: Vec<String> },
    /// The setup facts with `build` (version and system; the window puts it into its text, so that
    /// an error stays an error), the help topics and, with `settings`, the list of settings and
    /// pages (`studio_help.rs`);
    /// answered with [`PersonalToolOutcome::StudioHelp`].
    #[serde(rename_all = "camelCase")]
    StudioHelp {
        build: String,
        topics: Vec<String>,
        settings: bool,
    },
    /// What the Studio targets of an answer are called (`studio_help.rs`). Asked by the
    /// turn itself, never by the model.
    #[serde(rename_all = "camelCase")]
    StudioLinks { targets: Vec<String> },
    /// Shows something in Studio (`d-20261220-20`).
    #[serde(rename_all = "camelCase")]
    OpenInStudio {
        target: super::studio_tools::StudioTarget,
    },
    /// Reads Studio's settings, or changes one (`d-20261220-20`).
    #[serde(rename_all = "camelCase")]
    StudioSettings {
        request: super::studio_tools::StudioSettingsRequest,
    },
    /// Reads or changes what counts as the player's own games: own names and sources.
    #[serde(rename_all = "camelCase")]
    OwnGames {
        request: super::studio_tools::OwnGamesRequest,
    },
    /// Creates a repertoire file in the Library's root (`d-20261220-20`). Native code built and
    /// checked its chapters; `pgn` is the whole file.
    #[serde(rename_all = "camelCase")]
    CreateRepertoire {
        name: String,
        color: PersonalColor,
        pgn: String,
    },
    /// Which own move each position of a repertoire file keeps in training (`train_one_move`).
    /// The window decides on the file as it is and writes nothing.
    #[serde(rename_all = "camelCase")]
    TrainOneMove {
        file: FileWorkspaceHandle,
        request: TrainOneMoveRequest,
    },
    /// Starts, pauses, resumes or stops the ChessDB check, or tells how far it is
    /// (`d-20261229-06`). The window shows the notice without which nothing is sent.
    #[serde(rename_all = "camelCase")]
    CheckRepertoire {
        request: super::repertoire_check_tools::RepertoireCheckAction,
    },
    /// What ChessDB's stored answers say about the repertoire.
    #[serde(rename_all = "camelCase")]
    RepertoireCheckResults {
        query: super::repertoire_check_tools::RepertoireCheckQuery,
    },
    /// What repertoire moves lose by ChessDB's stored answers. Asked by `keep_repertoire_moves`
    /// itself; answered with [`PersonalToolOutcome::RepertoireMoveLosses`].
    #[serde(rename_all = "camelCase")]
    RepertoireMoveLosses {
        moves: Vec<super::repertoire_check_tools::RepertoireMove>,
    },
    /// Has the player's engine look at a few repertoire moves within the call.
    #[serde(rename_all = "camelCase")]
    ConfirmRepertoireMoves {
        moves: Vec<super::repertoire_check_tools::RepertoireMove>,
    },
    /// The folders of the player's PGN workspace. Asked by `rename_folder` itself; answered with
    /// [`PersonalToolOutcome::LibraryFolders`].
    LibraryFolders,
    /// Which stored games the Coach must not write now. Asked right before each write of a game,
    /// never by the model; answered with [`PersonalToolOutcome::BusyGames`].
    BusyGames,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase", tag = "action")]
pub(crate) enum TrainOneMoveRequest {
    /// The positions with several own moves in training, after the first `offset`.
    #[serde(rename_all = "camelCase")]
    List { offset: u32 },
    /// The pauses that leave one: the moves of `keep`, elsewhere the main move; the positions of
    /// `leave` stay as they are.
    #[serde(rename_all = "camelCase")]
    Apply {
        keep: Vec<KeptMove>,
        leave: Vec<String>,
    },
}

/// A position (its FEN) and the own move (SAN) it keeps in training.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct KeptMove {
    pub fen: String,
    #[serde(rename = "move")]
    pub san: String,
}

/// The pause marks to write into one chapter.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ChapterPauses {
    /// The chapter's number, counted from 1 as in `<alias>:<chapter>`.
    pub chapter: i32,
    /// The stamp of the chapter the marks were decided on.
    pub stamp: String,
    pub moves: Vec<PauseMove>,
}

/// A move of a chapter as [`MoveRef`](crate::db::game_comment_edit::MoveRef) names it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PauseMove {
    pub move_number: u32,
    pub side: PersonalColor,
    #[serde(rename = "move")]
    pub san: String,
    pub line: Vec<String>,
    /// `false` takes the move's own pause off.
    pub paused: bool,
}

/// Emitted to the window that started the turn.
#[derive(Clone, Debug, Serialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PersonalToolRequest {
    pub turn: String,
    pub call: String,
    pub request: PersonalToolCall,
}

/// Emitted to the same window when native code stops waiting for a call.
#[derive(Clone, Debug, Serialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PersonalToolCancel {
    pub turn: String,
    pub call: String,
}

/// Why the renderer could not answer, as the model reads it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum PersonalToolErrorCode {
    Unavailable,
    NotIndexed,
    NotFound,
    TooSlow,
    NoRepertoire,
    // Every repertoire chapter that would answer is paused for training.
    RepertoirePaused,
    /// The explorer's list holds no ChessBase opening book.
    NoOpeningBooks,
    /// No book of the explorer's list has that name; nothing was read.
    UnknownOpeningBook,
    ReviewsUnavailable,
    /// A file of that name is there already; nothing was created.
    NameTaken,
    /// The window started the work but could not confirm it.
    Unconfirmed,
    /// What `open_in_studio` names is not there.
    UnknownTarget,
    /// The reviewed game was not found for certain in its source; nothing was opened.
    GameNotFound,
    /// The game has no move of that number and side; nothing was opened.
    UnknownMove,
    /// The setting cannot be read or changed here.
    SettingUnavailable,
    /// The value is not one of the setting's allowed values.
    InvalidValue,
    /// The setting could not be stored.
    NotStored,
    /// The store of ChessDB's answers cannot be read: nothing is known about any move.
    CheckAnswersUnavailable,
    /// The notebook cannot tell which repertoire moves are kept on purpose.
    KeptMovesUnavailable,
}

/// The renderer's answer to one call.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", tag = "kind", deny_unknown_fields)]
pub(crate) enum PersonalToolOutcome {
    Ok {
        text: String,
    },
    /// The answer to [`PersonalToolCall::RepertoireLinks`]; a code that names nothing is left out.
    RepertoireLinks {
        links: Vec<ResolvedRepertoireLink>,
    },
    /// The answer to [`PersonalToolCall::StudioHelp`]: whole topics, within
    /// [`MAX_HELP_ANSWER_BYTES`].
    StudioHelp {
        text: String,
    },
    /// The answer to [`PersonalToolCall::StudioLinks`]; an unknown target is left out.
    StudioLinks {
        links: Vec<super::studio_help::ResolvedStudioLink>,
    },
    /// The answer to [`TrainOneMoveRequest::Apply`]: what was decided, for the model, and the
    /// marks per chapter in the order to write them. Nothing is written yet.
    TrainingPauses {
        text: String,
        chapters: Vec<ChapterPauses>,
    },
    /// The answer to [`PersonalToolCall::RepertoireMoveLosses`], one entry per move, in order.
    RepertoireMoveLosses {
        moves: Vec<super::repertoire_check_tools::RepertoireMoveLoss>,
    },
    /// The answer to [`PersonalToolCall::BusyGames`]; more than [`MAX_BUSY_GAMES`] are answered as
    /// `unavailable`.
    BusyGames {
        games: Vec<BusyGameInput>,
    },
    /// The answer to [`PersonalToolCall::LibraryFolders`].
    LibraryFolders {
        workspace: FileWorkspaceHandle,
        folders: Vec<super::folder_tools::LibraryFolder>,
    },
    Error {
        code: PersonalToolErrorCode,
    },
}

impl PersonalToolOutcome {
    /// Whether the answer keeps its bounds: [`MAX_TOOL_ANSWER_BYTES`] for its text or its links as
    /// JSON, [`MAX_HELP_ANSWER_BYTES`] for help, [`MAX_PAUSE_CHAPTERS_BYTES`] for chapters and
    /// [`MAX_FOLDERS_BYTES`] for folders as JSON, [`MAX_BUSY_GAMES`] games.
    pub(super) fn fits(&self) -> bool {
        fn json_len<T: Serialize>(value: &T) -> usize {
            serde_json::to_string(value).map_or(usize::MAX, |json| json.len())
        }
        match self {
            Self::Ok { text } => text.len() <= MAX_TOOL_ANSWER_BYTES,
            Self::RepertoireLinks { links } => json_len(links) <= MAX_TOOL_ANSWER_BYTES,
            Self::StudioHelp { text } => text.len() <= MAX_HELP_ANSWER_BYTES,
            Self::StudioLinks { links } => json_len(links) <= MAX_TOOL_ANSWER_BYTES,
            Self::TrainingPauses { text, chapters } => {
                text.len() <= MAX_TOOL_ANSWER_BYTES
                    && json_len(chapters) <= MAX_PAUSE_CHAPTERS_BYTES
            }
            Self::RepertoireMoveLosses { moves } => json_len(moves) <= MAX_TOOL_ANSWER_BYTES,
            Self::BusyGames { games } => games.len() <= MAX_BUSY_GAMES,
            Self::LibraryFolders { folders, .. } => json_len(folders) <= MAX_FOLDERS_BYTES,
            Self::Error { .. } => true,
        }
    }
}

struct Pending {
    window: String,
    answer: oneshot::Sender<PersonalToolOutcome>,
}

/// The calls waiting for a window's answer, owned by the Coach state.
#[derive(Default)]
pub(crate) struct ToolRequests {
    pending: Mutex<HashMap<(String, String), Pending>>,
    next: AtomicU64,
}

/// Removes its entry when dropped, on every exit of a waiting call.
pub(super) struct PendingGuard<'a> {
    requests: &'a ToolRequests,
    key: (String, String),
}

impl Drop for PendingGuard<'_> {
    fn drop(&mut self) {
        self.requests.lock().remove(&self.key);
    }
}

impl ToolRequests {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<(String, String), Pending>> {
        self.pending.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// A new pending call of `turn` for `window`, or `None` at the bound.
    pub(super) fn register(
        &self,
        window: &str,
        turn: &str,
    ) -> Option<(
        String,
        oneshot::Receiver<PersonalToolOutcome>,
        PendingGuard<'_>,
    )> {
        let mut pending = self.lock();
        if pending.len() >= MAX_PENDING_REQUESTS {
            return None;
        }
        let call = format!("c{}", self.next.fetch_add(1, Ordering::Relaxed) + 1);
        let (sender, receiver) = oneshot::channel();
        let key = (turn.to_owned(), call.clone());
        pending.insert(
            key.clone(),
            Pending {
                window: window.to_owned(),
                answer: sender,
            },
        );
        drop(pending);
        Some((
            call,
            receiver,
            PendingGuard {
                requests: self,
                key,
            },
        ))
    }

    /// Delivers `window`'s answer to a pending call of `turn`. Refused (and logged) for an
    /// unknown or finished call, another window, or an answer that does not [`fit`](PersonalToolOutcome::fits); an
    /// oversized answer still ends the call, as unavailable, so the turn does not wait for it.
    pub(crate) fn answer(
        &self,
        window: &str,
        turn: &str,
        call: &str,
        outcome: PersonalToolOutcome,
    ) -> Result<(), CoachError> {
        let mut pending = self.lock();
        let entry = match pending.entry((turn.to_owned(), call.to_owned())) {
            Entry::Occupied(waiting) if waiting.get().window == window => waiting.remove(),
            Entry::Occupied(_) => {
                log::warn!(
                    "personal_coach: the answer to tool call {call} of turn {turn} from window \
                     {window} was refused: another window asked"
                );
                return Err(CoachError::InvalidInput);
            }
            Entry::Vacant(_) => {
                log::warn!(
                    "personal_coach: the answer to tool call {call} of turn {turn} from window \
                     {window} was refused: no such call waits"
                );
                return Err(CoachError::InvalidInput);
            }
        };
        drop(pending);
        if !outcome.fits() {
            log::warn!(
                "personal_coach: the answer to tool call {call} of turn {turn} was refused: over \
                 {MAX_TOOL_ANSWER_BYTES} bytes of text or links, {MAX_HELP_ANSWER_BYTES} of help, \
                 {MAX_PAUSE_CHAPTERS_BYTES} of chapters, {MAX_FOLDERS_BYTES} of folders, or \
                 {MAX_BUSY_GAMES} games"
            );
            let _ = entry.answer.send(PersonalToolOutcome::Error {
                code: PersonalToolErrorCode::Unavailable,
            });
            return Err(CoachError::InvalidInput);
        }
        // The waiting call may have ended a moment ago; its guard then removed nothing more.
        let _ = entry.answer.send(outcome);
        Ok(())
    }

    #[cfg(test)]
    pub(crate) fn pending_calls(&self) -> Vec<(String, String)> {
        self.lock().keys().cloned().collect()
    }

    /// Drops every waiting call without an answer, as if its answer was lost.
    #[cfg(test)]
    pub(crate) fn lose_answers(&self) {
        self.lock().clear();
    }
}

/// Why a call got no answer from the window.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum BridgeFailure {
    /// The window was never asked.
    Unavailable,
    TooSlow,
    Cancelled,
    /// The window was asked, and its answer was lost on the way back.
    Lost,
}

/// How a turn asks the window for a renderer-served tool: the window in the app, a double in
/// tests.
#[async_trait]
pub(crate) trait PersonalToolBridge: Send + Sync {
    async fn ask(
        &self,
        call: PersonalToolCall,
        cancellation: &CancellationToken,
    ) -> Result<PersonalToolOutcome, BridgeFailure>;
}

/// Sends the requests through the app's events to the window that started the turn.
pub(crate) struct WindowToolBridge<R: tauri::Runtime> {
    app: tauri::AppHandle<R>,
    window: String,
    turn: String,
    requests: Arc<ToolRequests>,
    deadline: Duration,
}

impl<R: tauri::Runtime> WindowToolBridge<R> {
    pub(crate) fn new(
        app: tauri::AppHandle<R>,
        window: String,
        turn: String,
        requests: Arc<ToolRequests>,
    ) -> Self {
        Self {
            app,
            window,
            turn,
            requests,
            deadline: TOOL_ANSWER_DEADLINE,
        }
    }

    #[cfg(test)]
    pub(crate) fn with_deadline(mut self, deadline: Duration) -> Self {
        self.deadline = deadline;
        self
    }

    fn cancel(&self, call: &str) {
        let event = PersonalToolCancel {
            turn: self.turn.clone(),
            call: call.to_owned(),
        };
        if let Err(error) = event.emit_to(&self.app, self.window.as_str()) {
            log::warn!(
                "personal_coach: the cancel of tool call {call} of turn {} could not be sent: {error}",
                self.turn
            );
        }
    }
}

#[async_trait]
impl<R: tauri::Runtime> PersonalToolBridge for WindowToolBridge<R> {
    async fn ask(
        &self,
        request: PersonalToolCall,
        cancellation: &CancellationToken,
    ) -> Result<PersonalToolOutcome, BridgeFailure> {
        let Some((call, receiver, _guard)) = self.requests.register(&self.window, &self.turn)
        else {
            log::warn!(
                "personal_coach: turn {}: too many tool calls wait for an answer",
                self.turn
            );
            return Err(BridgeFailure::Unavailable);
        };
        let event = PersonalToolRequest {
            turn: self.turn.clone(),
            call: call.clone(),
            request,
        };
        if let Err(error) = event.emit_to(&self.app, self.window.as_str()) {
            log::warn!(
                "personal_coach: tool call {call} of turn {} could not be sent: {error}",
                self.turn
            );
            return Err(BridgeFailure::Unavailable);
        }
        tokio::select! {
            answer = receiver => answer.map_err(|_| BridgeFailure::Lost),
            () = tokio::time::sleep(self.deadline) => {
                self.cancel(&call);
                log::warn!(
                    "personal_coach: tool call {call} of turn {} got no answer in time",
                    self.turn
                );
                Err(BridgeFailure::TooSlow)
            }
            () = cancellation.cancelled() => {
                self.cancel(&call);
                Err(BridgeFailure::Cancelled)
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RepertoireLookupArgs {
    #[serde(default)]
    line: Option<String>,
    #[serde(default)]
    fen: Option<String>,
    #[serde(default)]
    color: Option<PersonalColor>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OpponentPreparationArgs {
    database: String,
    player: String,
    opponent_color: PersonalColor,
    #[serde(default)]
    period_years: Option<u8>,
    #[serde(default)]
    min_games: Option<u32>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PracticeResultsArgs {
    #[serde(default)]
    days: Option<u32>,
    #[serde(default)]
    file: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OpeningBooksArgs {
    #[serde(default)]
    line: Option<String>,
    #[serde(default)]
    fen: Option<String>,
    #[serde(default)]
    book: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UnreviewedGamesArgs {
    #[serde(default)]
    start_date: Option<String>,
    #[serde(default)]
    end_date: Option<String>,
    #[serde(default)]
    opponent: Option<String>,
    #[serde(default)]
    limit: Option<u32>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RequestReviewsArgs {
    games: Vec<String>,
}

fn color_parameter(description: &str) -> Value {
    json!({ "type": "string", "enum": ["white", "black"], "description": description })
}

fn line_parameter() -> Value {
    json!({ "type": "string", "description": "Moves in SAN from the starting position, such as \"e4 c5 Nf3\"." })
}

fn fen_parameter() -> Value {
    json!({ "type": "string", "description": "The position as a FEN, instead of a line." })
}

/// The renderer-served tools, declared on every personal turn so the tool list stays the same
/// within a conversation (step 18, D).
pub(crate) fn tool_specs() -> Vec<ToolSpec> {
    vec![
        ToolSpec {
            name: REPERTOIRE_LOOKUP,
            description: "What the player's repertoire files hold at a position, to their last \
                          line: each file and chapter where it occurs, the notes at the position \
                          itself, the continuation tree with the player's comments, arrows and \
                          marked squares, and the practice state of those positions. Each place \
                          comes with its [[rep:<code>]] mark, which links to it. Give the \
                          position as a line of SAN moves from the start or as a FEN.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "line": line_parameter(),
                    "fen": fen_parameter(),
                    "color": color_parameter("Only the repertoire files for this colour.")
                },
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: OPPONENT_PREPARATION,
            description: "Prepare for an opponent as Studio's Preparation tab does: which lines \
                          of the player's repertoire the opponent most likely meets, with games \
                          and the year last played, the gaps in the repertoire, and the practice \
                          state of the player's own moves along each line. The opponent's online \
                          games are added when the player linked them. Find the opponent's exact \
                          name with find_player first.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "database": { "type": "string", "description": "The alias of a database from the databases part." },
                    "player": { "type": "string", "description": "The opponent's exact name in that database, as find_player gave it." },
                    "opponent_color": color_parameter("The colour the opponent will have."),
                    "period_years": { "type": "integer", "enum": [1, 3, 5], "description": "Only the opponent's games of the last 1, 3 or 5 years; all games when absent." },
                    "min_games": { "type": "integer", "description": format!("Fewest games for a line to count (1 to {MAX_PREPARATION_MIN_GAMES}).") }
                },
                "required": ["database", "player", "opponent_color"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: PRACTICE_RESULTS,
            description: "The player's repertoire practice: per repertoire file the positions \
                          due, practised and never practised, and over the period the reviews, \
                          the share answered right and the positions answered wrong most often.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "days": { "type": "integer", "description": format!("How many days back (1 to {MAX_PRACTICE_DAYS}, default {DEFAULT_PRACTICE_DAYS}).") },
                    "file": { "type": "string", "description": "Only this repertoire file, by its name exactly as shown to you, folders included." }
                },
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: OPENING_BOOKS,
            description: "What the player's ChessBase opening books hold at a position: for each \
                          book the games there with their results and average rating, and every \
                          move of the book with the same figures and what the book's author set \
                          for it: an annotation, main move, or not to be played. Only the books \
                          the player added to the opening explorer can be read, and none is \
                          changed. Give the position as a line of SAN moves from the start or as \
                          a FEN.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "line": line_parameter(),
                    "fen": fen_parameter(),
                    "book": { "type": "string", "description": "Only this book, by its name; every book of the player's list when absent." }
                },
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: UNREVIEWED_GAMES,
            description: "The player's own games that have no review yet, newest first, each with \
                          its identifier and the reason: waiting, older than automatic review \
                          covers, automatic review off, too short or too long, or failed. Also \
                          says how many matching games are reviewed and what the background \
                          review is doing. Use it when find_games does not find a game.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "start_date": { "type": "string", "description": "First date of the games, YYYY-MM-DD." },
                    "end_date": { "type": "string", "description": "Last date of the games, YYYY-MM-DD." },
                    "opponent": { "type": "string", "description": "Part of the opponent's name (up to 64 characters, any case, with or without accents), or its words in any order." },
                    "limit": { "type": "integer", "minimum": 1, "maximum": MAX_FOUND_GAMES, "description": format!("How many games to answer (1 to {MAX_FOUND_GAMES}, default {DEFAULT_FOUND_GAMES}).") }
                },
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: REQUEST_REVIEWS,
            description: "Have Studio review games the player played, by their identifiers from \
                          unreviewed_games: up to 20 per call, also old games and with automatic \
                          review off. The player's engine reviews them one after the other in \
                          the background on this computer; the answer says what was queued, not \
                          what the review found. Nothing is written into the player's files.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "games": {
                        "type": "array",
                        "items": { "type": "string" },
                        "minItems": 1,
                        "maxItems": MAX_REQUESTED_REVIEWS,
                        "description": "The games' identifiers: the 12 characters in brackets."
                    }
                },
                "required": ["games"],
                "additionalProperties": false
            }),
        },
    ]
}

pub(crate) fn error_code_result(code: PersonalToolErrorCode) -> String {
    match code {
        PersonalToolErrorCode::Unavailable => coded_error_result(
            "unavailable",
            "Studio could not do this now: the part was not readable or no Studio window answered.",
        ),
        PersonalToolErrorCode::NotIndexed => coded_error_result(
            "notIndexed",
            "A database has no search index yet. The player can create it by opening the \
             database's explorer once.",
        ),
        PersonalToolErrorCode::NotFound => {
            coded_error_result("notFound", "Nothing was found for these arguments.")
        }
        PersonalToolErrorCode::TooSlow => coded_error_result(
            "tooSlow",
            "This took too long and was stopped. Try a narrower question.",
        ),
        PersonalToolErrorCode::NoRepertoire => coded_error_result(
            "noRepertoire",
            "The player has no repertoire files for this, or none could be read.",
        ),
        PersonalToolErrorCode::RepertoirePaused => coded_error_result(
            "repertoirePaused",
            "The player has paused the training of every repertoire chapter for this. Paused \
             chapters stay in the repertoire but are left out of training and preparations \
             until the player resumes them.",
        ),
        PersonalToolErrorCode::NoOpeningBooks => coded_error_result(
            "noOpeningBooks",
            "The player has added no ChessBase opening book to the opening explorer. They can \
             add one there in the list of sources.",
        ),
        PersonalToolErrorCode::UnknownOpeningBook => coded_error_result(
            "unknownOpeningBook",
            "No opening book of this name is in the player's list; nothing was read. Leave the \
             name out to read every book of the list.",
        ),
        PersonalToolErrorCode::ReviewsUnavailable => coded_error_result(
            "reviewsUnavailable",
            "Studio's store of reviews cannot be read right now. Nothing was requested.",
        ),
        PersonalToolErrorCode::NameTaken => coded_error_result(
            "nameTaken",
            "A file of this name is there already; nothing was created.",
        ),
        PersonalToolErrorCode::Unconfirmed => coded_error_result(
            "unconfirmed",
            "Studio started this but could not confirm it. Look it up before trying again.",
        ),
        PersonalToolErrorCode::UnknownTarget => coded_error_result(
            "unknownTarget",
            "Studio has nothing of this name open or in the Library; nothing was opened.",
        ),
        PersonalToolErrorCode::GameNotFound => coded_error_result(
            "gameNotFound",
            "The game was not found for certain in its database: it was removed or changed since \
             its review, more than one game fits, or part of the database could not be read. \
             Nothing was opened.",
        ),
        PersonalToolErrorCode::UnknownMove => coded_error_result(
            "unknownMove",
            "The game has no such move; nothing was opened.",
        ),
        PersonalToolErrorCode::SettingUnavailable => coded_error_result(
            "settingUnavailable",
            "This setting cannot be read or changed here; nothing was changed.",
        ),
        PersonalToolErrorCode::InvalidValue => coded_error_result(
            "invalidValue",
            "That value is not one of the setting's allowed values; read the settings first. \
             Nothing was changed.",
        ),
        PersonalToolErrorCode::NotStored => coded_error_result(
            "notStored",
            "The setting could not be stored; nothing was changed.",
        ),
        PersonalToolErrorCode::KeptMovesUnavailable => coded_error_result(
            "keptMovesUnavailable",
            "Studio's notebook cannot be read right now, so it is not known which moves the player \
             keeps on purpose and no worse move can be named. Try again later.",
        ),
        PersonalToolErrorCode::CheckAnswersUnavailable => coded_error_result(
            "checkAnswersUnavailable",
            "Studio's store of ChessDB answers cannot be read right now, so nothing can be said \
             about the moves and no check was started. Starting Studio again may help.",
        ),
    }
}

/// The renderer-served tools of a turn.
pub(crate) struct BridgeTools<'a> {
    list: &'a LookupList,
    bridge: Option<Arc<dyn PersonalToolBridge>>,
    cancellation: CancellationToken,
}

impl<'a> BridgeTools<'a> {
    pub(crate) fn new(
        list: &'a LookupList,
        bridge: Option<Arc<dyn PersonalToolBridge>>,
        cancellation: CancellationToken,
    ) -> Self {
        Self {
            list,
            bridge,
            cancellation,
        }
    }

    /// Runs `call` when it is one of the renderer-served tools; `None` for any other tool.
    pub(crate) async fn execute(
        &self,
        call: &ToolCall,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Option<Result<String, CoachError>> {
        let (request, tag) = match call.name.as_str() {
            REPERTOIRE_LOOKUP => (self.repertoire_lookup(&call.arguments), "repertoire_result"),
            OPPONENT_PREPARATION => (
                self.opponent_preparation(&call.arguments),
                "preparation_result",
            ),
            PRACTICE_RESULTS => (self.practice_results(&call.arguments), "practice_result"),
            OPENING_BOOKS => (opening_books(&call.arguments), "opening_books_result"),
            UNREVIEWED_GAMES => (unreviewed_games(&call.arguments), "unreviewed_games_result"),
            REQUEST_REVIEWS => (request_reviews(&call.arguments), "request_reviews_result"),
            _ => return None,
        };
        let request = match request {
            Ok(request) => request,
            Err(answer) => return Some(Ok(answer)),
        };
        Some(
            ask_window(
                self.bridge.as_ref(),
                request,
                tag,
                PersonalToolErrorCode::TooSlow,
                &self.cancellation,
                on_activity,
            )
            .await,
        )
    }

    fn repertoire_lookup(&self, arguments: &str) -> Result<PersonalToolCall, String> {
        let args: RepertoireLookupArgs = tool_arguments(
            arguments,
            "expected { line?: SAN moves, fen?: FEN, color?: 'white' | 'black' }.",
        )?;
        let fen = resolve_position(args.line.as_deref(), args.fen.as_deref())
            .map_err(|detail| invalid_arguments(&detail))?;
        Ok(PersonalToolCall::RepertoireLookup {
            fen,
            color: args.color,
        })
    }

    fn opponent_preparation(&self, arguments: &str) -> Result<PersonalToolCall, String> {
        let args: OpponentPreparationArgs = tool_arguments(
            arguments,
            &format!(
                "expected {{ database: alias, player: exact name, opponent_color: 'white' | \
                 'black', period_years?: 1 | 3 | 5, min_games?: 1-{MAX_PREPARATION_MIN_GAMES} }}."
            ),
        )?;
        let player = args.player.trim().to_owned();
        if !plain(&player, MAX_PLAYER_NAME_CHARS) {
            return Err(invalid_arguments(&format!(
                "player must be one line of 1 to {MAX_PLAYER_NAME_CHARS} characters."
            )));
        }
        if !matches!(args.period_years, None | Some(1 | 3 | 5)) {
            return Err(invalid_arguments("period_years must be 1, 3 or 5."));
        }
        if !matches!(args.min_games, None | Some(1..=MAX_PREPARATION_MIN_GAMES)) {
            return Err(invalid_arguments(&format!(
                "min_games must be between 1 and {MAX_PREPARATION_MIN_GAMES}."
            )));
        }
        let database = self
            .list
            .handle(args.database.trim())
            .ok_or_else(|| LookupFailure::UnknownDatabase.result())?;
        Ok(PersonalToolCall::OpponentPreparation {
            database,
            player,
            opponent_color: args.opponent_color,
            period_years: args.period_years,
            min_games: args.min_games,
        })
    }

    fn practice_results(&self, arguments: &str) -> Result<PersonalToolCall, String> {
        let args: PracticeResultsArgs = tool_arguments(
            arguments,
            &format!("expected {{ days?: 1-{MAX_PRACTICE_DAYS}, file?: repertoire file name }}."),
        )?;
        let days = args.days.unwrap_or(DEFAULT_PRACTICE_DAYS);
        if !(1..=MAX_PRACTICE_DAYS).contains(&days) {
            return Err(invalid_arguments(&format!(
                "days must be between 1 and {MAX_PRACTICE_DAYS}."
            )));
        }
        let file = file_name("file", args.file)?;
        Ok(PersonalToolCall::PracticeResults { days, file })
    }
}

/// An optional file name of a call's `field`, trimmed; an error result when it is empty, too long
/// or no line of text.
fn file_name(field: &str, written: Option<String>) -> Result<Option<String>, String> {
    let name = written.map(|name| name.trim().to_owned());
    let valid = name
        .as_ref()
        .is_none_or(|name| plain(name, MAX_FILE_NAME_CHARS));
    valid.then_some(name).ok_or_else(|| {
        invalid_arguments(&format!(
            "{field} must be one line of 1 to {MAX_FILE_NAME_CHARS} characters."
        ))
    })
}

/// Checks `opening_books`' arguments; which books the player's list holds only the window knows.
fn opening_books(arguments: &str) -> Result<PersonalToolCall, String> {
    let args: OpeningBooksArgs = tool_arguments(
        arguments,
        "expected { line?: SAN moves, fen?: FEN, book?: name of a book }.",
    )?;
    let book = file_name("book", args.book)?;
    let fen = resolve_position(args.line.as_deref(), args.fen.as_deref())
        .map_err(|detail| invalid_arguments(&detail))?;
    Ok(PersonalToolCall::OpeningBooks { fen, book })
}

/// Checks `unreviewed_games`' arguments with the rules of `find_games`.
fn unreviewed_games(arguments: &str) -> Result<PersonalToolCall, String> {
    let args: UnreviewedGamesArgs = tool_arguments(
        arguments,
        &format!(
            "expected {{ start_date?, end_date?: YYYY-MM-DD, opponent?: string, limit?: \
             1-{MAX_FOUND_GAMES} }}."
        ),
    )?;
    let date = |raw: Option<String>| {
        raw.map(|raw| {
            date_key(&raw).ok_or_else(|| {
                invalid_arguments("start_date and end_date must be valid YYYY-MM-DD dates.")
            })
        })
        .transpose()
    };
    let (start_date_key, end_date_key) = (date(args.start_date)?, date(args.end_date)?);
    if matches!((&start_date_key, &end_date_key), (Some(start), Some(end)) if start > end) {
        return Err(invalid_arguments(
            "end_date must be on or after start_date.",
        ));
    }
    let opponent_lower = args
        .opponent
        .map(|raw| search_text("opponent", &raw))
        .transpose()?;
    let limit = args.limit.unwrap_or(DEFAULT_FOUND_GAMES);
    if !(1..=MAX_FOUND_GAMES).contains(&limit) {
        return Err(invalid_arguments(&format!(
            "limit must be between 1 and {MAX_FOUND_GAMES}."
        )));
    }
    Ok(PersonalToolCall::UnreviewedGames {
        start_date_key,
        end_date_key,
        opponent_lower,
        limit,
    })
}

/// Checks `request_reviews`' identifiers; one named twice is requested once.
fn request_reviews(arguments: &str) -> Result<PersonalToolCall, String> {
    let args: RequestReviewsArgs = tool_arguments(
        arguments,
        &format!(
            "expected {{ games: 1 to {MAX_REQUESTED_REVIEWS} identifiers of {GAME_ID_LENGTH} \
             characters from unreviewed_games }}."
        ),
    )?;
    if !(1..=MAX_REQUESTED_REVIEWS).contains(&args.games.len()) {
        return Err(invalid_arguments(&format!(
            "give 1 to {MAX_REQUESTED_REVIEWS} games per call."
        )));
    }
    let mut games = Vec::with_capacity(args.games.len());
    for written in &args.games {
        let id = normalized_game_id(written).ok_or_else(|| {
            invalid_arguments(&format!(
                "each game is the {GAME_ID_LENGTH} characters in brackets from unreviewed_games."
            ))
        })?;
        if !games.contains(&id) {
            games.push(id);
        }
    }
    Ok(PersonalToolCall::RequestReviews { games })
}

/// Asks the window for `request` and gives the model its answer, `tag` around a text answer.
/// `slow` is the answer when the window did not answer in time: `TooSlow` for a look-up, and
/// `Unconfirmed` for a tool that acts, as the window may still have done it.
pub(super) async fn ask_window(
    bridge: Option<&Arc<dyn PersonalToolBridge>>,
    request: PersonalToolCall,
    tag: &str,
    slow: PersonalToolErrorCode,
    cancellation: &CancellationToken,
    on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
) -> Result<String, CoachError> {
    let Some(bridge) = bridge else {
        return Ok(error_code_result(PersonalToolErrorCode::Unavailable));
    };
    on_activity(activity_of(&request));
    let asks_help = matches!(request, PersonalToolCall::StudioHelp { .. });
    match bridge.ask(request, cancellation).await {
        Ok(PersonalToolOutcome::Ok { text }) if !asks_help => Ok(bound_tool_result(tag, &text)),
        // Built of whole parts within its own bound, so it is not cut again.
        Ok(PersonalToolOutcome::StudioHelp { text }) if asks_help => Ok(prompt::fenced(tag, &text)),
        Ok(PersonalToolOutcome::Error { code }) => Ok(error_code_result(code)),
        // No tool asked this way is answered with links, chapters, losses or games, and only help
        // with help.
        Ok(
            PersonalToolOutcome::Ok { .. }
            | PersonalToolOutcome::StudioHelp { .. }
            | PersonalToolOutcome::RepertoireLinks { .. }
            | PersonalToolOutcome::StudioLinks { .. }
            | PersonalToolOutcome::TrainingPauses { .. }
            | PersonalToolOutcome::RepertoireMoveLosses { .. }
            | PersonalToolOutcome::LibraryFolders { .. }
            | PersonalToolOutcome::BusyGames { .. },
        ) => Ok(error_code_result(PersonalToolErrorCode::Unavailable)),
        Err(BridgeFailure::Unavailable) => {
            Ok(error_code_result(PersonalToolErrorCode::Unavailable))
        }
        // The window was asked: what it did is not known.
        Err(BridgeFailure::Lost) => Ok(error_code_result(PersonalToolErrorCode::Unconfirmed)),
        Err(BridgeFailure::TooSlow) => Ok(error_code_result(slow)),
        Err(BridgeFailure::Cancelled) => Err(CoachError::Cancelled),
    }
}

/// What the marks of an answer name, asked of the window that started the turn; `links`
/// takes them out of the answer that `call` expects. Without a window, or when it cannot answer,
/// there are none and that is logged once; only a cancellation ends the turn.
pub(super) async fn resolve_links<T>(
    bridge: Option<&Arc<dyn PersonalToolBridge>>,
    call: PersonalToolCall,
    links: impl FnOnce(PersonalToolOutcome) -> Option<Vec<T>>,
    what: &str,
    turn_id: &str,
    cancellation: &CancellationToken,
) -> Result<Vec<T>, LinkingCancelled> {
    let outcome = match bridge {
        Some(bridge) => bridge.ask(call, cancellation).await,
        None => Err(BridgeFailure::Unavailable),
    };
    let why = match outcome {
        Err(BridgeFailure::Cancelled) => return Err(LinkingCancelled),
        Err(failure) => format!("{failure:?}"),
        Ok(PersonalToolOutcome::Error { code }) => format!("{code:?}"),
        Ok(outcome) => match links(outcome) {
            Some(found) => return Ok(found),
            None => "the window answered another call".to_owned(),
        },
    };
    log::warn!("personal_coach: {what} not resolved (turn_id={turn_id}): {why}");
    Ok(Vec::new())
}

pub(super) fn activity_of(request: &PersonalToolCall) -> PersonalActivity {
    match request {
        PersonalToolCall::RepertoireLookup { .. }
        | PersonalToolCall::RepertoireLinks { .. }
        | PersonalToolCall::CheckRepertoire { .. }
        | PersonalToolCall::RepertoireCheckResults { .. }
        | PersonalToolCall::RepertoireMoveLosses { .. } => PersonalActivity::reading_repertoire(),
        PersonalToolCall::ConfirmRepertoireMoves { .. } => {
            PersonalActivity::with_text(PersonalActivitySource::Engine, None)
        }
        PersonalToolCall::OpponentPreparation { player, .. } => {
            PersonalActivity::preparing_opponent(Some(player))
        }
        PersonalToolCall::PracticeResults { .. } => PersonalActivity::reading_practice(),
        PersonalToolCall::OpeningBooks { .. } => PersonalActivity::reading_opening_books(),
        PersonalToolCall::UnreviewedGames { .. }
        | PersonalToolCall::RequestReviews { .. }
        | PersonalToolCall::BusyGames => PersonalActivity::finding_games(),
        PersonalToolCall::CreateRepertoire { .. } | PersonalToolCall::TrainOneMove { .. } => {
            PersonalActivity::with_text(PersonalActivitySource::WritingRepertoire, None)
        }
        PersonalToolCall::StudioHelp { .. } => {
            PersonalActivity::with_text(PersonalActivitySource::ReadingHelp, None)
        }
        PersonalToolCall::StudioLinks { .. }
        | PersonalToolCall::OpenInStudio { .. }
        | PersonalToolCall::StudioSettings { .. }
        | PersonalToolCall::LibraryFolders
        | PersonalToolCall::OwnGames { .. } => {
            PersonalActivity::with_text(PersonalActivitySource::Studio, None)
        }
    }
}

#[cfg(test)]
pub(crate) mod tests;
