//! Game, player and tournament listing commands and their query types.

use super::game_comments;
use super::game_patterns::{self, GamePattern, GamePatternPreset};
use super::*;
use diesel::{
    expression::{AsExpression, SqlLiteral, UncheckedBind},
    sql_types::Bool,
};
use unicode_normalization::char::is_combining_mark;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Hash, Type)]
pub enum Sides {
    BlackWhite,
    WhiteBlack,
    Any,
}

#[derive(Debug, Default, Clone, Serialize, Deserialize, PartialEq, Eq, Hash, Type)]
pub enum GameSort {
    #[default]
    #[serde(rename = "id")]
    Id,
    #[serde(rename = "date")]
    Date,
    #[serde(rename = "newest")]
    Newest,
    #[serde(rename = "whiteElo")]
    WhiteElo,
    #[serde(rename = "blackElo")]
    BlackElo,
    #[serde(rename = "plyCount")]
    PlyCount,
    #[serde(rename = "white")]
    White,
    #[serde(rename = "black")]
    Black,
    #[serde(rename = "result")]
    Result,
    #[serde(rename = "event")]
    Event,
    #[serde(rename = "site")]
    Site,
    #[serde(rename = "round")]
    Round,
    #[serde(rename = "timeControl")]
    TimeControl,
}

#[derive(Default, Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Hash, Type)]
pub enum SortDirection {
    #[serde(rename = "asc")]
    Asc,
    #[default]
    #[serde(rename = "desc")]
    Desc,
}

#[derive(Default, Debug, Clone, Deserialize, PartialEq, Eq, Hash, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct QueryOptions<SortT> {
    pub skip_count: bool,
    #[specta(optional)]
    pub page: Option<i32>,
    #[specta(optional)]
    pub page_size: Option<i32>,
    pub sort: SortT,
    pub direction: SortDirection,
}

pub(super) const MAX_PAGE_SIZE: i32 = 1000;

// Bound single player and event name searches in Unicode characters.
pub(super) const MAX_NAME_SEARCH_CHARS: usize = 256;

pub(super) fn validate_name_search(name: &str) -> Result<(), Error> {
    if name.chars().take(MAX_NAME_SEARCH_CHARS + 1).count() > MAX_NAME_SEARCH_CHARS {
        return Err(Error::InvalidInput(format!(
            "name search must contain at most {MAX_NAME_SEARCH_CHARS} characters"
        )));
    }
    Ok(())
}

pub(super) fn like_contains_pattern(normalized: &str) -> String {
    let mut pattern = String::from("%");
    for character in normalized.chars() {
        if matches!(character, '%' | '_' | '\\') {
            pattern.push('\\');
        }
        pattern.push(character);
    }
    pattern.push('%');
    pattern
}

// The game list's player filter accepts at most 16 tokens of 128 Unicode characters each.
// Reject excess input rather than silently dropping part of the predicate.
pub(super) const MAX_PLAYER_NAME_TOKENS: usize = 16;
pub(super) const MAX_PLAYER_NAME_TOKEN_CHARS: usize = 128;

/// The words of a name search, which match in any order.
fn name_words(query: &str) -> impl Iterator<Item = &str> {
    query
        .split(|character: char| character.is_whitespace() || character == ',')
        .filter(|token| !token.is_empty())
}

/// One word of a player-name search as a condition on `Players`.
struct PlayerNameWord {
    /// The SQL text compared with `pattern`.
    column: &'static str,
    pattern: String,
}

type PlayerNameFilter =
    SqlLiteral<Bool, UncheckedBind<SqlLiteral<Bool>, <String as AsExpression<Text>>::Expression>>;

impl PlayerNameWord {
    /// A word of letters, digits and combining marks matches the folded name, so "Muller" finds
    /// "Müller". A word with any other character matches the name as written, because folding
    /// drops punctuation.
    fn new(word: &str) -> Self {
        let folds = word
            .chars()
            .all(|character| character.is_alphanumeric() || is_combining_mark(character));
        let folded = if folds {
            same_game::sort_name(word)
        } else {
            String::new()
        };
        if folded.is_empty() {
            Self {
                column: "normalized_name(Name)",
                pattern: like_contains_pattern(&name_identity::normalize_name(word)),
            }
        } else {
            Self {
                // The Unknown player has no folded name.
                column: "COALESCE(SortName, normalized_name(Name))",
                pattern: like_contains_pattern(&folded),
            }
        }
    }

    /// The condition, for a query whose innermost table is `Players`.
    fn filter(&self) -> PlayerNameFilter {
        diesel::dsl::sql::<Bool>(&format!("({} LIKE ", self.column))
            .bind::<Text, _>(self.pattern.clone())
            .sql(" ESCAPE '\\')")
    }
}

/// The words a player's name must all contain, in any order.
fn player_name_words(query: &str) -> Vec<PlayerNameWord> {
    name_words(query).map(PlayerNameWord::new).collect()
}

/// `player_name_words` for the game list's player filter: refuses more than
/// `MAX_PLAYER_NAME_TOKENS` words or a word over `MAX_PLAYER_NAME_TOKEN_CHARS`.
fn bounded_player_name_words(query: &str) -> Result<Vec<PlayerNameWord>, Error> {
    if name_words(query).take(MAX_PLAYER_NAME_TOKENS + 1).count() > MAX_PLAYER_NAME_TOKENS {
        return Err(Error::InvalidInput(format!(
            "player name query must contain at most {MAX_PLAYER_NAME_TOKENS} tokens"
        )));
    }
    if name_words(query).any(|word| {
        word.chars().take(MAX_PLAYER_NAME_TOKEN_CHARS + 1).count() > MAX_PLAYER_NAME_TOKEN_CHARS
    }) {
        return Err(Error::InvalidInput(format!(
            "player name tokens must contain at most {MAX_PLAYER_NAME_TOKEN_CHARS} characters"
        )));
    }
    Ok(player_name_words(query))
}

pub(super) fn pagination_limit_offset(
    page: Option<i32>,
    page_size: Option<i32>,
) -> Result<(Option<i64>, Option<i64>), Error> {
    if let Some(page_size) = page_size {
        if !(1..=MAX_PAGE_SIZE).contains(&page_size) {
            return Err(Error::InvalidInput(format!(
                "page size must be between 1 and {MAX_PAGE_SIZE}"
            )));
        }
    }

    if let Some(page) = page {
        if page < 1 {
            return Err(Error::InvalidInput("page must be at least 1".into()));
        }
    }

    let limit = page_size.map(i64::from);
    let offset = page.map(|page| (i64::from(page) - 1) * page_size.map(i64::from).unwrap_or(10));

    Ok((limit, offset))
}

/// List filters for `get_games`. Unknown keys are rejected.
#[derive(Debug, Clone, Default, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GameListQuery {
    #[specta(optional)]
    pub options: Option<QueryOptions<GameSort>>,
    #[specta(optional)]
    pub player1: Option<i32>,
    #[specta(optional)]
    pub player2: Option<i32>,
    #[specta(optional)]
    pub player_name: Option<String>,
    #[specta(optional)]
    pub tournament_id: Option<i32>,
    #[specta(optional)]
    pub start_date: Option<String>,
    #[specta(optional)]
    pub end_date: Option<String>,
    #[specta(optional)]
    pub range1: Option<(i32, i32)>,
    #[specta(optional)]
    pub range2: Option<(i32, i32)>,
    #[specta(optional)]
    pub sides: Option<Sides>,
    #[specta(optional)]
    pub outcome: Option<String>,
    /// Pattern presets the game must all carry (`db::game_patterns`).
    #[serde(default)]
    #[specta(optional)]
    pub patterns: Option<Vec<GamePatternPreset>>,
    /// A pattern of pawns and material the game must hold.
    #[serde(default)]
    #[specta(optional)]
    pub custom_pattern: Option<GamePattern>,
    /// Inclusive ECO range bounds, each a code such as "B20".
    #[serde(default)]
    #[specta(optional)]
    pub eco_from: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub eco_to: Option<String>,
    /// Words the game's annotator must contain, in any order and case.
    #[serde(default)]
    #[specta(optional)]
    pub annotator: Option<String>,
    /// A phrase one comment of the game must contain, in any case.
    #[serde(default)]
    #[specta(optional)]
    pub comment: Option<String>,
    /// The time controls a game must carry, by the site it was played on.
    #[serde(default)]
    #[specta(optional)]
    pub site_time_controls: Option<SiteTimeControls>,
    /// Sorted by date, round or ply count, games whose cell is blank come last in both
    /// directions, and equal games stay in ascending game-number order. Other sorts ignore it.
    #[serde(default)]
    #[specta(optional)]
    pub blanks_last: Option<bool>,
}

/// Verbatim `TimeControl` values to keep, by the site of the game: sites draw the line between
/// blitz and rapid differently, so one value can be wanted from one site and not from another.
/// The sites are those of the player statistics; "" also matches a missing value, and a site
/// without values keeps none of its games.
#[derive(Debug, Clone, Default, Deserialize, PartialEq, Eq, Hash, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SiteTimeControls {
    pub lichess: Vec<String>,
    pub chess_com: Vec<String>,
    pub other: Vec<String>,
}

/// The key of a game's site and time control, as `SiteTimeControls::keys` writes them. `NULL`,
/// so no match, for a site without a name, which the player statistics leave out too.
const SITE_TIME_CONTROL_KEY_SQL: &str = "(SELECT CASE \
     WHEN Sites.Name = 'Lichess' OR Sites.Name GLOB 'https://lichess.org/*' THEN 'lichess:' \
     WHEN Sites.Name = 'Chess.com' THEN 'chessCom:' \
     WHEN Sites.Name IS NOT NULL THEN 'other:' END \
     FROM Sites WHERE Sites.ID = Games.SiteID) || coalesce(Games.TimeControl, '')";

/// The condition `SiteTimeControls::keys` puts on a query over `Games`.
type SiteTimeControlFilter =
    SqlLiteral<Bool, UncheckedBind<SqlLiteral<Bool>, <String as AsExpression<Text>>::Expression>>;

/// Keeps the games whose site and time control are one of `keys`.
pub(super) fn site_time_control_filter(keys: String) -> SiteTimeControlFilter {
    diesel::dsl::sql::<Bool>(&format!(
        "({SITE_TIME_CONTROL_KEY_SQL} IN (SELECT value FROM json_each("
    ))
    .bind::<Text, _>(keys)
    .sql(")))")
}

impl SiteTimeControls {
    /// Checks the lists, then sorts and de-duplicates them, so equivalent filters share one
    /// collision lock and one cache entry of the position search.
    pub(super) fn normalize(&mut self) -> Result<(), Error> {
        for values in [&mut self.lichess, &mut self.chess_com, &mut self.other] {
            search::check_time_control_values(values)?;
            values.sort_unstable();
            values.dedup();
        }
        Ok(())
    }

