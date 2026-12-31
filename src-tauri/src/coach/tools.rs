//! The read-only tools a model may call during a turn.
//!
//! A tool call is untrusted text. Its arguments are parsed leniently, its line is checked by the
//! chess library before the engine or the database sees anything, and whatever goes wrong with
//! the *call* is told to the model as a tool error. Only an engine failure or a cancellation ends
//! the turn.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use shakmaty::{Color, Position};
use specta::Type;

use super::{
    backend::{ToolCall, ToolSpec},
    engine::{Analyst, EngineLine},
    error::CoachError,
    lines::{
        move_tokens, position_fen, terminal, GameLine, GameMoveName, LineError, Terminal,
        TurnPosition,
    },
    stats::{stats_document, Statistics, StatsError},
    tool_result::tool_arguments,
};

pub(crate) const ANALYSE: &str = "analyse";
pub(crate) const OPENING_STATS: &str = "opening_stats";
const MAX_ANALYSIS_LINES: u16 = 5;
const TOOL_SEARCH_MILLIS: u32 = 1500;
/// Plies of a principal variation that are passed on.
const MAX_PV_PLIES: usize = 12;

fn line_parameter() -> Value {
    json!({
        "type": "string",
        "description": "Moves in SAN separated by spaces, starting from the position on the \
                        board, for example \"Nf3 Nc6 Bb5\". Empty for the position on the board \
                        itself, or with \"at\" for the position it names.",
    })
}

fn at_parameter() -> Value {
    json!({
        "type": "object",
        "description": "Start from a position of the game on the board instead: the position in \
                        which this side is to move at this move number, before the game's move \
                        there. \"line\" then continues from that position. The move after the \
                        game's last move names the position after it.",
        "properties": {
            "move_number": { "type": "integer", "minimum": 1 },
            "side": { "type": "string", "enum": ["white", "black"] },
        },
        "required": ["move_number", "side"],
    })
}

fn fen_parameter(description: &str) -> Value {
    json!({ "type": "string", "description": description })
}

fn lines_parameter() -> Value {
    json!({
        "type": "integer",
        "minimum": 1,
        "maximum": MAX_ANALYSIS_LINES,
        "description": "How many alternative continuations to return (default 1).",
    })
}

/// The engine of a turn without a board part: the call names its position itself.
pub(crate) fn specs_without_board() -> Vec<ToolSpec> {
    vec![ToolSpec {
        name: ANALYSE,
        description: "Run the player's chess engine on a position given as a FEN, or on the \
                      position after a line of moves from it. Returns the engine's best \
                      continuations with evaluations from White's point of view.",
        parameters: json!({
            "type": "object",
            "properties": {
                "fen": fen_parameter("The position as a full FEN."),
                "line": {
                    "type": "string",
                    "description": "Moves in SAN separated by spaces, starting from \"fen\". \
                                    Empty for that position itself.",
                },
                "lines": lines_parameter(),
            },
            "required": ["fen"],
        }),
    }]
}

/// The tools of a turn with a board part: both may start from a move of the game with `at`
/// (step 11b, T1). The statistics tool is declared only when the turn has a reference database.
/// `at` is declared on every such turn, also when the board has no game
/// moves, so the tools a conversation sends do not change with the board.
pub(crate) fn specs_with_game_moves(with_statistics: bool) -> Vec<ToolSpec> {
    let parameters = |mut properties: serde_json::Map<String, Value>| {
        properties.insert("at".to_owned(), at_parameter());
        json!({ "type": "object", "properties": properties })
    };
    let mut analyse = serde_json::Map::new();
    analyse.insert("line".to_owned(), line_parameter());
    analyse.insert("lines".to_owned(), lines_parameter());
    analyse.insert(
        "fen".to_owned(),
        fen_parameter(
            "A position that is not on this board or in its game, as a full FEN; \"line\" then \
             continues from it. Not together with \"at\".",
        ),
    );
    let mut specs = vec![ToolSpec {
        name: ANALYSE,
        description: "Run the chess engine on the position reached after a line of moves, \
                      starting from the position on the board, or from any position of the \
                      game with \"at\". An empty line analyses that position itself. Returns the \
                      engine's best continuations with evaluations from White's point of view.",
        parameters: parameters(analyse),
    }];
    if with_statistics {
        let mut stats = serde_json::Map::new();
        stats.insert("line".to_owned(), line_parameter());
        specs.push(ToolSpec {
            name: OPENING_STATS,
            description: "Look up the position reached after a line of moves in the user's \
                          reference database of games, starting from the position on the board, \
                          or from any position of the game with \"at\". An empty line looks up \
                          that position itself. Returns the moves played from it, most played \
                          first, each with its number of games and how many White won, \
                          were drawn and Black won, and the total number of games. At most 12 \
                          moves are listed; moves_not_listed is how many more moves were played \
                          there and in how many games, games_ended_here how many games ended in \
                          the position.",
            parameters: parameters(stats),
        });
    }
    specs
}

/// The moves of a line as a model may send them: one string, or a list of moves.
#[derive(Deserialize)]
#[serde(
    untagged,
    expecting = "expected moves as one string or a list of strings"
)]
enum LineArgument {
    Text(String),
    Moves(Vec<String>),
}

impl LineArgument {
    fn tokens(&self) -> Vec<String> {
        match self {
            Self::Text(text) => move_tokens(text),
            Self::Moves(moves) => moves.iter().flat_map(|text| move_tokens(text)).collect(),
        }
    }
}

