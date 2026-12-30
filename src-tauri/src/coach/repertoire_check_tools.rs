//! The Coach directs the ChessDB check of the player's repertoire (`d-20261229-06`).
//!
//! `check_repertoire` starts, pauses, resumes and stops the check Studio runs in the background,
//! `repertoire_check_results` reads what it found, and `confirm_repertoire_moves` has the player's
//! engine look at a few moves. `keep_repertoire_moves` writes the moves the player keeps on purpose
//! into the notebook. The first three are served by the window that started the turn: it owns the
//! repertoire, asks ChessDB, compares the scores and shows the notice without which nothing is sent.
//! Native code checks the arguments, names files and databases by their handles and turns pawns
//! into centipawns; it computes no position key and no loss.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use specta::Type;
use std::sync::Arc;
use tokio_util::sync::CancellationToken;

use super::{
    backend::{ToolCall, ToolSpec},
    error::CoachError,
    lines::{move_number, move_tokens, TurnPosition},
    notebook::{coach_training::CoachTrainingRefusal, NotebookError, NotebookStore},
    personal::PersonalActivity,
    personal_bridge::{
        activity_of, ask_window, error_code_result, BridgeFailure, PersonalColor,
        PersonalToolBridge, PersonalToolCall, PersonalToolErrorCode, PersonalToolOutcome,
    },
    personal_databases::{pgn_date, resolve_position, LookupFailure, LookupList},
    repertoire_files::{find_file, RepertoireFile},
    tool_result::{error_result, invalid_arguments, tool_arguments, written_items_result},
};
use crate::infra::path_authority::{DatabaseHandle, FileWorkspaceHandle};

pub(crate) const CHECK_REPERTOIRE: &str = "check_repertoire";
pub(crate) const REPERTOIRE_CHECK_RESULTS: &str = "repertoire_check_results";
pub(crate) const CONFIRM_REPERTOIRE_MOVES: &str = "confirm_repertoire_moves";
pub(crate) const KEEP_REPERTOIRE_MOVES: &str = "keep_repertoire_moves";

/// Most chapters one call names; must match `MAX_CHECK_CHAPTERS` in `src/state/repertoireCheck.ts`.
const MAX_CHECK_CHAPTERS: usize = 200;
/// Answers ChessDB gave within this many days are reused unless the call says otherwise.
const DEFAULT_REUSE_DAYS: u32 = 30;
const MAX_REUSE_DAYS: u32 = 365;
const MAX_LOSS_PAWNS: f64 = 10.0;
const CENTIPAWNS_PER_PAWN: f64 = 100.0;
const DEFAULT_RESULTS: u32 = 15;
const MAX_RESULTS: u32 = 40;
const MAX_MIN_GAMES: u32 = 1_000_000;
/// Two searches of two seconds each per move fit the window's deadline for three moves.
const MAX_CONFIRMED_MOVES: usize = 3;
/// Most moves one call keeps on purpose or no longer keeps.
const MAX_KEPT_PER_CALL: usize = 20;
const AGAIN_IF_WORSE_BY: &str = "again_if_worse_by";

/// What part of the repertoire a call is about; without a file every repertoire file.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RepertoireCheckPart {
    pub file: Option<FileWorkspaceHandle>,
    /// Chapter numbers from 1; every chapter when absent.
    pub chapters: Option<Vec<u32>>,
    pub color: Option<PersonalColor>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase", tag = "action")]
pub(crate) enum RepertoireCheckAction {
    #[serde(rename_all = "camelCase")]
    Start {
        part: RepertoireCheckPart,
        /// Answers younger than this many days are not asked for again.
        reuse_days: u32,
    },
    Status,
    Pause,
    Resume,
    Stop,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum RepertoireCheckList {
    /// Moves ChessDB scores lower than its best one.
    Worse,
    /// Positions ChessDB does not know.
    #[serde(alias = "unknown_position")]
    UnknownPosition,
    /// Moves without an evaluation in a position it knows.
    #[serde(alias = "unknown_move")]
    UnknownMove,
    /// Moves the player keeps on purpose.
    Kept,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum RepertoireCheckSort {
    #[default]
    Loss,
    Games,
}

/// How often the positions occur in one of the player's databases.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RepertoireCheckGames {
    pub database: DatabaseHandle,
    /// Only games from this date on, as databases store it (`YYYY.MM.DD`).
    pub start_date: Option<String>,
    pub min_games: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RepertoireCheckQuery {
    pub part: RepertoireCheckPart,
    pub list: RepertoireCheckList,
    /// The smallest loss listed. Absent for `worse`: the window answers the sizes of the losses.
    pub min_loss_cp: Option<u32>,
    pub games: Option<RepertoireCheckGames>,
    pub sort: RepertoireCheckSort,
    pub limit: u32,
    pub offset: u32,
}

/// A legal move in its position, in the library's own spelling.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RepertoireMove {
    pub fen: String,
    pub san: String,
}

/// What a repertoire move loses by ChessDB's stored answer, with the keys its window names it by.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct RepertoireMoveLoss {
    pub position: String,
    pub after: String,
    pub san: String,
    /// `None` when ChessDB was not asked about the position or does not know the move.
    pub loss_cp: Option<u32>,
}

