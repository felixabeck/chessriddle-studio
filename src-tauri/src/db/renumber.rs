//! Renumbering a database's games in a list order (feedback sheet row 41).

use super::*;

/// The order a renumber gives the games: a game list's sort and direction.
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GameOrder {
    pub sort: GameSort,
    pub direction: SortDirection,
}

impl GameOrder {
    /// Every game of the database, unfiltered, in this order.
    pub(crate) fn into_query(self) -> GameQuery {
        GameQuery {
            options: Some(QueryOptions {
                sort: self.sort,
                direction: self.direction,
                skip_count: true,
                page: None,
                page_size: None,
            }),
            ..GameQuery::default()
        }
    }
}

/// A game the renderer refers to by number, with the stamp it holds for it, if any.
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TrackedGame {
    pub id: i32,
    #[specta(optional)]
    pub stamp: Option<String>,
}

/// A tracked game's new number, and its new stamp when the tracked stamp was still current.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RenumberedGame {
    pub old: i32,
    pub new: i32,
    pub stamp: Option<String>,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RenumberResult {
    /// How many games the database holds, now numbered 1 to `games`.
    pub games: u32,
    /// The tracked games that still exist, with their new numbers.
    pub renumbered: Vec<RenumberedGame>,
}

/// The `Info` counter a renumber advances, so a caller holding game numbers across commands (the
/// rating fill) can tell they no longer name the same games.
pub(crate) const GAME_NUMBERING_INFO: &str = "GameNumbering";

/// Rows written per statement while building the renumber map.
const RENUMBER_MAP_BATCH: usize = 500;

/// Gives every game of `file` the number of its place in `order` (filters do not apply), 1 to N.
/// A linked collection's PGN file is rewritten in that order instead, and its index rebuilt.
#[tauri::command]
#[specta::specta]
pub async fn renumber_games(
    file: DatabaseHandle,
    order: GameOrder,
    tracked: Vec<TrackedGame>,
    state: tauri::State<'_, AppState>,
) -> Result<RenumberResult, Error> {
    if tracked.len() > MAX_SELECTION_IDS {
        return Err(Error::ResourceLimit("too many tracked games".into()));
    }
    state
        .folder_switch
        .wait_for_migration(
            crate::infra::path_authority::FolderSwitchKind::Database,
            None,
        )
        .await?;
    let operation = state.operations.accept("renumber_games")?;
    let cancellation = operation.token();
    let authority = state.pgn_path_authority.clone();
    let repository = Arc::clone(&state.database_repository);
    let search_cache = Arc::clone(&state.search_cache);
    crate::infra::operations::run_native_operation(operation, "renumber_games", async move {
        let blocking_authority = authority.clone();
        let blocking_file = file.clone();
        let blocking_order = order.clone();
        let linked_tracked = tracked.clone();
        // `None`: `file` is a linked index, whose PGN file is rewritten instead.
        let renumbered = DATABASE_SCAN_BLOCKING_GATEWAY
            .spawn_cancellable(cancellation.clone(), move |token| {
                if let Some(service) = blocking_authority.collections()? {
                    if service.is_linked_index(&blocking_file, token)? {
                        return Ok(None);
                    }
                }
                renumber_games_blocking(
                    &blocking_authority,
                    &repository,
                    &search_cache,
                    blocking_file,
                    blocking_order,
                    tracked,
                    token,
                )
                .map(Some)
            })
            .await?;
        if let Some(renumbered) = renumbered {
            return Ok(renumbered);
        }
        let service = authority
            .collections()?
            .ok_or_else(|| Error::Conflict("linked collections are unavailable".into()))?;
        let ordered = linked_collections::reorder_linked_collection(
            service,
            authority.clone(),
            file,
            order,
            cancellation,
        )
        .await?;
        // The rebuilt index numbers the ordered games 1…N in that order.
        let places: std::collections::HashMap<i32, usize> = ordered
            .iter()
            .enumerate()
            .map(|(index, id)| (*id, index + 1))
            .collect();
        let renumbered = linked_tracked
            .iter()
            .filter_map(|game| {
                let new = i32::try_from(*places.get(&game.id)?).ok()?;
                Some(RenumberedGame {
                    old: game.id,
                    new,
                    stamp: None,
                })
            })
            .collect();
        Ok(RenumberResult {
            games: u32::try_from(ordered.len())
                .map_err(|_| Error::ResourceLimit("too many games to renumber".into()))?,
            renumbered,
        })
    })
    .await
}

