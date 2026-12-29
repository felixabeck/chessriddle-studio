//! The Coach corrects a stored game's details and creates games (`d-20261220-20`).
//!
//! `write_game_details` changes the players, event, site, round, date, result and ratings of up to
//! [`MAX_DETAILS_PER_CALL`] stored games, named as for `write_game_comments`; what a call does not
//! name stays. `create_game` adds one game to a database, for a linked collection at the end of its
//! PGN file. The moves of an existing game are
//! no argument of either tool: they are what was played. Both are recorded and undone through
//! [`super::game_comments`].

use serde::Deserialize;
use serde_json::{json, Map, Value};
use shakmaty::{fen::Fen, CastlingMode, Chess, Color, Position};

use super::{
    backend::ToolSpec,
    error::CoachError,
    game_comment_tools::{game_title, CommentWriteTools, NOT_UNDOABLE},
    game_comments::{
        create_stored_game, source_key_of, CoachGameStore, GameCreateOutcome, GameCreation,
        GameEdit, GameWriteFailure, NewGamePlace, OPEN_GAMES_UNKNOWN,
    },
    lines::{normalize_move_token, resolve_move_token},
    personal::{PersonalActivity, PersonalActivitySource},
    personal_databases::{bounded_lookup, stored_game_link, LOOKUP_DEADLINE},
    personal_game_links::record_resolved_game,
    tool_result::{error_result, invalid_arguments, parse_arguments, parse_value, tool_arguments},
};
use crate::{
    db::{
        coach_game_details::{changed_tags, DetailsChange},
        encoding::database_start_position,
        DbGameLookup,
    },
    error::Error,
};

pub(crate) const WRITE_GAME_DETAILS: &str = "write_game_details";
pub(crate) const CREATE_GAME: &str = "create_game";
/// The games one `write_game_details` call changes at most.
pub(crate) const MAX_DETAILS_PER_CALL: usize = 20;
/// The half-moves a created game has at most.
pub(crate) const MAX_CREATED_PLIES: usize = 1_000;

const GAME_UNKNOWN: &str = "The game is stored, but Studio could not read its number; look it up \
                            before you link it or write into it.";

fn detail_properties() -> Map<String, Value> {
    let text = |description: &str| json!({ "type": "string", "description": description });
    let elo = |side: &str| json!({ "type": "integer", "minimum": 0, "description": format!("{side}'s rating; 0 removes it.") });
    [
        ("white", text("White's name.")),
        ("black", text("Black's name.")),
        ("event", text("The event.")),
        ("site", text("The place or the website.")),
        ("round", text("The round, such as \"3\" or \"3.1\".")),
        (
            "date",
            text("YYYY.MM.DD, with ?? for what is not known; empty when nothing is known."),
        ),
        (
            "result",
            json!({ "type": "string", "enum": ["1-0", "0-1", "1/2-1/2", "*"] }),
        ),
        ("white_elo", elo("White")),
        ("black_elo", elo("Black")),
    ]
    .into_iter()
    .map(|(name, schema)| (name.to_owned(), schema))
    .collect()
}

pub(super) fn tool_specs() -> Vec<ToolSpec> {
    let mut details = detail_properties();
    details.insert(
        "game".to_owned(),
        json!({
            "type": "string",
            "description": "'board', '<alias>:<id>', a reviewed game's identifier, or a repertoire chapter as '<file alias>:<chapter>'."
        }),
    );
    let mut creation = detail_properties();
    creation.insert(
        "database".to_owned(),
        json!({ "type": "string", "description": "The alias of a database from the databases part." }),
    );
    creation.insert(
        "moves".to_owned(),
        json!({
            "type": "array",
            "minItems": 1,
            "maxItems": MAX_CREATED_PLIES,
            "items": { "type": "string" },
            "description": "The moves in SAN, one per item, without move numbers."
        }),
    );
    creation.insert(
        "fen".to_owned(),
        json!({
            "type": "string",
            "description": "The position the moves start from; omit it for the normal start."
        }),
    );
    vec![
        ToolSpec {
            name: WRITE_GAME_DETAILS,
            description: "Correct the details of the player's stored games when the player asks \
                          for it, 1 to 20 games per call: names, event, site, round, date, \
                          result and ratings. Give only what changes; everything else stays, the \
                          moves always. The result says per game what was done, with a change id \
                          for undo_changes.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "games": {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": MAX_DETAILS_PER_CALL,
                        "items": {
                            "type": "object",
                            "properties": details,
                            "required": ["game"],
                            "additionalProperties": false
                        }
                    }
                },
                "required": ["games"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: CREATE_GAME,
            description: "Add a new game to one of the player's databases when the player asks \
                          for it, for example one they dictate or that you built together. Take \
                          the moves from the conversation, never invent them. The result names \
                          the game, so you can link it and write comments into it, with a change \
                          id for undo_changes.",
            parameters: json!({
                "type": "object",
                "properties": creation,
                "required": ["database", "moves"],
                "additionalProperties": false
            }),
        },
    ]
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DetailsArgs {
    games: Vec<Map<String, Value>>,
}