fn part_properties() -> serde_json::Map<String, Value> {
    let properties = json!({
        "file": { "type": "string", "description": "The alias of one repertoire file from the repertoire files part; every repertoire file when absent." },
        "chapters": {
            "type": "array",
            "items": { "type": "integer", "minimum": 1 },
            "minItems": 1,
            "maxItems": MAX_CHECK_CHAPTERS,
            "description": "With file: only these chapters, by number."
        },
        "color": { "type": "string", "enum": ["white", "black"], "description": "Only what the player plays with this colour." }
    });
    match properties {
        Value::Object(properties) => properties,
        _ => serde_json::Map::new(),
    }
}

fn with_part(own: Value) -> Value {
    let mut properties = part_properties();
    if let Value::Object(own) = own {
        properties.extend(own);
    }
    Value::Object(properties)
}

/// The `{line | fen, move}` of one repertoire move.
fn move_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "line": { "type": "string", "description": "The moves in SAN from the starting position to the position before the move, such as \"e4 c5 Nf3\"." },
            "fen": { "type": "string", "description": "That position as a FEN, instead of a line." },
            "move": { "type": "string", "description": "The repertoire's move in SAN." }
        },
        "required": ["move"],
        "additionalProperties": false
    })
}

/// `keep_repertoire_moves`, while the player lets the Coach write games and repertoires.
fn keep_spec() -> ToolSpec {
    let mut item = move_schema();
    item["properties"][AGAIN_IF_WORSE_BY] = json!({
        "type": "number",
        "exclusiveMinimum": 0,
        "maximum": MAX_LOSS_PAWNS,
        "description": "In pawns, as agreed with the player: list the move again once it loses this much more than today. Required unless kept is false."
    });
    item["properties"]["kept"] = json!({
        "type": "boolean",
        "description": "false: the player no longer keeps the move on purpose, so results list it again (default true)."
    });
    ToolSpec {
        name: KEEP_REPERTOIRE_MOVES,
        description: "Remember that the player plays repertoire moves on purpose although ChessDB \
                      scores them lower. repertoire_check_results then leaves such a move out of \
                      worse until it loses again_if_worse_by pawns more than it does now. Use it \
                      only for moves the player said they want to keep, and agree the amount with \
                      them. The repertoire itself does not change. Each move is written on its own, \
                      and the player can undo it.",
        parameters: json!({
            "type": "object",
            "properties": {
                "moves": { "type": "array", "items": item, "minItems": 1, "maxItems": MAX_KEPT_PER_CALL }
            },
            "required": ["moves"],
            "additionalProperties": false
        }),
    }
}