pub(crate) fn renumber_games_blocking(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    repository: &DatabaseRepository,
    search_cache: &SearchCache,
    file: DatabaseHandle,
    order: GameOrder,
    tracked: Vec<TrackedGame>,
    cancellation: &CancellationToken,
) -> Result<RenumberResult, Error> {
    #[cfg(test)]
    database_command_checkpoint("renumber_games", &file);
    let target = resolve_database(authority, &file, PathOperation::DatabaseMutate)?;
    let mut result = None;
    with_versioned_mutation(
        repository,
        search_cache,
        &target,
        cancellation,
        authority,
        &file,
        MutationVersion::BeforeRewrite,
        |db| {
            result = Some(renumber_in_transaction(
                db,
                authority,
                &file,
                order,
                &tracked,
                cancellation,
            )?);
            Ok(())
        },
    )?;
    result.ok_or_else(|| Error::Conflict("the renumber wrote nothing".into()))
}

/// The renumber itself, inside the caller's transaction.
pub(super) fn renumber_in_transaction(
    db: &mut SqliteConnection,
    authority: &crate::infra::path_authority::SharedPathAuthority,
    file: &DatabaseHandle,
    order: GameOrder,
    tracked: &[TrackedGame],
    cancellation: &CancellationToken,
) -> Result<RenumberResult, Error> {
    // The stamps the tracked games have now, before their numbers change.
    let mut current_stamps = std::collections::HashMap::new();
    for game in tracked {
        if let Some(row) = games::table.find(game.id).first::<Game>(db).optional()? {
            let photos = load_game_scoresheet_photos(db, game.id)?;
            current_stamps.insert(game.id, game_row_stamp_with_photos(&row, photos.as_deref()));
        }
    }

    let ids = queries::game_list_ids(db, authority, file, order.into_query(), cancellation)?;
    let games = u32::try_from(ids.len())
        .map_err(|_| Error::ResourceLimit("too many games to renumber".into()))?;
    // The list joins each game's players, event and site, so a game whose reference is dangling
    // is not in `ids`, and the rebuild below would drop it with the old table.
    let stored = games::table.count().get_result::<i64>(db)?;
    if stored != i64::from(games) {
        return Err(Error::Conflict(format!(
            "{} of {stored} games refer to a player, event or site the database does not hold; \
             renumbering would lose them",
            stored - i64::from(games)
        )));
    }

    db.batch_execute(
        "DROP TABLE IF EXISTS temp.RenumberMap;
         CREATE TEMP TABLE RenumberMap(OldID INTEGER PRIMARY KEY, NewID INTEGER NOT NULL);",
    )?;
    for (batch_index, batch) in ids.chunks(RENUMBER_MAP_BATCH).enumerate() {
        cancellation_check(cancellation)?;
        let first = batch_index * RENUMBER_MAP_BATCH;
        let values = vec!["(?,?)"; batch.len()].join(",");
        let mut statement = sql_query(format!(
            "INSERT INTO temp.RenumberMap(OldID, NewID) VALUES {values}"
        ))
        .into_boxed::<diesel::sqlite::Sqlite>();
        for (offset, id) in batch.iter().enumerate() {
            let place = i32::try_from(first + offset + 1)
                .map_err(|_| Error::ResourceLimit("too many games to renumber".into()))?;
            statement = statement.bind::<Integer, _>(*id).bind::<Integer, _>(place);
        }
        statement.execute(db)?;
    }

    for statement in rebuild_games_statements(db)? {
        cancellation_check(cancellation)?;
        sqlite_cancellation::with_sqlite_cancellation(cancellation, || {
            db.batch_execute(&statement)
        })?;
    }

    let renumbered = {
        let mut renumbered = Vec::new();
        for game in tracked {
            let target = sql_query("SELECT NewID FROM temp.RenumberMap WHERE OldID = ?")
                .bind::<Integer, _>(game.id)
                .get_result::<RenumberTarget>(db)
                .optional()?;
            let Some(RenumberTarget { new }) = target else {
                continue;
            };
            let stamp = match (&game.stamp, current_stamps.get(&game.id)) {
                (Some(held), Some(current)) if held == current => {
                    let row = games::table.find(new).first::<Game>(db)?;
                    let photos = load_game_scoresheet_photos(db, new)?;
                    Some(game_row_stamp_with_photos(&row, photos.as_deref()))
                }
                _ => None,
            };
            renumbered.push(RenumberedGame {
                old: game.id,
                new,
                stamp,
            });
        }
        renumbered
    };
    db.batch_execute("DROP TABLE temp.RenumberMap")?;
    advance_game_numbering(db)?;
    Ok(RenumberResult { games, renumbered })
}

/// The tables whose rows belong to one game, by its number.
const GAME_CHILD_TABLES: [&str; 3] = ["ScoresheetPhotos", "AccountProviderGames", "PatternDirty"];

