//! The Coach opens things in Studio and reads or changes its settings (`d-20261220-20`).
//!
//! `open_in_studio` shows a page, a game, a repertoire file or chapter, a practice session of a
//! repertoire file, or a trainer, in its own tab or the tab that already shows it: no other tab's
//! content is replaced and no dialog is waited for. `studio_settings` reads every setting of a
//! closed list with its allowed values, or changes one. Both are served by the window that started
//! the turn; native code checks the arguments and names the target, the window acts. Settings
//! are not in the change log: the answer says the old and the new value.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use shakmaty::{fen::Fen, EnPassantMode, Position};
use specta::Type;
use tokio_util::sync::CancellationToken;

use super::{
    backend::{ToolCall, ToolSpec},
    error::CoachError,
    game_comments::CoachGameStore,
    game_note_tools::{resolve_stored_game_name, ReviewSourceInput, StoredGameName},
    personal::{PersonalActivity, PersonalActivitySource},
    personal_bridge::{
        error_code_result, BridgeFailure, PersonalToolBridge, PersonalToolCall,
        PersonalToolErrorCode, PersonalToolOutcome,
    },
    personal_databases::LookupList,
    personal_tools::{bound_tool_result, error_result},
    repertoire_files::{find_chapter, find_file, RepertoireFile},
    review_cache::ReviewCache,
};
use crate::{
    db::{
        coach_game_write::{CoachGameRef, ReadOutcome},
        encoding::{decode_move, iter_mainline_move_bytes},
    },
    infra::path_authority::{DatabaseHandle, FileWorkspaceHandle},
};

pub(crate) const OPEN_IN_STUDIO: &str = "open_in_studio";
pub(crate) const STUDIO_SETTINGS: &str = "studio_settings";

/// A page of Studio.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum StudioPage {
    Library,
    Databases,
    #[serde(alias = "coach_games")]
    CoachGames,
    #[serde(alias = "coach_profile")]
    CoachProfile,
    #[serde(alias = "coach_notebook")]
    CoachNotebook,
    #[serde(alias = "coach_training")]
    CoachTraining,
    Settings,
    Engines,
    Accounts,
    Guide,
}

/// A trainer, opened as a board tab of its kind.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum StudioTrainer {
    Puzzles,
    #[serde(alias = "offline_puzzles")]
    OfflinePuzzles,
    Lessons,
    Endgames,
    Coordinates,
    Play,
}

/// What `open_in_studio` shows.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub(crate) enum StudioTarget {
    #[serde(rename_all = "camelCase")]
    Page { page: StudioPage },
    /// A database game; `fen`, when given, is the position of its main line to land on.
    #[serde(rename_all = "camelCase")]
    Game {
        database: DatabaseHandle,
        game_id: i32,
        #[specta(optional)]
        fen: Option<String>,
    },
    /// A repertoire file's tree.
    #[serde(rename_all = "camelCase")]
    RepertoireFile { file: FileWorkspaceHandle },
    /// One chapter of a repertoire file, counted from 0.
    #[serde(rename_all = "camelCase")]
    Chapter {
        file: FileWorkspaceHandle,
        game_number: i32,
    },
    /// The file's tree with its practice started.
    #[serde(rename_all = "camelCase")]
    Practice { file: FileWorkspaceHandle },
    #[serde(rename_all = "camelCase")]
    Trainer { trainer: StudioTrainer },
}

/// The settings the Coach reads and changes; anything else is not one of them (connections,
/// keys, write and look-up switches, folders, accounts, engines, telemetry, the puzzle theme).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum StudioSettingKey {
    FontSize,
    PieceSize,
    PieceSet,
    BoardImage,
    BoardWoodTexture,
    BoardBorder,
    ShowCoordinates,
    BoardAnimationSpeed,
    ThemeVariant,
    MoveMethod,
    MoveInput,
    AutoPromote,
    FlipBoardAfterMove,
    ShowDests,
    MoveHighlight,
    ShowArrows,
    ShowVariationArrows,
    SnapArrows,
    ShowConsecutiveArrows,
    EraseDrawablesOnClick,
    EnableBoardScroll,
    ChooseVariation,
    PreviewBoardOnHover,
    HidePreviewMoves,
    AutoSave,
    MaterialDisplay,
    DefaultPanelTab,
    SoundVolume,
    SoundCollection,
    MoveNotation,
    PracticeGrading,
    PracticeNewPerSession,
    PracticeTrainMinutes,
    PracticeCoachFeedbackAlways,
    RepertoireDepth,
    HidePuzzleRating,
    ProgressivePuzzles,
    JumpToNextPuzzle,
    TrackPuzzleTime,
}