    /// The wanted keys as a JSON array for `json_each`.
    pub(super) fn keys(&self) -> Result<String, Error> {
        let sites = [
            ("lichess", &self.lichess),
            ("chessCom", &self.chess_com),
            ("other", &self.other),
        ];
        let mut keys = Vec::new();
        for (site, values) in sites {
            search::check_time_control_values(values)?;
            keys.extend(values.iter().map(|value| format!("{site}:{value}")));
        }
        serde_json::to_string(&keys).map_err(|error| {
            Error::InvalidInput(format!("time controls cannot be encoded: {error}"))
        })
    }
}

impl From<GameListQuery> for GameQuery {
    fn from(query: GameListQuery) -> Self {
        Self {
            options: query.options,
            player1: query.player1,
            player2: query.player2,
            player_name: query.player_name,
            tournament_id: query.tournament_id,
            start_date: query.start_date,
            end_date: query.end_date,
            range1: query.range1,
            range2: query.range2,
            sides: query.sides,
            outcome: query.outcome,
            patterns: query.patterns,
            custom_pattern: query.custom_pattern,
            eco_from: query.eco_from,
            eco_to: query.eco_to,
            annotator: query.annotator,
            comment: query.comment,
            site_time_controls: query.site_time_controls,
            blanks_last: query.blanks_last,
            ..Self::default()
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize, PartialEq, Eq, Hash, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GameQuery {
    #[specta(optional)]
    pub options: Option<QueryOptions<GameSort>>,
    #[specta(optional)]
    pub player1: Option<i32>,
    #[specta(optional)]
    pub player2: Option<i32>,
    #[specta(optional)]
    pub player_name: Option<String>,
    #[specta(optional)]
    pub tournament_id: Option<i32>,
    #[specta(optional)]
    pub start_date: Option<String>,
    #[specta(optional)]
    pub end_date: Option<String>,
    #[specta(optional)]
    pub range1: Option<(i32, i32)>,
    #[specta(optional)]
    pub range2: Option<(i32, i32)>,
    #[specta(optional)]
    pub sides: Option<Sides>,
    #[specta(optional)]
    pub outcome: Option<String>,
    #[specta(optional)]
    pub position: Option<PositionQueryJs>,
    #[specta(optional)]
    pub wanted_result: Option<String>,
    /// Game list only: presets the game must all carry.
    #[specta(optional)]
    pub patterns: Option<Vec<GamePatternPreset>>,
    /// Game list only: a pattern the game must hold.
    #[specta(optional)]
    pub custom_pattern: Option<GamePattern>,
    /// Game list only: inclusive ECO range bounds.
    #[specta(optional)]
    pub eco_from: Option<String>,
    #[specta(optional)]
    pub eco_to: Option<String>,
    /// Game list only: words the annotator must contain.
    #[specta(optional)]
    pub annotator: Option<String>,
    /// Game list only: a phrase one comment must contain.
    #[specta(optional)]
    pub comment: Option<String>,
    /// The time controls a game must carry, by site. `None` applies no filter.
    #[specta(optional)]
    pub site_time_controls: Option<SiteTimeControls>,
    /// Game list only: see `GameListQuery::blanks_last`.
    #[specta(optional)]
    pub blanks_last: Option<bool>,
    /// Position search only: the time classes a game must count as (`db::time_class`); at
    /// least one. `None` applies no filter.
    #[specta(optional)]
    pub time_classes: Option<Vec<crate::coach::review_cache::ReviewTimeClass>>,
    #[specta(optional)]
    pub include_unknown_results: Option<bool>,
    #[specta(optional)]
    pub sample_order: Option<SampleOrder>,
    /// Internal row window `(limit, offset)` replacing the page fields. Never read from IPC.
    #[serde(skip)]
    #[specta(skip)]
    pub window: Option<(i64, i64)>,
    /// Internal game-number bound for primary-key seeks. Never read from IPC.
    #[serde(skip)]
    #[specta(skip)]
    pub id_bound: Option<GameIdBound>,
    /// Internal restriction to the games a user selected in the list. Never read from IPC.
    #[serde(skip)]
    #[specta(skip)]
    pub selected: Option<SelectedGames>,
}

/// The games a user selected in a game list: every result of its search but some, or a list.
#[derive(Debug, Clone, Deserialize, PartialEq, Eq, Hash, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum SelectedGames {
    All { except: Vec<i32> },
    Only { ids: Vec<i32> },
}

/// The most games a selection may name: the rows an "All" list loads (`ALL_RECORDS_MAX_ROWS`).
pub(crate) const MAX_SELECTION_IDS: usize = 10_000;

/// A selection in a game list: the list's search (its page fields are ignored) and the games.
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GameSelection {
    pub query: GameListQuery,
    pub games: SelectedGames,
}

impl GameSelection {
    /// The list's query restricted to the selected games, without a page.
    pub(super) fn into_query(self) -> Result<GameQuery, Error> {
        let named = match &self.games {
            SelectedGames::All { except } => except.len(),
            SelectedGames::Only { ids } => ids.len(),
        };
        if named > MAX_SELECTION_IDS {
            return Err(Error::ResourceLimit("too many selected games".into()));
        }
        let mut query: GameQuery = self.query.into();
        if let Some(options) = query.options.as_mut() {
            options.page = None;
            options.page_size = None;
            options.skip_count = true;
        }
        query.selected = Some(self.games);
        Ok(query)
    }
}

/// Keeps only games whose id lies strictly above or below the given id.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum GameIdBound {
    Above(i32),
    Below(i32),
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq, Hash, Type)]
#[serde(rename_all = "lowercase")]
pub enum SampleOrder {
    Elo,
    Date,
}

