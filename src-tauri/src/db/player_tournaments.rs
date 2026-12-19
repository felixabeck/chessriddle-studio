//! Per-player tournament summaries: the `get_player_tournaments` command.
//!
//! One pass over the requested players' games groups them by event, seen from the player's side:
//! results, the player's rating in the event and every rated opponent's rating. The renderer
//! derives points, performance and expected score from these (`src/utils/fideRating.ts`), so each
//! rating formula has one implementation.

use super::*;
use std::collections::BTreeSet;

/// The most distinct player ids one request may name. The `IN` lists stay far inside SQLite's
/// bound-parameter limit, and the bound is far above the player records that can match the
/// user's at most 16 own names (`MAX_OWN_NAMES` in `src/state/ownGamesIdentity.ts`), so the
/// renderer passes every match and never truncates.
pub const MAX_PLAYER_TOURNAMENT_IDS: usize = 256;

/// How many joined game rows pass between two cancellation checks inside the row loop.
const CANCELLATION_CHECK_INTERVAL: usize = 1024;

#[derive(Debug, Clone, Serialize, Type, PartialEq)]
pub struct PlayerTournament {
    pub id: i32,
    pub name: String,
    pub start_date: Option<String>,
    pub end_date: Option<String>,
    pub site: Option<String>,
    /// Every game of the player in the event, unknown results included.
    pub games: u32,
    pub won: u32,
    pub drawn: u32,
    pub lost: u32,
    /// Results against an opponent with a positive rating; absent and 0 are unrated.
    pub rated_won: u32,
    pub rated_drawn: u32,
    pub rated_lost: u32,
    /// The player's first positive rating in the event, by date, round and game id.
    pub player_elo: Option<i32>,
    /// One opponent rating per game counted in `rated_won`, `rated_drawn` or `rated_lost`.
    pub rated_opponent_elos: Vec<i32>,
}

/// An online site's pool of unrelated games that share a name but are no tournament: Lichess
/// "Rated Blitz game" / "Casual Correspondence game", Chess.com "Live Chess" (with or without a
/// variant suffix), "Daily Chess" and "Let's Play!". Lichess arenas and swisses ("Rated Blitz
/// tournament https://…") and Chess.com tournaments keep their own names. Lichess pool names are
/// matched without regard to case: older exports capitalise them, current ones ("rated blitz
/// game") do not.
pub(super) fn is_generic_online_event(name: &str) -> bool {
    let name = name.trim();
    let lichess_pool = name.split_once(' ').is_some_and(|(mode, rest)| {
        (mode.eq_ignore_ascii_case("rated") || mode.eq_ignore_ascii_case("casual"))
            && strip_suffix_ignore_ascii_case(rest, " game")
                .is_some_and(|speed| !speed.trim().is_empty())
    });
    lichess_pool
        || name == "Live Chess"
        || name.starts_with("Live Chess - ")
        || name == "Daily Chess"
        || name == "Let's Play!"
}

fn strip_suffix_ignore_ascii_case<'a>(text: &'a str, suffix: &str) -> Option<&'a str> {
    let split = text.len().checked_sub(suffix.len())?;
    let (head, tail) = (text.get(..split)?, text.get(split..)?);
    tail.eq_ignore_ascii_case(suffix).then_some(head)
}