/// The statements that give every game its number from `temp.RenumberMap`: the Games table is
/// rebuilt with its rows written in the new order and its indexes and triggers created again.
/// Changing the numbers in place rewrites each row and every index entry in random order, which
/// took over 45 minutes on a 12-million-game database; the rebuild took about 2 minutes. The rows
/// that belong to a game are kept aside first and put back under its new number, so neither the
/// drop of the old table nor its foreign-key actions can touch them. Triggers do not fire: the
/// games, their players and events stay the same.
fn rebuild_games_statements(db: &mut SqliteConnection) -> Result<Vec<String>, Error> {
    let table =
        sql_query("SELECT sql AS value FROM sqlite_master WHERE type = 'table' AND name = 'Games'")
            .get_result::<SchemaText>(db)?
            .value;
    let columns_from = table
        .find('(')
        .ok_or_else(|| Error::Conflict("Games table definition is unreadable".into()))?;
    let attached = sql_query(
        "SELECT sql AS value FROM sqlite_master
         WHERE tbl_name = 'Games' AND type IN ('index', 'trigger') AND sql IS NOT NULL
         ORDER BY rowid",
    )
    .load::<SchemaText>(db)?;
    let columns: Vec<String> = sql_query(
        "SELECT name AS value FROM pragma_table_info('Games') WHERE name != 'ID' ORDER BY cid",
    )
    .load::<SchemaText>(db)?
    .into_iter()
    .map(|column| format!("\"{}\"", column.value.replace('"', "\"\"")))
    .collect();
    let children: Vec<&str> = GAME_CHILD_TABLES
        .into_iter()
        .map(|child| migrations::table_exists(db, child).map(|exists| exists.then_some(child)))
        .collect::<Result<Vec<_>, _>>()?
        .into_iter()
        .flatten()
        .collect();

    let mut statements = Vec::new();
    for child in &children {
        statements.push(format!(
            "DROP TABLE IF EXISTS temp.Renumber{child};
             CREATE TEMP TABLE Renumber{child} AS SELECT * FROM {child}
                 WHERE GameID IN (SELECT OldID FROM temp.RenumberMap);
             UPDATE temp.Renumber{child}
                 SET GameID = (SELECT NewID FROM temp.RenumberMap WHERE OldID = GameID);
             DELETE FROM {child};"
        ));
    }
    statements.push(format!(
        "DROP TABLE IF EXISTS RenumberedGames;
         CREATE TABLE RenumberedGames {}",
        &table[columns_from..]
    ));
    statements.push(format!(
        "INSERT INTO RenumberedGames (ID, {list})
         SELECT RenumberMap.NewID, {selected}
         FROM temp.RenumberMap JOIN Games ON Games.ID = RenumberMap.OldID
         ORDER BY RenumberMap.NewID",
        list = columns.join(", "),
        selected = columns
            .iter()
            .map(|column| format!("Games.{column}"))
            .collect::<Vec<_>>()
            .join(", "),
    ));
    statements.push(
        "DROP TABLE Games;
         ALTER TABLE RenumberedGames RENAME TO Games;"
            .to_owned(),
    );
    statements.extend(attached.into_iter().map(|definition| definition.value));
    for child in &children {
        statements.push(format!(
            "INSERT INTO {child} SELECT * FROM temp.Renumber{child};
             DROP TABLE temp.Renumber{child};"
        ));
    }
    statements.push(
        "UPDATE sqlite_sequence SET seq = (SELECT COUNT(*) FROM Games) WHERE name = 'Games'"
            .to_owned(),
    );
    Ok(statements)
}

#[derive(QueryableByName)]
struct SchemaText {
    #[diesel(sql_type = diesel::sql_types::Text)]
    value: String,
}

/// The database's game-numbering counter (0 before the first renumber).
pub(crate) fn game_numbering(db: &mut SqliteConnection) -> Result<i64, Error> {
    Ok(info::table
        .filter(info::name.eq(GAME_NUMBERING_INFO))
        .select(info::value)
        .first::<Option<String>>(db)
        .optional()?
        .flatten()
        .and_then(|value| value.parse().ok())
        .unwrap_or(0))
}

fn advance_game_numbering(db: &mut SqliteConnection) -> Result<(), Error> {
    let next = game_numbering(db)?
        .checked_add(1)
        .ok_or_else(|| Error::ResourceLimit("game numbering overflow".into()))?;
    update_info_count(db, GAME_NUMBERING_INFO, next)?;
    Ok(())
}

/// A tracked game's new number in `temp.RenumberMap`.
#[derive(QueryableByName)]
struct RenumberTarget {
    #[diesel(sql_type = Integer, column_name = NewID)]
    new: i32,
}
