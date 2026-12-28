//! Filling or replacing a player's ratings: `get_player_elo_games` lists the player's sides of
//! their games (only the empty ones, or all of them with the current rating and whether the game was online),
//! and `fill_player_elos` writes the ratings the renderer chose for them.
//!
//! The renderer decides each rating (the rating system and the rule for the game's date, time control
//! and event live in `src/components/home/ratingSystems/`), so the rule has one implementation. This side writes
//! a value only where the rating on the requested player's side still holds the value the renderer
//! read, so a rating typed or filled meanwhile is never replaced.

use super::online_game::is_online_game;
use super::time_class::{event_name_mask, time_classes_in};
use super::*;

/// The most entries one `get_player_elo_games` page holds. A page never splits a game, so
/// one where the player has both colours can carry it one entry past this bound.
pub const PLAYER_ELO_PAGE: usize = 5_000;

/// The most fills one `fill_player_elos` call accepts.
pub const MAX_ELO_FILLS: usize = 5_000;

/// The most ids one site-name or event-name lookup binds, well under SQLite's bound-parameter limit.
/// Lichess gives every game its own `Site` URL, so one page can name thousands of sites.
pub(super) const NAME_LOOKUP_CHUNK: usize = 1_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "lowercase")]
pub enum EloSide {
    White,
    Black,
}

/// Which of the player's sides `get_player_elo_games` lists.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "lowercase")]
pub enum EloGameScope {
    /// Only the sides whose rating is empty.
    Missing,
    /// Every side, rated or not.
    All,
}

/// One side of one game the requested player played.
#[derive(Debug, Clone, PartialEq, Serialize, Type)]
pub struct PlayerEloGame {
    pub game_id: i32,
    pub side: EloSide,
    /// The player's rating as stored now; absent when it is empty.
    pub elo: Option<i32>,
    /// Whether the game was played online (`db::online_game`).
    pub online: bool,
    /// The game's date in canonical PGN form (`2026.03.??`), as far as it is known.
    pub date: Option<String>,
    pub time_control: Option<String>,
    /// The speeds the event's name names (`db::time_class`); empty when it names none. They place
    /// a game whose `time_control` says nothing.
    pub event_classes: Vec<ReviewTimeClass>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Type)]
pub struct PlayerEloPage {
    pub entries: Vec<PlayerEloGame>,
    /// Pass as `after_game_id` for the next page; absent when no later game is left.
    pub next_after: Option<i32>,
    /// The database's game numbering (`Info.GameNumbering`). Every page of one read must carry
    /// the same value, and `fill_player_elos` refuses a different one: a renumber in between gave
    /// the read game IDs to other games.
    pub numbering: String,
}

#[derive(Debug, Clone, Deserialize, Type)]
#[serde(deny_unknown_fields)]
pub struct EloFill {
    pub game_id: i32,
    pub side: EloSide,
    /// The rating the renderer read for this side (absent for an empty one). The write happens
    /// only while the side still holds it.
    pub expected: Option<i32>,
    pub elo: i32,
}

#[tauri::command]
#[specta::specta]
pub async fn get_player_elo_games(
    file: DatabaseHandle,
    player_id: i32,
    scope: EloGameScope,
    after_game_id: Option<i32>,
    ticket: Option<String>,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<PlayerEloPage, Error> {
    crate::wait_for_read_migration(
        &state,
        crate::infra::path_authority::FolderSwitchKind::Database,
        ticket.as_deref(),
        window.label(),
    )
    .await?;
    let operation = crate::native_read_operation(ticket, &window, &state, "get_player_elo_games")?;
    let cancellation = operation.token();
    let authority = state.pgn_path_authority.clone();
    let repository = Arc::clone(&state.database_repository);
    crate::infra::operations::run_native_operation(operation, "get_player_elo_games", async move {
        BLOCKING_GATEWAY
            .spawn_cancellable(cancellation, move |token| {
                get_player_elo_games_blocking(
                    &authority,
                    &repository,
                    file,
                    player_id,
                    scope,
                    after_game_id,
                    token,
                )
            })
            .await
    })
    .await
}

#[derive(Queryable)]
struct PlayerGameRow {
    game_id: i32,
    white_id: i32,
    black_id: i32,
    white_elo: Option<i32>,
    black_elo: Option<i32>,
    date: Option<String>,
    time_control: Option<String>,
    site_id: i32,
    event_id: i32,
}

/// The SQL of the page query, driven by the player-id indexes. The `missing` scope checks the
/// rating's emptiness on the returned rows: a filter on it in SQL lets SQLite (without `ANALYZE` statistics) pick the
/// rating indexes and walk every unrated game of the database.
pub(super) fn player_games_query(
    player_id: i32,
    after_game_id: i32,
) -> games::BoxedQuery<'static, diesel::sqlite::Sqlite> {
    games::table
        .filter(
            games::white_id
                .eq(player_id)
                .or(games::black_id.eq(player_id)),
        )
        .filter(games::id.gt(after_game_id))
        .order(games::id.asc())
        .into_boxed()
}

