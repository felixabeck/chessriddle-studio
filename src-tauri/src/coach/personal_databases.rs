//! The personal Coach's read-only look-ups in the player's databases (step 18, E and F).
//!
//! The renderer sends the turn's look-up databases (every database of the Library the player has
//! not switched off for the Coach, at most [`MAX_LOOKUP_DATABASES`]); native code gives each an
//! alias derived from its handle (`d` and six hex digits, the same in every question while the
//! database stays in the list, so a game reference kept from an earlier answer still names it),
//! lists them in the `databases` block, and accepts only those aliases in a tool call, so the
//! model never sees a handle or a path. Every call runs through the
//! blocking gateway under a child of the turn's token with a [`LOOKUP_DEADLINE`]: the turn's
//! cancellation ends the turn, the deadline ends only the call. Nothing here builds a search index
//! or writes a database; errors reach the model as a closed set of codes, their diagnostics only
//! the native log.

use std::{sync::Arc, time::Duration};

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use specta::Type;
use tokio_util::sync::CancellationToken;

use super::{
    backend::{ToolCall, ToolSpec},
    error::CoachError,
    lines::{move_tokens, position_fen, TurnPosition},
    personal::PersonalActivity,
    personal_game_links::{record_resolved_game, ResolvedTurnGames},
    personal_tools::{bound_tool_result, coded_error_result, error_result},
    prompt,
    review_cache::MAX_SOURCE_ID_BYTES,
    stats::{stats_document, MoveStats},
};
use crate::{
    db::{
        BoardOrientation, DbGameLookup, GameQuery, GameSort, IndexBuild, NormalizedGame, Player,
        PositionStats, PositionStatsFilter, QueryOptions, Sides, SortDirection,
    },
    error::Error,
    infra::path_authority::DatabaseHandle,
    AppState,
};

pub(crate) const FIND_PLAYER: &str = "find_player";
pub(crate) const PLAYER_GAMES: &str = "player_games";
pub(crate) const READ_DB_GAME: &str = "read_db_game";
pub(crate) const POSITION_STATS: &str = "position_stats";

/// Most look-up databases a turn carries.
pub(crate) const MAX_LOOKUP_DATABASES: usize = 64;
/// Most characters of a database's title in the turn input and the block.
pub(crate) const MAX_LOOKUP_TITLE_CHARS: usize = 120;
/// How long one look-up may take before it answers `tooSlow` and the turn goes on.
pub(crate) const LOOKUP_DEADLINE: Duration = Duration::from_secs(20);
/// Most players `find_player` names per database.
const MAX_FOUND_PLAYERS: i32 = 10;
/// Most games `player_games` lists.
const MAX_PLAYER_GAMES: u32 = 20;
/// Fewest and most characters of a player's name in a call.
const MIN_PLAYER_NAME_CHARS: usize = 2;
const MAX_PLAYER_NAME_CHARS: usize = 100;
/// Games `player_games` lists when the call names no limit.
const DEFAULT_PLAYER_GAMES: u32 = 10;

fn valid_lookup_source_key(key: &str) -> bool {
    !key.is_empty() && key.len() <= MAX_SOURCE_ID_BYTES && !key.chars().any(char::is_control)
}

/// The look-up databases as the renderer sends them (step 18, E).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub(crate) enum PersonalLookupInput {
    /// The databases the Coach may read, in the order the player sees them.
    List { databases: Vec<LookupDatabaseInput> },
    /// The database list could not be read: the Coach says so instead of "no databases".
    Unavailable,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct LookupDatabaseInput {
    pub handle: DatabaseHandle,
    pub title: String,
    /// Stable look-up identity (`database:<fileName>`, `collection:<id>`, `opponent:<linkId>`).
    /// Absent when the renderer omitted an empty, over-long, or control-character key: look-ups
    /// still work; games of this database get no origin and no answer link.
    #[serde(default)]
    #[specta(optional)]
    pub source_key: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub games: Option<u32>,
    /// The player's reference database.
    #[serde(default)]
    pub reference: bool,
    /// One of the player's own-games sources.
    #[serde(default)]
    pub own_games: bool,
}

/// One look-up database of the turn, with its alias.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct LookupDatabase {
    pub alias: String,
    pub handle: DatabaseHandle,
    pub title: String,
    /// Absent when the renderer sent no key: look-ups still work; games get no origin and no
    /// answer link.
    pub source_key: Option<String>,
    pub games: Option<u32>,
    pub reference: bool,
    pub own_games: bool,
}

/// The turn's look-up databases after validation.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) enum LookupList {
    /// The renderer sent no list (an older client): no database can be read.
    #[default]
    NotSent,
    Unavailable,
    Listed(Vec<LookupDatabase>),
}

impl LookupList {
    /// The handle of the database with `alias`, for a renderer-served tool (step 18, G).
    pub(crate) fn handle(&self, alias: &str) -> Option<DatabaseHandle> {
        self.find(alias).map(|db| db.handle.clone())
    }