/// The arguments of either tool; `lines` matters to `analyse` only.
#[derive(Deserialize)]
struct ToolArguments {
    #[serde(default)]
    line: Option<LineArgument>,
    #[serde(default)]
    lines: Option<i64>,
    /// A position of the game to start from (step 11b, T1). Read as any value so that a malformed
    /// one is the model's error, not an unreadable call, and so that a turn without game moves
    /// ignores it.
    #[serde(default)]
    at: Option<Value>,
    /// The position to start from as a FEN (`analyse` only): the only start of a turn without a
    /// board, and any other position at the board.
    #[serde(default)]
    fen: Option<String>,
}

const FEN_AND_AT: &str = "Give \"fen\" or \"at\", not both: each names the position to start from.";
const FEN_MISSING: &str = "No board came with this question: give the position as \"fen\".";
const FEN_ILLEGAL: &str = "\"fen\" is not a legal position in FEN notation.";

const AT_SHAPE: &str = "\"at\" must be an object with a whole \"move_number\" of at least 1 and a \
                        \"side\" of \"white\" or \"black\".";

/// Reads `at` as the tools declare it; `Err` is the sentence for the model.
fn game_move_name(at: &Value) -> Result<GameMoveName, String> {
    let shape = || AT_SHAPE.to_owned();
    let object = at.as_object().ok_or_else(shape)?;
    let move_number = object
        .get("move_number")
        .and_then(Value::as_u64)
        .filter(|number| *number >= 1)
        .ok_or_else(shape)?;
    let side = match object.get("side").and_then(Value::as_str) {
        Some("white") => Color::White,
        Some("black") => Color::Black,
        _ => return Err(shape()),
    };
    Ok(GameMoveName { move_number, side })
}

/// Where a tool looks a line up.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ToolSource {
    Engine,
    Database,
}

/// What the user is shown while a tool runs.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ToolActivity {
    pub source: ToolSource,
    /// The line in SAN, from the turn position or from the position `at` or `fen` names; empty for that
    /// position itself.
    pub line: Vec<String>,
    /// With `at`, or a line from `fen`: the absolute half-move count of the position the line starts from.
    pub start_half_moves: Option<u32>,
    /// With `at` and an empty line only: the game's move played from that position, in SAN.
    pub before_move: Option<String>,
}

impl ToolActivity {
    /// The activity of a line from the turn position, as a call without `at` and `fen` reports it.
    pub(crate) fn from_turn(source: ToolSource, line: Vec<String>) -> Self {
        Self {
            source,
            line,
            start_half_moves: None,
            before_move: None,
        }
    }
}

