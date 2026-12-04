//! The personal Coach's renderer-served tools (step 18, G): the repertoire, the opponent
//! preparation and the practice results live in the renderer, which owns the repertoire index,
//! the preparation matcher and the practice decks. The turn asks the window that started it with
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
    personal::PersonalActivity,
    personal_databases::{resolve_position, LookupFailure, LookupList},
    personal_tools::{bound_tool_result, coded_error_result, error_result},
};
use crate::infra::path_authority::DatabaseHandle;

pub(crate) const REPERTOIRE_LOOKUP: &str = "repertoire_lookup";
pub(crate) const OPPONENT_PREPARATION: &str = "opponent_preparation";
pub(crate) const PRACTICE_RESULTS: &str = "practice_results";

/// How long native code waits for the window's answer; the renderer answers `tooSlow` itself
/// after 20 s, before this.
pub(crate) const TOOL_ANSWER_DEADLINE: Duration = Duration::from_secs(25);
/// Most bytes of an answer's text; must match `MAX_TOOL_ANSWER_BYTES` in the renderer.
pub(crate) const MAX_TOOL_ANSWER_BYTES: usize = 24 * 1024;
/// Most requests waiting for an answer across every window; a turn runs its calls one at a time.
const MAX_PENDING_REQUESTS: usize = 16;
/// Most characters of the player's name in `opponent_preparation`.
const MAX_PLAYER_NAME_CHARS: usize = 100;
/// Most days `practice_results` looks back, and its default.
const MAX_PRACTICE_DAYS: u32 = 90;
const DEFAULT_PRACTICE_DAYS: u32 = 30;
/// Most games a line may need in `opponent_preparation`, the Preparation tab's largest choice.
const MAX_PREPARATION_MIN_GAMES: u32 = 20;
/// Most characters of a repertoire file name in `practice_results`.
const MAX_FILE_NAME_CHARS: usize = 200;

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
}

/// The renderer's answer to one call.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", tag = "kind", deny_unknown_fields)]
pub(crate) enum PersonalToolOutcome {
    Ok { text: String },
    Error { code: PersonalToolErrorCode },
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
    /// unknown or finished call, another window, or a text over [`MAX_TOOL_ANSWER_BYTES`]; an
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
        let oversized = matches!(&outcome, PersonalToolOutcome::Ok { text } if text.len() > MAX_TOOL_ANSWER_BYTES);
        if oversized {
            log::warn!(
                "personal_coach: the answer to tool call {call} of turn {turn} was refused: over \
                 {MAX_TOOL_ANSWER_BYTES} bytes"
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
}

/// Why a call got no answer from the window.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum BridgeFailure {
    Unavailable,
    TooSlow,
    Cancelled,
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
            answer = receiver => answer.map_err(|_| BridgeFailure::Unavailable),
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

fn color_parameter(description: &str) -> Value {
    json!({ "type": "string", "enum": ["white", "black"], "description": description })
}

/// The renderer-served tools, declared on every personal turn so the tool list stays the same
/// within a conversation (step 18, D).
pub(crate) fn tool_specs() -> Vec<ToolSpec> {
    vec![
        ToolSpec {
            name: REPERTOIRE_LOOKUP,
            description: "What the player's repertoire files hold at a position, to their last \
                          line: each file and chapter where it occurs, the continuation tree with \
                          the player's comments, and the practice state of those positions. Give \
                          the position as a line of SAN moves from the start or as a FEN.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "line": { "type": "string", "description": "Moves in SAN from the starting position, such as \"e4 c5 Nf3\"." },
                    "fen": { "type": "string", "description": "The position as a FEN, instead of a line." },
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
                    "file": { "type": "string", "description": "Only this repertoire file, by its name." }
                },
                "additionalProperties": false
            }),
        },
    ]
}