    pub(crate) fn find(&self, alias: &str) -> Option<&LookupDatabase> {
        match self {
            Self::Listed(databases) => databases.iter().find(|db| db.alias == alias),
            Self::NotSent | Self::Unavailable => None,
        }
    }

    /// The stable key of the listed database with this handle.
    pub(crate) fn source_key_of(&self, handle: &DatabaseHandle) -> Option<&str> {
        match self {
            Self::Listed(databases) => databases
                .iter()
                .find(|db| &db.handle == handle)
                .and_then(|db| db.source_key.as_deref()),
            Self::NotSent | Self::Unavailable => None,
        }
    }
}

/// A database's alias: `d` and the first hex digits of a hash of its handle, six unless an
/// earlier database of the list took them (then more, up to the whole hash).
fn alias_for(handle: &DatabaseHandle, taken: &[LookupDatabase]) -> String {
    hashed_alias("d", "database", &handle.path_ref().id, |alias| {
        taken.iter().any(|db| db.alias == alias)
    })
}

/// An alias that stays the same between turns: `prefix` and the first hex digits of a hash of
/// the handle's id under `kind`, six unless `is_taken` says an earlier entry has them (then more,
/// up to the whole hash).
pub(crate) fn hashed_alias(
    prefix: &str,
    kind: &str,
    id: &str,
    is_taken: impl Fn(&str) -> bool,
) -> String {
    let digest = format!(
        "{:x}",
        Sha256::digest(format!("chessriddle-coach-{kind}:{id}"))
    );
    (6..=digest.len())
        .map(|length| format!("{prefix}{}", &digest[..length]))
        .find(|alias| !is_taken(alias))
        .unwrap_or_else(|| format!("{prefix}{digest}"))
}

/// Validates the renderer's list and names each database by its alias: more than
/// [`MAX_LOOKUP_DATABASES`] entries, or a database listed twice, is refused; a title is trimmed,
/// stripped of control characters and cut to its bound.
pub(crate) fn validate_lookup(
    input: Option<PersonalLookupInput>,
) -> Result<LookupList, CoachError> {
    match input {
        None => Ok(LookupList::NotSent),
        Some(PersonalLookupInput::Unavailable) => Ok(LookupList::Unavailable),
        Some(PersonalLookupInput::List { databases }) => {
            if databases.len() > MAX_LOOKUP_DATABASES {
                return Err(CoachError::InvalidInput);
            }
            let mut listed: Vec<LookupDatabase> = Vec::with_capacity(databases.len());
            for db in databases {
                if listed.iter().any(|known| known.handle == db.handle) {
                    return Err(CoachError::InvalidInput);
                }
                let source_key = match db.source_key {
                    None => None,
                    Some(key) => {
                        if !valid_lookup_source_key(&key)
                            || listed
                                .iter()
                                .any(|known| known.source_key.as_deref() == Some(key.as_str()))
                        {
                            return Err(CoachError::InvalidInput);
                        }
                        Some(key)
                    }
                };
                let title: String = db
                    .title
                    .chars()
                    .map(|c| if c.is_control() { ' ' } else { c })
                    .collect::<String>()
                    .trim()
                    .chars()
                    .take(MAX_LOOKUP_TITLE_CHARS)
                    .collect();
                listed.push(LookupDatabase {
                    alias: alias_for(&db.handle, &listed),
                    handle: db.handle,
                    title: if title.is_empty() {
                        "Untitled database".into()
                    } else {
                        title
                    },
                    source_key,
                    games: db.games,
                    reference: db.reference,
                    own_games: db.own_games,
                });
            }
            Ok(LookupList::Listed(listed))
        }
    }
}

/// The `databases` block: what the Coach may look up, by alias.
pub(crate) fn format_databases_block(list: &LookupList) -> String {
    const HEADING: &str = "Databases you can look up, by alias:";
    match list {
        LookupList::NotSent => format!("{HEADING}\nNone."),
        LookupList::Unavailable => {
            format!("{HEADING}\nThe list of the player's databases could not be read.")
        }
        LookupList::Listed(databases) if databases.is_empty() => format!(
            "{HEADING}\nNone: the player has no database, or switched every database off for the Coach."
        ),
        LookupList::Listed(databases) => {
            let lines: Vec<String> = databases
                .iter()
                .map(|db| {
                    let mut marks = Vec::new();
                    if db.reference {
                        marks.push("reference database");
                    }
                    if db.own_games {
                        marks.push("one of the player's own-games sources");
                    }
                    let games = db
                        .games
                        .map(|games| format!(", {games} games"))
                        .unwrap_or_default();
                    let marks = if marks.is_empty() {
                        String::new()
                    } else {
                        format!(" [{}]", marks.join(", "))
                    };
                    format!("- {}: {}{games}{marks}", db.alias, db.title)
                })
                .collect();
            format!(
                "{HEADING}\n{}",
                prompt::fenced("databases", &lines.join("\n"))
            )
        }
    }
}

