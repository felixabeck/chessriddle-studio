//! Reading collections and their source games through the index.
use super::*;

#[tauri::command]
#[specta::specta]
pub async fn collection_for_database(
    file: DatabaseHandle,
    ticket: Option<String>,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<Option<CollectionDescriptor>, Error> {
    crate::wait_for_read_migration(
        &state,
        crate::infra::path_authority::FolderSwitchKind::Database,
        ticket.as_deref(),
        window.label(),
    )
    .await?;
    let operation =
        crate::native_read_operation(ticket, &window, &state, "collection_for_database")?;
    let cancellation = operation.token();
    let authority = state.pgn_path_authority.clone();
    crate::infra::operations::run_native_operation(
        operation,
        "collection_for_database",
        async move {
            BLOCKING_GATEWAY
                .spawn_cancellable(cancellation, move |token| {
                    authority
                        .collections()?
                        .map(|service| service.metadata_for_database(&authority, &file, token))
                        .transpose()
                        .map(Option::flatten)
                })
                .await
        },
    )
    .await
}

/// The places in the source PGN file of every game of a linked index, newest game first, or `None`
/// when `file` is not a linked index.
#[tauri::command]
#[specta::specta]
pub async fn linked_games_newest_first(
    file: DatabaseHandle,
    ticket: Option<String>,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<Option<Vec<u32>>, Error> {
    crate::wait_for_read_migration(
        &state,
        crate::infra::path_authority::FolderSwitchKind::Database,
        ticket.as_deref(),
        window.label(),
    )
    .await?;
    let operation =
        crate::native_read_operation(ticket, &window, &state, "linked_games_newest_first")?;
    let cancellation = operation.token();
    let authority = state.pgn_path_authority.clone();
    crate::infra::operations::run_native_operation(
        operation,
        "linked_games_newest_first",
        async move {
            // It lists the whole index, and may have to build it again first.
            DATABASE_SCAN_BLOCKING_GATEWAY
                .spawn_cancellable(cancellation, move |token| {
                    authority
                        .collections()?
                        .map(|service| service.newest_first(&authority, &file, token))
                        .transpose()
                        .map(Option::flatten)
                })
                .await
        },
    )
    .await
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LinkedGameLocator {
    pub collection: String,
    pub generation: String,
    pub ordinal: i32,
    pub stamp: String,
}

/// Games looked up per statement when listing a linked index's sources.
const LISTED_SOURCE_BATCH: usize = 500;

#[tauri::command]
#[specta::specta]
pub async fn list_linked_collections(
    workspace: Option<FileWorkspaceHandle>,
    ticket: Option<String>,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<CollectionDescriptor>, Error> {
    let operation =
        crate::native_read_operation(ticket, &window, &state, "list_linked_collections")?;
    let cancellation = operation.token();
    let authority = state.pgn_path_authority.clone();
    let repository = state.pgn_repository.clone();
    crate::infra::operations::run_native_operation(
        operation,
        "list_linked_collections",
        async move {
            list_linked_collections_core(workspace, &authority, &repository, &cancellation).await
        },
    )
    .await
}

pub(crate) async fn list_linked_collections_core(
    workspace: Option<FileWorkspaceHandle>,
    authority: &SharedPathAuthority,
    repository: &PgnRepository,
    cancellation: &CancellationToken,
) -> Result<Vec<CollectionDescriptor>, Error> {
    let Some(service) = authority.collections()? else {
        return Ok(vec![]);
    };
    let service_for_records = Arc::clone(&service);
    let workspaces = BLOCKING_GATEWAY
        .spawn_cancellable(cancellation.clone(), move |token| {
            let mut workspaces = vec![];
            if let Some(workspace) = workspace {
                workspaces.push(workspace);
            }
            for record in &CollectionService::state(&mut *service_for_records.lock(token)?)?.records
            {
                if !workspaces.contains(&record.workspace) {
                    workspaces.push(record.workspace.clone());
                }
            }
            Ok(workspaces)
        })
        .await?;
    let mut result = vec![];
    for workspace in workspaces {
        let listing = crate::file_workspace::list_file_workspace_core(
            &workspace,
            authority,
            &service.workspace_mutation,
            repository,
            cancellation,
        )
        .await;
        let service = Arc::clone(&service);
        let authority = authority.clone();
        result.extend(
            BLOCKING_GATEWAY
                .spawn_cancellable(cancellation.clone(), move |token| match listing {
                    Ok(_) => service.reconcile(&authority, &workspace, token),
                    Err(Error::Cancellation) => Err(Error::Cancellation),
                    Err(error) => {
                        log::warn!("collection workspace unavailable: {}", error.diagnostic());
                        let records = CollectionService::state(&mut *service.lock(token)?)?
                            .records
                            .iter()
                            .filter(|record| record.workspace == workspace)
                            .cloned()
                            .collect::<Vec<_>>();
                        records
                            .iter()
                            .map(|record| service.describe(&authority, record, token))
                            .collect()
                    }
                })
                .await?,
        );
    }
    Ok(result)
}

#[derive(Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct OpenedLinkedGame {
    pub locator: LinkedGameLocator,
    pub file: FileWorkspaceHandle,
    pub name: String,
    pub ordinal: i32,
    pub game: pgn::StampedGame,
    pub purpose: WorkspaceFileType,
    pub num_games: i32,
}

/// The source games a linked index lists for a query, in the list's order, read against one
/// generation of its PGN file.
pub(crate) struct ListedSources {
    pub(super) record: Record,
    pub(crate) generation: String,
    pub(crate) ranges: Arc<[pgn::GameRange]>,
    /// `(ordinal, stamp)` of each listed game, in list order.
    pub(crate) games: Vec<(usize, String)>,
    /// The index's game IDs of `games`, in the same order.
    pub(crate) ids: Vec<i32>,
    pub(super) source: crate::infra::inode_ownership::OwnedFile,
}

impl ListedSources {
    /// Writes each listed game's source text in list order, separated by one blank line. A game
    /// whose bytes no longer match its stamp is a stale list.
    pub(crate) fn write_games(
        &mut self,
        target: &mut impl Write,
        token: &CancellationToken,
    ) -> Result<(), Error> {
        for (index, (ordinal, stamp)) in self.games.iter().enumerate() {
            cancellation_check(token)?;
            let range = *self.ranges.get(*ordinal).ok_or(Error::StaleGame)?;
            write_source_game(
                &mut self.source,
                range,
                Some(stamp),
                index == 0,
                target,
                token,
            )?;
        }
        Ok(())
    }
}

/// Bytes read at a time from a game's start or end.
const GAME_PROBE: u64 = 4096;

/// The first line of a game range that is not blank, with its line break, at most
/// `pgn::MAX_LINE_LEN` bytes (the scanner's own line bound).
fn first_content_line(
    source: &mut (impl std::io::Read + std::io::Seek),
    range: pgn::GameRange,
    token: &CancellationToken,
) -> Result<Vec<u8>, Error> {
    let mut line = Vec::new();
    let mut at = range.start;
    while at < range.end {
        let chunk_end = (at + GAME_PROBE).min(range.end);
        let chunk = pgn::read_range_bytes(
            source,
            pgn::GameRange {
                start: at,
                end: chunk_end,
            },
            token,
        )?;
        at = chunk_end;
        for byte in chunk {
            line.push(byte);
            if byte == b'\n' {
                if line.iter().all(u8::is_ascii_whitespace) {
                    line.clear();
                    continue;
                }
                return Ok(line);
            }
        }
        if line.len() > pgn::MAX_LINE_LEN {
            break;
        }
    }
    Ok(line)
}

/// Writes one source game of a PGN file (export of a linked selection, reorder of a linked file):
/// its bytes without trailing line breaks, then one blank line in the game's line ending. Only a
/// file's first game may start without a tag line (`PgnGameBoundaryState::feed_line` starts a
/// later game only on a line `pgn::tag_value_spans` accepts), so a game written after another one
/// whose first line is not such a line gets `[Event "?"]` before it. With a stamp, the game is read
/// whole and must still match it; without one it is streamed.
pub(super) fn write_source_game(
    source: &mut (impl std::io::Read + std::io::Seek),
    range: pgn::GameRange,
    stamp: Option<&str>,
    first: bool,
    target: &mut impl Write,
    token: &CancellationToken,
) -> Result<(), Error> {
    let first_line = first_content_line(source, range, token)?;
    let tagged = pgn::tag_value_spans(&first_line).is_some();
    let tail_start = range.end - (range.end - range.start).min(GAME_PROBE);
    let tail = pgn::read_range_bytes(
        source,
        pgn::GameRange {
            start: tail_start,
            end: range.end,
        },
        token,
    )?;
    let kept = tail
        .iter()
        .rposition(|byte| !matches!(byte, b'\n' | b'\r'))
        .map_or(0, |last| last + 1);
    let end = tail_start + kept as u64;
    let newline: &[u8] = if first_line.ends_with(b"\r\n") {
        b"\r\n"
    } else {
        b"\n"
    };
    if !first && !tagged {
        target.write_all(b"[Event \"?\"]")?;
        target.write_all(newline)?;
        // A first line that starts like a tag line stays in the header section; anything else
        // is movetext after the header's blank line.
        if !first_line.trim_ascii_start().starts_with(b"[") {
            target.write_all(newline)?;
        }
    }
    match stamp {
        Some(stamp) => {
            let bytes = pgn::read_range_bytes(source, range, token)?;
            if pgn::game_stamp(&bytes) != stamp {
                return Err(Error::StaleGame);
            }
            target.write_all(
                &bytes[..usize::try_from(end - range.start).map_err(|_| Error::StaleGame)?],
            )?;
        }
        None => pgn::copy_range(source, target, range.start, end, token)?,
    }
    target.write_all(newline)?;
    target.write_all(newline)?;
    Ok(())
}

/// Which linked collection a source game is looked up in.
#[derive(Clone, Copy)]
pub(crate) enum CollectionOf<'a> {
    /// The collection whose search index is this database.
    Database(&'a DatabaseHandle),
    /// The collection whose source is this PGN file.
    File(&'a FileWorkspaceHandle),
    Id(Uuid),
}

/// How a source game is named.
#[derive(Clone, Copy)]
pub(crate) enum SourceGameKey<'a> {
    /// The search index's game id.
    GameId(i32),
    /// The game's position in the source file, from 0.
    Ordinal(i32),
    /// The game's stamp; two games with the same stamp are ambiguous.
    Stamp(&'a str),
}

pub(crate) enum SourceGameLookup {
    /// No linked collection matches.
    NotLinked,
    Missing,
    Ambiguous,
    Found(Box<SourceGame>),
}

pub(crate) struct SourceGame {
    pub(crate) collection: Uuid,
    /// The search index's game id.
    pub(crate) game_id: i32,
    pub(crate) file: FileWorkspaceHandle,
    name: String,
    purpose: WorkspaceFileType,
    pub(crate) ordinal: i32,
    pub(crate) generation: String,
    pub(crate) stamp: String,
    pub(crate) bytes: Vec<u8>,
    num_games: usize,
}

/// The end of a linked collection's PGN file, where a new game goes.
#[derive(Clone, Debug)]
pub struct CollectionEnd {
    pub collection: Uuid,
    pub file: FileWorkspaceHandle,
    /// The place after the file's last game.
    pub ordinal: i32,
    /// The file as it was read: an append that names it fails when the file changed since.
    pub revision: String,
}

#[tauri::command]
#[specta::specta]
pub async fn resolve_linked_game(
    file: DatabaseHandle,
    game_id: i32,
    locator: Option<LinkedGameLocator>,
    ticket: Option<String>,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<Option<OpenedLinkedGame>, Error> {
    crate::wait_for_read_migration(
        &state,
        crate::infra::path_authority::FolderSwitchKind::Database,
        ticket.as_deref(),
        window.label(),
    )
    .await?;
    let operation = crate::native_read_operation(ticket, &window, &state, "resolve_linked_game")?;
    let cancellation = operation.token();
    let authority = state.pgn_path_authority.clone();
    crate::infra::operations::run_native_operation(operation, "resolve_linked_game", async move {
        BLOCKING_GATEWAY
            .spawn_cancellable(cancellation, move |token| {
                let Some(service) = authority.collections()? else {
                    return Ok(None);
                };
                service.resolve_game(&authority, &file, game_id, locator.as_ref(), token)
            })
            .await
    })
    .await
}

pub(crate) fn qualify_source(
    authority: &SharedPathAuthority,
    file: &FileWorkspaceHandle,
    ordinal: i32,
    stamp: &str,
    revision: &str,
    cancellation: &CancellationToken,
) -> Result<Option<LinkedGameLocator>, Error> {
    let Some(service) = authority.collections()? else {
        return Ok(None);
    };
    let records = CollectionService::state(&mut *service.lock(cancellation)?)?
        .records
        .clone();
    let Some(record) = records.iter().find(|record| record.is_source(file)) else {
        return Ok(None);
    };
    if service.inactive_status(record, cancellation)?.is_some() {
        return Ok(None);
    }
    if pgn::revision_string(&CollectionService::snapshot(record, authority)?) != revision {
        return Err(Error::StaleGame);
    }
    Ok(Some(LinkedGameLocator {
        collection: record.id.to_string(),
        generation: revision.into(),
        ordinal,
        stamp: stamp.into(),
    }))
}

impl CollectionService {
    /// Whether `file` is the index of a linked collection.
    pub(crate) fn is_linked_index(
        &self,
        file: &DatabaseHandle,
        token: &CancellationToken,
    ) -> Result<bool, Error> {
        Ok(CollectionService::state(&mut *self.lock(token)?)?
            .records
            .iter()
            .any(|record| record.database.as_ref() == Some(file)))
    }

    /// The search index of the linked collection whose source is `file`.
    pub fn database_of_source(
        &self,
        file: &FileWorkspaceHandle,
        token: &CancellationToken,
    ) -> Result<Option<DatabaseHandle>, Error> {
        Ok(CollectionService::state(&mut *self.lock(token)?)?
            .records
            .iter()
            .find(|record| record.is_source(file))
            .and_then(|record| record.database.clone()))
    }

    /// Where a new game of the collection behind the index `file` goes, or `None` when `file` is
    /// not a linked index.
    pub(crate) fn collection_end(
        &self,
        authority: &SharedPathAuthority,
        file: &DatabaseHandle,
        token: &CancellationToken,
    ) -> Result<Option<CollectionEnd>, Error> {
        self.guard_database(file, PathOperation::DatabaseRead)?;
        let id = CollectionService::state(&mut *self.lock(token)?)?
            .records
            .iter()
            .find(|record| record.database.as_ref() == Some(file))
            .map(|record| record.id);
        let Some(id) = id else {
            return Ok(None);
        };
        let record = self.current_record(authority, id, token)?;
        let snapshot = CollectionService::snapshot(&record, authority)?;
        let revision = pgn::revision_string(&snapshot);
        let (_, ranges) = pgn::scan_current_blocking(snapshot, &self.pgn_repository, token)?;
        Ok(Some(CollectionEnd {
            collection: id,
            file: record.file,
            ordinal: i32::try_from(ranges.len())
                .map_err(|_| Error::ResourceLimit("collection has too many games".into()))?,
            revision,
        }))
    }

    /// The source games of the linked index `file` that `query` lists, in the list's order, or
    /// `None` when `file` is not a linked index.
    pub(crate) fn listed_sources(
        &self,
        authority: &SharedPathAuthority,
        file: &DatabaseHandle,
        query: GameQuery,
        token: &CancellationToken,
    ) -> Result<Option<ListedSources>, Error> {
        self.guard_database(file, PathOperation::DatabaseRead)?;
        let records = CollectionService::state(&mut *self.lock(token)?)?
            .records
            .clone();
        let Some(record) = records
            .iter()
            .find(|record| record.database.as_ref() == Some(file))
        else {
            return Ok(None);
        };
        let (generation, _) = self.refresh(authority, record.id, token)?;
        // The refresh follows a file that was renamed or replaced outside Studio.
        let record = &self.record(record.id, token)?;
        let target = self.target(record)?;
        let mut db = self.repository.connection(&target, Some(token))?;
        let ids = super::super::queries::game_list_ids(&mut db, authority, file, query, token)?;
        let mut sources = std::collections::HashMap::with_capacity(ids.len());
        for batch in ids.chunks(LISTED_SOURCE_BATCH) {
            cancellation_check(token)?;
            let placeholders = vec!["?"; batch.len()].join(",");
            let mut statement = sql_query(format!(
                "SELECT GameID AS game_id,Ordinal AS ordinal,Stamp AS stamp FROM LinkedSource WHERE GameID IN ({placeholders})"
            ))
            .into_boxed::<diesel::sqlite::Sqlite>();
            for id in batch {
                statement = statement.bind::<diesel::sql_types::Integer, _>(*id);
            }
            for row in statement.load::<ListedSourceRow>(&mut *db)? {
                sources.insert(row.game_id, (row.ordinal, row.stamp));
            }
        }
        let games = ids
            .iter()
            .map(|id| {
                let (ordinal, stamp) = sources.remove(id).ok_or(Error::StaleGame)?;
                Ok((
                    usize::try_from(ordinal).map_err(|_| Error::StaleGame)?,
                    stamp,
                ))
            })
            .collect::<Result<Vec<_>, Error>>()?;
        let snapshot = CollectionService::snapshot(record, authority)?;
        if pgn::revision_string(&snapshot) != generation {
            return Err(Error::StaleGame);
        }
        let source = snapshot.file.try_clone()?;
        let (_, ranges) = pgn::scan_current_blocking(snapshot, &self.pgn_repository, token)?;
        Ok(Some(ListedSources {
            record: record.clone(),
            generation,
            ranges,
            games,
            ids,
            source,
        }))
    }

    /// Every game of the file behind the linked index `file` by its place in the file, newest game
    /// first. Games the index left out have no date to go by and follow, the file's last one first.
    pub(super) fn newest_first(
        &self,
        authority: &SharedPathAuthority,
        file: &DatabaseHandle,
        token: &CancellationToken,
    ) -> Result<Option<Vec<u32>>, Error> {
        let query = super::super::GameOrder {
            sort: GameSort::Newest,
            direction: SortDirection::Desc,
        }
        .into_query();
        let Some(listed) = self.listed_sources(authority, file, query, token)? else {
            return Ok(None);
        };
        let mut left_out = vec![true; listed.ranges.len()];
        let mut order = Vec::with_capacity(left_out.len());
        for (ordinal, _) in &listed.games {
            *left_out.get_mut(*ordinal).ok_or(Error::StaleGame)? = false;
            order.push(*ordinal);
        }
        order.extend(
            (0..left_out.len())
                .rev()
                .filter(|ordinal| left_out[*ordinal]),
        );
        order
            .into_iter()
            .map(|ordinal| {
                u32::try_from(ordinal)
                    .map_err(|_| Error::ResourceLimit("collection has too many games".into()))
            })
            .collect::<Result<_, _>>()
            .map(Some)
    }

    pub(super) fn resolve_game(
        &self,
        authority: &SharedPathAuthority,
        file: &DatabaseHandle,
        game_id: i32,
        locator: Option<&LinkedGameLocator>,
        token: &CancellationToken,
    ) -> Result<Option<OpenedLinkedGame>, Error> {
        let game = match self.source_game(
            authority,
            CollectionOf::Database(file),
            SourceGameKey::GameId(game_id),
            token,
        )? {
            SourceGameLookup::NotLinked => return Ok(None),
            SourceGameLookup::Missing | SourceGameLookup::Ambiguous => {
                return Err(Error::StaleGame)
            }
            SourceGameLookup::Found(game) => game,
        };
        let found = LinkedGameLocator {
            collection: game.collection.to_string(),
            generation: game.generation.clone(),
            ordinal: game.ordinal,
            stamp: game.stamp.clone(),
        };
        if locator.is_none_or(|locator| *locator != found) {
            return Err(Error::StaleGame);
        }
        Ok(Some(OpenedLinkedGame {
            locator: found,
            file: game.file,
            name: game.name,
            ordinal: game.ordinal,
            purpose: game.purpose,
            num_games: i32::try_from(game.num_games)
                .map_err(|_| Error::ResourceLimit("collection has too many source games".into()))?,
            game: pgn::StampedGame {
                pgn: match String::from_utf8(game.bytes) {
                    Ok(pgn) => pgn,
                    Err(error) => super::super::decode_text_lines(error.as_bytes()).into_owned(),
                },
                stamp: game.stamp,
                revision: game.generation,
                present: true,
                omission: None,
                linked: None,
            },
        }))
    }

    /// One source game of a linked collection, read from the PGN file after the collection is
    /// refreshed: its exact range bytes, stamp, ordinal and the file's generation. The key is
    /// the index's game id, the source ordinal, or the game's stamp (exactly one game must hold
    /// it). A game whose bytes or file changed during the read is `StaleGame`.
    pub(crate) fn source_game(
        &self,
        authority: &SharedPathAuthority,
        of: CollectionOf<'_>,
        key: SourceGameKey<'_>,
        token: &CancellationToken,
    ) -> Result<SourceGameLookup, Error> {
        if let CollectionOf::Database(file) = of {
            self.guard_database(file, PathOperation::DatabaseRead)?;
        }
        let records = CollectionService::state(&mut *self.lock(token)?)?
            .records
            .clone();
        let Some(record) = records.iter().find(|record| match of {
            CollectionOf::Database(file) => record.database.as_ref() == Some(file),
            CollectionOf::File(file) => &record.file == file,
            CollectionOf::Id(id) => record.id == id,
        }) else {
            return Ok(SourceGameLookup::NotLinked);
        };
        let (generation, _) = self.refresh(authority, record.id, token)?;
        // The refresh follows a file that was renamed or replaced outside Studio.
        let record = &self.record(record.id, token)?;
        let target = self.target(record)?;
        let mut db = self.repository.connection(&target, Some(token))?;
        let rows = match key {
            SourceGameKey::GameId(id) => sql_query(
                "SELECT GameID AS game_id,Ordinal AS ordinal,Stamp AS stamp FROM LinkedSource WHERE GameID=?",
            )
            .bind::<diesel::sql_types::Integer, _>(id)
            .load::<LocatorRow>(&mut *db)?,
            SourceGameKey::Ordinal(ordinal) => sql_query(
                "SELECT GameID AS game_id,Ordinal AS ordinal,Stamp AS stamp FROM LinkedSource WHERE Ordinal=?",
            )
            .bind::<diesel::sql_types::Integer, _>(ordinal)
            .load::<LocatorRow>(&mut *db)?,
            SourceGameKey::Stamp(stamp) => sql_query(
                "SELECT GameID AS game_id,Ordinal AS ordinal,Stamp AS stamp FROM LinkedSource WHERE Stamp=? LIMIT 2",
            )
            .bind::<Text, _>(stamp)
            .load::<LocatorRow>(&mut *db)?,
        };
        drop(db);
        let row = match rows.as_slice() {
            [] => return Ok(SourceGameLookup::Missing),
            [row] => row,
            _ => return Ok(SourceGameLookup::Ambiguous),
        };
        let snapshot = CollectionService::snapshot(record, authority)?;
        if pgn::revision_string(&snapshot) != generation {
            return Err(Error::StaleGame);
        }
        let mut source = snapshot.file.try_clone()?;
        let (_, ranges) = pgn::scan_current_blocking(snapshot, &self.pgn_repository, token)?;
        let range = ranges
            .get(usize::try_from(row.ordinal).map_err(|_| Error::StaleGame)?)
            .ok_or(Error::StaleGame)?;
        let bytes = pgn::read_range_bytes(&mut source, *range, token)?;
        if pgn::game_stamp(&bytes) != row.stamp
            || pgn::revision_string(&CollectionService::snapshot(record, authority)?) != generation
        {
            return Err(Error::StaleGame);
        }
        Ok(SourceGameLookup::Found(Box::new(SourceGame {
            collection: record.id,
            game_id: row.game_id,
            file: record.file.clone(),
            name: record.source_name(),
            purpose: record.purpose.clone(),
            ordinal: row.ordinal,
            generation,
            stamp: row.stamp.clone(),
            bytes,
            num_games: ranges.len(),
        })))
    }
}
