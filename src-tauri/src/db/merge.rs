//! Builds one database from a base database and further sources, skipping the games a source
//! shares with what is already in the target (plan `2026-12-05-reference-database-lumbra-lichess`).
//!
//! A merge is a conversion whose sources are databases: it writes into the empty database the
//! renderer just created, through the same routine as the PGN import (`write_into_database`), so
//! creation, the conversion ticket, `ConvertProgress`, rollback on cancel or failure and the
//! renderer's deletion of a failed target are shared. Games, players, events and sites are copied;
//! scoresheet photos are not.

use std::collections::{BTreeMap, HashMap};

use diesel::sql_types::{Binary, Integer, Nullable, Text};
use unicode_normalization::{char::is_combining_mark, UnicodeNormalization};

use super::encoding::{try_iter_mainline_move_bytes, try_iter_mainline_move_bytes_cancellable};
use super::models::{Event, Game, NewGame, Player, Site};
use super::ops::{create_game, create_player, create_site};
use super::*;

/// The standard start position, which a NULL `FEN` stands for.
pub(super) const STANDARD_START_FEN: &str =
    "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
/// Games of the same two players with the same moves count as one within this many days.
const DUPLICATE_DAY_WINDOW: i64 = 7;
/// Head-to-head lookup for the duplicate check. It exists only inside the merge's transaction:
/// with the single-column indexes alone SQLite answered the lookup through `games_plycount_idx`
/// and read every game of the same length, hours for Lumbra's Gigabase plus Lichess broadcasts.
pub(super) const CREATE_PAIR_INDEX_SQL: &str =
    "CREATE INDEX merge_pair_idx ON Games(WhiteID, BlackID, PlyCount)";
const DROP_PAIR_INDEX_SQL: &str = "DROP INDEX merge_pair_idx";
/// The target games of one White and Black with the source game's ply count.
pub(super) const DUPLICATE_CANDIDATES_SQL: &str = "SELECT ID, Date, Result, FEN, Moves \
     FROM Games INDEXED BY merge_pair_idx WHERE WhiteID = ? AND BlackID = ? AND PlyCount = ?";
/// The same for a source game without a stored ply count: every length.
pub(super) const DUPLICATE_CANDIDATES_ANY_LENGTH_SQL: &str = "SELECT ID, Date, Result, FEN, Moves \
     FROM Games INDEXED BY merge_pair_idx WHERE WhiteID = ? AND BlackID = ?";
/// The `Info` row naming the catalog databases a merged database was built from.
pub(super) const CATALOG_SOURCES_INFO: &str = "CatalogSources";

/// What a merge reads and what it writes into the target's `Info`.
#[derive(Debug, Deserialize, Type)]
pub struct MergeSources {
    // Plain comments: Specta copies doc comments into the bindings with trailing spaces.
    // Copied in full, without duplicate checks.
    pub base: DatabaseHandle,
    // Added in order; a game already in the target is skipped.
    pub sources: Vec<DatabaseHandle>,
    pub title: String,
    pub description: Option<String>,
    // Catalog title → release, written as `Info.CatalogSources` when given.
    pub catalog_sources: Option<BTreeMap<String, String>>,
}