/// The turn's list without the databases that do not resolve to read (logged natively), checked
/// once when the turn starts (step 18, E): their aliases are derived from their handles, so the
/// others keep theirs. The turn's cancellation ends the turn; any other failure of the check makes
/// the list unavailable.
pub(crate) async fn keep_readable(
    list: LookupList,
    access: Option<&Arc<dyn LookupDatabases>>,
    cancellation: &CancellationToken,
) -> Result<LookupList, CoachError> {
    let (LookupList::Listed(databases), Some(access)) = (&list, access) else {
        return Ok(list);
    };
    let handles = databases.iter().map(|db| db.handle.clone()).collect();
    match access.readable(handles, cancellation).await {
        Ok(readable) if readable.len() == databases.len() => {
            let kept: Vec<LookupDatabase> = databases
                .iter()
                .zip(readable)
                .filter(|(_, readable)| *readable)
                .map(|(db, _)| db.clone())
                .collect();
            // Every database the player listed failed: that is unreadable, not "none".
            Ok(if kept.is_empty() && !databases.is_empty() {
                LookupList::Unavailable
            } else {
                LookupList::Listed(kept)
            })
        }
        Ok(_) => {
            log::warn!("personal_coach: the look-up databases check answered the wrong count");
            Ok(LookupList::Unavailable)
        }
        Err(Error::Cancellation) if cancellation.is_cancelled() => Err(CoachError::Cancelled),
        Err(error) => {
            log::warn!(
                "personal_coach: the look-up databases could not be checked: {}",
                error.diagnostic()
            );
            Ok(LookupList::Unavailable)
        }
    }
}

/// How a look-up reaches the databases: natively in the app, a double in tests.
#[async_trait]
pub(crate) trait LookupDatabases: Send + Sync {
    /// Whether each database resolves to read, in order.
    async fn readable(
        &self,
        databases: Vec<DatabaseHandle>,
        token: &CancellationToken,
    ) -> Result<Vec<bool>, Error>;
    async fn find_players(
        &self,
        database: DatabaseHandle,
        name: String,
        exact: bool,
        token: &CancellationToken,
    ) -> Result<Vec<Player>, Error>;
    async fn player_games(
        &self,
        database: DatabaseHandle,
        query: GameQuery,
        token: &CancellationToken,
    ) -> Result<Vec<NormalizedGame>, Error>;
    async fn read_game(
        &self,
        database: DatabaseHandle,
        id: i32,
        token: &CancellationToken,
    ) -> Result<DbGameLookup, Error>;
    /// The side the game's board opens from, as the app infers it from whose games the database
    /// holds; `None` when that cannot be told.
    async fn game_orientation(
        &self,
        database: DatabaseHandle,
        id: i32,
        token: &CancellationToken,
    ) -> Result<Option<BoardOrientation>, Error>;
    async fn position_stats(
        &self,
        database: DatabaseHandle,
        fen: String,
        filter: Option<PositionStatsFilter>,
        token: &CancellationToken,
    ) -> Result<Vec<PositionStats>, Error>;
}

/// The app's databases, read as the Library reads them; move statistics never build an index.
pub(crate) struct NativeLookupDatabases<R: tauri::Runtime> {
    state: AppState,
    app: tauri::AppHandle<R>,
    /// The id the statistics report their progress under, which no view listens to.
    progress_id: String,
}

impl<R: tauri::Runtime> NativeLookupDatabases<R> {
    pub(crate) fn new(state: AppState, app: tauri::AppHandle<R>, progress_id: String) -> Self {
        Self {
            state,
            app,
            progress_id,
        }
    }
}

#[async_trait]
impl<R: tauri::Runtime> LookupDatabases for NativeLookupDatabases<R> {
    async fn readable(
        &self,
        databases: Vec<DatabaseHandle>,
        token: &CancellationToken,
    ) -> Result<Vec<bool>, Error> {
        crate::db::coach_readable_databases(&self.state, databases, token).await
    }

    async fn find_players(
        &self,
        database: DatabaseHandle,
        name: String,
        exact: bool,
        token: &CancellationToken,
    ) -> Result<Vec<Player>, Error> {
        crate::db::coach_find_players(&self.state, database, name, exact, MAX_FOUND_PLAYERS, token)
            .await
    }

    async fn player_games(
        &self,
        database: DatabaseHandle,
        query: GameQuery,
        token: &CancellationToken,
    ) -> Result<Vec<NormalizedGame>, Error> {
        crate::db::coach_player_games(&self.state, database, query, token).await
    }

    async fn read_game(
        &self,
        database: DatabaseHandle,
        id: i32,
        token: &CancellationToken,
    ) -> Result<DbGameLookup, Error> {
        crate::db::coach_read_game(&self.state, database, id, token).await
    }

    async fn game_orientation(
        &self,
        database: DatabaseHandle,
        id: i32,
        token: &CancellationToken,
    ) -> Result<Option<BoardOrientation>, Error> {
        crate::db::coach_game_orientation(&self.state, database, id, token).await
    }