/// The names of the distinct `ids`, read by `load` in chunks of [`NAME_LOOKUP_CHUNK`].
fn load_names(
    ids: impl Iterator<Item = i32>,
    cancellation: &CancellationToken,
    mut load: impl FnMut(&[i32]) -> QueryResult<Vec<(i32, Option<String>)>>,
) -> Result<HashMap<i32, Option<String>>, Error> {
    let mut ids: Vec<i32> = ids.collect();
    ids.sort_unstable();
    ids.dedup();
    let mut names = HashMap::new();
    for chunk in ids.chunks(NAME_LOOKUP_CHUNK) {
        cancellation_check(cancellation)?;
        names.extend(load(chunk)?);
    }
    Ok(names)
}

pub(super) fn get_player_elo_games_blocking(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    repository: &DatabaseRepository,
    file: DatabaseHandle,
    player_id: i32,
    scope: EloGameScope,
    after_game_id: Option<i32>,
    cancellation: &CancellationToken,
) -> Result<PlayerEloPage, Error> {
    cancellation_check(cancellation)?;
    let target = resolve_database(authority, &file, PathOperation::DatabaseRead)?;
    let mut database_connection =
        get_db_or_create(repository, &target, Some(cancellation), authority, &file)?;
    let db = &mut *database_connection;
    linked_collections::read_snapshot(db, authority, &file, |db| {
        let mut entries = Vec::new();
        // The site and event ids of each entry, by index, resolved once the rows are read.
        let mut entry_headers = Vec::new();
        let mut next_after = None;
        sqlite_cancellation::with_sqlite_cancellation(cancellation, || {
            let rows = player_games_query(player_id, after_game_id.unwrap_or(i32::MIN))
                .select((
                    games::id,
                    games::white_id,
                    games::black_id,
                    games::white_elo,
                    games::black_elo,
                    games::date,
                    games::time_control,
                    games::site_id,
                    games::event_id,
                ))
                .load_iter::<PlayerGameRow, DefaultLoadingMode>(db)?;
            for (index, row) in rows.enumerate() {
                if index % CANCELLATION_CHECK_INTERVAL == 0 {
                    cancellation_check(cancellation)?;
                }
                let row = row?;
                let date = row
                    .date
                    .as_deref()
                    .map(|date| pgn_date::canonical(date).into_owned());
                for (side, side_player, elo) in [
                    (EloSide::White, row.white_id, row.white_elo),
                    (EloSide::Black, row.black_id, row.black_elo),
                ] {
                    let listed = match scope {
                        EloGameScope::Missing => elo.is_none(),
                        EloGameScope::All => true,
                    };
                    if side_player == player_id && listed {
                        entries.push(PlayerEloGame {
                            game_id: row.game_id,
                            side,
                            elo,
                            online: false,
                            date: date.clone(),
                            time_control: row.time_control.clone(),
                            event_classes: Vec::new(),
                        });
                        entry_headers.push((row.site_id, row.event_id));
                    }
                }
                if entries.len() >= PLAYER_ELO_PAGE {
                    next_after = Some(row.game_id);
                    break;
                }
            }
            let site_names = load_names(
                entry_headers.iter().map(|(site, _)| *site),
                cancellation,
                |chunk| {
                    sites::table
                        .filter(sites::id.eq_any(chunk))
                        .select((sites::id, sites::name))
                        .load(db)
                },
            )?;
            let event_names = load_names(
                entry_headers.iter().map(|(_, event)| *event),
                cancellation,
                |chunk| {
                    events::table
                        .filter(events::id.eq_any(chunk))
                        .select((events::id, events::name))
                        .load(db)
                },
            )?;
            for (entry, (site_id, event_id)) in entries.iter_mut().zip(entry_headers) {
                let event_name = event_names.get(&event_id).and_then(Option::as_deref);
                entry.online = is_online_game(
                    site_names.get(&site_id).and_then(Option::as_deref),
                    event_name,
                );
                entry.event_classes = time_classes_in(event_name.map_or(0, event_name_mask));
            }
            Ok::<(), Error>(())
        })?;
        cancellation_check(cancellation)?;
        Ok(PlayerEloPage {
            entries,
            next_after,
            numbering: super::renumber::game_numbering(db)?.to_string(),
        })
    })
}

