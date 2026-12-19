//! Builds one database from a base database and further sources, then removes copies and
//! unusable games with the same-game rule (`same_game`, plan
//! `2026-12-18-catalog-same-game-cleanup`; built in plan `2026-12-05-reference-database-lumbra-lichess`).
//!
//! A merge is a conversion whose sources are databases: it writes into the empty database the
//! renderer just created, through the same routine as the PGN import (`write_into_database`), so
//! creation, the conversion ticket, `ConvertProgress`, rollback on cancel or failure and the
//! renderer's deletion of a failed target are shared. Games, players, events and sites are copied;
//! scoresheet photos are not.

use std::collections::{BTreeMap, HashMap};

use diesel::sql_types::Text;

use super::encoding::try_iter_mainline_move_bytes;
use super::models::{Event, Game, NewGame, Player, Site};
use super::ops::{create_game, create_player, create_site, find_or_create_event_edition};
use super::*;

/// The standard start position, which a NULL `FEN` stands for.
pub(super) const STANDARD_START_FEN: &str =
    "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
/// The `Info` row naming the catalog databases a merged database was built from.
pub(super) const CATALOG_SOURCES_INFO: &str = "CatalogSources";
/// The `Info` row with the [`MERGE_RULE`] a merged catalog database was built with.
pub(super) const MERGE_RULE_INFO: &str = "MergeRule";
/// How a merge combines its sources. Raise it when a build from the same sources comes out better:
/// the Add database card then offers installed copies a rebuild. 1, never recorded: every
/// build before tournaments were merged as well as games (d-20261218-24).
const MERGE_RULE: i32 = 2;

/// Whether a merged catalog database with this [`MERGE_RULE_INFO`] row comes from an older rule.
pub(super) fn merge_outdated(recorded: Option<&str>) -> bool {
    recorded
        .and_then(|rule| rule.parse::<i32>().ok())
        .is_none_or(|rule| rule < MERGE_RULE)
}

/// What a merge reads and what it writes into the target's `Info`.
#[derive(Debug, Deserialize, Type)]
pub struct MergeSources {
    // Plain comments: Specta copies doc comments into the bindings with trailing spaces.
    // Copied first; its games and players keep their rows where copies meet.
    pub base: DatabaseHandle,
    // Added in order; then every copy of one game is merged into one and unusable games are
    // dropped (the same-game rule).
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
        DATABASE_SCAN_BLOCKING_GATEWAY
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
    search_cache: &Arc<SearchCache>,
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
            let mut last_base_game = None;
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
                    last_base_game = games::table.select(diesel::dsl::max(games::id)).first(db)?;
                } else {
                    let title = source_title.clone().unwrap_or_default();
                    merge.add_source(db, &mut source, &title, cancellation, |_| {
                        progress.record(&source_title)
                    })?;
                }
            }
            // Copying puts all games of one event name and year into one row. The cleanup compares
            // tournaments, so a name's editions are told apart first.
            cancellation_check(cancellation)?;
            super::event_editions::regroup_dirty_names(
                db,
                super::event_summaries::RowSource::FullScan,
            )?;
            let report = super::same_game::clean_database(
                db,
                super::same_game::CleanupMode::Build,
                last_base_game,
                cancellation,
                &mut |done, total| progress.cleaning(done, total),
            )?;
            log::info!("merge cleanup: {report:?}");
            if report.games_after == 0 {
                return Err(Error::InvalidInput(
                    "the merge kept no game: every game was unusable".into(),
                ));
            }
            if let Some(catalog_sources) = &catalog_sources {
                for (name, value) in [
                    (CATALOG_SOURCES_INFO, catalog_sources.as_str()),
                    (MERGE_RULE_INFO, &MERGE_RULE.to_string()),
                ] {
                    diesel::sql_query("INSERT OR REPLACE INTO Info (Name, Value) VALUES (?, ?)")
                        .bind::<Text, _>(name)
                        .bind::<Text, _>(value)
                        .execute(db)?;
                }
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

type SourceRow = (Game, Player, Player, Event, Site);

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

    /// Streams a further source into the target, mapping players by name key; copies of games
    /// already in the target are merged afterwards by the same-game pass.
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
            // Every source game is validated, so a damaged stream names its source.
            try_iter_mainline_move_bytes(&game.moves).map_err(|error| {
                Error::InvalidInput(format!(
                    "{title}: game {} has a damaged move stream ({error})",
                    game.id
                ))
            })?;
            let white_id = self.mapped_player(db, &white)?;
            let black_id = self.mapped_player(db, &black)?;
            self.insert(db, &game, white_id, black_id, &event, &site)?;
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
            if let Some(name) = name.as_deref() {
                self.name_keys
                    .entry(super::same_game::name_key(name))
                    .or_default()
                    .push(id);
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
        let key = super::same_game::name_key(name);
        let id = match self.name_keys.get(&key) {
            Some(ids) if ids.len() == 1 => ids[0],
            _ => {
                let id = create_player(db, name)?.id;
                let ids = self.name_keys.entry(key).or_default();
                if !ids.contains(&id) {
                    ids.push(id);
                }
                id
            }
        };
        self.players.insert(player.id, id);
        Ok(id)
    }

    fn event(&mut self, db: &mut SqliteConnection, event: &Event) -> Result<i32, Error> {
        if let Some(id) = self.events.get(&event.id) {
            return Ok(*id);
        }
        let id = match (event.id, database_index_name(event.name.as_deref())) {
            (0, _) | (_, None) => 0,
            // The source's own edition year; the post-merge refresh regroups by date gaps.
            (_, Some(name)) => find_or_create_event_edition(db, name, event.year)?.id,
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
                annotator: game.annotator.as_deref(),
                white_fide_id: game.white_fide_id,
                black_fide_id: game.black_fide_id,
            },
        )?;
        Ok(())
    }
}