    async fn position_stats(
        &self,
        database: DatabaseHandle,
        fen: String,
        filter: Option<PositionStatsFilter>,
        token: &CancellationToken,
    ) -> Result<Vec<PositionStats>, Error> {
        crate::db::position_stats_for_operation(
            &self.state,
            self.app.clone(),
            self.progress_id.clone(),
            database,
            fen,
            filter,
            IndexBuild::Refused,
            token,
        )
        .await
    }
}

/// Why a look-up failed, as the model reads it: a closed set, never a diagnostic or a path.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum LookupFailure {
    UnknownDatabase,
    NotIndexed,
    NotFound,
    TooSlow,
    Unreadable,
}

impl LookupFailure {
    fn of(error: &Error) -> Self {
        match error {
            Error::NotIndexed => Self::NotIndexed,
            error if error.is_missing_entry() => Self::UnknownDatabase,
            _ => Self::Unreadable,
        }
    }

    pub(crate) fn result(self) -> String {
        let (code, message) = match self {
            Self::UnknownDatabase => (
                "unknownDatabase",
                "That database is not one of the databases you can look up in this question.",
            ),
            Self::NotIndexed => (
                "notIndexed",
                "This database has no search index yet, so its move statistics cannot be read. \
                 The player can create the index by opening the database's explorer once.",
            ),
            Self::NotFound => ("notFound", "Nothing was found with that identifier."),
            Self::TooSlow => (
                "tooSlow",
                "The look-up took too long and was stopped. Try a narrower question.",
            ),
            Self::Unreadable => ("unreadable", "The database could not be read."),
        };
        coded_error_result(code, message)
    }
}

/// Runs one look-up under a child of the turn's token and the deadline: the turn's cancellation
/// ends the turn (`CoachError::Cancelled`), the deadline cancels only the child. Shared with the
/// game-note tools' game reads (area 1).
pub(crate) async fn bounded_lookup<T, F>(
    parent: &CancellationToken,
    deadline: Duration,
    tool: &str,
    alias: &str,
    run: impl FnOnce(CancellationToken) -> F,
) -> Result<Result<T, LookupFailure>, CoachError>
where
    F: std::future::Future<Output = Result<T, Error>>,
{
    let child = parent.child_token();
    let outcome = tokio::time::timeout(deadline, run(child.clone())).await;
    match outcome {
        Err(_) => {
            child.cancel();
            log::warn!(
                "personal_coach: database look-up {tool} in {alias} stopped at its deadline"
            );
            Ok(Err(LookupFailure::TooSlow))
        }
        Ok(Ok(value)) => Ok(Ok(value)),
        Ok(Err(Error::Cancellation)) if parent.is_cancelled() => Err(CoachError::Cancelled),
        Ok(Err(Error::Cancellation)) => Ok(Err(LookupFailure::TooSlow)),
        Ok(Err(error)) => {
            log::warn!(
                "personal_coach: database look-up {tool} in {alias} failed: {}",
                error.diagnostic()
            );
            Ok(Err(LookupFailure::of(&error)))
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FindPlayerArgs {
    name: String,
    #[serde(default)]
    database: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PlayerGamesArgs {
    database: String,
    player_id: i32,
    #[serde(default)]
    color: Option<String>,
    #[serde(default)]
    result: Option<String>,
    #[serde(default)]
    opponent_id: Option<i32>,
    #[serde(default)]
    since: Option<String>,
    #[serde(default)]
    until: Option<String>,
    #[serde(default)]
    limit: Option<u32>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReadDbGameArgs {
    game: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PositionStatsArgs {
    database: String,
    #[serde(default)]
    line: Option<String>,
    #[serde(default)]
    fen: Option<String>,
    #[serde(default)]
    player_id: Option<i32>,
    #[serde(default)]
    player_color: Option<String>,
    #[serde(default)]
    since: Option<String>,
}

fn database_parameter() -> Value {
    json!({ "type": "string", "description": "The alias of a database from the databases part, such as \"d3f9a1c\"." })
}

fn date_parameter(what: &str) -> Value {
    json!({ "type": "string", "description": format!("{what}: YYYY, YYYY-MM or YYYY-MM-DD.") })
}

/// The database tools, declared on every personal turn so the tool list stays the same within a
/// conversation (step 18, D).
pub(crate) fn tool_specs() -> Vec<ToolSpec> {
    vec![
        ToolSpec {
            name: FIND_PLAYER,
            description: "Find a player by name in the player's databases (one database, or every \
                          database of the databases part). Answers each match with its id, number \
                          of games and newest rating; use the id with player_games and \
                          position_stats. A database that could not be searched is named as such.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "name": { "type": "string", "description": format!("The name or part of it ({MIN_PLAYER_NAME_CHARS} to {MAX_PLAYER_NAME_CHARS} characters).") },
                    "database": database_parameter()
                },
                "required": ["name"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: PLAYER_GAMES,
            description: "List a player's games in one database, newest first: players, ratings, \
                          date, event, result and opening, each with a reference for read_db_game.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "database": database_parameter(),
                    "player_id": { "type": "integer", "description": "The player's id from find_player." },
                    "color": { "type": "string", "enum": ["white", "black"], "description": "Only games with this colour." },
                    "result": { "type": "string", "enum": ["1-0", "0-1", "1/2-1/2"], "description": "Only games with this result, as PGN writes it (White's view)." },
                    "opponent_id": { "type": "integer", "description": "Only games against this player (id from find_player)." },
                    "since": date_parameter("Only games from this date on"),
                    "until": date_parameter("Only games up to this date"),
                    "limit": { "type": "integer", "description": "How many games (1 to 20, default 10)." }
                },
                "required": ["database", "player_id"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: READ_DB_GAME,
            description: "Read one game of a database by its reference from player_games: the \
                          headers and the moves in SAN with the game's comments and variations.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "game": { "type": "string", "description": "The game's reference, such as \"d3f9a1c:4711\"." }
                },
                "required": ["game"],
                "additionalProperties": false
            }),
        },
        ToolSpec {
            name: POSITION_STATS,
            description: "The moves played in a position in one database, with how often and how \
                          they scored (at most 12). Give the position as a line of SAN moves from \
                          the start or as a FEN. With player_id and player_color, only that \
                          player's games with that colour count.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "database": database_parameter(),
                    "line": { "type": "string", "description": "Moves in SAN from the starting position, such as \"e4 c5 Nf3\"." },
                    "fen": { "type": "string", "description": "The position as a FEN, instead of a line." },
                    "player_id": { "type": "integer", "description": "Only this player's games (id from find_player); needs player_color." },
                    "player_color": { "type": "string", "enum": ["white", "black"], "description": "The colour the player had." },
                    "since": date_parameter("Only games from this date on")
                },
                "required": ["database"],
                "additionalProperties": false
            }),
        },
    ]
}