#[tauri::command]
#[specta::specta]
pub async fn get_player_tournaments(
    file: DatabaseHandle,
    player_ids: Vec<i32>,
    ticket: Option<String>,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<PlayerTournament>, Error> {
    crate::wait_for_read_migration(
        &state,
        crate::infra::path_authority::FolderSwitchKind::Database,
        ticket.as_deref(),
        window.label(),
    )
    .await?;
    let operation =
        crate::native_read_operation(ticket, &window, &state, "get_player_tournaments")?;
    let cancellation = operation.token();
    let authority = state.pgn_path_authority.clone();
    let repository = Arc::clone(&state.database_repository);
    crate::infra::operations::run_native_operation(
        operation,
        "get_player_tournaments",
        async move {
            BLOCKING_GATEWAY
                .spawn_cancellable(cancellation, move |token| {
                    get_player_tournaments_blocking(
                        &authority,
                        &repository,
                        file,
                        player_ids,
                        token,
                    )
                })
                .await
        },
    )
    .await
}

/// The requested ids deduplicated and sorted; 0 or more than [`MAX_PLAYER_TOURNAMENT_IDS`]
/// distinct ids are refused.
fn distinct_player_ids(player_ids: Vec<i32>) -> Result<Vec<i32>, Error> {
    let ids: BTreeSet<i32> = player_ids.into_iter().collect();
    if ids.is_empty() || ids.len() > MAX_PLAYER_TOURNAMENT_IDS {
        return Err(Error::InvalidInput(format!(
            "get_player_tournaments needs 1 to {MAX_PLAYER_TOURNAMENT_IDS} distinct player ids, got {}",
            ids.len()
        )));
    }
    Ok(ids.into_iter().collect())
}

#[derive(Queryable)]
struct PlayerTournamentRow {
    game_id: i32,
    event_id: i32,
    white_id: i32,
    black_id: i32,
    result: Option<String>,
    date: Option<String>,
    round: Option<String>,
    white_elo: Option<i32>,
    black_elo: Option<i32>,
    event_name: Option<String>,
    start_date: Option<String>,
    end_date: Option<String>,
    site: Option<String>,
}

/// Where a game sits inside its event, for picking the player's first rating there: canonical
/// date (absent last), the round's leading number (absent last), then the game id.
type EventOrder = (Option<String>, Option<u32>, i32);

/// The canonical date, or `None` when it is absent, unknown from its year on, or no date. An
/// unknown part stays `?`, which ranks after every known one in ascending order.
fn known_date(date: Option<&str>) -> Option<String> {
    pgn_date::known(date.map(pgn_date::from_tag).as_deref())
}

fn event_order(row: &PlayerTournamentRow) -> EventOrder {
    let date = known_date(row.date.as_deref());
    let round = row.round.as_deref().and_then(|round| {
        let digits: String = round
            .trim()
            .chars()
            .take_while(char::is_ascii_digit)
            .collect();
        digits.parse::<u32>().ok()
    });
    (date, round, row.game_id)
}

/// `None` sorts after every present value, so an undated or unnumbered game never wins.
fn earlier(candidate: &EventOrder, current: &EventOrder) -> bool {
    fn key<T: Ord + Clone>(value: &Option<T>) -> (bool, Option<T>) {
        (value.is_none(), value.clone())
    }
    (key(&candidate.0), key(&candidate.1), candidate.2)
        < (key(&current.0), key(&current.1), current.2)
}

struct TournamentAccumulator {
    summary: PlayerTournament,
    player_elo_order: Option<EventOrder>,
}

impl TournamentAccumulator {
    fn new(row: &PlayerTournamentRow, name: String) -> Self {
        Self {
            summary: PlayerTournament {
                id: row.event_id,
                name,
                start_date: pgn_date::known(row.start_date.as_deref()),
                end_date: pgn_date::known(row.end_date.as_deref()),
                site: row.site.clone(),
                games: 0,
                won: 0,
                drawn: 0,
                lost: 0,
                rated_won: 0,
                rated_drawn: 0,
                rated_lost: 0,
                player_elo: None,
                rated_opponent_elos: Vec::new(),
            },
            player_elo_order: None,
        }
    }

    fn add(&mut self, row: &PlayerTournamentRow, is_player_white: bool) {
        let summary = &mut self.summary;
        summary.games = summary.games.saturating_add(1);
        let (player_elo, opponent_elo) = if is_player_white {
            (row.white_elo, row.black_elo)
        } else {
            (row.black_elo, row.white_elo)
        };
        if let Some(player_elo) = player_elo.filter(|elo| *elo > 0) {
            let order = event_order(row);
            if self
                .player_elo_order
                .as_ref()
                .is_none_or(|current| earlier(&order, current))
            {
                summary.player_elo = Some(player_elo);
                self.player_elo_order = Some(order);
            }
        }
        let Some(outcome) = row
            .result
            .as_deref()
            .and_then(|result| GameOutcome::from_str(result, is_player_white))
        else {
            return;
        };
        let rated_opponent = opponent_elo.filter(|elo| *elo > 0);
        let (all, rated) = match outcome {
            GameOutcome::Won => (&mut summary.won, &mut summary.rated_won),
            GameOutcome::Drawn => (&mut summary.drawn, &mut summary.rated_drawn),
            GameOutcome::Lost => (&mut summary.lost, &mut summary.rated_lost),
        };
        *all = all.saturating_add(1);
        if let Some(opponent_elo) = rated_opponent {
            *rated = rated.saturating_add(1);
            summary.rated_opponent_elos.push(opponent_elo);
        }
    }
}

/// Start date, newest first; events without a date last; ties by descending id.
fn compare_newest_first(a: &PlayerTournament, b: &PlayerTournament) -> std::cmp::Ordering {
    // Unknown parts as `0`, so a partial date ranks below a known one of the same period, like
    // every other newest-first order.
    let key = |date: Option<&str>| known_date(date).map(|date| date.replace('?', "0"));
    match (key(a.start_date.as_deref()), key(b.start_date.as_deref())) {
        (Some(left), Some(right)) => right.cmp(&left),
        (Some(_), None) => std::cmp::Ordering::Less,
        (None, Some(_)) => std::cmp::Ordering::Greater,
        (None, None) => std::cmp::Ordering::Equal,
    }
    .then_with(|| b.id.cmp(&a.id))
}

pub(super) fn get_player_tournaments_blocking(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    repository: &DatabaseRepository,
    file: DatabaseHandle,
    player_ids: Vec<i32>,
    cancellation: &CancellationToken,
) -> Result<Vec<PlayerTournament>, Error> {
    cancellation_check(cancellation)?;
    let ids = distinct_player_ids(player_ids)?;
    let target = resolve_database(authority, &file, PathOperation::DatabaseRead)?;

    let mut database_connection =
        get_db_or_create(repository, &target, Some(cancellation), authority, &file)?;
    let db = &mut *database_connection;
    linked_collections::read_snapshot(db, authority, &file, |db| {
        let mut events: HashMap<i32, TournamentAccumulator> = HashMap::new();
        sqlite_cancellation::with_sqlite_cancellation(cancellation, || {
            let mut query = games::table
                .inner_join(events::table.on(games::event_id.eq(events::id)))
                .left_join(sites::table.on(events::site_id.eq(sites::id).and(sites::id.ne(0))))
                .filter(
                    games::white_id
                        .eq_any(&ids)
                        .or(games::black_id.eq_any(&ids)),
                )
                .filter(events::name.is_not_null())
                .into_boxed();
            for marker in SignatureNormalization::Name.markers() {
                query = query.filter(events::name.is_not(marker));
            }
            let rows = query
                .select((
                    games::id,
                    games::event_id,
                    games::white_id,
                    games::black_id,
                    games::result,
                    games::date,
                    games::round,
                    games::white_elo,
                    games::black_elo,
                    events::name,
                    events::start_date,
                    events::end_date,
                    sites::name.nullable(),
                ))
                .load_iter::<PlayerTournamentRow, DefaultLoadingMode>(db)?;
            for (index, row) in rows.enumerate() {
                if index % CANCELLATION_CHECK_INTERVAL == 0 {
                    cancellation_check(cancellation)?;
                }
                let row = row?;
                let is_white = ids.binary_search(&row.white_id).is_ok();
                let is_black = ids.binary_search(&row.black_id).is_ok();
                // Both sides requested: the game has no side to score from.
                if is_white == is_black {
                    continue;
                }
                let Some(name) = row
                    .event_name
                    .as_deref()
                    .filter(|name| !is_generic_online_event(name))
                else {
                    continue;
                };
                events
                    .entry(row.event_id)
                    .or_insert_with(|| TournamentAccumulator::new(&row, name.to_owned()))
                    .add(&row, is_white);
            }
            Ok::<(), Error>(())
        })?;
        cancellation_check(cancellation)?;

        let mut tournaments: Vec<PlayerTournament> = events
            .into_values()
            .map(|accumulator| accumulator.summary)
            .collect();
        tournaments.sort_by(compare_newest_first);
        Ok(tournaments)
    })
}