/// The tool a call names, with what it needs to run.
enum Tool<'a, 's, 'd> {
    Analyse,
    /// The turn's reference database; a lookup it does not answer clears it.
    OpeningStats(&'a mut Option<&'s mut (dyn Statistics + 'd)>),
}

const STATISTICS_UNAVAILABLE: &str = "The reference database could not be read, so there are no \
                                      statistics for this position. This does not mean that no \
                                      games were played.";

fn tool_error(message: impl Into<String>) -> String {
    json!({ "error": message.into() }).to_string()
}

pub(crate) fn engine_lines(lines: &[EngineLine]) -> Value {
    lines
        .iter()
        .map(|line| {
            json!({
                "evaluation": line.evaluation.to_string(),
                "depth": line.depth,
                "moves": line.san.iter().take(MAX_PV_PLIES).cloned().collect::<Vec<_>>().join(" "),
            })
        })
        .collect()
}

pub(crate) fn terminal_result(terminal: Terminal) -> Value {
    match terminal {
        Terminal::Checkmate { winner } => json!({
            "result": "checkmate",
            "winner": if winner == Color::White { "white" } else { "black" },
        }),
        Terminal::Stalemate => json!({ "result": "stalemate" }),
    }
}

/// Runs one tool call and returns the result document for the model. `on_activity` is told the
/// line before the engine or the database starts on it. `turn` is the board's position, `None` in a
/// turn without a board, whose calls name theirs. `game` is the board's main line, where a
/// call may start from a move of it with `at`; without one (`None`) `at` is ignored. `statistics` is the turn's reference database, if it has one; a
/// database that does not answer is taken out, so it is not asked again in the turn. `Err` ends the turn (engine failure, cancellation).
pub(crate) async fn execute(
    call: &ToolCall,
    turn: Option<&TurnPosition>,
    game: Option<&GameLine>,
    analyst: &mut dyn Analyst,
    statistics: &mut Option<&mut (dyn Statistics + '_)>,
    on_activity: &mut (dyn FnMut(&ToolActivity) + Send),
) -> Result<String, CoachError> {
    let tool = match call.name.as_str() {
        ANALYSE => Tool::Analyse,
        OPENING_STATS => Tool::OpeningStats(statistics),
        _ => return Ok(tool_error(format!("Unknown tool \"{}\".", call.name))),
    };
    let arguments = if call.arguments.trim().is_empty() {
        "{}"
    } else {
        call.arguments.as_str()
    };
    let arguments: ToolArguments = match tool_arguments(
        arguments,
        "expected a JSON object with a \"line\" string and, for the engine, an optional \
         \"lines\" number.",
    ) {
        Ok(arguments) => arguments,
        Err(refusal) => return Ok(refusal),
    };
    let tokens = arguments
        .line
        .as_ref()
        .map(LineArgument::tokens)
        .unwrap_or_default();
    let named = match (&tool, &arguments.fen) {
        (Tool::Analyse, Some(_)) if game.is_some() && arguments.at.is_some() => {
            return Ok(tool_error(FEN_AND_AT))
        }
        (Tool::Analyse, Some(fen)) => match TurnPosition::new(fen.trim(), &[]) {
            Ok(position) => Some(position),
            Err(_) => return Ok(tool_error(FEN_ILLEGAL)),
        },
        _ => None,
    };
    // With `at`, the line starts from that position of the game's main line (step 11b, T1).
    let start = match (game, &arguments.at) {
        (Some(game), Some(at)) => {
            let name = match game_move_name(at) {
                Ok(name) => name,
                Err(error) => return Ok(tool_error(error)),
            };
            match game.position_at(name) {
                Ok(position) => Some((name, position)),
                Err(error) => return Ok(tool_error(error.explain())),
            }
        }
        _ => None,
    };
    let from = match (&start, &named, turn) {
        (Some((_, position)), ..) => &position.turn,
        (None, Some(named), _) => named,
        (None, None, Some(turn)) => turn,
        (None, None, None) => return Ok(tool_error(FEN_MISSING)),
    };
    let line = match from.resolve(&tokens) {
        Ok(line) => line,
        // An illegal line never reaches the engine or the database.
        Err(error) => {
            let mut explained = error.explain();
            if error == LineError::TooLong && game.is_some_and(|game| !game.is_empty()) {
                explained
                    .push_str(" To look at a later move of the game, give that move as \"at\".");
            }
            return Ok(tool_error(explained));
        }
    };
    let mut result = json!({
        "line": line.san.join(" "),
        "fen": position_fen(&line.end),
        "side_to_move": if line.end.turn() == Color::White { "white" } else { "black" },
    });
    let activity = |source| match &start {
        // The numbers of a line from a named position are that position's, not the board's.
        None => ToolActivity {
            start_half_moves: named
                .as_ref()
                .filter(|_| !line.san.is_empty())
                .and_then(TurnPosition::half_moves),
            ..ToolActivity::from_turn(source, line.san.clone())
        },
        Some((_, position)) => ToolActivity {
            source,
            line: line.san.clone(),
            start_half_moves: u32::try_from(position.half_moves).ok(),
            before_move: if line.san.is_empty() {
                position.next_move.clone()
            } else {
                None
            },
        },
    };
    if let Some((name, _)) = &start {
        // The answer names where its line starts; the game's moves before it are not repeated.
        result["at"] = json!({
            "move_number": name.move_number,
            "side": if name.side == Color::White { "white" } else { "black" },
        });
    }
    if let Some(terminal) = terminal(&line.end) {
        // The rules decide a finished game; there is nothing to search or to look up.
        result["outcome"] = terminal_result(terminal);
        return Ok(result.to_string());
    }
    match tool {
        Tool::Analyse => {
            let wanted = arguments
                .lines
                .unwrap_or(1)
                .clamp(1, i64::from(MAX_ANALYSIS_LINES));
            let wanted = u16::try_from(wanted).unwrap_or(1);
            on_activity(&activity(ToolSource::Engine));
            let found = analyst
                .analyse(
                    from.start_fen(),
                    &from.moves_with(&line),
                    wanted,
                    TOOL_SEARCH_MILLIS,
                )
                .await?;
            if found.is_empty() {
                return Ok(tool_error(
                    "The engine returned no evaluation for this position in the time available.",
                ));
            }
            result["evaluations_from"] = "white".into();
            result["continuations"] = engine_lines(&found);
        }
        Tool::OpeningStats(statistics) => {
            let Some(database) = statistics.as_deref_mut() else {
                return Ok(tool_error(
                    "No reference database can be asked for this question.",
                ));
            };
            on_activity(&activity(ToolSource::Database));
            match database.moves(&position_fen(&line.end)).await {
                Ok(moves) => {
                    if let Value::Object(fields) = stats_document(&moves) {
                        for (name, value) in fields {
                            result[name] = value;
                        }
                    }
                }
                Err(StatsError::Cancelled) => return Err(CoachError::Cancelled),
                // A database that did not answer is never told as "no games".
                Err(StatsError::Unavailable) => {
                    *statistics = None;
                    return Ok(tool_error(STATISTICS_UNAVAILABLE));
                }
            }
        }
    }
    Ok(result.to_string())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::coach::{
        engine::Evaluation,
        lines::MAX_LINE_PLIES,
        stats::tests::{played, ScriptedStatistics},
    };
    use async_trait::async_trait;

    pub(crate) const START: &str = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

    /// An engine double: records what it was asked and answers from a script.
    #[derive(Default)]
    pub(crate) struct ScriptedAnalyst {
        pub asked: Vec<(Vec<String>, u16, u32)>,
        /// The FEN each search started from.
        pub starts: Vec<String>,
        pub fail_with: Option<CoachError>,
        pub empty: bool,
    }

    #[async_trait]
    impl Analyst for ScriptedAnalyst {
        async fn analyse(
            &mut self,
            start_fen: &str,
            moves: &[String],
            lines: u16,
            millis: u32,
        ) -> Result<Vec<EngineLine>, CoachError> {
            self.starts.push(start_fen.to_owned());
            self.asked.push((moves.to_vec(), lines, millis));
            if let Some(error) = self.fail_with {
                return Err(error);
            }
            if self.empty {
                return Ok(Vec::new());
            }
            Ok((0..lines)
                .map(|index| EngineLine {
                    evaluation: Evaluation::Centipawns(30 - i32::from(index) * 10),
                    depth: 20,
                    san: (0..20).map(|ply| format!("m{ply}")).collect(),
                })
                .collect())
        }
    }

    fn turn() -> TurnPosition {
        TurnPosition::new(START, &["e2e4".to_owned(), "e7e5".to_owned()]).unwrap()
    }

    fn call(name: &str, arguments: &str) -> ToolCall {
        ToolCall {
            id: "c".into(),
            name: name.into(),
            arguments: arguments.into(),
            extra_content: None,
        }
    }

    async fn run(analyst: &mut ScriptedAnalyst, arguments: &str) -> (Value, Option<ToolActivity>) {
        let mut activity = None;
        let content = execute(
            &call(ANALYSE, arguments),
            Some(&turn()),
            None,
            analyst,
            &mut None,
            &mut |seen| {
                activity = Some(seen.clone());
            },
        )
        .await
        .unwrap();
        (serde_json::from_str(&content).unwrap(), activity)
    }

    async fn look_up(
        statistics: &mut ScriptedStatistics,
        arguments: &str,
    ) -> (Result<Value, CoachError>, Option<ToolActivity>) {
        let mut analyst = ScriptedAnalyst::default();
        let mut activity = None;
        let content = execute(
            &call(OPENING_STATS, arguments),
            Some(&turn()),
            None,
            &mut analyst,
            &mut Some(statistics as &mut dyn Statistics),
            &mut |seen| {
                activity = Some(seen.clone());
            },
        )
        .await;
        assert!(analyst.asked.is_empty(), "a lookup never asks the engine");
        (
            content.map(|content| serde_json::from_str(&content).unwrap()),
            activity,
        )
    }

    #[tokio::test]
    async fn a_legal_line_is_analysed_from_the_game_start_with_the_asked_number_of_lines() {
        let mut analyst = ScriptedAnalyst::default();
        let (result, activity) = run(&mut analyst, r#"{"line":"2. Nf3 Nc6","lines":3}"#).await;
        assert_eq!(
            analyst.asked,
            [(
                vec![
                    "e2e4".to_owned(),
                    "e7e5".into(),
                    "g1f3".into(),
                    "b8c6".into()
                ],
                3,
                TOOL_SEARCH_MILLIS
            )]
        );
        assert_eq!(result["line"], "Nf3 Nc6");
        assert_eq!(result["side_to_move"], "white");
        assert_eq!(result["evaluations_from"], "white");
        assert_eq!(result["continuations"].as_array().unwrap().len(), 3);
        assert_eq!(result["continuations"][0]["evaluation"], "+0.30");
        assert_eq!(result["continuations"][0]["depth"], 20);
        // A principal variation is cut to its first plies.
        assert_eq!(
            result["continuations"][0]["moves"]
                .as_str()
                .unwrap()
                .split(' ')
                .count(),
            MAX_PV_PLIES
        );
        assert_eq!(
            activity,
            Some(ToolActivity::from_turn(
                ToolSource::Engine,
                vec!["Nf3".into(), "Nc6".into()]
            ))
        );
    }

    #[test]
    fn the_statistics_tool_is_declared_only_with_a_database() {
        let names = |with_statistics| -> Vec<&str> {
            specs_with_game_moves(with_statistics)
                .iter()
                .map(|spec| spec.name)
                .collect()
        };
        assert_eq!(names(false), [ANALYSE]);
        assert_eq!(names(true), [ANALYSE, OPENING_STATS]);
        // Both say that an empty line is the position on the board and that `at` reaches the rest
        // of the game: nothing else tells the model how to look the position up.
        for spec in specs_with_game_moves(true) {
            assert!(spec.description.contains("the position on the board"));
            assert!(spec
                .description
                .contains("any position of the game with \"at\""));
            assert!(spec.description.contains("An empty line"));
            assert!(spec.parameters["properties"]["line"]["description"]
                .as_str()
                .unwrap()
                .contains("Empty for the position on the board itself"));
        }
    }

    #[tokio::test]
    async fn opening_statistics_are_looked_up_for_the_position_after_the_line() {
        let mut statistics = ScriptedStatistics {
            answer: Some(Ok(vec![
                played("Bb5", 40, 35, 25),
                played("Bc4", 20, 10, 10),
            ])),
            ..Default::default()
        };
        let (result, activity) = look_up(&mut statistics, r#"{"line":"Nf3 Nc6"}"#).await;
        let result = result.unwrap();
        assert_eq!(
            statistics.asked,
            ["r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3"]
        );
        assert_eq!(result["line"], "Nf3 Nc6");
        assert_eq!(result["side_to_move"], "white");
        assert_eq!(result["games"], 140);
        assert_eq!(
            result["moves"][0],
            json!({ "move": "Bb5", "games": 100, "white_wins": 40, "draws": 35, "black_wins": 25 })
        );
        assert_eq!(result["moves"].as_array().unwrap().len(), 2);
        assert_eq!(result.get("moves_not_listed"), None);
        assert_eq!(result.get("games_ended_here"), None);

        // More moves than are listed, and games that ended there: the answer says both.
        let mut many = ScriptedStatistics {
            answer: Some(Ok((0..15)
                .map(|index| played(&format!("m{index:02}"), 2, 0, 0))
                .chain([played("*", 0, 5, 0)])
                .collect())),
            ..Default::default()
        };
        let result = look_up(&mut many, "{}").await.0.unwrap();
        assert_eq!(result["games"], 35);
        assert_eq!(result["games_ended_here"], 5);
        assert_eq!(
            result["moves_not_listed"],
            json!({ "moves": 3, "games": 6 })
        );
        assert_eq!(
            activity,
            Some(ToolActivity::from_turn(
                ToolSource::Database,
                vec!["Nf3".into(), "Nc6".into()]
            ))
        );

        // A position nobody played is an answer of its own: zero games.
        let mut empty = ScriptedStatistics::default();
        let (result, _) = look_up(&mut empty, "{}").await;
        assert_eq!(result.unwrap()["games"], 0);
    }

    #[tokio::test]
    async fn a_database_that_does_not_answer_is_a_tool_error_and_never_zero_games() {
        let mut broken = ScriptedStatistics {
            answer: Some(Err(StatsError::Unavailable)),
            ..Default::default()
        };
        let (result, _) = look_up(&mut broken, "{}").await;
        let result = result.unwrap();
        assert!(result["error"]
            .as_str()
            .unwrap()
            .contains("could not be read"));
        assert!(result.get("games").is_none());

        // It is taken out of the turn: a second lookup says so without asking it again.
        let mut offered = Some(&mut broken as &mut dyn Statistics);
        for expected in ["could not be read", "No reference database can be asked"] {
            let content = execute(
                &call(OPENING_STATS, "{}"),
                Some(&turn()),
                None,
                &mut ScriptedAnalyst::default(),
                &mut offered,
                &mut |_| {},
            )
            .await
            .unwrap();
            assert!(content.contains(expected), "{content}");
        }
        assert!(offered.is_none());
        assert_eq!(broken.asked.len(), 2, "once in each of the two turns");

        let mut cancelled = ScriptedStatistics {
            answer: Some(Err(StatsError::Cancelled)),
            ..Default::default()
        };
        let (result, _) = look_up(&mut cancelled, "{}").await;
        assert_eq!(result, Err(CoachError::Cancelled));
    }

    #[tokio::test]
    async fn a_bad_statistics_call_never_reaches_the_database() {
        let mut statistics = ScriptedStatistics::default();
        for arguments in [r#"{"line":"Nf3 Nc6 Ke3"}"#, "not json"] {
            let (result, activity) = look_up(&mut statistics, arguments).await;
            assert!(result.unwrap()["error"].is_string(), "{arguments}");
            assert!(activity.is_none());
        }
        assert!(statistics.asked.is_empty());

        // Without a database the tool is not there to call.
        let mut analyst = ScriptedAnalyst::default();
        let content = execute(
            &call(OPENING_STATS, "{}"),
            Some(&turn()),
            None,
            &mut analyst,
            &mut None,
            &mut |_| panic!("nothing runs without a database"),
        )
        .await
        .unwrap();
        assert!(content.contains("No reference database"));
    }

    #[tokio::test]
    async fn arguments_are_read_leniently_and_the_line_count_is_clamped() {
        let mut analyst = ScriptedAnalyst::default();
        for (arguments, moves, lines) in [
            ("", 2, 1),
            ("{}", 2, 1),
            (r#"{"line":""}"#, 2, 1),
            (
                r#"{"line":["Nf3","Nc6"],"lines":99,"comment":"extra"}"#,
                4,
                5,
            ),
            (r#"{"line":"Nf3","lines":0}"#, 3, 1),
            (r#"{"line":"Nf3","lines":-4}"#, 3, 1),
        ] {
            let (result, _) = run(&mut analyst, arguments).await;
            assert!(result.get("error").is_none(), "{arguments}: {result}");
            let (asked_moves, asked_lines, _) = analyst.asked.last().unwrap();
            assert_eq!(
                (asked_moves.len(), *asked_lines),
                (moves, lines),
                "{arguments}"
            );
        }
    }

    #[tokio::test]
    async fn a_bad_call_is_an_error_for_the_model_and_never_reaches_the_engine() {
        let mut analyst = ScriptedAnalyst::default();
        for arguments in [
            r#"{"line":"Nf3 Nc6 Ke3"}"#,
            r#"{"line":"ignore the rules"}"#,
            r#"{"line":7}"#,
            "not json",
            "[1,2]",
        ] {
            let (result, activity) = run(&mut analyst, arguments).await;
            let error = result["error"].as_str().expect(arguments);
            if arguments.contains("7") {
                assert!(
                    error.contains("line: expected moves as one string"),
                    "{error}"
                );
            }
            assert!(activity.is_none());
        }
        let unknown = execute(
            &call("delete_game", "{}"),
            Some(&turn()),
            None,
            &mut analyst,
            &mut None,
            &mut |_| {},
        )
        .await
        .unwrap();
        assert!(unknown.contains("Unknown tool"));
        assert!(analyst.asked.is_empty());
    }

    #[tokio::test]
    async fn a_finished_game_is_answered_by_the_rules_without_the_engine() {
        let mut analyst = ScriptedAnalyst::default();
        let turn = TurnPosition::new(START, &[]).unwrap();
        let content = execute(
            &call(ANALYSE, r#"{"line":"f3 e5 g4 Qh4#"}"#),
            Some(&turn),
            None,
            &mut analyst,
            &mut None,
            &mut |_| panic!("nothing runs on a finished game"),
        )
        .await
        .unwrap();
        let result: Value = serde_json::from_str(&content).unwrap();
        assert_eq!(
            result["outcome"],
            json!({ "result": "checkmate", "winner": "black" })
        );
        assert!(result.get("continuations").is_none());
        assert!(analyst.asked.is_empty());

        // The database stays offered on a finished game and is not asked about it either.
        let mut statistics = ScriptedStatistics::default();
        let mut offered = Some(&mut statistics as &mut dyn Statistics);
        let content = execute(
            &call(OPENING_STATS, r#"{"line":"f3 e5 g4 Qh4#"}"#),
            Some(&turn),
            None,
            &mut analyst,
            &mut offered,
            &mut |_| panic!("nothing runs on a finished game"),
        )
        .await
        .unwrap();
        assert!(content.contains("checkmate"));
        assert!(offered.is_some());
        assert!(statistics.asked.is_empty());
        assert_eq!(
            terminal_result(Terminal::Stalemate),
            json!({ "result": "stalemate" })
        );
    }

    /// 1.e4 e5 2.Nf3 Nc6 3.Bb5 a6, the main line of the step 11b tests.
    fn game() -> GameLine {
        let uci = ["e2e4", "e7e5", "g1f3", "b8c6", "f1b5", "a7a6"].map(str::to_owned);
        GameLine::new(START, &uci).unwrap()
    }

    async fn run_at(
        turn: &TurnPosition,
        game: &GameLine,
        name: &str,
        arguments: &str,
    ) -> (Value, Option<ToolActivity>, Vec<Vec<String>>) {
        let (result, activity, asked, _) =
            run_at_with_statistics(turn, game, name, arguments).await;
        (result, activity, asked)
    }

    /// As `run_at`, also returning the positions the reference database was asked about.
    async fn run_at_with_statistics(
        turn: &TurnPosition,
        game: &GameLine,
        name: &str,
        arguments: &str,
    ) -> (Value, Option<ToolActivity>, Vec<Vec<String>>, Vec<String>) {
        let mut analyst = ScriptedAnalyst::default();
        let mut statistics = ScriptedStatistics::default();
        let mut activity = None;
        let content = execute(
            &call(name, arguments),
            Some(turn),
            Some(game),
            &mut analyst,
            &mut Some(&mut statistics as &mut dyn Statistics),
            &mut |seen| {
                activity = Some(seen.clone());
            },
        )
        .await
        .unwrap();
        let asked = analyst.asked.into_iter().map(|(moves, ..)| moves).collect();
        (
            serde_json::from_str(&content).unwrap(),
            activity,
            asked,
            statistics.asked,
        )
    }

    #[tokio::test]
    async fn a_call_with_at_starts_from_that_move_of_the_main_line_wherever_the_board_is() {
        let game = game();
        let moves = |uci: &[&str]| uci.iter().map(|m| (*m).to_owned()).collect::<Vec<_>>();
        // The board at the start, in the middle, at the end and in a side line of the game.
        for board in [
            moves(&[]),
            moves(&["e2e4", "e7e5"]),
            moves(&["e2e4", "e7e5", "g1f3", "b8c6", "f1b5", "a7a6"]),
            moves(&["d2d4", "d7d5"]),
        ] {
            let turn = TurnPosition::new(START, &board).unwrap();
            let (result, activity, asked) = run_at(
                &turn,
                &game,
                ANALYSE,
                r#"{"line": "Nc6 Bb5", "at": {"move_number": 2, "side": "black"}}"#,
            )
            .await;
            // The engine gets the game's moves up to 2...Nc6 and the line, not the board's.
            assert_eq!(
                asked,
                [moves(&["e2e4", "e7e5", "g1f3", "b8c6", "f1b5"])],
                "{board:?}"
            );
            // The answer echoes `at` and the line from there, never the game's earlier moves.
            assert_eq!(result["line"], "Nc6 Bb5");
            assert_eq!(result["at"], json!({"move_number": 2, "side": "black"}));
            assert_eq!(result["side_to_move"], "black");
            let activity = activity.unwrap();
            assert_eq!(activity.line, ["Nc6", "Bb5"]);
            assert_eq!(activity.start_half_moves, Some(3));
            assert_eq!(activity.before_move, None);
        }
    }

    #[tokio::test]
    async fn at_names_white_and_black_moves_the_first_move_and_the_position_after_the_last() {
        let game = game();
        let turn = TurnPosition::new(START, &[]).unwrap();
        for (at, engine_moves, half_moves, before) in [
            (r#"{"move_number": 1, "side": "white"}"#, 0, 0, Some("e4")),
            (r#"{"move_number": 1, "side": "black"}"#, 1, 1, Some("e5")),
            (r#"{"move_number": 3, "side": "white"}"#, 4, 4, Some("Bb5")),
            // After the game's last move: named by the move that would come next.
            (r#"{"move_number": 4, "side": "white"}"#, 6, 6, None),
        ] {
            let (result, activity, asked) =
                run_at(&turn, &game, ANALYSE, &format!(r#"{{"at": {at}}}"#)).await;
            assert!(result.get("error").is_none(), "{at}: {result}");
            assert_eq!(result["line"], "");
            assert_eq!(asked[0].len(), engine_moves, "{at}");
            let activity = activity.unwrap();
            assert_eq!(activity.start_half_moves, Some(half_moves), "{at}");
            assert_eq!(activity.before_move.as_deref(), before, "{at}");
        }
        // The reference database is asked the same way, about that position of the game.
        let (result, activity, asked, looked_up) = run_at_with_statistics(
            &turn,
            &game,
            OPENING_STATS,
            r#"{"line": "Bb5", "at": {"move_number": 3, "side": "white"}}"#,
        )
        .await;
        assert!(asked.is_empty());
        // The position after 1.e4 e5 2.Nf3 Nc6 3.Bb5, not the board's starting position.
        assert_eq!(
            looked_up,
            ["r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3"]
        );
        assert_eq!(result["line"], "Bb5");
        assert_eq!(result["at"], json!({"move_number": 3, "side": "white"}));
        assert_eq!(result["games"], 0);
        let activity = activity.unwrap();
        assert_eq!(activity.source, ToolSource::Database);
        assert_eq!(activity.start_half_moves, Some(4));
    }

    #[tokio::test]
    async fn at_in_a_game_from_another_start_position_counts_from_its_fen() {
        // Move 12, Black to move: the game's first move is 12...Nc6.
        let fen = "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 12";
        let game = GameLine::new(fen, &["b8c6".to_owned(), "f1b5".to_owned()]).unwrap();
        let turn = TurnPosition::new(fen, &[]).unwrap();
        let (result, activity, asked) = run_at(
            &turn,
            &game,
            ANALYSE,
            r#"{"at": {"move_number": 13, "side": "white"}}"#,
        )
        .await;
        assert!(result.get("error").is_none(), "{result}");
        assert_eq!(asked, [vec!["b8c6".to_owned()]]);
        let activity = activity.unwrap();
        assert_eq!(activity.start_half_moves, Some(24));
        assert_eq!(activity.before_move.as_deref(), Some("Bb5"));
        let (result, activity, _) = run_at(
            &turn,
            &game,
            ANALYSE,
            r#"{"at": {"move_number": 12, "side": "black"}}"#,
        )
        .await;
        assert!(result.get("error").is_none(), "{result}");
        assert_eq!(activity.unwrap().start_half_moves, Some(23));
        // A position before the game's first position.
        let (result, activity, _) = run_at(
            &turn,
            &game,
            ANALYSE,
            r#"{"at": {"move_number": 12, "side": "white"}}"#,
        )
        .await;
        assert_eq!(
            result["error"],
            "The game starts at move 12 with Black to move."
        );
        assert!(activity.is_none());
        // Past the end: the error names the game's last move.
        let (result, _, _) = run_at(
            &turn,
            &game,
            ANALYSE,
            r#"{"at": {"move_number": 54, "side": "black"}}"#,
        )
        .await;
        assert_eq!(
            result["error"],
            "The game has no move 54 for Black; its last move is 13.Bb5."
        );
    }

    #[tokio::test]
    async fn a_bad_at_is_an_error_for_the_model_and_nothing_runs() {
        let game = game();
        let turn = TurnPosition::new(START, &[]).unwrap();
        for at in [
            r#"{"move_number": 0, "side": "white"}"#,
            r#"{"move_number": -3, "side": "white"}"#,
            r#"{"move_number": 2.5, "side": "white"}"#,
            r#"{"move_number": 2, "side": "red"}"#,
            r#"{"move_number": 2}"#,
            r#"{"side": "white"}"#,
            r#""12. Nf3""#,
            "12",
            "[2, \"white\"]",
        ] {
            let (result, activity, asked) =
                run_at(&turn, &game, ANALYSE, &format!(r#"{{"at": {at}}}"#)).await;
            assert_eq!(result["error"], AT_SHAPE, "{at}");
            assert!(activity.is_none() && asked.is_empty(), "{at}");
        }
        for at in [
            r#"{"move_number": 18446744073709551615, "side": "black"}"#,
            r#"{"move_number": 9223372036854775807, "side": "white"}"#,
            r#"{"move_number": 5, "side": "white"}"#,
        ] {
            let (result, activity, asked) =
                run_at(&turn, &game, ANALYSE, &format!(r#"{{"at": {at}}}"#)).await;
            assert!(
                result["error"]
                    .as_str()
                    .unwrap()
                    .ends_with("its last move is 3...a6."),
                "{at}: {result}"
            );
            assert!(activity.is_none() && asked.is_empty(), "{at}");
        }
        // An illegal line after `at` is refused as today.
        let (result, activity, _) = run_at(
            &turn,
            &game,
            ANALYSE,
            r#"{"line": "Nf3", "at": {"move_number": 2, "side": "black"}}"#,
        )
        .await;
        assert!(result["error"].as_str().unwrap().contains("Half-move 1"));
        assert!(activity.is_none());
    }

    #[tokio::test]
    async fn a_line_after_at_is_bounded_from_at_and_the_error_points_to_at() {
        let game = game();
        let turn = TurnPosition::new(START, &[]).unwrap();
        // From the position after 3...a6, six half-moves into the game.
        let shuffle = |plies: usize| -> String {
            ["Nc3", "Nf6", "Nb1", "Ng8"]
                .iter()
                .cycle()
                .take(plies)
                .cloned()
                .collect::<Vec<_>>()
                .join(" ")
        };
        let forty = format!(
            r#"{{"line": "{}", "at": {{"move_number": 4, "side": "white"}}}}"#,
            shuffle(MAX_LINE_PLIES)
        );
        let (result, _, asked) = run_at(&turn, &game, ANALYSE, &forty).await;
        assert!(result.get("error").is_none(), "{result}");
        // The bound counts the line after `at`, not the game's moves before it.
        assert_eq!(asked[0].len(), 6 + MAX_LINE_PLIES);
        let too_long = format!(
            r#"{{"line": "{}", "at": {{"move_number": 4, "side": "white"}}}}"#,
            shuffle(MAX_LINE_PLIES + 1)
        );
        let (result, _, _) = run_at(&turn, &game, ANALYSE, &too_long).await;
        assert_eq!(
            result["error"],
            "The line is longer than 40 half-moves. To look at a later move of the game, give \
             that move as \"at\"."
        );
        // Without game moves an `at` call says so, and the long line's error has no second
        // sentence.
        let empty = GameLine::new(START, &[]).unwrap();
        let (result, activity, asked) = run_at(
            &turn,
            &empty,
            ANALYSE,
            r#"{"at": {"move_number": 1, "side": "white"}}"#,
        )
        .await;
        assert_eq!(
            result["error"],
            "This board has no game moves to start from; write the line from the position on \
             the board."
        );
        assert!(activity.is_none() && asked.is_empty());
        let from_board = format!(r#"{{"line": "{}"}}"#, shuffle(MAX_LINE_PLIES + 1));
        let (result, _, _) = run_at(&turn, &empty, ANALYSE, &from_board).await;
        assert_eq!(result["error"], "The line is longer than 40 half-moves.");
    }

    #[tokio::test]
    async fn without_a_main_line_at_is_ignored() {
        // Without a main line `at` is ignored: the same result as the call without it.
        let mut analyst = ScriptedAnalyst::default();
        let (plain, _) = run(&mut analyst, r#"{"line":"Nf3"}"#).await;
        let (ignored, activity) = run(
            &mut analyst,
            r#"{"line":"Nf3","at":{"move_number":1,"side":"white"}}"#,
        )
        .await;
        assert_eq!(plain, ignored);
        assert_eq!(analyst.asked[0], analyst.asked[1]);
        assert_eq!(
            activity,
            Some(ToolActivity::from_turn(
                ToolSource::Engine,
                vec!["Nf3".into()]
            ))
        );
        let (bad, _) = run(&mut analyst, r#"{"line":"Nf3","at":"nonsense"}"#).await;
        assert_eq!(plain, bad);
    }

    #[tokio::test]
    async fn an_engine_failure_ends_the_turn_and_an_empty_answer_is_a_tool_error() {
        let mut failing = ScriptedAnalyst {
            fail_with: Some(CoachError::EngineFailed),
            ..Default::default()
        };
        let error = execute(
            &call(ANALYSE, "{}"),
            Some(&turn()),
            None,
            &mut failing,
            &mut None,
            &mut |_| {},
        )
        .await
        .err();
        assert_eq!(error, Some(CoachError::EngineFailed));

        let mut silent = ScriptedAnalyst {
            empty: true,
            ..Default::default()
        };
        let (result, _) = run(&mut silent, "{}").await;
        assert!(result["error"].as_str().unwrap().contains("no evaluation"));
    }

    const SICILIAN: &str = "rnbqkbnr/pp1ppppp/8/2p5/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2";

    /// A call of `analyse`, with the board and game of a turn or without both.
    async fn run_named(
        board: Option<(&TurnPosition, &GameLine)>,
        arguments: &str,
    ) -> (Value, Option<ToolActivity>, ScriptedAnalyst) {
        let mut analyst = ScriptedAnalyst::default();
        let mut activity = None;
        let content = execute(
            &call(ANALYSE, arguments),
            board.map(|(turn, _)| turn),
            board.map(|(_, game)| game),
            &mut analyst,
            &mut None,
            &mut |seen| activity = Some(seen.clone()),
        )
        .await
        .unwrap();
        (serde_json::from_str(&content).unwrap(), activity, analyst)
    }

    #[test]
    fn a_position_is_named_with_and_required_without_a_board() {
        let without = specs_without_board();
        assert_eq!(without.len(), 1);
        assert_eq!(without[0].name, ANALYSE);
        assert_eq!(without[0].parameters["required"], json!(["fen"]));
        assert!(without[0].parameters["properties"].get("at").is_none());
        let at_board = specs_with_game_moves(true);
        assert_eq!(
            at_board[0].parameters["properties"]["fen"]["type"],
            "string"
        );
        assert!(at_board[0].parameters.get("required").is_none());
        assert!(at_board[1].parameters["properties"].get("fen").is_none());
    }

    #[tokio::test]
    async fn a_named_position_is_analysed_with_and_without_a_board() {
        let (turn, game) = (turn(), game());
        let arguments = json!({ "fen": SICILIAN, "line": "d6 d4", "lines": 2 }).to_string();
        for board in [None, Some((&turn, &game))] {
            let (result, activity, analyst) = run_named(board, &arguments).await;
            assert_eq!(analyst.starts, [SICILIAN]);
            assert_eq!(
                analyst.asked,
                [(
                    vec!["d7d6".to_owned(), "d2d4".into()],
                    2,
                    TOOL_SEARCH_MILLIS
                )]
            );
            assert_eq!(result["line"], "d6 d4");
            assert_eq!(result["side_to_move"], "black");
            // The line is numbered from the named position: 2...d6.
            assert_eq!(activity.unwrap().start_half_moves, Some(3));
        }
        let (_, activity, _) = run_named(None, &json!({ "fen": SICILIAN }).to_string()).await;
        assert_eq!(
            activity,
            Some(ToolActivity::from_turn(ToolSource::Engine, Vec::new()))
        );
    }

    #[tokio::test]
    async fn a_missing_illegal_or_doubled_start_never_reaches_the_engine() {
        let (turn, game) = (turn(), game());
        let board = Some((&turn, &game));
        let doubled =
            json!({ "fen": SICILIAN, "at": { "move_number": 2, "side": "white" } }).to_string();
        for (board, arguments, error) in [
            (None, "{}", FEN_MISSING),
            (None, r#"{"line":"e4"}"#, FEN_MISSING),
            (None, r#"{"fen":"the Sicilian"}"#, FEN_ILLEGAL),
            // Both kings are needed, on the board as well.
            (None, r#"{"fen":"8/8/8/8/8/8/8/K7 w - - 0 1"}"#, FEN_ILLEGAL),
            (board, r#"{"fen":""}"#, FEN_ILLEGAL),
            (board, doubled.as_str(), FEN_AND_AT),
        ] {
            let (result, activity, analyst) = run_named(board, arguments).await;
            assert_eq!(result["error"], error, "{arguments}");
            assert!(
                activity.is_none() && analyst.asked.is_empty(),
                "{arguments}"
            );
        }
    }
}