/// The FEN of the position a tool call names: a line of SAN moves from the starting position, or
/// a FEN read under the database's setup policy, as the databases stored their games. The error
/// is the detail of an `Invalid arguments` answer.
pub(crate) fn resolve_position(line: Option<&str>, fen: Option<&str>) -> Result<String, String> {
    match (line, fen) {
        (Some(_), Some(_)) => Err("give a line or a FEN, not both.".into()),
        (_, Some(fen)) => fen
            .trim()
            .parse::<shakmaty::fen::Fen>()
            .map_err(|_| ())
            .and_then(|parsed| {
                crate::db::database_fen_to_chess(parsed, fen.trim().to_owned()).map_err(|_| ())
            })
            .map(|(position, _)| position_fen(&position))
            .map_err(|()| "the FEN is not a legal position.".into()),
        (line, None) => {
            // `resolve` holds the line to its bound (`lines::MAX_LINE_PLIES`).
            let tokens = line.map(move_tokens).unwrap_or_default();
            let start = TurnPosition::new(
                "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
                &[],
            )
            .map_err(|_| "the line could not be read.".to_owned())?;
            start
                .resolve(&tokens)
                .map(|line| position_fen(&line.end))
                .map_err(|error| error.explain())
        }
    }
}

/// A model date (`YYYY`, `YYYY-MM`, `YYYY-MM-DD`) in the stored PGN form (`YYYY.MM.DD`), with the
/// missing parts as the start (`start = true`) or the end of the interval.
fn pgn_date(text: &str, start: bool) -> Option<String> {
    let parts: Vec<&str> = text.trim().split('-').collect();
    let number = |part: &str, len: usize| {
        (part.len() == len && part.chars().all(|c| c.is_ascii_digit())).then(|| part.to_owned())
    };
    let year = number(parts.first()?, 4)?;
    let (month, day) = match parts.len() {
        1 => (if start { "01" } else { "12" }.to_owned(), None),
        2 => (number(parts[1], 2)?, None),
        3 => (number(parts[1], 2)?, Some(number(parts[2], 2)?)),
        _ => return None,
    };
    let day = day.unwrap_or_else(|| if start { "01" } else { "31" }.to_owned());
    Some(format!("{year}.{month}.{day}"))
}

/// Source key, content id and row hint of a look-up game, when the database has a key and the
/// row can be stored.
pub(crate) fn lookup_game_origin_triple(
    db: &LookupDatabase,
    game: &NormalizedGame,
) -> Option<(String, String, u32)> {
    let source_id = db.source_key.clone()?;
    let row_number_hint = u32::try_from(game.id).ok().filter(|row| *row >= 1)?;
    Some((
        source_id,
        super::game_content_id::game_content_id(game),
        row_number_hint,
    ))
}

pub(crate) fn lookup_game_link(
    db: &LookupDatabase,
    game: &NormalizedGame,
) -> Option<super::personal_game_links::PersonalGameLink> {
    stored_game_link(db.source_key.as_deref()?, game)
}