fn error_code_result(code: PersonalToolErrorCode) -> String {
    match code {
        PersonalToolErrorCode::Unavailable => coded_error_result(
            "unavailable",
            "Studio could not read this part of the player's files.",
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
            _ => return None,
        };
        let request = match request {
            Ok(request) => request,
            Err(answer) => return Some(Ok(answer)),
        };
        let Some(bridge) = self.bridge.clone() else {
            return Some(Ok(error_code_result(PersonalToolErrorCode::Unavailable)));
        };
        on_activity(activity_of(&request));
        Some(match bridge.ask(request, &self.cancellation).await {
            Ok(PersonalToolOutcome::Ok { text }) => Ok(bound_tool_result(tag, &text)),
            Ok(PersonalToolOutcome::Error { code }) => Ok(error_code_result(code)),
            Err(BridgeFailure::Unavailable) => {
                Ok(error_code_result(PersonalToolErrorCode::Unavailable))
            }
            Err(BridgeFailure::TooSlow) => Ok(error_code_result(PersonalToolErrorCode::TooSlow)),
            Err(BridgeFailure::Cancelled) => Err(CoachError::Cancelled),
        })
    }

    fn repertoire_lookup(&self, arguments: &str) -> Result<PersonalToolCall, String> {
        let invalid = |detail: &str| error_result(&format!("Invalid arguments: {detail}"));
        let args = serde_json::from_str::<RepertoireLookupArgs>(arguments).map_err(|_| {
            invalid("expected { line?: SAN moves, fen?: FEN, color?: 'white' | 'black' }.")
        })?;
        let fen = resolve_position(args.line.as_deref(), args.fen.as_deref())
            .map_err(|detail| invalid(&detail))?;
        Ok(PersonalToolCall::RepertoireLookup {
            fen,
            color: args.color,
        })
    }

    fn opponent_preparation(&self, arguments: &str) -> Result<PersonalToolCall, String> {
        let invalid = || {
            error_result(&format!(
                "Invalid arguments: expected {{ database: alias, player: exact name, \
                 opponent_color: 'white' | 'black', period_years?: 1 | 3 | 5, \
                 min_games?: 1-{MAX_PREPARATION_MIN_GAMES} }}."
            ))
        };
        let args =
            serde_json::from_str::<OpponentPreparationArgs>(arguments).map_err(|_| invalid())?;
        let player = args.player.trim().to_owned();
        if player.is_empty()
            || player.chars().count() > MAX_PLAYER_NAME_CHARS
            || player.chars().any(char::is_control)
            || !matches!(args.period_years, None | Some(1 | 3 | 5))
            || !matches!(args.min_games, None | Some(1..=MAX_PREPARATION_MIN_GAMES))
        {
            return Err(invalid());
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
        let invalid = || {
            error_result(&format!(
                "Invalid arguments: expected {{ days?: 1-{MAX_PRACTICE_DAYS}, file?: repertoire \
                 file name }}."
            ))
        };
        let args = serde_json::from_str::<PracticeResultsArgs>(arguments).map_err(|_| invalid())?;
        let days = args.days.unwrap_or(DEFAULT_PRACTICE_DAYS);
        if !(1..=MAX_PRACTICE_DAYS).contains(&days) {
            return Err(invalid());
        }
        let file = args.file.map(|file| file.trim().to_owned());
        if file.as_ref().is_some_and(|file| {
            file.is_empty()
                || file.chars().count() > MAX_FILE_NAME_CHARS
                || file.chars().any(char::is_control)
        }) {
            return Err(invalid());
        }
        Ok(PersonalToolCall::PracticeResults { days, file })
    }
}

fn activity_of(request: &PersonalToolCall) -> PersonalActivity {
    match request {
        PersonalToolCall::RepertoireLookup { .. } => PersonalActivity::reading_repertoire(),
        PersonalToolCall::OpponentPreparation { player, .. } => {
            PersonalActivity::preparing_opponent(Some(player))
        }
        PersonalToolCall::PracticeResults { .. } => PersonalActivity::reading_practice(),
    }
}

#[cfg(test)]
pub(crate) mod tests;
