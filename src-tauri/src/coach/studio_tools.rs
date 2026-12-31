//! The Coach opens things in Studio and reads or changes its settings and own games
//! (`d-20261220-20`).
//!
//! `open_in_studio` shows a page, a game, a repertoire file or chapter, a practice session of a
//! repertoire file, or a trainer, in its own tab or the tab that already shows it: no other tab's
//! content is replaced and no dialog is waited for. `studio_settings` reads every setting of a
//! closed list with its allowed values, or changes one. `own_games` reads and changes what counts
//! as the player's own games, as the Coach page's "Your games" card does: the player's own names
//! and which sources are switched on. All three are served by the window that started the turn;
//! native code checks the arguments and names the target, the window acts. Settings and own games
//! are not in the change log: the player changes them back by hand, and the answer says the old
//! and the new value.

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
    personal::PersonalActivity,
    personal_bridge::{ask_window, PersonalToolBridge, PersonalToolCall, PersonalToolErrorCode},
    personal_databases::LookupList,
    personal_game_links::PersonalGameLink,
    repertoire_files::{find_chapter, find_file, RepertoireFile},
    review_cache::{ReviewCache, MAX_SOURCE_ID_BYTES},
    tool_result::{error_result, invalid_arguments, tool_arguments},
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
pub(crate) const OWN_GAMES: &str = "own_games";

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
    /// A reviewed game, which the window finds in `database` as it is stored now: the row of its
    /// review may hold another game since. `before_half_moves`, when given, is the move of its
    /// main line to land before, as the half-moves played until then counted from move 1.
    #[serde(rename_all = "camelCase")]
    ReviewedGame {
        database: DatabaseHandle,
        game: PersonalGameLink,
        #[specta(optional)]
        before_half_moves: Option<u32>,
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

/// The settings the Coach reads and changes, the same closed list as the window's
/// `studioSettingsRegistry.ts`; `docs/coach.md` names the others with the reason.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum StudioSettingKey {
    FontSize,
    PieceSize,
    PieceSet,
    BoardImage,
    BoardWoodTexture,
    BoardBorder,
    BoardBorderColor,
    ShowCoordinates,
    BoardAnimationSpeed,
    /// Auto, Light, Dark or Dim.
    Theme,
    /// The app's language.
    Language,
    /// The system's title bar instead of Studio's; only where Settings offers the choice.
    NativeTitleBar,
    RestoreOpenTabs,
    SpellCheck,
    MoveMethod,
    MoveInput,
    AutoPromote,
    FlipBoardAfterMove,
    ShowDests,
    MoveHighlight,
    LastMoveHighlightColor,
    LastMoveHighlightOpacity,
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
    DefaultRepertoirePanelTab,
    EngineStart,
    SoundVolume,
    SoundCollection,
    MoveNotation,
    PracticeGrading,
    PracticeNewPerSession,
    PracticeTrainMinutes,
    /// Whether the Coach starts its feedback by itself after a repertoire Practice session.
    PracticeCoachFeedback,
    RepertoireDepth,
    HidePuzzleRating,
    ProgressivePuzzles,
    /// The offline puzzles' lowest and highest rating.
    PuzzleRatingRange,
    /// The pause before the opponent's reply in the offline puzzles and the endgames.
    ReplyPace,
    JumpToNextPuzzle,
    TrackPuzzleTime,
    /// Whether Next opens the note after a wrong ChessRiddle puzzle.
    AskPuzzleNote,
    /// When the Coach reads its answers aloud by itself.
    CoachReadAloud,
    /// The Coach voice's speed in percent.
    CoachVoiceSpeed,
    /// Whether games are reviewed by themselves.
    AutomaticReview,
    /// Whether automatic review takes games older than 12 months.
    AutomaticReviewOlderGames,
    /// How long the background review searches each position.
    AutomaticReviewStrength,
    /// Whether game reports show the engine's better lines.
    BetterLines,
    /// Which moves a game report marks.
    ReportMarks,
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

/// What `own_games` asks the window. The window checks a name as the card does and finds a source
/// by the identifier `read` lists.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase", tag = "action")]
pub(crate) enum OwnGamesRequest {
    Read,
    #[serde(rename_all = "camelCase")]
    AddName {
        name: String,
    },
    #[serde(rename_all = "camelCase")]
    RemoveName {
        name: String,
    },
    #[serde(rename_all = "camelCase")]
    SwitchSource {
        source: String,
        on: bool,
    },
}

/// Most characters of an own name; must match `MAX_OWN_NAME_LENGTH` in
/// `src/state/ownGamesIdentity.ts`.
pub(super) const MAX_OWN_NAME_CHARS: usize = 128;

const NO_SUCH_MOVE: &str = "The game has no such move.";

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
            description: "Read Studio's settings for theme, display, language, spell checking, \
                          tabs, board, engine start, sound, reading aloud, saving, notation, \
                          repertoire depth, practice, puzzles, game report and automatic review \
                          with their allowed values (action read), or change one when the player asks for it \
                          (action set, with key and value). The answer says the old and the new \
                          value. Connections, keys, the Coach's own switches, model and engine, \
                          folders, accounts, the engines' own options, keyboard shortcuts and the \
                          puzzle theme are not among them.",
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
        ToolSpec {
            name: OWN_GAMES,
            description: "Read or change which games count as the player's own, as the Coach \
                          page's \"Your games\" card does. Action read lists the player's own \
                          names, the names of connected accounts and the sources with their \
                          identifiers and whether each is on. add_name and remove_name (with \
                          name) change the player's own names; switch_source (with source as read \
                          lists it, and on) switches a source on or off. Use it when the player \
                          asks, or says that games under another name or in another database are \
                          theirs. The background review follows the change by itself.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": ["read", "add_name", "remove_name", "switch_source"] },
                    "name": { "type": "string", "description": "With add_name or remove_name: the name as it is written in the games." },
                    "source": { "type": "string", "description": "With switch_source: the source's identifier as read lists it." },
                    "on": { "type": "boolean", "description": "With switch_source: true to count its games, false to stop." }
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

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "snake_case")]
enum OwnGamesAction {
    Read,
    AddName,
    RemoveName,
    SwitchSource,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OwnGamesArgs {
    action: OwnGamesAction,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    source: Option<String>,
    #[serde(default)]
    on: Option<bool>,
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

/// The half-moves before a move, counted from move 1 by White; `None` for a number no move has.
fn half_moves_before(move_number: u32, white: bool) -> Option<u32> {
    move_number
        .checked_sub(1)?
        .checked_mul(2)?
        .checked_add(u32::from(!white))
}

/// The plies a game that begins at `start` plays before a move.
pub(super) fn plies_before(
    start: &shakmaty::Chess,
    move_number: u32,
    white: bool,
) -> Option<usize> {
    let before_start = half_moves_before(start.fullmoves().get(), start.turn().is_white())?;
    let plies = half_moves_before(move_number, white)?.checked_sub(before_start)?;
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
            OWN_GAMES => match own_games_request(&call.arguments) {
                Ok(request) => PersonalToolCall::OwnGames { request },
                Err(answer) => return Some(Ok(answer)),
            },
            _ => return None,
        };
        let tag = match call.name.as_str() {
            OPEN_IN_STUDIO => "open_in_studio_result",
            OWN_GAMES => "own_games_result",
            _ => "studio_settings_result",
        };
        // Asked, so it may have been done: the window checks its cancellation right before it
        // acts and passes it on, but an open already under way may still finish.
        Some(
            ask_window(
                self.bridge.as_ref(),
                request,
                tag,
                PersonalToolErrorCode::Unconfirmed,
                &self.cancellation,
                on_activity,
            )
            .await,
        )
    }