#[tauri::command]
#[specta::specta]
pub async fn merge_databases(
    progress_id: String,
    database: DatabaseHandle,
    request: MergeSources,
    ticket: Option<String>,
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<(), Error> {
    let owner = window.label();
    crate::wait_for_reserved_migration(
        &state,
        crate::infra::path_authority::FolderSwitchKind::Database,
        ticket.as_deref(),
        owner,
        crate::infra::operations::ReservationKind::Conversion,
    )
    .await?;
    let operation = match ticket.as_deref() {
        Some(ticket) => state.operations.claim_conversion(ticket, owner)?,
        None => state.operations.accept("merge_databases")?,
    };
    let cancellation = operation.token();
    let authority = state.pgn_path_authority.clone();
    let repository = Arc::clone(&state.database_repository);
    let search_cache = Arc::clone(&state.search_cache);
    crate::infra::operations::run_native_operation(operation, "merge_databases", async move {
        BLOCKING_GATEWAY
            .spawn_cancellable(cancellation, move |token| {
                merge_databases_blocking(
                    &authority,
                    &repository,
                    &search_cache,
                    database,
                    request,
                    app,
                    progress_id,
                    token,
                )
            })
            .await
    })
    .await
}

/// Merges `base` and then every source into the empty `database` in one transaction.
#[allow(clippy::too_many_arguments)] // The shared stores, the request and the operation's context.
pub(crate) fn merge_databases_blocking<R: tauri::Runtime>(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    repository: &DatabaseRepository,
    search_cache: &SearchCache,
    database: DatabaseHandle,
    request: MergeSources,
    app: tauri::AppHandle<R>,
    progress_id: String,
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    #[cfg(test)]
    database_command_checkpoint("merge_databases", &database);
    let MergeSources {
        base,
        sources,
        title,
        description,
        catalog_sources,
    } = request;
    let target = resolve_database(authority, &database, PathOperation::DatabaseCreate)?;
    let mut inputs = Vec::with_capacity(sources.len() + 1);
    for handle in std::iter::once(base).chain(sources) {
        let resolved = resolve_database(authority, &handle, PathOperation::DatabaseRead)?;
        if resolved.path() == target.path() {
            return Err(Error::InvalidInput(
                "a merge cannot read the database it writes".into(),
            ));
        }
        if inputs
            .iter()
            .any(|(_, other): &(DatabaseHandle, DatabaseFileTarget)| {
                other.path() == resolved.path()
            })
        {
            return Err(Error::InvalidInput(
                "a merge reads each source database once".into(),
            ));
        }
        inputs.push((handle, resolved));
    }
    let catalog_sources = catalog_sources
        .map(|sources| serde_json::to_string(&sources))
        .transpose()
        .map_err(|error| Error::InvalidInput(format!("catalog sources: {error}")))?;

    write_into_database(
        authority,
        repository,
        search_cache,
        &database,
        app,
        &title,
        description,
        progress_id,
        cancellation,
        || Ok(()),
        |db, progress| {
            let mut merge = Merge::default();
            for (index, (handle, resolved)) in inputs.iter().enumerate() {
                let mut source =
                    get_db_or_create(repository, resolved, Some(cancellation), authority, handle)?;
                let source_title = Some(database_title(&mut source)?);
                if index == 0 {
                    let copied = merge.copy_base(db, &mut source, cancellation, |_| {
                        progress.record(&source_title)
                    })?;
                    if copied == 0 {
                        return Err(Error::InvalidInput(
                            "the base database of a merge has no games".into(),
                        ));
                    }
                    if !check_index_exists(db)? {
                        create_required_indexes(db)?;
                    }
                    merge.load_name_keys(db)?;
                    if inputs.len() > 1 {
                        db.batch_execute(CREATE_PAIR_INDEX_SQL)?;
                    }
                } else {
                    let title = source_title.clone().unwrap_or_default();
                    merge.add_source(db, &mut source, &title, cancellation, |_| {
                        progress.record(&source_title)
                    })?;
                }
            }
            if inputs.len() > 1 {
                db.batch_execute(DROP_PAIR_INDEX_SQL)?;
            }
            if let Some(catalog_sources) = &catalog_sources {
                diesel::sql_query("INSERT OR REPLACE INTO Info (Name, Value) VALUES (?, ?)")
                    .bind::<Text, _>(CATALOG_SOURCES_INFO)
                    .bind::<Text, _>(catalog_sources)
                    .execute(db)?;
            }
            Ok(())
        },
    )
}

/// The `Title` row of a source database, for progress; the file name stays private.
fn database_title(db: &mut SqliteConnection) -> Result<String, Error> {
    Ok(info::table
        .find("Title")
        .select(info::value)
        .first::<Option<String>>(db)
        .optional()?
        .flatten()
        .unwrap_or_default())
}

/// The name key that lets `Steuer, Christopher` and `Christopher Steuer` meet: the name's
/// alphanumeric tokens after compatibility decomposition, without combining marks, lowercased
/// and sorted. A name without any alphanumeric character has no key.
pub(super) fn name_key(name: &str) -> Option<String> {
    let folded: String = name
        .nfkd()
        .filter(|character| !is_combining_mark(*character))
        .flat_map(char::to_lowercase)
        .collect();
    let mut tokens: Vec<&str> = folded
        .split(|character: char| !character.is_alphanumeric())
        .filter(|token| !token.is_empty())
        .collect();
    if tokens.is_empty() {
        return None;
    }
    tokens.sort_unstable();
    Some(tokens.join(" "))
}

/// `(year, month, day)` of a PGN date; `None` for an absent year, `month`/`day` `None` when
/// unknown.
fn date_parts(date: Option<&str>) -> Option<(i32, Option<u32>, Option<u32>)> {
    let date = date?;
    let date = pgn_date::canonical(date);
    let mut parts = date.split('.');
    let year = parts.next()?.parse::<i32>().ok()?;
    let month = parts.next().and_then(|month| month.parse::<u32>().ok());
    let day = parts.next().and_then(|day| day.parse::<u32>().ok());
    Some((year, month, day))
}

/// Dates of one game in two sources: within `DUPLICATE_DAY_WINDOW` days when both are complete,
/// the same year when either is partial, anything when either has no year.
pub(super) fn dates_match(left: Option<&str>, right: Option<&str>) -> bool {
    let (Some(left), Some(right)) = (date_parts(left), date_parts(right)) else {
        return true;
    };
    let complete = |(year, month, day): (i32, Option<u32>, Option<u32>)| {
        NaiveDate::from_ymd_opt(year, month?, day?)
    };
    match (complete(left), complete(right)) {
        (Some(left), Some(right)) => (left - right).num_days().abs() <= DUPLICATE_DAY_WINDOW,
        _ => left.0 == right.0,
    }
}

fn start_fen(fen: Option<&str>) -> &str {
    match fen {
        None | Some("") => STANDARD_START_FEN,
        Some(fen) => fen,
    }
}

/// The main-line move bytes of a stored game; a damaged stream fails with the source and game named.
fn mainline(
    moves: &[u8],
    source: &str,
    game: i32,
    cancellation: &CancellationToken,
) -> Result<Vec<u8>, Error> {
    match try_iter_mainline_move_bytes_cancellable(moves, cancellation) {
        Ok(bytes) => Ok(bytes.collect()),
        Err(Error::Cancellation) => Err(Error::Cancellation),
        Err(error) => Err(Error::InvalidInput(format!(
            "{source}: game {game} has a damaged move stream ({error})"
        ))),
    }
}

fn is_result(result: Option<&str>) -> bool {
    matches!(result, Some("1-0" | "0-1" | "1/2-1/2"))
}

type SourceRow = (Game, Player, Player, Event, Site);

/// A target game between the same two players, read by `DUPLICATE_CANDIDATES_SQL`.
#[derive(QueryableByName)]
struct DuplicateCandidate {
    #[diesel(sql_type = Integer, column_name = "ID")]
    id: i32,
    #[diesel(sql_type = Nullable<Text>, column_name = "Date")]
    date: Option<String>,
    #[diesel(sql_type = Nullable<Text>, column_name = "Result")]
    result: Option<String>,
    #[diesel(sql_type = Nullable<Text>, column_name = "FEN")]
    fen: Option<String>,
    #[diesel(sql_type = Binary, column_name = "Moves")]
    moves: Vec<u8>,
}

/// Source id → target id caches of the source being read (reset per source) and the target's
/// players by name key.
#[derive(Default)]
struct Merge {
    players: HashMap<i32, i32>,
    events: HashMap<i32, i32>,
    sites: HashMap<i32, i32>,
    name_keys: HashMap<String, Vec<i32>>,
}

impl Merge {
    fn start_source(&mut self) {
        self.players.clear();
        self.events.clear();
        self.sites.clear();
    }

    fn rows<'a>(
        source: &'a mut SqliteConnection,
    ) -> Result<impl Iterator<Item = QueryResult<SourceRow>> + 'a, Error> {
        let (white_players, black_players) = diesel::alias!(players as white, players as black);
        Ok(games::table
            .inner_join(white_players.on(games::white_id.eq(white_players.field(players::id))))
            .inner_join(black_players.on(games::black_id.eq(black_players.field(players::id))))
            .inner_join(events::table.on(games::event_id.eq(events::id)))
            .inner_join(sites::table.on(games::site_id.eq(sites::id)))
            .select((
                games::all_columns,
                white_players.fields(players::all_columns),
                black_players.fields(players::all_columns),
                events::all_columns,
                sites::all_columns,
            ))
            .order(games::id.asc())
            .load_iter::<SourceRow, DefaultLoadingMode>(source)?)
    }

    /// Streams every base game into the target. Returns the number of games copied.
    fn copy_base(
        &mut self,
        db: &mut SqliteConnection,
        source: &mut SqliteConnection,
        cancellation: &CancellationToken,
        mut record: impl FnMut(&Game),
    ) -> Result<usize, Error> {
        self.start_source();
        let mut copied = 0;
        for row in Self::rows(source)? {
            cancellation_check(cancellation)?;
            let (game, white, black, event, site) = row?;
            let white_id = self.base_player(db, &white)?;
            let black_id = self.base_player(db, &black)?;
            self.insert(db, &game, white_id, black_id, &event, &site)?;
            record(&game);
            copied += 1;
        }
        Ok(copied)
    }

    /// Streams a further source into the target, skipping duplicates and mapping players by name
    /// key.
    fn add_source(
        &mut self,
        db: &mut SqliteConnection,
        source: &mut SqliteConnection,
        title: &str,
        cancellation: &CancellationToken,
        mut record: impl FnMut(&Game),
    ) -> Result<(), Error> {
        self.start_source();
        for row in Self::rows(source)? {
            cancellation_check(cancellation)?;
            let (game, white, black, event, site) = row?;
            // Every source game is validated, also one whose players are new to the target.
            let source_mainline = mainline(&game.moves, title, game.id, cancellation)?;
            if !self.absorb_duplicate(db, &game, &source_mainline, &white, &black, cancellation)? {
                let white_id = self.mapped_player(db, &white)?;
                let black_id = self.mapped_player(db, &black)?;
                self.insert(db, &game, white_id, black_id, &event, &site)?;
            }
            record(&game);
        }
        Ok(())
    }

    fn load_name_keys(&mut self, db: &mut SqliteConnection) -> Result<(), Error> {
        let rows = players::table
            .filter(players::id.ne(0))
            .select((players::id, players::name))
            .load_iter::<(i32, Option<String>), DefaultLoadingMode>(db)?;
        for row in rows {
            let (id, name) = row?;
            if let Some(key) = name.as_deref().and_then(name_key) {
                self.name_keys.entry(key).or_default().push(id);
            }
        }
        Ok(())
    }

    fn base_player(&mut self, db: &mut SqliteConnection, player: &Player) -> Result<i32, Error> {
        if let Some(id) = self.players.get(&player.id) {
            return Ok(*id);
        }
        let id = match (player.id, database_index_name(player.name.as_deref())) {
            (0, _) | (_, None) => 0,
            (_, Some(name)) => create_player(db, name)?.id,
        };
        self.players.insert(player.id, id);
        Ok(id)
    }

    /// The target player a source player maps to (decision D3): the one target player with the
    /// same name key, else the player of that exact name (created if absent).
    fn mapped_player(&mut self, db: &mut SqliteConnection, player: &Player) -> Result<i32, Error> {
        if let Some(id) = self.players.get(&player.id) {
            return Ok(*id);
        }
        let name = match (player.id, database_index_name(player.name.as_deref())) {
            (0, _) | (_, None) => {
                self.players.insert(player.id, 0);
                return Ok(0);
            }
            (_, Some(name)) => name,
        };
        let key = name_key(name);
        let id = match key.as_ref().and_then(|key| self.name_keys.get(key)) {
            Some(ids) if ids.len() == 1 => ids[0],
            _ => {
                let id = create_player(db, name)?.id;
                if let Some(key) = key {
                    let ids = self.name_keys.entry(key).or_default();
                    if !ids.contains(&id) {
                        ids.push(id);
                    }
                }
                id
            }
        };
        self.players.insert(player.id, id);
        Ok(id)
    }

    /// The target players a source player may be: every player with the same name key, or for a
    /// name without key the player of exactly that name.
    fn candidates(&self, db: &mut SqliteConnection, player: &Player) -> Result<Vec<i32>, Error> {
        let Some(name) = database_index_name(player.name.as_deref()).filter(|_| player.id != 0)
        else {
            return Ok(vec![0]);
        };
        match name_key(name) {
            Some(key) => Ok(self.name_keys.get(&key).cloned().unwrap_or_default()),
            None => Ok(players::table
                .filter(players::name.eq(name))
                .select(players::id)
                .load::<i32>(db)?),
        }
    }

    /// Whether a target game is the same game as the source `game` (then the source game is not
    /// inserted). Writes: a matched target game without a result takes the source's result
    /// (decision D2).
    fn absorb_duplicate(
        &self,
        db: &mut SqliteConnection,
        game: &Game,
        source_mainline: &[u8],
        white: &Player,
        black: &Player,
        cancellation: &CancellationToken,
    ) -> Result<bool, Error> {
        let whites = self.candidates(db, white)?;
        let blacks = self.candidates(db, black)?;
        if whites.is_empty() || blacks.is_empty() {
            return Ok(false);
        }
        let source_fen = start_fen(game.fen.as_deref());
        for (white_id, black_id) in whites
            .iter()
            .flat_map(|white_id| blacks.iter().map(move |black_id| (*white_id, *black_id)))
        {
            let candidates = match game.ply_count {
                Some(ply_count) => diesel::sql_query(DUPLICATE_CANDIDATES_SQL)
                    .bind::<Integer, _>(white_id)
                    .bind::<Integer, _>(black_id)
                    .bind::<Integer, _>(ply_count)
                    .load::<DuplicateCandidate>(db)?,
                None => diesel::sql_query(DUPLICATE_CANDIDATES_ANY_LENGTH_SQL)
                    .bind::<Integer, _>(white_id)
                    .bind::<Integer, _>(black_id)
                    .load::<DuplicateCandidate>(db)?,
            };
            for DuplicateCandidate {
                id,
                date,
                result,
                fen,
                moves,
            } in candidates
            {
                if start_fen(fen.as_deref()) != source_fen
                    || !dates_match(date.as_deref(), game.date.as_deref())
                    || mainline(&moves, "the database being built", id, cancellation)?
                        != source_mainline
                {
                    continue;
                }
                if !is_result(result.as_deref()) && is_result(game.result.as_deref()) {
                    diesel::update(games::table.find(id))
                        .set(games::result.eq(game.result.as_deref()))
                        .execute(db)?;
                }
                return Ok(true);
            }
        }
        Ok(false)
    }

    fn event(&mut self, db: &mut SqliteConnection, event: &Event) -> Result<i32, Error> {
        if let Some(id) = self.events.get(&event.id) {
            return Ok(*id);
        }
        let id = match (event.id, database_index_name(event.name.as_deref())) {
            (0, _) | (_, None) => 0,
            // The source's own edition year, not one re-derived from its first game's date.
            (_, Some(name)) => {
                diesel::sql_query("INSERT OR IGNORE INTO Events (Name, Year) VALUES (?, ?)")
                    .bind::<Text, _>(name)
                    .bind::<Integer, _>(event.year)
                    .execute(db)?;
                events::table
                    .filter(events::name.eq(name))
                    .filter(events::year.eq(event.year))
                    .select(events::id)
                    .first::<i32>(db)?
            }
        };
        self.events.insert(event.id, id);
        Ok(id)
    }

    fn site(&mut self, db: &mut SqliteConnection, site: &Site) -> Result<i32, Error> {
        if let Some(id) = self.sites.get(&site.id) {
            return Ok(*id);
        }
        let id = match (site.id, database_index_name(site.name.as_deref())) {
            (0, _) | (_, None) => 0,
            (_, Some(name)) => create_site(db, name)?.id,
        };
        self.sites.insert(site.id, id);
        Ok(id)
    }

    fn insert(
        &mut self,
        db: &mut SqliteConnection,
        game: &Game,
        white_id: i32,
        black_id: i32,
        event: &Event,
        site: &Site,
    ) -> Result<(), Error> {
        let event_id = self.event(db, event)?;
        let site_id = self.site(db, site)?;
        let ply_count = match game.ply_count {
            Some(ply_count) => ply_count,
            None => try_iter_mainline_move_bytes(&game.moves)?.count() as i32,
        };
        create_game(
            db,
            NewGame {
                event_id,
                site_id,
                date: game.date.as_deref(),
                time: game.time.as_deref(),
                round: game.round.as_deref(),
                white_id,
                white_elo: game.white_elo,
                black_id,
                black_elo: game.black_elo,
                white_material: game.white_material,
                black_material: game.black_material,
                result: game.result.as_deref(),
                time_control: game.time_control.as_deref(),
                eco: game.eco.as_deref(),
                ply_count,
                fen: game.fen.as_deref(),
                moves: &game.moves,
                pawn_home: game.pawn_home,
                orientation: game.orientation.as_deref(),
            },
        )?;
        Ok(())
    }
}