/// The link to `game` as it is stored now in the source with the stable key `source_id`, or `None`
/// when its row cannot be named.
pub(crate) fn stored_game_link(
    source_id: &str,
    game: &NormalizedGame,
) -> Option<super::personal_game_links::PersonalGameLink> {
    let row_number_hint = u32::try_from(game.id).ok().filter(|row| *row >= 1)?;
    Some(super::personal_game_links::PersonalGameLink {
        source_id: source_id.to_owned(),
        content_id: super::game_content_id::game_content_id(game),
        row_number_hint,
        players: lookup_game_players(&game.white, &game.black),
        date_key: game
            .date
            .as_deref()
            .and_then(super::game_note_game::review_date_key),
        analysis_key: super::game_note_game::NoteGame::from_stored(&game.fen, &game.moves)
            .ok()
            .map(|game| game.analysis_key()),
    })
}

/// Bytes one player's name keeps (`MAX_HEAD_NAME_BYTES` in `src/utils/coach/gameSheet.ts`).
const MAX_PLAYER_NAME_BYTES: usize = 96;

/// Both players as a game sheet stores them (`formatSheetPlayers`), which a link's and the board's
/// players are compared with. Two names at their bound stay under that function's bound of both.
pub(crate) fn lookup_game_players(white: &str, black: &str) -> String {
    format!("{} – {}", display_player(white), display_player(black))
}

fn display_player(value: &str) -> String {
    let name = super::game_note_proposal::cut_to_bytes(value.trim(), MAX_PLAYER_NAME_BYTES);
    if name.is_empty() {
        "?".to_owned()
    } else {
        name
    }
}

fn game_line(alias: &str, game: &NormalizedGame) -> Value {
    json!({
        "game": format!("{alias}:{}", game.id),
        "white": game.white,
        "white_rating": game.white_elo,
        "black": game.black,
        "black_rating": game.black_elo,
        "date": game.date,
        "event": game.event,
        "result": game.result,
        "eco": game.eco,
    })
}

/// The database tools of a turn.
pub(crate) struct DatabaseTools<'a> {
    list: &'a LookupList,
    access: Option<Arc<dyn LookupDatabases>>,
    cancellation: CancellationToken,
    deadline: Duration,
    resolved_games: Option<ResolvedTurnGames>,
}

impl<'a> DatabaseTools<'a> {
    pub(crate) fn new(
        list: &'a LookupList,
        access: Option<Arc<dyn LookupDatabases>>,
        cancellation: CancellationToken,
    ) -> Self {
        Self {
            list,
            access,
            cancellation,
            deadline: LOOKUP_DEADLINE,
            resolved_games: None,
        }
    }

    pub(crate) fn with_resolved_games(mut self, resolved: ResolvedTurnGames) -> Self {
        self.resolved_games = Some(resolved);
        self
    }

    #[cfg(test)]
    pub(crate) fn with_deadline(mut self, deadline: Duration) -> Self {
        self.deadline = deadline;
        self
    }