/// Takes a text argument out of an object.
fn take_text(object: &mut Map<String, Value>, key: &str) -> Option<String> {
    match object.remove(key) {
        Some(Value::String(text)) => Some(text.trim().to_owned()),
        _ => None,
    }
}

const DETAIL_NAMES: &str =
    "white, black, event, site, round, date and result as text, white_elo and black_elo as whole \
     numbers";

/// What is left of an object after its other arguments were taken out.
fn details_of(object: Map<String, Value>) -> Result<DetailsChange, String> {
    parse_value(Value::Object(object))
        .map_err(|reason| format!("{reason}; the details are {DETAIL_NAMES}, and nothing else."))
}

/// Moves in SAN from a start position, checked one by one; the library's own spelling.
pub(super) fn resolve_moves(start: &Chess, moves: &[String]) -> Result<Vec<String>, String> {
    let mut position = start.clone();
    let mut resolved = Vec::with_capacity(moves.len());
    for token in moves.iter().flat_map(|word| word.split_whitespace()) {
        let Some(token) = normalize_move_token(token) else {
            continue;
        };
        let (number, side) = (position.fullmoves(), position.turn());
        // The mode only spells the UCI, which is not used; the position knows its castling.
        let resolved_move = resolve_move_token(&mut position, CastlingMode::Standard, &token);
        let Some((san, _)) = resolved_move else {
            let dots = if side == Color::White { "." } else { "..." };
            return Err(format!("{number}{dots} {token} is not legal there."));
        };
        resolved.push(san);
    }
    Ok(resolved)
}

/// The moves as PGN movetext with their numbers.
pub(super) fn numbered_movetext(start: &Chess, moves: &[String]) -> String {
    let (mut number, mut turn) = (u32::from(start.fullmoves()), start.turn());
    let mut words = Vec::with_capacity(moves.len() * 2);
    for (index, san) in moves.iter().enumerate() {
        if turn == Color::White {
            words.push(format!("{number}."));
        } else if index == 0 {
            words.push(format!("{number}..."));
        }
        words.push(san.clone());
        if turn == Color::Black {
            number += 1;
        }
        turn = turn.other();
    }
    words.join(" ")
}

/// A start position as given: its FEN text and the position as Studio stores it.
pub(super) struct NewStart {
    pub(super) fen: Option<String>,
    pub(super) position: Chess,
}

pub(super) fn new_start(fen: Option<&str>) -> Result<NewStart, String> {
    let Some(text) = fen.map(str::trim).filter(|fen| !fen.is_empty()) else {
        return Ok(NewStart {
            fen: None,
            position: Chess::default(),
        });
    };
    let text = Fen::from_ascii(text.as_bytes())
        .map_err(|_| "The FEN is not valid.".to_owned())?
        .to_string();
    let position = database_start_position(0, Some(&text))
        .map_err(|_| "The FEN is no position a game can start from.".to_owned())?;
    Ok(NewStart {
        fen: Some(text),
        position,
    })
}