#[tauri::command]
#[specta::specta]
pub async fn fill_player_elos(
    file: DatabaseHandle,
    player_id: i32,
    numbering: String,
    fills: Vec<EloFill>,
    state: tauri::State<'_, AppState>,
) -> Result<u32, Error> {
    validate_elo_fills(&fills)?;
    if fills.is_empty() {
        return Ok(0);
    }
    state
        .folder_switch
        .wait_for_migration(
            crate::infra::path_authority::FolderSwitchKind::Database,
            None,
        )
        .await?;
    let operation = state.operations.accept("fill_player_elos")?;
    let cancellation = operation.token();
    let authority = state.pgn_path_authority.clone();
    let repository = Arc::clone(&state.database_repository);
    let search_cache = Arc::clone(&state.search_cache);
    crate::infra::operations::run_native_operation(operation, "fill_player_elos", async move {
        BLOCKING_GATEWAY
            .spawn_cancellable(cancellation, move |token| {
                fill_player_elos_blocking(
                    &authority,
                    &repository,
                    &search_cache,
                    file,
                    player_id,
                    &numbering,
                    fills,
                    token,
                )
            })
            .await
    })
    .await
}

/// Refuses more than [`MAX_ELO_FILLS`] fills and any rating outside `1..=MAX_GAME_HEADER_ELO`
/// (0 is "unrated", which is never filled in).
fn validate_elo_fills(fills: &[EloFill]) -> Result<(), Error> {
    if fills.len() > MAX_ELO_FILLS {
        return Err(Error::InvalidInput(format!(
            "fill_player_elos accepts at most {MAX_ELO_FILLS} fills, got {}",
            fills.len()
        )));
    }
    if let Some(fill) = fills
        .iter()
        .find(|fill| !(1..=MAX_GAME_HEADER_ELO).contains(&fill.elo))
    {
        return Err(Error::InvalidInput(format!(
            "A filled rating must be between 1 and {MAX_GAME_HEADER_ELO}, got {}",
            fill.elo
        )));
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)] // The shared stores, the request and the operation's context.
pub(super) fn fill_player_elos_blocking(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    repository: &DatabaseRepository,
    search_cache: &SearchCache,
    file: DatabaseHandle,
    player_id: i32,
    numbering: &str,
    fills: Vec<EloFill>,
    cancellation: &CancellationToken,
) -> Result<u32, Error> {
    validate_elo_fills(&fills)?;
    if fills.is_empty() {
        return Ok(0);
    }
    let target = resolve_database(authority, &file, PathOperation::DatabaseMutate)?;
    let mut filled = 0u32;
    with_validated_mutation(
        repository,
        search_cache,
        &target,
        cancellation,
        authority,
        &file,
        |db| {
            if super::renumber::game_numbering(db)?.to_string() != numbering {
                return Err(Error::StaleGame);
            }
            filled = write_elo_fills(db, player_id, &fills, cancellation)?;
            if filled > 0 {
                super::deletion::refresh_derived_database_data(db)?;
            }
            Ok(())
        },
    )?;
    Ok(filled)
}

/// Writes each rating only where that side is the requested player and its rating still holds the
/// expected value (empty when none is expected); returns how many ratings were written.
fn write_elo_fills(
    db: &mut SqliteConnection,
    player_id: i32,
    fills: &[EloFill],
    cancellation: &CancellationToken,
) -> Result<u32, Error> {
    let mut filled = 0u32;
    for (index, fill) in fills.iter().enumerate() {
        if index % CANCELLATION_CHECK_INTERVAL == 0 {
            cancellation_check(cancellation)?;
        }
        let game = games::table.filter(games::id.eq(fill.game_id));
        let changed = match fill.side {
            EloSide::White => diesel::update(
                game.filter(games::white_id.eq(player_id))
                    .filter(games::white_elo.is(fill.expected)),
            )
            .set(games::white_elo.eq(fill.elo))
            .execute(db)?,
            EloSide::Black => diesel::update(
                game.filter(games::black_id.eq(player_id))
                    .filter(games::black_elo.is(fill.expected)),
            )
            .set(games::black_elo.eq(fill.elo))
            .execute(db)?,
        };
        filled = filled.saturating_add(u32::try_from(changed).unwrap_or(u32::MAX));
    }
    Ok(filled)
}