impl GameQuery {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn position(mut self, position: PositionQueryJs) -> Self {
        self.position = Some(position);
        self
    }
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct QueryResponse<T> {
    pub data: T,
    pub count: Option<i32>,
}

#[tauri::command]
#[specta::specta]
pub async fn get_games(
    file: DatabaseHandle,
    query: GameListQuery,
    ticket: Option<String>,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<QueryResponse<Vec<NormalizedGame>>, Error> {
    crate::wait_for_read_migration(
        &state,
        crate::infra::path_authority::FolderSwitchKind::Database,
        ticket.as_deref(),
        window.label(),
    )
    .await?;
    let operation = crate::native_read_operation(ticket, &window, &state, "get_games")?;
    let cancellation = operation.token();
    let authority = state.pgn_path_authority.clone();
    let repository = Arc::clone(&state.database_repository);
    crate::infra::operations::run_native_operation(operation, "get_games", async move {
        BLOCKING_GATEWAY
            .spawn_cancellable(cancellation, move |token| {
                get_games_blocking(&authority, &repository, file, query.into(), token)
            })
            .await
    })
    .await
}

/// The personal Coach's read-only look-ups (step 18, F): the same queries the Library runs, off
/// the Tokio workers through the blocking gateway, after any database folder switch, under the
/// caller's token (a per-call child token, so a deadline cancels one look-up, not the turn).
async fn run_coach_db_query<T: Send + 'static>(
    state: &AppState,
    cancellation: &CancellationToken,
    query: impl FnOnce(
            &crate::infra::path_authority::SharedPathAuthority,
            &Arc<DatabaseRepository>,
            &CancellationToken,
        ) -> Result<T, Error>
        + Send
        + 'static,
) -> Result<T, Error> {
    state
        .folder_switch
        .wait_for_migration(
            crate::infra::path_authority::FolderSwitchKind::Database,
            Some(cancellation),
        )
        .await?;
    let authority = state.pgn_path_authority.clone();
    let repository = Arc::clone(&state.database_repository);
    BLOCKING_GATEWAY
        .spawn_cancellable(cancellation.clone(), move |token| {
            query(&authority, &repository, token)
        })
        .await
}

/// Players whose name matches `name` (exactly, or containing it), most games first.
pub(crate) async fn coach_find_players(
    state: &AppState,
    file: DatabaseHandle,
    name: String,
    exact: bool,
    limit: i32,
    cancellation: &CancellationToken,
) -> Result<Vec<Player>, Error> {
    let query = PlayerQuery {
        options: QueryOptions {
            skip_count: true,
            page: Some(1),
            page_size: Some(limit.clamp(1, MAX_PAGE_SIZE)),
            sort: PlayerSort::Games,
            direction: SortDirection::Desc,
        },
        name: Some(name),
        name_match: Some(if exact {
            PlayerNameMatch::Exact
        } else {
            PlayerNameMatch::Contains
        }),
        range: None,
    };
    run_coach_db_query(state, cancellation, move |authority, repository, token| {
        get_players_blocking(authority, repository, file, query, token)
    })
    .await
    .map(|response| response.data)
}

/// Whether each of `files` resolves as a database to read, in order. A database that does not is
/// logged and answers `false`; the turn leaves it out (step 18, E).
pub(crate) async fn coach_readable_databases(
    state: &AppState,
    files: Vec<DatabaseHandle>,
    cancellation: &CancellationToken,
) -> Result<Vec<bool>, Error> {
    run_coach_db_query(state, cancellation, move |authority, _, token| {
        files
            .iter()
            .map(|file| {
                if token.is_cancelled() {
                    return Err(Error::Cancellation);
                }
                Ok(
                    match resolve_database(authority, file, PathOperation::DatabaseRead) {
                        Ok(_) => true,
                        Err(error) => {
                            log::warn!(
                                "coach: look-up database {} cannot be read and is left out: {}",
                                file.path_ref().id,
                                error.diagnostic()
                            );
                            false
                        }
                    },
                )
            })
            .collect()
    })
    .await
}

/// One player's games, as the game query asks for them.
pub(crate) async fn coach_player_games(
    state: &AppState,
    file: DatabaseHandle,
    query: GameQuery,
    cancellation: &CancellationToken,
) -> Result<Vec<NormalizedGame>, Error> {
    run_coach_db_query(state, cancellation, move |authority, repository, token| {
        get_games_blocking(authority, repository, file, query, token)
    })
    .await
    .map(|response| response.data)
}

/// One game of a database by its id.
pub(crate) async fn coach_read_game(
    state: &AppState,
    file: DatabaseHandle,
    game_id: i32,
    cancellation: &CancellationToken,
) -> Result<DbGameLookup, Error> {
    run_coach_db_query(state, cancellation, move |authority, repository, token| {
        get_db_game_blocking(authority, repository, file, game_id, None, token)
    })
    .await
}

/// The side a game's board opens from, as [`infer_game_orientation`] tells the renderer.
pub(crate) async fn coach_game_orientation(
    state: &AppState,
    file: DatabaseHandle,
    game_id: i32,
    cancellation: &CancellationToken,
) -> Result<Option<BoardOrientation>, Error> {
    run_coach_db_query(state, cancellation, move |authority, repository, token| {
        infer_game_orientation_blocking(authority, repository, file, game_id, token)
    })
    .await
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct GameSignature {
    pub white: Option<String>,
    pub black: Option<String>,
    pub event: Option<String>,
    pub site: Option<String>,
    pub date: Option<String>,
    pub round: Option<String>,
}

#[derive(Clone, Copy)]
pub(super) enum SignatureNormalization {
    Name,
    Date,
    Plain,
}

#[derive(Clone, Copy)]
pub(super) enum SignatureField {
    White,
    Black,
    Event,
    Site,
    Date,
    Round,
}

impl SignatureField {
    pub(super) const ALL: [Self; 6] = [
        Self::White,
        Self::Black,
        Self::Event,
        Self::Site,
        Self::Date,
        Self::Round,
    ];

    pub(super) fn column(self) -> (&'static str, SignatureNormalization) {
        match self {
            Self::White => ("w.Name", SignatureNormalization::Name),
            Self::Black => ("b.Name", SignatureNormalization::Name),
            Self::Event => ("e.Name", SignatureNormalization::Name),
            Self::Site => ("s.Name", SignatureNormalization::Name),
            Self::Date => ("g.Date", SignatureNormalization::Date),
            Self::Round => ("g.Round", SignatureNormalization::Plain),
        }
    }

    pub(super) fn normalize(self, value: &Option<String>) -> Option<String> {
        let (_, kind) = self.column();
        value
            .as_ref()
            .filter(|value| !kind.markers().any(|marker| marker == value.as_str()))
            .cloned()
    }

    pub(super) fn normalized_sql(self) -> String {
        let (column, kind) = self.column();
        kind.markers()
            .fold(column.to_owned(), |expression, marker| {
                format!("NULLIF({expression}, '{marker}')")
            })
    }
}

impl SignatureNormalization {
    pub(super) fn markers(self) -> impl Iterator<Item = &'static str> {
        GameSignature::ABSENT_MARKERS.into_iter().chain(match self {
            Self::Name => Some(GameSignature::ABSENT_NAME),
            Self::Date => Some(GameSignature::ABSENT_DATE),
            Self::Plain => None,
        })
    }
}

impl GameSignature {
    const ABSENT_MARKERS: [&'static str; 2] = ["", "?"];
    pub(super) const ABSENT_DATE: &'static str = "????.??.??";
    const ABSENT_NAME: &'static str = "Unknown";

    pub(super) fn normalized(&self) -> Self {
        Self {
            white: SignatureField::White.normalize(&self.white),
            black: SignatureField::Black.normalize(&self.black),
            event: SignatureField::Event.normalize(&self.event),
            site: SignatureField::Site.normalize(&self.site),
            date: SignatureField::Date.normalize(&self.date),
            round: SignatureField::Round.normalize(&self.round),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, Type)]
pub struct LinkedGameIdentity {
    pub locator: linked_collections::LinkedGameLocator,
    pub signature: GameSignature,
}

#[derive(Serialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DbGameLookup {
    Found { game: Box<NormalizedGame> },
    Missing,
}

#[tauri::command]
#[specta::specta]
pub async fn get_db_game(
    file: DatabaseHandle,
    game_id: i32,
    linked: Option<LinkedGameIdentity>,
    ticket: Option<String>,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<DbGameLookup, Error> {
    crate::wait_for_read_migration(
        &state,
        crate::infra::path_authority::FolderSwitchKind::Database,
        ticket.as_deref(),
        window.label(),
    )
    .await?;
    let operation = crate::native_read_operation(ticket, &window, &state, "get_db_game")?;
    let cancellation = operation.token();
    let authority = state.pgn_path_authority.clone();
    let repository = Arc::clone(&state.database_repository);
    crate::infra::operations::run_native_operation(operation, "get_db_game", async move {
        BLOCKING_GATEWAY
            .spawn_cancellable(cancellation, move |token| {
                get_db_game_blocking(
                    &authority,
                    &repository,
                    file,
                    game_id,
                    linked.as_ref(),
                    token,
                )
            })
            .await
    })
    .await
}

pub(super) fn get_db_game_blocking(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    repository: &DatabaseRepository,
    file: DatabaseHandle,
    game_id: i32,
    linked: Option<&LinkedGameIdentity>,
    cancellation: &CancellationToken,
) -> Result<DbGameLookup, Error> {
    cancellation_check(cancellation)?;
    let Some(mut connection) = open_existing_database(authority, repository, &file, cancellation)?
    else {
        return Ok(DbGameLookup::Missing);
    };
    connection.transaction::<_, Error, _>(|db| {
        let id = if let Some(identity) = linked {
            match linked_collections::recent_game_id(
                db,
                &file,
                authority,
                identity,
                game_id,
                cancellation,
            )? {
                Some(id) => id,
                None => return Ok(DbGameLookup::Missing),
            }
        } else {
            game_id
        };
        let rows = load_games(
            db,
            authority,
            &file,
            GameQuery::new(),
            Some(id),
            cancellation,
        )?;
        Ok(match rows.data.into_iter().next() {
            Some(game) => DbGameLookup::Found {
                game: Box::new(game),
            },
            None => DbGameLookup::Missing,
        })
    })
}

/// Opens the database for a read, or reports a definitive absence as `None`. Collections are
/// resolved first so a lost disposable cache can be rebuilt; ordinary databases still require an
/// existing file target before a connection opens.
pub(super) fn open_existing_database(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    repository: &DatabaseRepository,
    file: &DatabaseHandle,
    cancellation: &CancellationToken,
) -> Result<Option<repository::DatabaseConnection>, Error> {
    if !authority.with_mut(|authority| authority.has_persistent_id(&file.path_ref().id))? {
        return Ok(None);
    }
    let target = match resolve_database(authority, file, PathOperation::DatabaseRead) {
        Ok(target) => target,
        Err(error) if error.is_missing_entry() => return Ok(None),
        Err(error) => return Err(error),
    };
    match get_db_or_create(repository, &target, Some(cancellation), authority, file) {
        Ok(connection) => Ok(Some(connection)),
        Err(error) if error.is_missing_entry() => Ok(None),
        Err(error) => Err(error),
    }
}

/// 1-based place of a game in the game list `query` shows (its filters, sort and direction), or
/// in game-number order without a query; `None` when the game or the database no longer exists
/// or the query's filters exclude the game. The game list uses it to bring a game into view.
#[tauri::command]
#[specta::specta]
pub async fn get_game_position(
    file: DatabaseHandle,
    game_id: i32,
    query: Option<GameListQuery>,
    ticket: Option<String>,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<Option<u32>, Error> {
    crate::wait_for_read_migration(
        &state,
        crate::infra::path_authority::FolderSwitchKind::Database,
        ticket.as_deref(),
        window.label(),
    )
    .await?;
    let operation = crate::native_read_operation(ticket, &window, &state, "get_game_position")?;
    let cancellation = operation.token();
    let authority = state.pgn_path_authority.clone();
    let repository = Arc::clone(&state.database_repository);
    crate::infra::operations::run_native_operation(operation, "get_game_position", async move {
        BLOCKING_GATEWAY
            .spawn_cancellable(cancellation, move |token| {
                get_game_position_blocking(&authority, &repository, file, game_id, query, token)
            })
            .await
    })
    .await
}

pub(super) fn get_game_position_blocking(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    repository: &DatabaseRepository,
    file: DatabaseHandle,
    game_id: i32,
    query: Option<GameListQuery>,
    cancellation: &CancellationToken,
) -> Result<Option<u32>, Error> {
    cancellation_check(cancellation)?;
    let Some(mut connection) = open_existing_database(authority, repository, &file, cancellation)?
    else {
        return Ok(None);
    };
    let query = match query {
        Some(query) => GameQuery::from(query),
        None => GameQuery {
            options: Some(QueryOptions {
                sort: GameSort::Id,
                direction: SortDirection::Asc,
                ..QueryOptions::default()
            }),
            ..GameQuery::default()
        },
    };
    // The membership check and the count or walk share one read transaction, so a game deleted
    // concurrently cannot be reported with a stale position.
    game_list_position(
        &mut connection,
        authority,
        &file,
        query,
        game_id,
        cancellation,
    )
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "lowercase")]
pub enum AdjacentDirection {
    Next,
    Previous,
}

#[derive(Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AdjacentGame {
    pub game: NormalizedGame,
    /// 0-based position in the snapshot's list order, or `None` when it is no longer known.
    pub position: Option<u32>,
    /// The list order no longer applies and stepping continues in ascending game-number order:
    /// the database changed under a non-id snapshot, a step left its count, or the tab has no
    /// sorted list. An id-sorted snapshot keeps its own order and reports `false`.
    pub by_game_number: bool,
}

/// What `get_adjacent_game` steps from: the list snapshot a game tab was opened with.
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AdjacentGameRequest {
    pub query: GameListQuery,
    pub game_id: i32,
    /// 0-based position of the game in the snapshot's list, if known.
    pub position: Option<u32>,
    /// The snapshot's result count, never a live recount.
    pub count: Option<u32>,
    pub direction: AdjacentDirection,
}

/// The next or previous game of the list a game was opened from.
#[tauri::command]
#[specta::specta]
pub async fn get_adjacent_game(
    file: DatabaseHandle,
    request: AdjacentGameRequest,
    ticket: Option<String>,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<Option<AdjacentGame>, Error> {
    crate::wait_for_read_migration(
        &state,
        crate::infra::path_authority::FolderSwitchKind::Database,
        ticket.as_deref(),
        window.label(),
    )
    .await?;
    let operation = crate::native_read_operation(ticket, &window, &state, "get_adjacent_game")?;
    let cancellation = operation.token();
    let authority = state.pgn_path_authority.clone();
    let repository = Arc::clone(&state.database_repository);
    crate::infra::operations::run_native_operation(operation, "get_adjacent_game", async move {
        BLOCKING_GATEWAY
            .spawn_cancellable(cancellation, move |token| {
                get_adjacent_game_blocking(&authority, &repository, file, request, token)
            })
            .await
    })
    .await
}

/// The candidate position one step away, kept only while it stays inside the snapshot's list.
fn stepped_position(
    position: u32,
    count: Option<u32>,
    direction: AdjacentDirection,
) -> Option<u32> {
    let stepped = match direction {
        AdjacentDirection::Next => position.checked_add(1)?,
        AdjacentDirection::Previous => position.checked_sub(1)?,
    };
    count.filter(|count| stepped < *count).map(|_| stepped)
}

pub(super) fn get_adjacent_game_blocking(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    repository: &DatabaseRepository,
    file: DatabaseHandle,
    request: AdjacentGameRequest,
    cancellation: &CancellationToken,
) -> Result<Option<AdjacentGame>, Error> {
    cancellation_check(cancellation)?;
    // A missing database is a failure, not the end of the list.
    let Some(mut connection) = open_existing_database(authority, repository, &file, cancellation)?
    else {
        return Err(
            Error::from(std::io::Error::from(std::io::ErrorKind::NotFound)).label_root_failure(),
        );
    };
    let AdjacentGameRequest {
        query,
        game_id,
        position,
        count,
        direction,
    } = request;
    let query: GameQuery = query.into();
    let options = query.options.clone().unwrap_or_default();
    let list_options = QueryOptions {
        skip_count: true,
        page: None,
        page_size: None,
        ..options.clone()
    };
    // Primary-key seek: the first game above or below `game_id` in id order, with the filters.
    let seek =
        |db: &mut SqliteConnection, ascending: bool| -> Result<Option<NormalizedGame>, Error> {
            let mut seek_query = query.clone();
            seek_query.options = Some(QueryOptions {
                sort: GameSort::Id,
                direction: if ascending {
                    SortDirection::Asc
                } else {
                    SortDirection::Desc
                },
                ..list_options.clone()
            });
            seek_query.window = Some((1, 0));
            seek_query.id_bound = Some(if ascending {
                GameIdBound::Above(game_id)
            } else {
                GameIdBound::Below(game_id)
            });
            Ok(
                load_games(db, authority, &file, seek_query, None, cancellation)?
                    .data
                    .into_iter()
                    .next(),
            )
        };
    let forward = direction == AdjacentDirection::Next;
    let id_sorted = query
        .options
        .as_ref()
        .is_some_and(|options| options.sort == GameSort::Id);
    // Whether a primary-key seek of an id-sorted snapshot runs upwards, in that snapshot's direction.
    let id_ascending =
        |options: &QueryOptions<GameSort>| forward == (options.direction == SortDirection::Asc);
    connection.transaction::<_, Error, _>(|db| {
        let Some(position) = position else {
            let ascending = match &query.options {
                Some(options) if id_sorted => id_ascending(options),
                _ => forward,
            };
            return Ok(seek(db, ascending)?.map(|game| AdjacentGame {
                game,
                position: None,
                by_game_number: !id_sorted,
            }));
        };
        if id_sorted {
            return Ok(seek(db, id_ascending(&options))?.map(|game| AdjacentGame {
                game,
                position: stepped_position(position, count, direction),
                by_game_number: false,
            }));
        }
        let start = position.saturating_sub(1);
        let limit = if position == 0 { 2 } else { 3 };
        let mut window_query = query.clone();
        window_query.options = Some(list_options.clone());
        window_query.window = Some((limit, i64::from(start)));
        let rows = load_games(db, authority, &file, window_query, None, cancellation)?.data;
        let current = (position - start) as usize;
        if rows.get(current).map(|game| game.id) == Some(game_id) {
            let neighbour = match direction {
                AdjacentDirection::Next => rows.into_iter().nth(current + 1),
                AdjacentDirection::Previous => current
                    .checked_sub(1)
                    .and_then(|index| rows.into_iter().nth(index)),
            };
            return Ok(neighbour.map(|game| {
                // Past the snapshot's end its list order is no longer known: continue by number.
                let position = stepped_position(position, count, direction);
                AdjacentGame {
                    game,
                    by_game_number: position.is_none(),
                    position,
                }
            }));
        }
        // The list changed under the snapshot: continue in game-number order.
        Ok(seek(db, forward)?.map(|game| AdjacentGame {
            game,
            position: None,
            by_game_number: true,
        }))
    })
}

pub(super) type EloBandExpr<QS> =
    Box<dyn BoxableExpression<QS, Sqlite, SqlType = Nullable<diesel::sql_types::Bool>>>;

/// `col BETWEEN lo AND hi`, treating SQL NULL as unrated 0. The column is
/// compared directly so `games_white_elo_idx` / `games_black_elo_idx` stay
/// usable; `OR col IS NULL` is emitted only when the band contains 0.
pub(super) fn elo_band<C, QS>(col: C, (lo, hi): (i32, i32)) -> EloBandExpr<QS>
where
    C: diesel::expression::Expression<SqlType = Nullable<Integer>>
        + SelectableExpression<QS>
        + QueryFragment<Sqlite>
        + ValidGrouping<(), IsAggregate = diesel::expression::is_aggregate::No>
        + Copy
        + Send
        + 'static,
    QS: 'static,
{
    let band = col.between(lo, hi);
    if lo <= 0 && 0 <= hi {
        Box::new(band.or(col.is_null()))
    } else {
        Box::new(band)
    }
}

/// The rating bands of a list whose player and opponent may have either colour: each band applies
/// to the side its player has, so a chosen player or opponent decides which side that is.
pub(super) fn sides_any_elo_band_predicate<QS>(
    player1: Option<i32>,
    player2: Option<i32>,
    range1: Option<(i32, i32)>,
    range2: Option<(i32, i32)>,
) -> Option<EloBandExpr<QS>>
where
    QS: 'static,
    games::white_id: SelectableExpression<QS>,
    games::black_id: SelectableExpression<QS>,
    games::white_elo: SelectableExpression<QS>,
    games::black_elo: SelectableExpression<QS>,
{
    if range1.is_none() && range2.is_none() {
        return None;
    }

    // The bands when the player has White, and when the player has Black.
    let mut bands_if_white: Vec<EloBandExpr<QS>> = Vec::new();
    let mut bands_if_black: Vec<EloBandExpr<QS>> = Vec::new();
    if let Some(range) = range1 {
        bands_if_white.push(elo_band(games::white_elo, range));
        bands_if_black.push(elo_band(games::black_elo, range));
    }
    if let Some(range) = range2 {
        bands_if_white.push(elo_band(games::black_elo, range));
        bands_if_black.push(elo_band(games::white_elo, range));
    }
    let conjunction = |bands: Vec<EloBandExpr<QS>>| {
        bands
            .into_iter()
            .reduce(|acc, band| Box::new(acc.and(band)) as EloBandExpr<QS>)
    };
    let mut white_as_player = conjunction(bands_if_white)?;
    let mut black_as_player = conjunction(bands_if_black)?;
    if let Some(id) = player1 {
        white_as_player = Box::new(white_as_player.and(games::white_id.eq(id)));
        black_as_player = Box::new(black_as_player.and(games::black_id.eq(id)));
    }
    if let Some(id) = player2 {
        white_as_player = Box::new(white_as_player.and(games::black_id.eq(id)));
        black_as_player = Box::new(black_as_player.and(games::white_id.eq(id)));
    }
    Some(Box::new(white_as_player.or(black_as_player)))
}

pub(super) fn get_games_blocking(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    repository: &DatabaseRepository,
    file: DatabaseHandle,
    query: GameQuery,
    cancellation: &CancellationToken,
) -> Result<QueryResponse<Vec<NormalizedGame>>, Error> {
    cancellation_check(cancellation)?;
    let target = resolve_database(authority, &file, PathOperation::DatabaseRead)?;

    let mut database_connection =
        get_db_or_create(repository, &target, Some(cancellation), authority, &file)?;
    let db = &mut *database_connection;
    load_games(db, authority, &file, query, None, cancellation)
}

// Read only by the Unix-gated `db::tests`.
#[cfg(all(test, unix))]
thread_local! {
    /// The last game page query `load_games` built on this thread, so tests can check its plan.
    static LAST_GAME_PAGE_SQL: std::cell::RefCell<Option<String>> = const { std::cell::RefCell::new(None) };
}

#[cfg(all(test, unix))]
pub(super) fn take_last_game_page_sql() -> Option<String> {
    LAST_GAME_PAGE_SQL.with(|last| last.borrow_mut().take())
}

/// The game index a name sort can walk in name order, joined from its name table.
pub(super) fn name_sort_index(sort: &GameSort) -> Option<&'static str> {
    match sort {
        GameSort::White => Some("games_white_idx"),
        GameSort::Black => Some("games_black_idx"),
        GameSort::Event => Some("games_event_idx"),
        GameSort::Site => Some("games_site_idx"),
        _ => None,
    }
}

/// Whether a filter fixes the sorted key, which puts every match at one name, where a walk
/// would pass every game sorted before it.
pub(super) fn pins_sorted_key(sort: &GameSort, query: &GameQuery) -> bool {
    match (sort, &query.sides) {
        (GameSort::White, Some(Sides::WhiteBlack)) => query.player1.is_some(),
        (GameSort::White, Some(Sides::BlackWhite)) => query.player2.is_some(),
        (GameSort::Black, Some(Sides::WhiteBlack)) => query.player2.is_some(),
        (GameSort::Black, Some(Sides::BlackWhite)) => query.player1.is_some(),
        (GameSort::Event, _) => query.tournament_id.is_some(),
        _ => false,
    }
}

/// Measured on 12.4M games: sorting all matches costs 0.8 µs (0.7M date-window matches) to
/// 2.8 µs (every game) per match, while walking a name index costs about 4 µs per game it
/// passes. The walk passes roughly `(offset + limit) * games / matches` games before it fills
/// the page and assumes matches spread over the names. A wrong walk costs far more than a wrong
/// sort, so the ratio takes the cheapest measured sort.
const NAME_INDEX_WALK_COST_RATIO: f64 = 5.0;

/// Whether walking the name index beats sorting every match for this page. Without a page
/// limit or without the index, the sort always runs.
pub(super) fn name_index_walk_is_cheaper(
    db: &mut SqliteConnection,
    index: &str,
    matches: i64,
    limit: Option<i64>,
    offset: Option<i64>,
    cancellation: &CancellationToken,
) -> Result<bool, Error> {
    #[derive(QueryableByName)]
    struct WalkInputs {
        #[diesel(sql_type = diesel::sql_types::BigInt)]
        indexed: i64,
        #[diesel(sql_type = diesel::sql_types::BigInt)]
        games: i64,
    }
    let Some(limit) = limit else {
        return Ok(false);
    };
    if matches == 0 {
        return Ok(false);
    }
    let inputs = sqlite_cancellation::with_sqlite_cancellation(cancellation, || {
        diesel::sql_query(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?)
                 AS indexed,
             COALESCE((SELECT MAX(ID) FROM Games), 0) AS games",
        )
        .bind::<Text, _>(index)
        .get_result::<WalkInputs>(db)
    })?;
    if inputs.indexed == 0 {
        return Ok(false);
    }
    let passed = (offset.unwrap_or(0) + limit) as f64 * inputs.games as f64 / matches as f64;
    Ok(passed * NAME_INDEX_WALK_COST_RATIO < matches as f64)
}

pub(super) fn load_games(
    db: &mut SqliteConnection,
    authority: &crate::infra::path_authority::SharedPathAuthority,
    file: &DatabaseHandle,
    query: GameQuery,
    game_id: Option<i32>,
    cancellation: &CancellationToken,
) -> Result<QueryResponse<Vec<NormalizedGame>>, Error> {
    match game_list(
        db,
        authority,
        file,
        query,
        game_id,
        GameListOutput::Page,
        cancellation,
    )? {
        GameListResult::Page(page) => Ok(page),
        _ => Err(Error::Conflict(MISMATCHED_GAME_LIST_READ.into())),
    }
}

/// `game_list` answers in the shape it was asked for; the other shape is an internal error.
const MISMATCHED_GAME_LIST_READ: &str = "game list read answered in the wrong shape";

/// Rows checked between cancellation checks while walking a sorted game list.
const POSITION_WALK_CANCELLATION_INTERVAL: usize = 1024;

/// How long a position walk may run before it answers that the place is unknown (d-20261206-01).
const POSITION_WALK_BUDGET: std::time::Duration = std::time::Duration::from_secs(2);

#[cfg(test)]
thread_local! {
    /// A shorter walk budget for this thread's position requests, so a test can pass it.
    pub(super) static POSITION_WALK_BUDGET_OVERRIDE: std::cell::Cell<Option<std::time::Duration>> =
        const { std::cell::Cell::new(None) };
}

fn position_walk_budget() -> std::time::Duration {
    #[cfg(test)]
    if let Some(budget) = POSITION_WALK_BUDGET_OVERRIDE.with(std::cell::Cell::get) {
        return budget;
    }
    POSITION_WALK_BUDGET
}

/// 1-based place of `target` in the game list `query` shows (its filters, sort, direction and
/// tie-break), or `None` when the filters exclude it. Walks the same ordered query as a page.
pub(super) fn game_list_position(
    db: &mut SqliteConnection,
    authority: &crate::infra::path_authority::SharedPathAuthority,
    file: &DatabaseHandle,
    query: GameQuery,
    target: i32,
    cancellation: &CancellationToken,
) -> Result<Option<u32>, Error> {
    match game_list(
        db,
        authority,
        file,
        query,
        None,
        GameListOutput::Position(target),
        cancellation,
    )? {
        GameListResult::Position(position) => Ok(position),
        _ => Err(Error::Conflict(MISMATCHED_GAME_LIST_READ.into())),
    }
}

/// Every game `query` lists, as IDs in the list's order (its filters, sort, direction and
/// tie-break), without a page.
pub(super) fn game_list_ids(
    db: &mut SqliteConnection,
    authority: &crate::infra::path_authority::SharedPathAuthority,
    file: &DatabaseHandle,
    query: GameQuery,
    cancellation: &CancellationToken,
) -> Result<Vec<i32>, Error> {
    match game_list(
        db,
        authority,
        file,
        query,
        None,
        GameListOutput::Ids,
        cancellation,
    )? {
        GameListResult::Ids(ids) => Ok(ids),
        _ => Err(Error::Conflict(MISMATCHED_GAME_LIST_READ.into())),
    }
}

#[derive(Clone, Copy)]
enum GameListOutput {
    Page,
    Position(i32),
    Ids,
}

enum GameListResult {
    Page(QueryResponse<Vec<NormalizedGame>>),
    Position(Option<u32>),
    Ids(Vec<i32>),
}

/// The filters of a game list on the games' content, checked: the preset mask, the custom pattern
/// as the JSON the SQL function reads, the ECO bounds, the annotator's LIKE patterns, the comment
/// needle and the JSON keys of the wanted time controls.
struct ContentFilters {
    preset_mask: Option<i64>,
    custom_spec: Option<String>,
    eco_from: Option<String>,
    eco_to: Option<String>,
    annotator: Vec<String>,
    comment: Option<String>,
    site_time_controls: Option<String>,
}

/// The renderer's `MAX_VIEW_TEXT`, so a filter it can store is one this list accepts.
const MAX_TEXT_FILTER_CHARS: usize = 200;

fn is_eco_code(code: &str) -> bool {
    let bytes = code.as_bytes();
    bytes.len() == 3
        && (b'A'..=b'E').contains(&bytes[0])
        && bytes[1].is_ascii_digit()
        && bytes[2].is_ascii_digit()
}

fn content_filters(query: &GameQuery) -> Result<ContentFilters, Error> {
    let preset_mask = match &query.patterns {
        None => None,
        Some(presets) => {
            if presets.len() > GamePatternPreset::ALL.len() {
                return Err(Error::InvalidInput("too many pattern presets".into()));
            }
            let mask = game_patterns::preset_mask(presets);
            (mask != 0).then_some(mask)
        }
    };
    let custom_spec = match &query.custom_pattern {
        None => None,
        Some(pattern) => {
            pattern.compile()?;
            Some(serde_json::to_string(pattern).map_err(|error| {
                Error::InvalidInput(format!("game pattern cannot be encoded: {error}"))
            })?)
        }
    };
    for bound in [&query.eco_from, &query.eco_to].into_iter().flatten() {
        if !is_eco_code(bound) {
            return Err(Error::InvalidInput(format!("{bound:?} is not an ECO code")));
        }
    }
    if let (Some(from), Some(to)) = (&query.eco_from, &query.eco_to) {
        if from > to {
            return Err(Error::InvalidInput(
                "the ECO range ends before it starts".into(),
            ));
        }
    }
    for text in [&query.annotator, &query.comment].into_iter().flatten() {
        if text.chars().nth(MAX_TEXT_FILTER_CHARS).is_some() {
            return Err(Error::InvalidInput(format!(
                "a text filter must contain at most {MAX_TEXT_FILTER_CHARS} characters"
            )));
        }
    }
    Ok(ContentFilters {
        preset_mask,
        custom_spec,
        eco_from: query.eco_from.clone(),
        eco_to: query.eco_to.clone(),
        annotator: query
            .annotator
            .iter()
            .flat_map(|text| name_words(text))
            .map(|word| like_contains_pattern(&name_identity::normalize_name(word)))
            .collect(),
        comment: query
            .comment
            .as_deref()
            .and_then(game_comments::comment_needle),
        site_time_controls: query
            .site_time_controls
            .as_ref()
            .map(SiteTimeControls::keys)
            .transpose()?,
    })
}

/// The one definition of the game list's filters, joins and order, read as a page, walked for
/// one game's place, or read whole as the ordered game IDs (a selection, a renumber).
fn game_list(
    db: &mut SqliteConnection,
    authority: &crate::infra::path_authority::SharedPathAuthority,
    file: &DatabaseHandle,
    query: GameQuery,
    game_id: Option<i32>,
    output: GameListOutput,
    cancellation: &CancellationToken,
) -> Result<GameListResult, Error> {
    let position_of = match output {
        GameListOutput::Position(target) => Some(target),
        GameListOutput::Page | GameListOutput::Ids => None,
    };
    let all_ids = matches!(output, GameListOutput::Ids);
    let content_filters = content_filters(&query)?;
    db.transaction::<_, Error, _>(|db| {
        let query_options = query.options.clone().unwrap_or_default();
        let player_words = query
            .player_name
            .as_deref()
            .map(bounded_player_name_words)
            .transpose()?;

        // The count, the page and the position share one filter set.
        macro_rules! filter_games {
            ($games:expr) => {{
                let mut filtered = $games;
                if let Some(id) = game_id {
                    filtered = filtered.filter(games::id.eq(id));
                }
                match &query.selected {
                    Some(SelectedGames::Only { ids }) => {
                        filtered = filtered.filter(games::id.eq_any(ids.clone()))
                    }
                    Some(SelectedGames::All { except }) if !except.is_empty() => {
                        filtered = filtered.filter(games::id.ne_all(except.clone()))
                    }
                    _ => {}
                }
                match query.id_bound {
                    Some(GameIdBound::Above(id)) => filtered = filtered.filter(games::id.gt(id)),
                    Some(GameIdBound::Below(id)) => filtered = filtered.filter(games::id.lt(id)),
                    None => {}
                }
                for word in player_words.iter().flatten() {
                    let matching_players =
                        players::table.filter(word.filter()).select(players::id);
                    filtered = filtered.filter(
                        games::white_id
                            .eq_any(matching_players.clone())
                            .or(games::black_id.eq_any(matching_players)),
                    );
                }
                if let Some(outcome) = &query.outcome {
                    filtered = filtered.filter(games::result.eq(outcome.clone()));
                }
                if let Some(start_date) = &query.start_date {
                    filtered = filtered
                        .filter(search::date_interval_endpoint_sql(false).ge(start_date.clone()));
                }
                if let Some(end_date) = &query.end_date {
                    filtered = filtered
                        .filter(search::date_interval_endpoint_sql(true).le(end_date.clone()));
                }
                if let Some(tournament_id) = query.tournament_id {
                    filtered = filtered.filter(games::event_id.eq(tournament_id));
                }
                match query.sides {
                    Some(Sides::BlackWhite) => {
                        if let Some(player1) = query.player1 {
                            filtered = filtered.filter(games::black_id.eq(player1));
                        }
                        if let Some(player2) = query.player2 {
                            filtered = filtered.filter(games::white_id.eq(player2));
                        }
                        if let Some(range1) = query.range1 {
                            filtered = filtered.filter(elo_band(games::black_elo, range1));
                        }
                        if let Some(range2) = query.range2 {
                            filtered = filtered.filter(elo_band(games::white_elo, range2));
                        }
                    }
                    Some(Sides::WhiteBlack) => {
                        if let Some(player1) = query.player1 {
                            filtered = filtered.filter(games::white_id.eq(player1));
                        }
                        if let Some(player2) = query.player2 {
                            filtered = filtered.filter(games::black_id.eq(player2));
                        }
                        if let Some(range1) = query.range1 {
                            filtered = filtered.filter(elo_band(games::white_elo, range1));
                        }
                        if let Some(range2) = query.range2 {
                            filtered = filtered.filter(elo_band(games::black_elo, range2));
                        }
                    }
                    Some(Sides::Any) => {
                        if let Some(player1) = query.player1 {
                            filtered = filtered.filter(
                                games::white_id.eq(player1).or(games::black_id.eq(player1)),
                            );
                        }
                        if let Some(player2) = query.player2 {
                            filtered = filtered.filter(
                                games::white_id.eq(player2).or(games::black_id.eq(player2)),
                            );
                        }
                        if let Some(predicate) = sides_any_elo_band_predicate(
                            query.player1,
                            query.player2,
                            query.range1,
                            query.range2,
                        ) {
                            filtered = filtered.filter(predicate);
                        }
                    }
                    None => {}
                }
                for (bound, comparison) in [
                    (&content_filters.eco_from, ">="),
                    (&content_filters.eco_to, "<="),
                ] {
                    if let Some(bound) = bound {
                        filtered = filtered.filter(
                            diesel::dsl::sql::<diesel::sql_types::Bool>(&format!(
                                "(Games.ECO GLOB '[A-E][0-9][0-9]*' AND substr(Games.ECO, 1, 3) {comparison} "
                            ))
                            .bind::<Text, _>(bound.clone())
                            .sql(")"),
                        );
                    }
                }
                // The index holds only the games that name an annotator.
                if !content_filters.annotator.is_empty() {
                    filtered = filtered.filter(games::annotator.is_not_null());
                }
                for pattern in &content_filters.annotator {
                    filtered = filtered.filter(
                        name_identity::normalized_name(games::annotator)
                            .like(pattern.clone())
                            .escape('\\'),
                    );
                }
                if let Some(keys) = &content_filters.site_time_controls {
                    filtered = filtered.filter(site_time_control_filter(keys.clone()));
                }
                // The conditions that read the moves come last, after every cheap one.
                if let Some(needle) = &content_filters.comment {
                    filtered = filtered.filter(
                        diesel::dsl::sql::<diesel::sql_types::Bool>(
                            "game_has_comment(Games.Moves, ",
                        )
                        .bind::<Text, _>(needle.clone())
                        .sql(")"),
                    );
                }
                if let Some(mask) = content_filters.preset_mask {
                    filtered = filtered.filter(diesel::dsl::sql::<diesel::sql_types::Bool>(
                        &game_patterns::presets_condition(mask),
                    ));
                }
                if let Some(spec) = &content_filters.custom_spec {
                    filtered = filtered.filter(
                        diesel::dsl::sql::<diesel::sql_types::Bool>(
                            "game_matches_pattern(Games.FEN, Games.Moves, ",
                        )
                        .bind::<Text, _>(spec.clone())
                        .sql(")"),
                    );
                }
                filtered
            }};
        }

        // A game the filters exclude, or that no longer exists, has no place: a primary-key
        // lookup answers that before any count or walk.
        if let Some(target) = position_of {
            let listed = sqlite_cancellation::with_sqlite_cancellation(cancellation, || {
                filter_games!(games::table.into_boxed())
                    .filter(games::id.eq(target))
                    .select(diesel::dsl::count(games::id))
                    .first::<i64>(db)
            })? > 0;
            if !listed {
                return Ok(GameListResult::Position(None));
            }
        }
        // In game-number order a game's place is a primary-key count of the matches before it
        // (d-20261130-58), with no join and no sort.
        if let (Some(target), GameSort::Id) = (position_of, &query_options.sort) {
            let before =
                sqlite_cancellation::with_sqlite_cancellation(
                    cancellation,
                    || match query_options.direction {
                        SortDirection::Asc => filter_games!(games::table.into_boxed())
                            .filter(games::id.lt(target))
                            .select(diesel::dsl::count(games::id))
                            .first::<i64>(db),
                        SortDirection::Desc => filter_games!(games::table.into_boxed())
                            .filter(games::id.gt(target))
                            .select(diesel::dsl::count(games::id))
                            .first::<i64>(db),
                    },
                )?;
            return Ok(GameListResult::Position(u32::try_from(before + 1).ok()));
        }
        // A position walk and an ID read take the whole ordered list: no page and no count.
        let (limit, offset) = match (position_of, query.window) {
            (Some(_), _) => (None, None),
            (None, _) if all_ids => (None, None),
            (None, Some((limit, offset))) => (Some(limit), Some(offset)),
            (None, None) => pagination_limit_offset(query_options.page, query_options.page_size)?,
        };
        let name_index = name_sort_index(&query_options.sort);
        // A name sort needs the match count to choose its plan, even when the caller skips it.
        let matches = if position_of.is_none()
            && !all_ids
            && (!query_options.skip_count || name_index.is_some())
        {
            let count_query = filter_games!(games::table.into_boxed());
            Some(sqlite_cancellation::with_sqlite_cancellation(
                cancellation,
                || {
                    count_query
                        .select(diesel::dsl::count(games::id))
                        .first::<i64>(db)
                },
            )?)
        } else {
            None
        };
        let walk_name_index = match (name_index, matches) {
            (Some(index), Some(matches)) if !pins_sorted_key(&query_options.sort, &query) => {
                name_index_walk_is_cheaper(db, index, matches, limit, offset, cancellation)?
            }
            _ => false,
        };
        // A unary plus on the name table's key stops SQLite from looking that row up per game,
        // so it walks the name index in order and stops after the page instead of sorting every
        // match. Only the joined table of the requested sort gets it.
        let join_key = |sort: GameSort, key: &str| {
            let walk = walk_name_index && query_options.sort == sort;
            diesel::dsl::sql::<Integer>(&format!("{}{key}", if walk { "+" } else { "" }))
        };

        let (white_players, black_players) = diesel::alias!(players as white, players as black);
        let mut sql_query = filter_games!(games::table
            .inner_join(white_players.on(games::white_id.eq(join_key(GameSort::White, "white.ID"))))
            .inner_join(black_players.on(games::black_id.eq(join_key(GameSort::Black, "black.ID"))))
            .inner_join(
                events::table.on(games::event_id.eq(join_key(GameSort::Event, "Events.ID")))
            )
            .inner_join(sites::table.on(games::site_id.eq(join_key(GameSort::Site, "Sites.ID"))))
            .into_boxed());
        if let Some(limit) = limit {
            sql_query = sql_query.limit(limit);
        }
        if let Some(offset) = offset {
            sql_query = sql_query.offset(offset);
        }

        // Order by the requested key(s), then the game ID in the same direction so pages
        // partition ties deterministically and index walks match plain sorts.
        macro_rules! order_by_then_id {
            ($($column:expr),+) => {
                match query_options.direction {
                    SortDirection::Asc => sql_query.order(($($column.asc(),)+ games::id.asc())),
                    SortDirection::Desc => sql_query.order(($($column.desc(),)+ games::id.desc())),
                }
            };
        }
        let date_key = pgn_date::sort_key_sql("Games.Date");
        let date_sort_key = || diesel::dsl::sql::<Nullable<Text>>(&date_key);
        // The key of a sort that can put blank cells last, NULL where the cell is blank.
        let blank_as_null = if query.blanks_last == Some(true) {
            match query_options.sort {
                GameSort::Date => Some(date_key.as_str()),
                GameSort::Round => Some("NULLIF(NULLIF(Games.Round, ''), '?')"),
                GameSort::PlyCount => Some("Games.PlyCount"),
                _ => None,
            }
        } else {
            None
        };
        sql_query = if let Some(key) = blank_as_null {
            let direction = match query_options.direction {
                SortDirection::Asc => "ASC",
                SortDirection::Desc => "DESC",
            };
            sql_query.order((
                diesel::dsl::sql::<Nullable<Text>>(&format!("{key} {direction} NULLS LAST")),
                games::id.asc(),
            ))
        } else {
            match query_options.sort {
                GameSort::Id => match query_options.direction {
                    SortDirection::Asc => sql_query.order(games::id.asc()),
                    SortDirection::Desc => sql_query.order(games::id.desc()),
                },
                // A date that is no date (`NaN-NaN-NaN`, `????.??.??`) follows every dated game
                // descending and leads ascending. The key is `games_date_sort_idx`'s expression, so
                // pages walk that index on a large database.
                GameSort::Date => order_by_then_id!(date_sort_key(), games::time),
                // This sort is always newest first, independently of the legacy direction option: the
                // Date sort descending.
                GameSort::Newest => sql_query.order((
                    date_sort_key().desc(),
                    games::time.desc(),
                    games::id.desc(),
                )),
                GameSort::WhiteElo => order_by_then_id!(games::white_elo),
                GameSort::BlackElo => order_by_then_id!(games::black_elo),
                GameSort::PlyCount => order_by_then_id!(games::ply_count),
                // games_result_idx already holds (Result, ID) in order.
                GameSort::Result => order_by_then_id!(games::result),
                GameSort::White => order_by_then_id!(
                    white_players.field(players::name),
                    white_players.field(players::id)
                ),
                GameSort::Black => order_by_then_id!(
                    black_players.field(players::name),
                    black_players.field(players::id)
                ),
                GameSort::Event => order_by_then_id!(events::name, events::year, events::id),
                GameSort::Site => order_by_then_id!(sites::name, sites::id),
                GameSort::Round => order_by_then_id!(games::round),
                // By length; controls of one length (3+3 and 5+0) stay in groups by their tag.
                GameSort::TimeControl => order_by_then_id!(
                    time_class::time_control_seconds(games::time_control),
                    games::time_control
                ),
            }
        };
        if let Some(target) = position_of {
            // Any other sort walks the ordered list. On a very large database that can take
            // minutes (d-20261206-01), so the walk gives up after its budget and answers that the
            // place is unknown; a cancellation stays a cancellation.
            let deadline = std::time::Instant::now() + position_walk_budget();
            let walk = sql_query.select(games::id);
            let walked = sqlite_cancellation::with_sqlite_cancellation_until(
                cancellation,
                Some(deadline),
                || {
                    let ids = walk.load_iter::<i32, DefaultLoadingMode>(db)?;
                    for (index, id) in ids.enumerate() {
                        if index % POSITION_WALK_CANCELLATION_INTERVAL == 0 {
                            cancellation_check(cancellation)?;
                            if std::time::Instant::now() >= deadline {
                                return Err(Error::Cancellation);
                            }
                        }
                        if id? == target {
                            return Ok::<_, Error>(u32::try_from(index + 1).ok());
                        }
                    }
                    Ok(None)
                },
            );
            return match walked {
                Err(Error::Cancellation) if !cancellation.is_cancelled() => {
                    Ok(GameListResult::Position(None))
                }
                walked => walked.map(GameListResult::Position),
            };
        }
        if all_ids {
            let ordered = sql_query.select(games::id);
            return sqlite_cancellation::with_sqlite_cancellation(cancellation, || {
                let mut ids = Vec::new();
                for (index, id) in ordered
                    .load_iter::<i32, DefaultLoadingMode>(db)?
                    .enumerate()
                {
                    if index % POSITION_WALK_CANCELLATION_INTERVAL == 0 {
                        cancellation_check(cancellation)?;
                    }
                    ids.push(id?);
                }
                Ok::<_, Error>(GameListResult::Ids(ids))
            });
        }
        let count = matches.filter(|_| !query_options.skip_count);
        #[cfg(all(test, unix))]
        LAST_GAME_PAGE_SQL.with(|last| {
            *last.borrow_mut() =
                Some(diesel::debug_query::<diesel::sqlite::Sqlite, _>(&sql_query).to_string())
        });

        let games: Vec<(Game, Player, Player, Event, Site)> =
            sqlite_cancellation::with_sqlite_cancellation(cancellation, || sql_query.load(db))?;
        cancellation_check(cancellation)?;
        let mut normalized_games = load_and_normalize_games(db, games, cancellation)?;
        linked_collections::qualify_games(db, file, authority, &mut normalized_games)?;

        Ok(GameListResult::Page(QueryResponse {
            data: normalized_games,
            count: count.map(|c| c as i32),
        }))
    })
}

pub(super) const OWNER_INFERENCE_SAMPLE_CAP: i64 = 500;
pub(super) const OWNER_INFERENCE_MIN_GAMES: usize = 10;
pub(super) const OWNER_INFERENCE_THRESHOLD_PERCENT: usize = 80;

#[tauri::command]
#[specta::specta]
pub async fn infer_game_orientation(
    file: DatabaseHandle,
    game_id: i32,
    state: tauri::State<'_, AppState>,
) -> Result<Option<BoardOrientation>, Error> {
    state
        .folder_switch
        .wait_for_migration(
            crate::infra::path_authority::FolderSwitchKind::Database,
            None,
        )
        .await?;
    let operation = state.operations.accept("infer_game_orientation")?;
    let cancellation = operation.token();
    let authority = state.pgn_path_authority.clone();
    let repository = Arc::clone(&state.database_repository);
    crate::infra::operations::run_native_operation(
        operation,
        "infer_game_orientation",
        async move {
            BLOCKING_GATEWAY
                .spawn_cancellable(cancellation, move |token| {
                    infer_game_orientation_blocking(&authority, &repository, file, game_id, token)
                })
                .await
        },
    )
    .await
}

pub(super) fn infer_game_orientation_blocking(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    repository: &DatabaseRepository,
    file: DatabaseHandle,
    game_id: i32,
    cancellation: &CancellationToken,
) -> Result<Option<BoardOrientation>, Error> {
    cancellation_check(cancellation)?;
    let target = resolve_database(authority, &file, PathOperation::DatabaseRead)?;
    let mut connection =
        get_db_or_create(repository, &target, Some(cancellation), authority, &file)?;
    linked_collections::read_snapshot(&mut connection, authority, &file, |db| {
        sqlite_cancellation::with_sqlite_cancellation(cancellation, || {
            infer_owner_orientation(db, game_id)
        })
    })
}

pub(super) fn infer_owner_orientation(
    db: &mut SqliteConnection,
    game_id: i32,
) -> Result<Option<BoardOrientation>, Error> {
    let (white_id, black_id) = games::table
        .find(game_id)
        .select((games::white_id, games::black_id))
        .first::<(i32, i32)>(db)
        .optional()?
        .ok_or_else(|| Error::GameNotFound(game_id.to_string()))?;
    let mut eligible = |id| -> Result<bool, Error> {
        if id == 0 {
            return Ok(false);
        }
        let name = players::table
            .find(id)
            .select(players::name)
            .first::<Option<String>>(db)
            .optional()?
            .flatten();
        Ok(name.is_some_and(|name| !matches!(name.trim(), "" | "?" | "Unknown")))
    };
    if !eligible(black_id)? {
        return Ok(None);
    }
    let white_eligible = eligible(white_id)?;
    // The primary-key walk reads only this bounded sample, with no player index required.
    let sample = games::table
        .select((games::white_id, games::black_id))
        .order(games::id.desc())
        .limit(OWNER_INFERENCE_SAMPLE_CAP)
        .load::<(i32, i32)>(db)?;
    if sample.len() < OWNER_INFERENCE_MIN_GAMES {
        return Ok(None);
    }
    let dominant = |id| {
        sample
            .iter()
            .filter(|(white, black)| *white == id || *black == id)
            .count()
            * 100
            >= sample.len() * OWNER_INFERENCE_THRESHOLD_PERCENT
    };
    Ok(
        (dominant(black_id) && !(white_eligible && dominant(white_id)))
            .then_some(BoardOrientation::Black),
    )
}

/// Hash the stored row without a scoresheet photo reference.
#[cfg(test)]
pub(super) fn game_row_stamp(game: &Game) -> String {
    game_row_stamp_with_photos(game, None)
}

/// Hash the stored row and optional `ScoresheetPhotos` value, independently of joined names and
/// decoded movetext.
pub(super) fn game_row_stamp_with_photos(game: &Game, scoresheet_photos: Option<&str>) -> String {
    use sha2::{Digest, Sha256};

    fn field(hash: &mut Sha256, value: Option<&[u8]>) {
        match value {
            None => hash.update([0]),
            Some(bytes) => {
                hash.update([1]);
                hash.update((bytes.len() as u64).to_be_bytes());
                hash.update(bytes);
            }
        }
    }
    let mut hash = Sha256::new();
    macro_rules! integer {
        ($value:expr) => {
            field(&mut hash, Some(&$value.to_be_bytes()))
        };
    }
    macro_rules! optional_integer {
        ($value:expr) => {
            field(
                &mut hash,
                $value
                    .map(i32::to_be_bytes)
                    .as_ref()
                    .map(|bytes| bytes.as_slice()),
            )
        };
    }
    macro_rules! text {
        ($value:expr) => {
            field(&mut hash, $value.as_deref().map(str::as_bytes))
        };
    }
    integer!(game.id);
    integer!(game.event_id);
    integer!(game.site_id);
    text!(game.date);
    text!(game.time);
    text!(game.round);
    integer!(game.white_id);
    optional_integer!(game.white_elo);
    integer!(game.black_id);
    optional_integer!(game.black_elo);
    integer!(game.white_material);
    integer!(game.black_material);
    text!(game.result);
    text!(game.time_control);
    text!(game.eco);
    optional_integer!(game.ply_count);
    text!(game.fen);
    field(&mut hash, Some(&game.moves));
    integer!(game.pawn_home);
    // Preserve the exact pre-orientation stamp for existing, unset rows.
    if game.orientation.is_some() {
        text!(game.orientation);
    }
    // Preserve the exact earlier stamp for rows without an annotator.
    if game.annotator.is_some() {
        hash.update(b"annotator");
        text!(game.annotator);
    }
    // Preserve the exact earlier stamp for rows without a FIDE id.
    if game.white_fide_id.is_some() || game.black_fide_id.is_some() {
        hash.update(b"fide_ids");
        optional_integer!(game.white_fide_id);
        optional_integer!(game.black_fide_id);
    }
    // Preserve the exact pre-scoresheet-photos stamp for rows without a photo reference.
    if let Some(photos) = scoresheet_photos {
        hash.update(b"scoresheet_photos");
        field(&mut hash, Some(photos.as_bytes()));
    }
    format!("{:x}", hash.finalize())
}

pub(super) fn load_and_normalize_games(
    db: &mut SqliteConnection,
    games: Vec<(Game, Player, Player, Event, Site)>,
    cancellation: &CancellationToken,
) -> Result<Vec<NormalizedGame>, Error> {
    let game_ids: Vec<i32> = games.iter().map(|(game, ..)| game.id).collect();
    let photos_by_game = sqlite_cancellation::with_sqlite_cancellation(cancellation, || {
        load_scoresheet_photos_for_games(db, &game_ids, cancellation)
    })?;
    normalize_games(games, &photos_by_game, cancellation)
}

fn normalize_games(
    games: Vec<(Game, Player, Player, Event, Site)>,
    scoresheet_photos: &HashMap<i32, String>,
    cancellation: &CancellationToken,
) -> Result<Vec<NormalizedGame>, Error> {
    games
        .into_iter()
        .map(|(game, white, black, event, site)| {
            cancellation_check(cancellation)?;
            let raw_photos = scoresheet_photos.get(&game.id).map(String::as_str);
            let stamp = game_row_stamp_with_photos(&game, raw_photos);
            let valid_photos = raw_photos
                .and_then(crate::coach::scoresheet_photo_store::validate_scoresheet_photos_tag)
                .map(str::to_owned);
            let fen: Fen = game
                .fen
                .map(|f| {
                    Fen::from_ascii(f.as_bytes()).map_err(|error| {
                        Error::InvalidInput(format!("game {} has invalid FEN: {error}", game.id))
                    })
                })
                .transpose()?
                .unwrap_or_default();
            let game_result = game.result.clone().unwrap_or_default();
            let result_token = if game_result.is_empty() {
                "*".to_string()
            } else {
                game_result.clone()
            };

            Ok(NormalizedGame {
                orientation: game
                    .orientation
                    .as_deref()
                    .and_then(BoardOrientation::from_pgn),
                scoresheet_photos: valid_photos,
                annotator: game.annotator,
                white_fide_id: game.white_fide_id,
                black_fide_id: game.black_fide_id,
                stamp: Some(stamp),
                linked: None,
                id: game.id,
                event: event.name.unwrap_or_default(),
                event_id: event.id,
                site: site.name.unwrap_or_default(),
                site_id: site.id,
                date: game.date,
                time: game.time,
                round: game.round,
                white: white.name.unwrap_or_default(),
                white_id: game.white_id,
                white_elo: game.white_elo,
                black: black.name.unwrap_or_default(),
                black_id: game.black_id,
                black_elo: game.black_elo,
                result: Outcome::from_str(&game_result).unwrap_or_default(),
                time_control: game.time_control,
                eco: game.eco,
                ply_count: game.ply_count,
                fen: fen.to_string(),
                moves: {
                    let movetext =
                        decode_game_to_movetext_cancellable(&game.moves, fen, cancellation)?;
                    cancellation_check(cancellation)?;
                    if movetext.is_empty() {
                        result_token
                    } else {
                        format!("{} {}", movetext, result_token)
                    }
                },
            })
        })
        .collect()
}

#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PlayerQuery {
    pub options: QueryOptions<PlayerSort>,
    #[specta(optional)]
    pub name: Option<String>,
    #[specta(optional)]
    pub name_match: Option<PlayerNameMatch>,
    #[specta(optional)]
    pub range: Option<(i32, i32)>,
}