/// A new game's PGN; a problem of the arguments in words.
fn new_game_pgn(
    details: &DetailsChange,
    fen: Option<&str>,
    moves: &[String],
) -> Result<String, String> {
    let start = new_start(fen)?;
    let moves = resolve_moves(&start.position, moves)?;
    if moves.is_empty() {
        return Err("A game needs at least one move.".to_owned());
    }
    if moves.len() > MAX_CREATED_PLIES {
        return Err(format!(
            "A game has at most {MAX_CREATED_PLIES} half-moves."
        ));
    }
    let named = |value: &Option<String>| Some(value.clone().unwrap_or_default());
    let complete = DetailsChange {
        white: named(&details.white),
        black: named(&details.black),
        event: named(&details.event),
        site: named(&details.site),
        round: named(&details.round),
        date: named(&details.date),
        result: named(&details.result),
        white_elo: details.white_elo,
        black_elo: details.black_elo,
    };
    game_pgn(
        &complete,
        &[],
        &start,
        &numbered_movetext(&start.position, &moves),
    )
}

/// One game's PGN, as a new game and a new repertoire chapter are written: the tags `details`
/// sets, then `extra`, then the start's `SetUp` and `FEN` when it is not the standard one, and the
/// movetext with the details' result (`*` without one). A problem of the details in words.
pub(super) fn game_pgn(
    details: &DetailsChange,
    extra: &[(&str, &str)],
    start: &NewStart,
    movetext: &str,
) -> Result<String, String> {
    let mut pgn = String::new();
    let mut result = "*".to_owned();
    for (tag, value) in changed_tags(details, None).map_err(|error| problem_of(&error))? {
        if let Some(value) = value {
            if tag == "Result" {
                result.clone_from(&value);
            }
            pgn.push_str(&format!("[{tag} \"{value}\"]\n"));
        }
    }
    for (tag, value) in extra {
        pgn.push_str(&format!("[{tag} \"{value}\"]\n"));
    }
    if let Some(fen) = &start.fen {
        pgn.push_str(&format!("[SetUp \"1\"]\n[FEN \"{fen}\"]\n"));
    }
    pgn.push_str(&format!("\n{movetext} {result}\n"));
    Ok(pgn)
}

fn problem_of(error: &Error) -> String {
    match error {
        Error::InvalidInput(problem) => format!("{problem}."),
        _ => "The details cannot be stored.".to_owned(),
    }
}