    async fn open_target(
        &self,
        arguments: &str,
    ) -> Result<Result<StudioTarget, String>, CoachError> {
        let invalid = |detail: &str| Ok(Err(invalid_arguments(detail)));
        let args: OpenArgs = match tool_arguments(
            arguments,
            &format!(
                "give exactly one of page ({PAGE_NAMES}), game (with move_number? and side?), \
                 repertoire (with practice?), trainer ({TRAINER_NAMES})."
            ),
        ) {
            Ok(args) => args,
            Err(refusal) => return Ok(Err(refusal)),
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
        let named_move = args.move_number.zip(white);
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
            Ok(StoredGameName::Reviewed { target, source, .. }) => {
                let before_half_moves = match named_move {
                    None => None,
                    Some((move_number, white)) => match half_moves_before(move_number, white) {
                        Some(half_moves) => Some(half_moves),
                        None => return Ok(Err(error_result(NO_SUCH_MOVE))),
                    },
                };
                return Ok(Ok(StudioTarget::ReviewedGame {
                    database: source.database.clone(),
                    game: target.into_link(),
                    before_half_moves,
                }));
            }
        };
        let fen = match named_move {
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

    /// The position before the move named, read from the game at its row.
    async fn landing(
        &self,
        database: &DatabaseHandle,
        game_id: i32,
        move_number: u32,
        white: bool,
    ) -> Result<Result<String, String>, CoachError> {
        let no_move = || Ok(Err(error_result(NO_SUCH_MOVE)));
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
    const EXPECTED: &str =
        "expected { action: read } or { action: set, key, value } with a key as \
                            read lists it.";
    let args: SettingsArgs = tool_arguments(arguments, EXPECTED)?;
    match (args.action, args.key, args.value) {
        (SettingsAction::Read, None, None) => Ok(StudioSettingsRequest::Read),
        (SettingsAction::Set, Some(key), Some(value)) => {
            let value = match value {
                Value::String(text) => text,
                Value::Number(number) => number.to_string(),
                Value::Bool(flag) => flag.to_string(),
                _ => {
                    return Err(invalid_arguments(
                        "value must be a text, a number, true or false.",
                    ))
                }
            };
            let value = value.trim().to_owned();
            if value.is_empty() || value.chars().count() > MAX_SETTING_VALUE_CHARS {
                return Err(invalid_arguments(&format!(
                    "value must have 1 to {MAX_SETTING_VALUE_CHARS} characters."
                )));
            }
            Ok(StudioSettingsRequest::Set { key, value })
        }
        _ => Err(invalid_arguments(EXPECTED)),
    }
}

fn own_games_request(arguments: &str) -> Result<OwnGamesRequest, String> {
    let expected = format!(
        "expected {{ action: read }}, {{ action: add_name or remove_name, name }} with a name of \
         at most {MAX_OWN_NAME_CHARS} characters, or {{ action: switch_source, source, on }} with \
         a source as read lists it."
    );
    let invalid = || invalid_arguments(&expected);
    let args: OwnGamesArgs = tool_arguments(arguments, &expected)?;
    // A name or source the player's files gave: one line, no control characters, within bound.
    let text = |field: &str, value: Option<String>, fits: &dyn Fn(&str) -> bool| {
        let value = value.ok_or_else(invalid)?;
        let value = value.trim();
        if value.is_empty() || value.chars().any(char::is_control) || !fits(value) {
            return Err(invalid_arguments(&format!(
                "{field} must be one line, not empty and not too long; {expected}"
            )));
        }
        Ok(value.to_owned())
    };
    let name_fits = |name: &str| name.chars().count() <= MAX_OWN_NAME_CHARS;
    let source_fits = |source: &str| source.len() <= MAX_SOURCE_ID_BYTES;
    match (args.action, args.name, args.source, args.on) {
        (OwnGamesAction::Read, None, None, None) => Ok(OwnGamesRequest::Read),
        (OwnGamesAction::AddName, name, None, None) => Ok(OwnGamesRequest::AddName {
            name: text("name", name, &name_fits)?,
        }),
        (OwnGamesAction::RemoveName, name, None, None) => Ok(OwnGamesRequest::RemoveName {
            name: text("name", name, &name_fits)?,
        }),
        (OwnGamesAction::SwitchSource, None, source, Some(on)) => {
            Ok(OwnGamesRequest::SwitchSource {
                source: text("source", source, &source_fits)?,
                on,
            })
        }
        _ => Err(invalid()),
    }
}