#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum PlayerNameMatch {
    Contains,
    Exact,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub enum PlayerSort {
    #[serde(rename = "id")]
    Id,
    #[serde(rename = "name")]
    Name,
    #[serde(rename = "elo")]
    Elo,
    #[serde(rename = "games")]
    Games,
}

#[tauri::command]
#[specta::specta]
pub async fn get_player(
    file: DatabaseHandle,
    id: i32,
    state: tauri::State<'_, AppState>,
) -> Result<Option<Player>, Error> {
    state
        .folder_switch
        .wait_for_migration(
            crate::infra::path_authority::FolderSwitchKind::Database,
            None,
        )
        .await?;
    let authority = state.pgn_path_authority.clone();
    let repository = Arc::clone(&state.database_repository);
    crate::infra::operations::run_accepted_blocking(&state.operations, "get_player", move || {
        get_player_blocking(&authority, &repository, file, id)
    })
    .await
}

pub(super) fn get_player_blocking(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    repository: &DatabaseRepository,
    file: DatabaseHandle,
    id: i32,
) -> Result<Option<Player>, Error> {
    let target = resolve_database(authority, &file, PathOperation::DatabaseRead)?;

    let mut database_connection = get_db_or_create(repository, &target, None, authority, &file)?;
    let db = &mut *database_connection;
    linked_collections::read_snapshot(db, authority, &file, |db| {
        let player = players::table
            .filter(players::id.eq(id))
            .first::<Player>(db)
            .optional()?;
        Ok(player)
    })
}