    /// Runs `call` when it is one of the database tools; `None` for any other tool.
    pub(crate) async fn execute(
        &self,
        call: &ToolCall,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Option<Result<String, CoachError>> {
        let name = call.name.as_str();
        if ![FIND_PLAYER, PLAYER_GAMES, READ_DB_GAME, POSITION_STATS].contains(&name) {
            return None;
        }
        let Some(access) = self.access.clone() else {
            return Some(Ok(error_result(
                "There is no database you can look up in this question.",
            )));
        };
        Some(match name {
            FIND_PLAYER => self.find_player(access, &call.arguments, on_activity).await,
            PLAYER_GAMES => {
                self.player_games(access, &call.arguments, on_activity)
                    .await
            }
            READ_DB_GAME => {
                self.read_db_game(access, &call.arguments, on_activity)
                    .await
            }
            _ => {
                self.position_stats(access, &call.arguments, on_activity)
                    .await
            }
        })
    }

    fn database(&self, alias: &str) -> Result<&LookupDatabase, String> {
        self.list
            .find(alias.trim())
            .ok_or_else(|| LookupFailure::UnknownDatabase.result())
    }

    async fn find_player(
        &self,
        access: Arc<dyn LookupDatabases>,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        let Ok(args) = serde_json::from_str::<FindPlayerArgs>(arguments) else {
            return Ok(error_result(
                "Invalid arguments: expected { name: string, database?: alias }.",
            ));
        };
        let name = args.name.trim().to_owned();
        let length = name.chars().count();
        if !(MIN_PLAYER_NAME_CHARS..=MAX_PLAYER_NAME_CHARS).contains(&length)
            || name.chars().any(char::is_control)
        {
            return Ok(error_result(&format!(
                "Invalid arguments: name must have {MIN_PLAYER_NAME_CHARS} to \
                     {MAX_PLAYER_NAME_CHARS} characters."
            )));
        }
        let databases: Vec<&LookupDatabase> = match &args.database {
            Some(alias) => match self.database(alias) {
                Ok(db) => vec![db],
                Err(error) => return Ok(error),
            },
            None => match self.list {
                LookupList::Listed(databases) => databases.iter().collect(),
                LookupList::NotSent | LookupList::Unavailable => Vec::new(),
            },
        };
        if databases.is_empty() {
            return Ok(error_result(
                "There is no database you can look up in this question.",
            ));
        }
        on_activity(PersonalActivity::searching_database(
            match databases.as_slice() {
                [one] => Some(one.title.as_str()),
                _ => None,
            },
        ));
        let mut found = Vec::new();
        for db in databases {
            let exact = bounded_lookup(
                &self.cancellation,
                self.deadline,
                FIND_PLAYER,
                &db.alias,
                |token| {
                    let access = Arc::clone(&access);
                    let handle = db.handle.clone();
                    let name = name.clone();
                    async move { access.find_players(handle, name, true, &token).await }
                },
            )
            .await?;
            let players =
                match exact {
                    Ok(players) if !players.is_empty() => Ok(players),
                    Ok(_) => bounded_lookup(
                        &self.cancellation,
                        self.deadline,
                        FIND_PLAYER,
                        &db.alias,
                        |token| {
                            let access = Arc::clone(&access);
                            let handle = db.handle.clone();
                            let name = name.clone();
                            async move { access.find_players(handle, name, false, &token).await }
                        },
                    )
                    .await?,
                    Err(failure) => Err(failure),
                };
            found.push(match players {
                Ok(players) => json!({
                    "database": db.alias,
                    "players": players.iter().take(MAX_FOUND_PLAYERS as usize).map(|player| json!({
                        "id": player.id,
                        "name": player.name,
                        "games": player.game_count,
                        "rating": player.elo,
                    })).collect::<Vec<_>>(),
                }),
                Err(failure) => json!({
                    "database": db.alias,
                    "failed": serde_json::from_str::<Value>(&failure.result()).unwrap_or(Value::Null),
                }),
            });
        }
        Ok(bound_tool_result(
            "find_player_result",
            &serde_json::to_string_pretty(&found).unwrap_or_default(),
        ))
    }

    async fn player_games(
        &self,
        access: Arc<dyn LookupDatabases>,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        let invalid = || {
            error_result(
                "Invalid arguments: expected { database: alias, player_id: integer, color?: 'white' \
                 | 'black', result?: '1-0' | '0-1' | '1/2-1/2', opponent_id?: integer, since?: \
                 date, until?: date, limit?: 1-20 }.",
            )
        };
        let Ok(args) = serde_json::from_str::<PlayerGamesArgs>(arguments) else {
            return Ok(invalid());
        };
        let db = match self.database(&args.database) {
            Ok(db) => db,
            Err(error) => return Ok(error),
        };
        let sides = match args.color.as_deref() {
            None => Sides::Any,
            Some("white") => Sides::WhiteBlack,
            Some("black") => Sides::BlackWhite,
            Some(_) => return Ok(invalid()),
        };
        let outcome = match args.result.as_deref() {
            None => None,
            Some(result @ ("1-0" | "0-1" | "1/2-1/2")) => Some(result.to_owned()),
            Some(_) => return Ok(invalid()),
        };
        let date = |value: &Option<String>, start: bool| match value {
            None => Ok(None),
            Some(text) => pgn_date(text, start).map(Some).ok_or(()),
        };
        let (Ok(start_date), Ok(end_date)) = (date(&args.since, true), date(&args.until, false))
        else {
            return Ok(invalid());
        };
        let limit = args.limit.unwrap_or(DEFAULT_PLAYER_GAMES);
        if !(1..=MAX_PLAYER_GAMES).contains(&limit) {
            return Ok(invalid());
        }
        let query = GameQuery {
            options: Some(QueryOptions {
                skip_count: true,
                page: Some(1),
                page_size: Some(limit as i32),
                // Newest first with every date spelling in order; `Date` puts "????" first.
                sort: GameSort::Newest,
                direction: SortDirection::Desc,
            }),
            player1: Some(args.player_id),
            player2: args.opponent_id,
            sides: Some(sides),
            outcome,
            start_date,
            end_date,
            ..GameQuery::default()
        };
        on_activity(PersonalActivity::searching_database(Some(&db.title)));
        let handle = db.handle.clone();
        let games = bounded_lookup(
            &self.cancellation,
            self.deadline,
            PLAYER_GAMES,
            &db.alias,
            |token| async move { access.player_games(handle, query, &token).await },
        )
        .await?;
        Ok(match games {
            Ok(games) => {
                if let Some(record) = &self.resolved_games {
                    for game in &games {
                        if let Some(link) = lookup_game_link(db, game) {
                            record_resolved_game(record, format!("{}:{}", db.alias, game.id), link);
                        }
                    }
                }
                bound_tool_result(
                    "player_games_result",
                    &serde_json::to_string_pretty(
                        &games
                            .iter()
                            .map(|game| game_line(&db.alias, game))
                            .collect::<Vec<_>>(),
                    )
                    .unwrap_or_default(),
                )
            }
            Err(failure) => failure.result(),
        })
    }

    async fn read_db_game(
        &self,
        access: Arc<dyn LookupDatabases>,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        let invalid =
            || error_result("Invalid arguments: expected { game: '<database alias>:<id>' }.");
        let Ok(args) = serde_json::from_str::<ReadDbGameArgs>(arguments) else {
            return Ok(invalid());
        };
        let Some((alias, id)) = args.game.trim().split_once(':') else {
            return Ok(invalid());
        };
        let Ok(id) = id.parse::<i32>() else {
            return Ok(invalid());
        };
        let db = match self.database(alias) {
            Ok(db) => db,
            Err(error) => return Ok(error),
        };
        on_activity(PersonalActivity::searching_database(Some(&db.title)));
        let handle = db.handle.clone();
        let game = bounded_lookup(
            &self.cancellation,
            self.deadline,
            READ_DB_GAME,
            &db.alias,
            |token| async move { access.read_game(handle, id, &token).await },
        )
        .await?;
        Ok(match game {
            Ok(DbGameLookup::Found { game }) => {
                if let Some(record) = &self.resolved_games {
                    if let Some(link) = lookup_game_link(db, &game) {
                        record_resolved_game(record, format!("{}:{}", db.alias, game.id), link);
                    }
                }
                let mut value = game_line(&db.alias, &game);
                // The clock readings in the moves need it to tell the time spent on a move.
                value["time_control"] = json!(game.time_control);
                // The Coach reads its own comments as `Coach: <text>`, apart from the player's.
                value["moves"] = json!(super::game_comment_edit::coach_readable_movetext(
                    &game.moves
                ));
                bound_tool_result(
                    "read_db_game_result",
                    &serde_json::to_string_pretty(&value).unwrap_or_default(),
                )
            }
            Ok(DbGameLookup::Missing) => LookupFailure::NotFound.result(),
            Err(failure) => failure.result(),
        })
    }

    async fn position_stats(
        &self,
        access: Arc<dyn LookupDatabases>,
        arguments: &str,
        on_activity: &mut (dyn FnMut(PersonalActivity) + Send),
    ) -> Result<String, CoachError> {
        let invalid = |detail: &str| error_result(&format!("Invalid arguments: {detail}"));
        let Ok(args) = serde_json::from_str::<PositionStatsArgs>(arguments) else {
            return Ok(invalid(
                "expected { database: alias, line?: SAN moves, fen?: FEN, player_id?: integer, \
                 player_color?: 'white' | 'black', since?: date }.",
            ));
        };
        let db = match self.database(&args.database) {
            Ok(db) => db,
            Err(error) => return Ok(error),
        };
        let position = match resolve_position(args.line.as_deref(), args.fen.as_deref()) {
            Ok(position) => position,
            Err(detail) => return Ok(invalid(&detail)),
        };
        let filter = match (args.player_id, args.player_color.as_deref()) {
            (None, None) if args.since.is_none() => None,
            (None, None) => Some(PositionStatsFilter {
                player1: None,
                player2: None,
                start_date: args.since.as_deref().and_then(|d| pgn_date(d, true)),
                // As without a filter: games without a result do not count.
                include_unknown_results: None,
            }),
            (Some(id), Some(color @ ("white" | "black"))) => Some(PositionStatsFilter {
                player1: (color == "white").then_some(id),
                player2: (color == "black").then_some(id),
                start_date: args.since.as_deref().and_then(|d| pgn_date(d, true)),
                // As without a filter: games without a result do not count.
                include_unknown_results: None,
            }),
            _ => {
                return Ok(invalid(
                    "player_id needs player_color 'white' or 'black', and player_color needs \
                     player_id.",
                ))
            }
        };
        if args.since.is_some()
            && filter
                .as_ref()
                .and_then(|f| f.start_date.as_ref())
                .is_none()
        {
            return Ok(invalid("since must be YYYY, YYYY-MM or YYYY-MM-DD."));
        }
        on_activity(PersonalActivity::searching_database(Some(&db.title)));
        let handle = db.handle.clone();
        let fen = position.clone();
        let stats = bounded_lookup(
            &self.cancellation,
            self.deadline,
            POSITION_STATS,
            &db.alias,
            |token| async move { access.position_stats(handle, fen, filter, &token).await },
        )
        .await?;
        Ok(match stats {
            Ok(stats) => {
                let moves: Vec<MoveStats> = stats.into_iter().map(MoveStats::from).collect();
                let mut document = stats_document(&moves);
                document["database"] = json!(db.alias);
                document["fen"] = json!(position);
                bound_tool_result(
                    "position_stats_result",
                    &serde_json::to_string_pretty(&document).unwrap_or_default(),
                )
            }
            Err(failure) => failure.result(),
        })
    }
}

#[cfg(test)]
pub(crate) mod tests;