/// What `studio_settings` asks the window.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase", tag = "action")]
pub(crate) enum StudioSettingsRequest {
    Read,
    /// `value` as text; the window checks it against the setting's allowed values.
    #[serde(rename_all = "camelCase")]
    Set {
        key: StudioSettingKey,
        value: String,
    },
}

pub(super) const MAX_SETTING_VALUE_CHARS: usize = 64;

const PAGE_NAMES: &str = "library, databases, coach_games, coach_profile, coach_notebook, \
                          coach_training, settings, engines, accounts, guide";
const TRAINER_NAMES: &str = "puzzles, offline_puzzles, lessons, endgames, coordinates, play";

pub(crate) fn tool_specs() -> Vec<ToolSpec> {
    vec![
        ToolSpec {
            name: OPEN_IN_STUDIO,
            description: "Show something in Studio when the player asks for it or agrees: a page, \
                          a game (optionally at a move), a repertoire file, one of its chapters, \
                          a practice session of a repertoire file, or a trainer. It opens in the \
                          tab that already shows it, or in a new tab; nothing open is replaced. \
                          Give exactly one of page, game, repertoire, trainer.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "page": { "type": "string", "description": format!("One of: {PAGE_NAMES}.") },
                    "game": {
                        "type": "string",
                        "description": "'<alias>:<id>', a reviewed game's identifier, or a repertoire chapter as '<file alias>:<chapter>'."
                    },
                    "move_number": { "type": "integer", "minimum": 1, "description": "With game: land on this move of the main line." },
                    "side": { "type": "string", "enum": ["white", "black"], "description": "With move_number: whose move." },
                    "repertoire": { "type": "string", "description": "A repertoire file's alias: its tree." },
                    "practice": { "type": "boolean", "description": "With repertoire: start its practice session." },
                    "trainer": { "type": "string", "description": format!("One of: {TRAINER_NAMES}.") }
                },
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: STUDIO_SETTINGS,
            description: "Read Studio's display, board, sound, notation, practice and puzzle \
                          settings with their allowed values (action read), or change one when \
                          the player asks for it (action set, with key and value). The answer \
                          says the old and the new value. Connections, keys, the Coach's own \
                          switches, folders, accounts, engines, telemetry and the puzzle theme are \
                          not among them.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": ["read", "set"] },
                    "key": { "type": "string", "description": "With set: the setting's key as read lists it." },
                    "value": { "type": "string", "description": "With set: the new value, one of the allowed ones." }
                },
                "required": ["action"],
                "additionalProperties": false
            }),
        },
    ]
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OpenArgs {
    #[serde(default)]
    page: Option<StudioPage>,
    #[serde(default)]
    game: Option<String>,
    #[serde(default)]
    move_number: Option<u32>,
    #[serde(default)]
    side: Option<String>,
    #[serde(default)]
    repertoire: Option<String>,
    #[serde(default)]
    practice: bool,
    #[serde(default)]
    trainer: Option<StudioTrainer>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "lowercase")]
enum SettingsAction {
    Read,
    Set,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SettingsArgs {
    action: SettingsAction,
    #[serde(default)]
    key: Option<StudioSettingKey>,
    #[serde(default)]
    value: Option<Value>,
}

/// The FEN a stored game's main line plays its move `plies` from (after `plies` moves); `None`
/// when the main line has no such move.
pub(super) fn fen_before_move(
    moves: &[u8],
    start: &shakmaty::Chess,
    plies: usize,
) -> Option<String> {
    let mut position = start.clone();
    let mut bytes = iter_mainline_move_bytes(moves);
    for byte in bytes.by_ref().take(plies) {
        let mv = decode_move(byte, &position)?;
        position.play_unchecked(&mv);
    }
    decode_move(bytes.next()?, &position)?;
    Some(Fen::from_position(position, EnPassantMode::Legal).to_string())
}

/// The plies before a move: move 1 by White is after none.
pub(super) fn plies_before(
    start: &shakmaty::Chess,
    move_number: u32,
    white: bool,
) -> Option<usize> {
    let start_number = start.fullmoves().get();
    let start_white = start.turn().is_white();
    let index = |number: u32, white: bool| i64::from(number) * 2 + if white { 0 } else { 1 };
    let plies = index(move_number, white) - index(start_number, start_white);
    usize::try_from(plies).ok()
}

/// The renderer-served Studio tools of a turn.
pub(crate) struct StudioTools<'a> {
    pub(super) list: &'a LookupList,
    pub(super) sources: &'a [ReviewSourceInput],
    pub(super) review_cache: std::sync::Arc<ReviewCache>,
    pub(super) rules_version: u32,
    pub(super) turn_id: String,
    pub(super) repertoire_files: &'a [RepertoireFile],
    pub(super) store: Option<std::sync::Arc<dyn CoachGameStore>>,
    pub(super) bridge: Option<std::sync::Arc<dyn PersonalToolBridge>>,
    pub(super) cancellation: CancellationToken,
}