pub(crate) fn tool_specs(writes_repertoires: bool) -> Vec<ToolSpec> {
    let mut specs = vec![
        ToolSpec {
            name: CHECK_REPERTOIRE,
            description: "Have Studio compare the player's repertoire with ChessDB, a public \
                          database of evaluated positions, or look after a running check. start \
                          only when the player asked for such a check: it sends every position of \
                          the chosen part in which the player is to move to chessdb.cn, one per \
                          second, in the background. The first time Studio shows the player a \
                          notice, and nothing is sent before they accept it. status, pause, resume \
                          and stop concern the one check there is. The answer says how far it is and \
                          what stands in its way, never what it found.",
            parameters: json!({
                "type": "object",
                "properties": with_part(json!({
                    "action": { "type": "string", "enum": ["start", "status", "pause", "resume", "stop"] },
                    "player_asked": { "type": "boolean", "description": "With start: true when the player asked for this check in the conversation." },
                    "reuse_days": { "type": "integer", "minimum": 0, "maximum": MAX_REUSE_DAYS, "description": format!("With start: answers ChessDB gave within this many days are not asked for again (default {DEFAULT_REUSE_DAYS}).") }
                })),
                "required": ["action"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: REPERTOIRE_CHECK_RESULTS,
            description: "What ChessDB's stored answers say about the player's repertoire, also \
                          while a check still runs. list worse names the repertoire's moves that \
                          lose at least min_loss pawns against ChessDB's best move; without min_loss \
                          it only counts how many moves lose how much, so that the player can \
                          choose. unknown_position and unknown_move name what ChessDB does not \
                          know: that is no mistake. kept names the moves the player plays on \
                          purpose; worse leaves them out until they get worse than agreed. Each \
                          line says when ChessDB was asked. Its evaluations change: worse with \
                          min_loss asks it again about the moves at or just below min_loss whose \
                          answer is older than an hour, a few per call, and says how many are \
                          left. With \
                          database, since and min_games only \
                          positions that occur that often count. Evaluations are from the \
                          player's side. Each move comes with its [[rep:<code>]] mark.",
            parameters: json!({
                "type": "object",
                "properties": with_part(json!({
                    "list": { "type": "string", "enum": ["worse", "unknown_position", "unknown_move", "kept"] },
                    "min_loss": { "type": "number", "exclusiveMinimum": 0, "maximum": MAX_LOSS_PAWNS, "description": "With worse: the smallest loss in pawns, such as 0.4, as agreed with the player. Never choose one yourself." },
                    "database": { "type": "string", "description": "The alias of a database: also tell how many of its games reach each position." },
                    "since": { "type": "string", "description": "With database: only games from this date on (YYYY, YYYY-MM or YYYY-MM-DD)." },
                    "min_games": { "type": "integer", "minimum": 1, "description": "With database: only positions with at least this many games." },
                    "sort": { "type": "string", "enum": ["loss", "games"], "description": "Largest loss first (default), or with database most games first." },
                    "limit": { "type": "integer", "minimum": 1, "maximum": MAX_RESULTS, "description": format!("How many to answer (default {DEFAULT_RESULTS}).") },
                    "offset": { "type": "integer", "minimum": 0, "description": "How many to skip, for paging." }
                })),
                "required": ["list"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: CONFIRM_REPERTOIRE_MOVES,
            description: "Have the player's own engine look at up to 3 repertoire moves, a few \
                          seconds each, before you call one a mistake. It searches the position \
                          and the position after the move and answers both evaluations from the \
                          player's side, the depth and the engine's best move. Use it for the few \
                          serious cases, not for a whole list.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "moves": { "type": "array", "items": move_schema(), "minItems": 1, "maxItems": MAX_CONFIRMED_MOVES }
                },
                "required": ["moves"],
                "additionalProperties": false
            }),
        },
    ];
    if writes_repertoires {
        specs.push(keep_spec());
    }
    specs
}

struct PartArgs {
    file: Option<String>,
    chapters: Option<Vec<u32>>,
    color: Option<PersonalColor>,
}

#[derive(Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum ActionArg {
    Start,
    Status,
    Pause,
    Resume,
    Stop,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CheckArgs {
    action: ActionArg,
    #[serde(default)]
    player_asked: bool,
    #[serde(default)]
    reuse_days: Option<u32>,
    #[serde(default)]
    file: Option<String>,
    #[serde(default)]
    chapters: Option<Vec<u32>>,
    #[serde(default)]
    color: Option<PersonalColor>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ResultsArgs {
    list: RepertoireCheckList,
    #[serde(default)]
    min_loss: Option<f64>,
    #[serde(default)]
    database: Option<String>,
    #[serde(default)]
    since: Option<String>,
    #[serde(default)]
    min_games: Option<u32>,
    #[serde(default)]
    sort: RepertoireCheckSort,
    #[serde(default)]
    limit: Option<u32>,
    #[serde(default)]
    offset: u32,
    #[serde(default)]
    file: Option<String>,
    #[serde(default)]
    chapters: Option<Vec<u32>>,
    #[serde(default)]
    color: Option<PersonalColor>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MoveArg {
    #[serde(default)]
    line: Option<String>,
    #[serde(default)]
    fen: Option<String>,
    #[serde(rename = "move")]
    san: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ConfirmArgs {
    moves: Vec<MoveArg>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct KeepArg {
    #[serde(default)]
    line: Option<String>,
    #[serde(default)]
    fen: Option<String>,
    #[serde(rename = "move")]
    san: String,
    #[serde(default)]
    again_if_worse_by: Option<f64>,
    #[serde(default)]
    kept: Option<bool>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct KeepArgs {
    moves: Vec<KeepArg>,
}

/// A move to keep, or no longer: the move, and how much worse it may get in centipawns.
struct KeepRequest {
    repertoire_move: RepertoireMove,
    /// "7. Bg5" or "7... Nf6", as the change log names it.
    title: String,
    again_if_worse_by_cp: Option<u32>,
}

fn keep_request(arg: KeepArg) -> Result<KeepRequest, String> {
    let again_if_worse_by_cp = match (arg.kept.unwrap_or(true), arg.again_if_worse_by) {
        (true, Some(pawns)) => Some(centipawns(AGAIN_IF_WORSE_BY, pawns)?),
        (false, None) => None,
        (true, None) => {
            return Err(format!(
                "{AGAIN_IF_WORSE_BY} is missing: agree with the player how much worse the move \
                 may get before it is listed again."
            ))
        }
        (false, Some(_)) => {
            return Err(format!("{AGAIN_IF_WORSE_BY} does not go with kept false."))
        }
    };
    let (repertoire_move, title) = repertoire_move(&MoveArg {
        line: arg.line,
        fen: arg.fen,
        san: arg.san,
    })?;
    Ok(KeepRequest {
        repertoire_move,
        title,
        again_if_worse_by_cp,
    })
}

/// `pawns` of a call's `field` in whole centipawns: more than 0 and at most [`MAX_LOSS_PAWNS`]; the
/// error is the detail for the model.
fn centipawns(field: &str, pawns: f64) -> Result<u32, String> {
    let cp = (pawns * CENTIPAWNS_PER_PAWN).round();
    if !(cp >= 1.0 && pawns <= MAX_LOSS_PAWNS) {
        return Err(format!(
            "{field} is in pawns, from 0.01 to {MAX_LOSS_PAWNS}."
        ));
    }
    // Checked above: from 1 to 1000.
    Ok(cp as u32)
}

/// The move a `{line | fen, move}` names, and the same with its number ("7... Nf6"); the error is the
/// detail for the model.
fn repertoire_move(arg: &MoveArg) -> Result<(RepertoireMove, String), String> {
    let fen = resolve_position(arg.line.as_deref(), arg.fen.as_deref())?;
    let tokens = move_tokens(&arg.san);
    if tokens.len() != 1 {
        return Err("move is exactly one move in SAN.".into());
    }
    let position =
        TurnPosition::new(&fen, &[]).map_err(|_| "the position could not be read.".to_owned())?;
    let played = position.resolve(&tokens).map_err(|_| {
        format!(
            "\"{}\" is not a legal move in the position before it.",
            tokens[0]
        )
    })?;
    let san = played.san.into_iter().next().unwrap_or_default();
    let numbered = format!("{} {san}", move_number(position.position()));
    Ok((RepertoireMove { fen, san }, numbered))
}

/// The check's tools of a turn.
pub(crate) struct RepertoireCheckTools<'a> {
    pub(crate) list: &'a LookupList,
    pub(crate) files: &'a [RepertoireFile],
    pub(crate) bridge: Option<Arc<dyn PersonalToolBridge>>,
    pub(crate) cancellation: CancellationToken,
    pub(crate) notebook: Arc<NotebookStore>,
    pub(crate) turn_id: String,
    /// Whether the player lets the Coach write games and repertoires.
    pub(crate) writes_repertoires: bool,
}

impl RepertoireCheckTools<'_> {
    /// Runs `call` when it is one of these tools; `None` otherwise.
    pub(crate) async fn execute(
        &self,
        call: &ToolCall,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Option<Result<String, CoachError>> {
        if call.name == KEEP_REPERTOIRE_MOVES {
            return Some(self.keep(&call.arguments, on_activity).await);
        }
        // A start or stop may have taken effect although its answer came late.
        let (request, tag, slow) = match call.name.as_str() {
            CHECK_REPERTOIRE => (
                self.check(&call.arguments),
                "check_repertoire_result",
                PersonalToolErrorCode::Unconfirmed,
            ),
            REPERTOIRE_CHECK_RESULTS => (
                self.results(&call.arguments),
                "repertoire_check_result",
                PersonalToolErrorCode::TooSlow,
            ),
            CONFIRM_REPERTOIRE_MOVES => (
                confirm(&call.arguments),
                "confirm_repertoire_moves_result",
                PersonalToolErrorCode::TooSlow,
            ),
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
                slow,
                &self.cancellation,
                on_activity,
            )
            .await,
        )
    }

    /// Keeps moves on purpose, or no longer. The window names each move's keys and its loss today;
    /// each move is then written on its own.
    async fn keep(
        &self,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        if !self.writes_repertoires {
            return Ok(error_result(
                "The player has switched off writing into games and repertoires for the Coach.",
            ));
        }
        let args: KeepArgs = match tool_arguments(
            arguments,
            &format!(
                "expected {{ moves: 1 to {MAX_KEPT_PER_CALL} of {{ line?: SAN moves, fen?: FEN, \
                 move: SAN, {AGAIN_IF_WORSE_BY}?: pawns, kept?: boolean }} }}."
            ),
        ) {
            Ok(args) => args,
            Err(refusal) => return Ok(refusal),
        };
        if !(1..=MAX_KEPT_PER_CALL).contains(&args.moves.len()) {
            return Ok(invalid_arguments(&format!(
                "give 1 to {MAX_KEPT_PER_CALL} moves per call."
            )));
        }
        let requests: Vec<(String, Result<KeepRequest, String>)> = args
            .moves
            .into_iter()
            .map(|arg| (arg.san.clone(), keep_request(arg)))
            .collect();
        let moves: Vec<RepertoireMove> = requests
            .iter()
            .filter_map(|(_, request)| Some(request.as_ref().ok()?.repertoire_move.clone()))
            .collect();
        let mut losses = match self.losses(moves, on_activity).await? {
            Ok(losses) => losses.into_iter(),
            Err(answer) => return Ok(answer),
        };
        let mut items = Vec::with_capacity(requests.len());
        let mut failed = false;
        for (name, request) in requests {
            let mut item = match request {
                Err(detail) => refused(&detail),
                Ok(request) => match losses.next() {
                    None => refused("Studio could not tell what the move loses."),
                    Some(_) if failed => json!({ "outcome": "notAttempted" }),
                    Some(loss) => {
                        // A stopped turn writes nothing more, also between the moves of one call.
                        if self.cancellation.is_cancelled() {
                            return Err(CoachError::Cancelled);
                        }
                        match self.keep_one(request, loss).await {
                            Ok(item) => item,
                            Err(NotebookError::Cancelled) => return Err(CoachError::Cancelled),
                            Err(error) => {
                                log::warn!(
                                    "personal_coach: keep_repertoire_moves stopped (turn_id={}): \
                                     the notebook store failed: {error}",
                                    self.turn_id
                                );
                                failed = true;
                                json!({ "outcome": "failed", "reason": "Studio's notebook could \
                                    not be written; this move and the ones after it were not \
                                    changed." })
                            }
                        }
                    }
                },
            };
            item["move"] = json!(name);
            items.push(item);
        }
        Ok(written_items_result(
            "keep_repertoire_moves_result",
            "moves",
            "stored",
            items,
        ))
    }

    /// What the window says about `moves`, one entry for each; the inner error is the answer for
    /// the model when it cannot say anything.
    async fn losses(
        &self,
        moves: Vec<RepertoireMove>,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<Result<Vec<RepertoireMoveLoss>, String>, CoachError> {
        if moves.is_empty() {
            return Ok(Ok(Vec::new()));
        }
        let count = moves.len();
        let request = PersonalToolCall::RepertoireMoveLosses { moves };
        on_activity(activity_of(&request));
        let answered = match &self.bridge {
            Some(bridge) => bridge.ask(request, &self.cancellation).await,
            None => Err(BridgeFailure::Unavailable),
        };
        let code = match answered {
            Ok(PersonalToolOutcome::RepertoireMoveLosses { moves }) if moves.len() == count => {
                return Ok(Ok(moves))
            }
            Ok(PersonalToolOutcome::Error { code }) => code,
            Err(BridgeFailure::Cancelled) => return Err(CoachError::Cancelled),
            // Nothing was written yet: a late or lost answer leaves nothing unconfirmed.
            Err(BridgeFailure::TooSlow) => PersonalToolErrorCode::TooSlow,
            Ok(_) | Err(BridgeFailure::Unavailable | BridgeFailure::Lost) => {
                PersonalToolErrorCode::Unavailable
            }
        };
        Ok(Err(error_code_result(code)))
    }

    async fn keep_one(
        &self,
        request: KeepRequest,
        loss: RepertoireMoveLoss,
    ) -> Result<Value, NotebookError> {
        let kept =
            match (request.again_if_worse_by_cp, loss.loss_cp) {
                (None, _) => None,
                (Some(again), Some(loss_cp)) => Some((loss.san, loss_cp, again)),
                (Some(_), None) => return Ok(refused(
                    "ChessDB's evaluation of this move is not stored: check the repertoire first, \
                     or ChessDB does not know the move and nothing lists it as worse.",
                )),
            };
        let stored = kept.as_ref().map(|(san, loss_cp, again)| {
            json!({ "move": san, "loses": pawns(*loss_cp), AGAIN_IF_WORSE_BY: pawns(*again) })
        });
        let written = self
            .notebook
            .coach_keep_repertoire_move(
                self.turn_id.clone(),
                request.title,
                (loss.position, loss.after),
                kept,
            )
            .await?;
        Ok(match written {
            Ok(done) => {
                json!({ "outcome": "done", "change_id": done.change_id, "stored": stored })
            }
            Err(CoachTrainingRefusal::Unchanged) => json!({
                "outcome": "unchanged", "reason": "The move is kept like this already."
            }),
            Err(refusal) => refused(match refusal {
                CoachTrainingRefusal::NotFound => "The move is not kept on purpose.",
                CoachTrainingRefusal::Full => "The notebook holds the most kept moves it can.",
                CoachTrainingRefusal::TurnLimit => {
                    "This answer has made the most changes one answer may; continue in the next."
                }
                _ => "The move could not be written.",
            }),
        })
    }

    fn part(&self, args: PartArgs) -> Result<RepertoireCheckPart, String> {
        let file = args
            .file
            .map(|alias| {
                find_file(self.files, &alias)
                    .map(|file| file.handle.clone())
                    .ok_or_else(|| {
                        error_result(&format!(
                            "There is no repertoire file '{}' in the repertoire files part.",
                            alias.trim()
                        ))
                    })
            })
            .transpose()?;
        let mut chapters = args.chapters;
        if let Some(chapters) = &mut chapters {
            chapters.sort_unstable();
            chapters.dedup();
            if file.is_none()
                || chapters.is_empty()
                || chapters.len() > MAX_CHECK_CHAPTERS
                || chapters[0] == 0
            {
                return Err(invalid_arguments(&format!(
                    "chapters are 1 to {MAX_CHECK_CHAPTERS} numbers from 1 and go with file."
                )));
            }
        }
        Ok(RepertoireCheckPart {
            file,
            chapters,
            color: args.color,
        })
    }

    fn check(&self, arguments: &str) -> Result<PersonalToolCall, String> {
        let args: CheckArgs = tool_arguments(
            arguments,
            "expected { action: 'start' | 'status' | 'pause' | 'resume' | 'stop', with start: \
             player_asked: true, file?: alias, chapters?: numbers, color?: 'white' | 'black', \
             reuse_days?: number }.",
        )?;
        let part = PartArgs {
            file: args.file,
            chapters: args.chapters,
            color: args.color,
        };
        let request = match args.action {
            ActionArg::Start => {
                if !args.player_asked {
                    return Err(invalid_arguments(
                        "a check sends the repertoire's positions to ChessDB: start one only when \
                         the player asked for it in the conversation, and then set player_asked to \
                         true.",
                    ));
                }
                let reuse_days = args.reuse_days.unwrap_or(DEFAULT_REUSE_DAYS);
                if reuse_days > MAX_REUSE_DAYS {
                    return Err(invalid_arguments(&format!(
                        "reuse_days must be between 0 and {MAX_REUSE_DAYS}."
                    )));
                }
                RepertoireCheckAction::Start {
                    part: self.part(part)?,
                    reuse_days,
                }
            }
            _ if part.file.is_some() || part.chapters.is_some() || part.color.is_some() => {
                return Err(invalid_arguments(
                    "file, chapters and color go with start: there is one check at a time.",
                ))
            }
            ActionArg::Status => RepertoireCheckAction::Status,
            ActionArg::Pause => RepertoireCheckAction::Pause,
            ActionArg::Resume => RepertoireCheckAction::Resume,
            ActionArg::Stop => RepertoireCheckAction::Stop,
        };
        Ok(PersonalToolCall::CheckRepertoire { request })
    }

    fn results(&self, arguments: &str) -> Result<PersonalToolCall, String> {
        let args: ResultsArgs = tool_arguments(
            arguments,
            &format!(
                "expected {{ list: 'worse' | 'unknown_position' | 'unknown_move' | 'kept', min_loss?: pawns, \
                 file?: alias, chapters?: numbers, color?: 'white' | 'black', database?: alias, \
                 since?: date, min_games?: number, sort?: 'loss' | 'games', limit?: 1-{MAX_RESULTS}, \
                 offset?: number }}."
            ),
        )?;
        let min_loss_cp = args
            .min_loss
            .map(|pawns| centipawns("min_loss", pawns).map_err(|detail| invalid_arguments(&detail)))
            .transpose()?;
        if min_loss_cp.is_some() && args.list != RepertoireCheckList::Worse {
            return Err(invalid_arguments("min_loss goes with list worse."));
        }
        let limit = args.limit.unwrap_or(DEFAULT_RESULTS);
        if !(1..=MAX_RESULTS).contains(&limit) {
            return Err(invalid_arguments(&format!(
                "limit must be between 1 and {MAX_RESULTS}."
            )));
        }
        if args.list == RepertoireCheckList::Worse
            && min_loss_cp.is_none()
            && args.database.is_some()
        {
            return Err(invalid_arguments(
                "without min_loss worse only counts how many moves lose how much: a database goes \
                 with min_loss.",
            ));
        }
        let games = match args.database {
            None if args.since.is_some()
                || args.min_games.is_some()
                || args.sort == RepertoireCheckSort::Games =>
            {
                return Err(invalid_arguments(
                    "since, min_games and sort games need a database.",
                ))
            }
            None => None,
            Some(alias) => {
                let database = self
                    .list
                    .handle(alias.trim())
                    .ok_or_else(|| LookupFailure::UnknownDatabase.result())?;
                let start_date = args
                    .since
                    .map(|since| {
                        pgn_date(&since, true).ok_or_else(|| {
                            invalid_arguments("since must be YYYY, YYYY-MM or YYYY-MM-DD.")
                        })
                    })
                    .transpose()?;
                let min_games = args.min_games.unwrap_or(0);
                if min_games > MAX_MIN_GAMES {
                    return Err(invalid_arguments("min_games is too large."));
                }
                Some(RepertoireCheckGames {
                    database,
                    start_date,
                    min_games,
                })
            }
        };
        Ok(PersonalToolCall::RepertoireCheckResults {
            query: RepertoireCheckQuery {
                part: self.part(PartArgs {
                    file: args.file,
                    chapters: args.chapters,
                    color: args.color,
                })?,
                list: args.list,
                min_loss_cp,
                games,
                sort: args.sort,
                limit,
                offset: args.offset,
            },
        })
    }
}

fn refused(reason: &str) -> Value {
    json!({ "outcome": "refused", "reason": reason })
}

fn pawns(cp: u32) -> f64 {
    f64::from(cp) / CENTIPAWNS_PER_PAWN
}

fn confirm(arguments: &str) -> Result<PersonalToolCall, String> {
    let args: ConfirmArgs = tool_arguments(
        arguments,
        &format!(
            "expected {{ moves: 1 to {MAX_CONFIRMED_MOVES} of {{ line?: SAN moves, fen?: FEN, \
             move: SAN }} }}."
        ),
    )?;
    if !(1..=MAX_CONFIRMED_MOVES).contains(&args.moves.len()) {
        return Err(invalid_arguments(&format!(
            "give 1 to {MAX_CONFIRMED_MOVES} moves per call."
        )));
    }
    let moves = args
        .moves
        .iter()
        .enumerate()
        .map(|(index, arg)| {
            repertoire_move(arg)
                .map(|(repertoire_move, _)| repertoire_move)
                .map_err(|detail| invalid_arguments(&format!("move {}: {detail}", index + 1)))
        })
        .collect::<Result<_, _>>()?;
    Ok(PersonalToolCall::ConfirmRepertoireMoves { moves })
}

#[cfg(test)]
mod tests;