#[tauri::command]
#[specta::specta]
pub async fn get_players(
    file: DatabaseHandle,
    query: PlayerQuery,
    ticket: Option<String>,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<QueryResponse<Vec<Player>>, Error> {
    crate::wait_for_read_migration(
        &state,
        crate::infra::path_authority::FolderSwitchKind::Database,
        ticket.as_deref(),
        window.label(),
    )
    .await?;
    let operation = crate::native_read_operation(ticket, &window, &state, "get_players")?;
    let cancellation = operation.token();
    let authority = state.pgn_path_authority.clone();
    let repository = Arc::clone(&state.database_repository);
    crate::infra::operations::run_native_operation(operation, "get_players", async move {
        BLOCKING_GATEWAY
            .spawn_cancellable(cancellation, move |token| {
                get_players_blocking(&authority, &repository, file, query, token)
            })
            .await
    })
    .await
}

pub(super) fn get_players_blocking(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    repository: &DatabaseRepository,
    file: DatabaseHandle,
    query: PlayerQuery,
    cancellation: &CancellationToken,
) -> Result<QueryResponse<Vec<Player>>, Error> {
    cancellation_check(cancellation)?;
    if let Some(name) = &query.name {
        validate_name_search(name)?;
    }
    let target = resolve_database(authority, &file, PathOperation::DatabaseRead)?;

    let mut database_connection =
        get_db_or_create(repository, &target, Some(cancellation), authority, &file)?;
    let db = &mut *database_connection;
    linked_collections::read_snapshot(db, authority, &file, |db| {
        let mut count: Option<i64> = None;

        let mut sql_query = players::table.into_boxed();
        let mut count_query = players::table.into_boxed();
        let mut count_with_rows = false;
        for marker in SignatureNormalization::Name.markers() {
            sql_query = sql_query.filter(players::name.is_not(marker));
            count_query = count_query.filter(players::name.is_not(marker));
        }

        if let Some(name) = query.name {
            let conditions = match query.name_match {
                Some(PlayerNameMatch::Exact) => {
                    vec![diesel::dsl::sql::<Bool>("normalized_name(Name) = ")
                        .bind::<Text, _>(name_identity::normalize_name(&name))
                        .sql("")]
                }
                _ => player_name_words(&name)
                    .iter()
                    .map(PlayerNameWord::filter)
                    .collect(),
            };
            if conditions.is_empty() {
                sql_query = sql_query.filter(players::name.is_not_null());
                count_query = count_query.filter(players::name.is_not_null());
            } else {
                count_with_rows = !query.options.skip_count;
            }
            // Resolve matching IDs in a subquery on the names before sorting.
            // Otherwise SQLite scans the entire game-count index even for one match.
            let matching_players = diesel::alias!(players as matching_players);
            for condition in conditions {
                sql_query = sql_query.filter(
                    players::id.eq_any(
                        matching_players
                            .select(matching_players.field(players::id))
                            .filter(condition.clone()),
                    ),
                );
                count_query = count_query.filter(condition);
            }
        }

        if let Some(range) = query.range {
            sql_query = sql_query.filter(players::elo.between(range.0, range.1));
            count_query = count_query.filter(players::elo.between(range.0, range.1));
        }

        let (limit, offset) = pagination_limit_offset(query.options.page, query.options.page_size)?;
        if let Some(limit) = limit {
            sql_query = sql_query.limit(limit);
        }

        if let Some(offset) = offset {
            sql_query = sql_query.offset(offset);
        }

        sql_query = match query.options.sort {
            PlayerSort::Id => match query.options.direction {
                SortDirection::Asc => sql_query.order(players::id.asc()),
                SortDirection::Desc => sql_query.order(players::id.desc()),
            },
            // The folded name (`same_game::sort_name`): accents, case and punctuation do not
            // decide the order.
            PlayerSort::Name => match query.options.direction {
                SortDirection::Asc => {
                    sql_query.order((players::sort_name.asc(), players::id.asc()))
                }
                SortDirection::Desc => {
                    sql_query.order((players::sort_name.desc(), players::id.desc()))
                }
            },
            PlayerSort::Elo => match query.options.direction {
                SortDirection::Asc => sql_query.order((players::elo.asc(), players::id.asc())),
                SortDirection::Desc => sql_query.order((players::elo.desc(), players::id.desc())),
            },
            PlayerSort::Games => match query.options.direction {
                SortDirection::Asc => sql_query.order((
                    players::game_count.asc(),
                    players::name.asc(),
                    players::id.asc(),
                )),
                SortDirection::Desc => sql_query.order((
                    players::game_count.desc(),
                    players::name.asc(),
                    players::id.asc(),
                )),
            },
        };

        let players = if count_with_rows {
            // Share the filtered scan with pagination's count. Keep the separate
            // count for unfiltered pages so their LIMIT can use the count index.
            let rows = sqlite_cancellation::with_sqlite_cancellation(cancellation, || {
                sql_query
                    .select((
                        players::all_columns,
                        diesel::dsl::sql::<diesel::sql_types::BigInt>("COUNT(*) OVER ()"),
                    ))
                    .load::<(Player, i64)>(db)
            })?;
            count = rows.first().map(|(_, total)| *total);
            if rows.is_empty() && offset.unwrap_or(0) == 0 {
                count = Some(0);
            }
            rows.into_iter().map(|(player, _)| player).collect()
        } else {
            sqlite_cancellation::with_sqlite_cancellation(cancellation, || {
                sql_query.load::<Player>(db)
            })?
        };
        if !query.options.skip_count && count.is_none() {
            count = Some(sqlite_cancellation::with_sqlite_cancellation(
                cancellation,
                || count_query.count().get_result(db),
            )?);
        }
        cancellation_check(cancellation)?;

        Ok(QueryResponse {
            data: players,
            count: count.map(|c| c as i32),
        })
    })
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub enum TournamentSort {
    #[serde(rename = "name")]
    Name,
    #[serde(rename = "date")]
    Date,
    #[serde(rename = "players")]
    Players,
    #[serde(rename = "games")]
    Games,
    #[serde(rename = "avgElo")]
    AvgElo,
}

#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TournamentQuery {
    pub options: QueryOptions<TournamentSort>,
    pub name: Option<String>,
    /// Restricts the result to this one event, e.g. to show the label of a stored filter.
    #[serde(default)]
    #[specta(optional)]
    pub id: Option<i32>,
}

#[tauri::command]
#[specta::specta]
pub async fn get_tournaments(
    file: DatabaseHandle,
    query: TournamentQuery,
    ticket: Option<String>,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<QueryResponse<Vec<TournamentEvent>>, Error> {
    crate::wait_for_read_migration(
        &state,
        crate::infra::path_authority::FolderSwitchKind::Database,
        ticket.as_deref(),
        window.label(),
    )
    .await?;
    let operation = crate::native_read_operation(ticket, &window, &state, "get_tournaments")?;
    let cancellation = operation.token();
    let authority = state.pgn_path_authority.clone();
    let repository = Arc::clone(&state.database_repository);
    crate::infra::operations::run_native_operation(operation, "get_tournaments", async move {
        BLOCKING_GATEWAY
            .spawn_cancellable(cancellation, move |token| {
                get_tournaments_blocking(&authority, &repository, file, query, token)
            })
            .await
    })
    .await
}

pub(super) fn get_tournaments_blocking(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    repository: &DatabaseRepository,
    file: DatabaseHandle,
    query: TournamentQuery,
    cancellation: &CancellationToken,
) -> Result<QueryResponse<Vec<TournamentEvent>>, Error> {
    cancellation_check(cancellation)?;
    if let Some(name) = &query.name {
        validate_name_search(name)?;
    }
    let target = resolve_database(authority, &file, PathOperation::DatabaseRead)?;

    let mut database_connection =
        get_db_or_create(repository, &target, Some(cancellation), authority, &file)?;
    let db = &mut *database_connection;
    linked_collections::read_snapshot(db, authority, &file, |db| {
        let mut count: Option<i64> = None;

        let mut sql_query = events::table
            .left_join(sites::table.on(events::site_id.eq(sites::id).and(sites::id.ne(0))))
            .select((
                events::id,
                events::name,
                events::start_date,
                events::end_date,
                sites::name.nullable(),
                events::player_count,
                events::game_count,
                events::avg_elo,
                events::year,
            ))
            .into_boxed();
        let mut count_query = events::table.into_boxed();
        if let Some(id) = query.id {
            sql_query = sql_query.filter(events::id.eq(id));
            count_query = count_query.filter(events::id.eq(id));
        }
        for marker in SignatureNormalization::Name.markers() {
            sql_query = sql_query.filter(events::name.is_not(marker));
            count_query = count_query.filter(events::name.is_not(marker));
        }

        if let Some(name) = query.name {
            let pattern = like_contains_pattern(&name_identity::normalize_name(&name));
            sql_query = sql_query.filter(
                name_identity::normalized_name(events::name)
                    .like(pattern.clone())
                    .escape('\\'),
            );
            count_query = count_query.filter(
                name_identity::normalized_name(events::name)
                    .like(pattern)
                    .escape('\\'),
            );
        }

        if !query.options.skip_count {
            count = Some(sqlite_cancellation::with_sqlite_cancellation(
                cancellation,
                || count_query.count().get_result(db),
            )?);
        }

        let (limit, offset) = pagination_limit_offset(query.options.page, query.options.page_size)?;
        if let Some(limit) = limit {
            sql_query = sql_query.limit(limit);
        }

        if let Some(offset) = offset {
            sql_query = sql_query.offset(offset);
        }

        // Every sort keeps NULL last in either direction, and a stored date that is no date
        // (`NaN-NaN-NaN`) sorts as NULL. Numeric and date sorts use ascending Name/ID ties
        // across page boundaries.
        macro_rules! order_by {
            (date $column:literal) => {
                order_by!(diesel::dsl::sql::<Nullable<Text>>(&pgn_date::sort_key_sql(
                    $column
                )))
            };
            ($column:expr) => {
                match query.options.direction {
                    SortDirection::Asc => sql_query.order((
                        $column.is_null().asc(),
                        $column.asc(),
                        events::name.is_null().asc(),
                        events::name.asc(),
                        events::id.asc(),
                    )),
                    SortDirection::Desc => sql_query.order((
                        $column.is_null().asc(),
                        $column.desc(),
                        events::name.is_null().asc(),
                        events::name.asc(),
                        events::id.asc(),
                    )),
                }
            };
        }
        sql_query = match query.options.sort {
            TournamentSort::Name => match query.options.direction {
                SortDirection::Asc => sql_query.order((
                    events::name.is_null().asc(),
                    events::name.asc(),
                    events::year.desc(),
                    events::id.asc(),
                )),
                SortDirection::Desc => sql_query.order((
                    events::name.is_null().asc(),
                    events::name.desc(),
                    events::year.desc(),
                    events::id.asc(),
                )),
            },
            TournamentSort::Date => match query.options.direction {
                SortDirection::Asc => order_by!(date "Events.StartDate"),
                // Recurring events are newest at their latest game, not their first.
                SortDirection::Desc => order_by!(date "Events.EndDate"),
            },
            TournamentSort::Players => order_by!(events::player_count),
            TournamentSort::Games => order_by!(events::game_count),
            TournamentSort::AvgElo => order_by!(events::avg_elo),
        };

        let mut events = sqlite_cancellation::with_sqlite_cancellation(cancellation, || {
            sql_query.load::<TournamentEvent>(db)
        })?;
        cancellation_check(cancellation)?;
        // A database summarised before unreadable dates were left out still stores them.
        for event in &mut events {
            event.start_date = pgn_date::known(event.start_date.as_deref());
            event.end_date = pgn_date::known(event.end_date.as_deref());
        }

        Ok(QueryResponse {
            data: events,
            count: count.map(|c| c as i32),
        })
    })
}