impl StudioTools<'_> {
    /// Runs `call` when it is one of these tools; `None` otherwise.
    pub(crate) async fn execute(
        &self,
        call: &ToolCall,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Option<Result<String, CoachError>> {
        let request = match call.name.as_str() {
            OPEN_IN_STUDIO => match self.open_target(&call.arguments).await {
                Ok(Ok(target)) => PersonalToolCall::OpenInStudio { target },
                Ok(Err(answer)) => return Some(Ok(answer)),
                Err(error) => return Some(Err(error)),
            },
            STUDIO_SETTINGS => match settings_request(&call.arguments) {
                Ok(request) => PersonalToolCall::StudioSettings { request },
                Err(answer) => return Some(Ok(answer)),
            },
            _ => return None,
        };
        let Some(bridge) = self.bridge.clone() else {
            return Some(Ok(error_code_result(PersonalToolErrorCode::Unavailable)));
        };
        on_activity(PersonalActivity::with_text(
            PersonalActivitySource::Studio,
            None,
        ));
        let tag = if call.name == OPEN_IN_STUDIO {
            "open_in_studio_result"
        } else {
            "studio_settings_result"
        };
        Some(match bridge.ask(request, &self.cancellation).await {
            Ok(PersonalToolOutcome::Ok { text }) => Ok(bound_tool_result(tag, &text)),
            Ok(PersonalToolOutcome::Error { code }) => Ok(error_code_result(code)),
            Err(BridgeFailure::Unavailable) => {
                Ok(error_code_result(PersonalToolErrorCode::Unavailable))
            }
            // Asked, so it may have been done: the window checks its cancellation right before
            // it acts and passes it on, but an open already under way may still finish.
            Err(BridgeFailure::TooSlow | BridgeFailure::Lost) => {
                Ok(error_code_result(PersonalToolErrorCode::Unconfirmed))
            }
            Err(BridgeFailure::Cancelled) => Err(CoachError::Cancelled),
        })
    }

    async fn open_target(
        &self,
        arguments: &str,
    ) -> Result<Result<StudioTarget, String>, CoachError> {
        let invalid = |detail: &str| Ok(Err(error_result(&format!("Invalid arguments: {detail}"))));
        let Ok(args) = serde_json::from_str::<OpenArgs>(arguments) else {
            return invalid(&format!(
                "give exactly one of page ({PAGE_NAMES}), game, repertoire (with practice?), \
                 trainer ({TRAINER_NAMES})."
            ));
        };
        let given = [
            args.page.is_some(),
            args.game.is_some(),
            args.repertoire.is_some(),
            args.trainer.is_some(),
        ];
        if given.iter().filter(|given| **given).count() != 1 {
            return invalid("give exactly one of page, game, repertoire, trainer.");
        }
        if args.practice && args.repertoire.is_none() {
            return invalid("practice goes with repertoire.");
        }
        if (args.move_number.is_some() || args.side.is_some()) && args.game.is_none() {
            return invalid("move_number and side go with game.");
        }
        let white = match args.side.as_deref().map(str::trim) {
            None => None,
            Some("white") => Some(true),
            Some("black") => Some(false),
            Some(_) => return invalid("side is white or black."),
        };
        if white.is_some() != args.move_number.is_some() {
            return invalid("move_number and side go together.");
        }
        if let Some(page) = args.page {
            return Ok(Ok(StudioTarget::Page { page }));
        }
        if let Some(trainer) = args.trainer {
            return Ok(Ok(StudioTarget::Trainer { trainer }));
        }
        if let Some(alias) = args.repertoire {
            let Some(file) = find_file(self.repertoire_files, &alias) else {
                return Ok(Err(error_result(&format!(
                    "There is no repertoire file '{}' in the repertoire files part.",
                    alias.trim()
                ))));
            };
            let file = file.handle.clone();
            return Ok(Ok(if args.practice {
                StudioTarget::Practice { file }
            } else {
                StudioTarget::RepertoireFile { file }
            }));
        }
        let name = args.game.unwrap_or_default();
        if let Some((file, chapter)) = find_chapter(self.repertoire_files, &name) {
            if args.move_number.is_some() {
                return invalid("move_number and side go with a stored game, not a chapter.");
            }
            return Ok(Ok(StudioTarget::Chapter {
                file: file.handle.clone(),
                game_number: chapter - 1,
            }));
        }
        let named = resolve_stored_game_name(
            name.trim(),
            self.list,
            self.sources,
            &self.review_cache,
            self.rules_version,
            OPEN_IN_STUDIO,
            &self.turn_id,
        )
        .await?;
        let (database, game_id) = match named {
            Err(refusal) => return Ok(Err(error_result(&refusal.text()))),
            Ok(StoredGameName::Library {
                database, game_id, ..
            }) => (database, game_id),
            Ok(StoredGameName::Reviewed { source, row, .. }) => (source.database.clone(), row),
        };
        let fen = match args.move_number.zip(white) {
            None => None,
            Some((move_number, white)) => {
                match self.landing(&database, game_id, move_number, white).await? {
                    Ok(fen) => Some(fen),
                    Err(answer) => return Ok(Err(answer)),
                }
            }
        };
        Ok(Ok(StudioTarget::Game {
            database,
            game_id,
            fen,
        }))
    }

    /// The position before the move named, read from the stored game.
    async fn landing(
        &self,
        database: &DatabaseHandle,
        game_id: i32,
        move_number: u32,
        white: bool,
    ) -> Result<Result<String, String>, CoachError> {
        let no_move = || Ok(Err(error_result("The game has no such move.")));
        let Some(store) = &self.store else {
            return Ok(Err(error_result("The game cannot be read in this turn.")));
        };
        let reference = CoachGameRef::Database {
            database: database.clone(),
            game_id,
        };
        let game = match store.read(reference, &self.cancellation).await {
            Ok(ReadOutcome::Found(game)) => game,
            Ok(ReadOutcome::Missing) => return Ok(Err(error_result("The game is not there."))),
            Ok(ReadOutcome::Refused(refusal)) => return Ok(Err(error_result(refusal.text()))),
            Err(crate::error::Error::Cancellation) => return Err(CoachError::Cancelled),
            Err(error) => {
                log::warn!(
                    "personal_coach: {OPEN_IN_STUDIO} could not read a game (turn_id={}): {}",
                    self.turn_id,
                    error.diagnostic()
                );
                return Ok(Err(error_result("The game could not be read.")));
            }
        };
        let Some(plies) = plies_before(&game.start, move_number, white) else {
            return no_move();
        };
        // Land before the move, on the position it is played from.
        match fen_before_move(&game.moves, &game.start, plies) {
            Some(fen) => Ok(Ok(fen)),
            None => no_move(),
        }
    }
}

fn settings_request(arguments: &str) -> Result<StudioSettingsRequest, String> {
    let invalid = || {
        error_result(
            "Invalid arguments: expected { action: read } or { action: set, key, value } with a \
             key as read lists it.",
        )
    };
    let args = serde_json::from_str::<SettingsArgs>(arguments).map_err(|_| invalid())?;
    match (args.action, args.key, args.value) {
        (SettingsAction::Read, None, None) => Ok(StudioSettingsRequest::Read),
        (SettingsAction::Set, Some(key), Some(value)) => {
            let value = match value {
                Value::String(text) => text,
                Value::Number(number) => number.to_string(),
                Value::Bool(flag) => flag.to_string(),
                _ => return Err(invalid()),
            };
            let value = value.trim().to_owned();
            if value.is_empty() || value.chars().count() > MAX_SETTING_VALUE_CHARS {
                return Err(invalid());
            }
            Ok(StudioSettingsRequest::Set { key, value })
        }
        _ => Err(invalid()),
    }
}