impl CommentWriteTools<'_> {
    pub(super) async fn write_details(
        &self,
        store: &dyn CoachGameStore,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        let args: DetailsArgs = match tool_arguments(
            arguments,
            &format!(
                "expected {{ games: [1 to {MAX_DETAILS_PER_CALL} of {{ game, and what changes }}] \
                 }}; {DETAIL_NAMES}."
            ),
        ) {
            Ok(args) => args,
            Err(refusal) => return Ok(refusal),
        };
        if !(1..=MAX_DETAILS_PER_CALL).contains(&args.games.len()) {
            return Ok(invalid_arguments(&format!(
                "give 1 to {MAX_DETAILS_PER_CALL} games per call."
            )));
        }
        on_activity(PersonalActivity::with_text(
            PersonalActivitySource::GameDetails,
            None,
        ));
        let edits = args
            .games
            .into_iter()
            .map(|mut game| {
                let name = take_text(&mut game, "game").unwrap_or_default();
                let edit = details_of(game).and_then(|change| {
                    if change.is_empty() {
                        Err("Name at least one detail to change.".to_owned())
                    } else {
                        Ok(GameEdit::Details(change))
                    }
                });
                (name, edit)
            })
            .collect();
        self.write_games(store, WRITE_GAME_DETAILS, edits).await
    }

    pub(super) async fn create_game(
        &self,
        store: &dyn CoachGameStore,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        let refused = |reason: &str| Ok(error_result(&format!("Nothing was created: {reason}")));
        let mut args: Map<String, Value> = match parse_arguments(arguments) {
            Ok(args) => args,
            Err(reason) => return refused(&format!("the arguments cannot be read: {reason}.")),
        };
        let alias = take_text(&mut args, "database").unwrap_or_default();
        let fen = match args.remove("fen") {
            None | Some(Value::Null) => None,
            Some(Value::String(fen)) => Some(fen),
            Some(_) => return refused("fen is a text."),
        };
        let Some(moves) = args.remove("moves") else {
            return refused("moves is a list of moves in SAN, and it is missing.");
        };
        let moves: Vec<String> = match parse_value(moves) {
            Ok(moves) => moves,
            Err(reason) => {
                return refused(&format!("moves is a list of moves in SAN: {reason}."));
            }
        };
        let details = match details_of(args) {
            Ok(details) => details,
            Err(reason) => return refused(&reason),
        };
        let Some(database) = self.list.handle(&alias) else {
            return refused(&format!(
                "there is no database '{alias}' in the databases part."
            ));
        };
        let Some(source_key) = source_key_of(self.sources, &database) else {
            return refused("this database is not available for Coach writes right now.");
        };
        let pgn = match new_game_pgn(&details, fen.as_deref(), &moves) {
            Ok(pgn) => pgn,
            Err(reason) => return refused(&reason),
        };
        on_activity(PersonalActivity::with_text(
            PersonalActivitySource::GameDetails,
            None,
        ));
        let name = |value: &Option<String>| {
            value
                .clone()
                .filter(|name| !name.trim().is_empty())
                .unwrap_or_else(|| "?".to_owned())
        };
        let creation = GameCreation {
            turn_id: &self.turn_id,
            place: NewGamePlace::Database {
                database: database.clone(),
                source_key: source_key.to_owned(),
            },
            window: self.bridge.as_deref(),
            title: game_title(
                &name(&details.white),
                &name(&details.black),
                details.event.as_deref().unwrap_or_default(),
                details.date.as_deref(),
            ),
            pgn,
        };
        match create_stored_game(store, &self.notebook, creation, &self.cancellation).await {
            Ok(GameCreateOutcome::Created {
                change_id,
                game_id,
                undoable,
            }) => {
                let mut answer = json!({ "outcome": "created", "change_id": change_id });
                if !undoable {
                    answer["note"] = json!(NOT_UNDOABLE);
                }
                match game_id {
                    Some(game_id) => {
                        let reference = format!("{alias}:{game_id}");
                        answer["game"] = json!(reference);
                        self.make_linkable(database, game_id, source_key, reference)
                            .await;
                    }
                    None => answer["game_unknown"] = json!(GAME_UNKNOWN),
                }
                Ok(answer.to_string())
            }
            Ok(GameCreateOutcome::Unconfirmed) => Ok(json!({
                "outcome": "unconfirmed",
                "reason": "The game may have been created, but Studio could not confirm it. Look \
                           it up before you try again; it cannot be undone from here.",
            })
            .to_string()),
            Ok(GameCreateOutcome::Refused(reason)) => Ok(error_result(&reason)),
            Err(GameWriteFailure::Cancelled) => Err(CoachError::Cancelled),
            Err(GameWriteFailure::OpenGamesUnknown) => refused(OPEN_GAMES_UNKNOWN),
            Err(GameWriteFailure::Notebook(error)) => {
                log::warn!(
                    "personal_coach: {CREATE_GAME} stopped (turn_id={}): the notebook store failed: {error:?}",
                    self.turn_id
                );
                refused("the change log could not be written.")
            }
        }
    }

    /// Lets the answer link the new game, as if this turn had read it. The game is stored by now:
    /// when it cannot be read back, or the turn is stopped, it only has no link.
    async fn make_linkable(
        &self,
        database: crate::infra::path_authority::DatabaseHandle,
        game_id: i32,
        source_key: &str,
        reference: String,
    ) {
        let (Some(access), Some(resolved)) = (self.access.clone(), &self.resolved_games) else {
            return;
        };
        let read = bounded_lookup(
            &self.cancellation,
            LOOKUP_DEADLINE,
            CREATE_GAME,
            &reference,
            |token| async move { access.read_game(database, game_id, &token).await },
        )
        .await;
        if let Ok(Ok(DbGameLookup::Found { game })) = read {
            if let Some(link) = stored_game_link(source_key, &game) {
                record_resolved_game(resolved, reference, link);
            }
        }
    }
}
